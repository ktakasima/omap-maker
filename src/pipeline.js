'use strict';
/**
 * パイプライン: 矩形＋設定＋補助入力ファイル → .omap の一貫処理。
 *
 * Electron メインプロセスからも、テストからも同じ入口を使う。
 * 段階（STAGES）を onProgress コールバックで通知する（UI の段階表示用）。
 *
 * 処理の流れ:
 *   prepare   : 平面直角座標系の自動決定、必要メッシュ一覧（2次＝基盤地図情報、
 *               3次＝DEM 参照用）の算出
 *   download  : 地理院ダウンロードサービスからの自動取得（opts.gsiDownload が
 *               あり、ログイン済みの場合のみ。基本項目＋DEM の ZIP を取得し、
 *               既存パーサへ流す。未ログインなら警告を出してスキップ）。
 *               DEM の種別は opts.demType（DEM1A=1m／DEM5A=5m／DEM10B=10m）
 *               で選択でき、実際に使った種別はレポートに残す
 *   elevation : 地理院の標高タイル（DEM5A／DEM10B、ログイン不要）から
 *               標高グリッドを取得。失敗タイルは警告に正直に出す。
 *               ダウンロードした DEM があればそちらを優先し、タイルは使わない
 *   contour   : 標高グリッド → 等高線（主曲線101／計曲線102、間隔の5本ごと）
 *   vector    : 補助入力（基盤地図情報 ZIP／XML、DEM XML）を読み、
 *               クリップ → 記号変換 → オブジェクト化。DEM ファイルからは
 *               等高線も生成する
 *   omap      : 偏角を自動設定（omap.js が地理院の偏角一覧から設定）して
 *               .omap を組み立てる
 *
 * 公開ベクトルタイルからの地物の自動取得は未実装（TODO）。
 */
const { meshCodesForRect } = require('./mesh');
const { latLonToXY, recommendZone, epsgOfZone } = require('./plane-rect');
const { generateContours } = require('./contour');
const { clipLine, clipFeatures } = require('./clip');
const { loadInputFile } = require('./input-files');
const { featuresToObjects } = require('./convert');
const { fetchElevationGrid } = require('./elevation-tile');
const { buildOmap } = require('./omap');
const { declinationPairAt } = require('./declination');
const {
  downloadGsiFiles,
  demTypePriorityForSelection,
  DEM_TYPE_SELECTIONS,
} = require('./gsi-download');

const STAGES = [
  { id: 'prepare', label: '準備（座標系の決定・メッシュ算出）' },
  { id: 'download', label: '地理院から取得中（基本項目・DEM）' },
  { id: 'elevation', label: '標高タイル取得中' },
  { id: 'contour', label: '等高線生成中' },
  { id: 'vector', label: 'ベクトル処理中（基盤地図情報・DEMファイル）' },
  { id: 'omap', label: '.omap 作成中' },
];

function toXY([lat, lon], zone) {
  const { X, Y } = latLonToXY(lat, lon, zone);
  return [X, Y];
}

function sameLatLon(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12;
}

/**
 * 等高線レベル列（間隔の倍数）。k が 5 の倍数のレベルを計曲線とする。
 * 浮動小数誤差を避けるため、レベルは倍数 k から決める。
 */
function contourLevelSpecs(minZ, maxZ, interval) {
  const specs = [];
  const kMin = Math.ceil(minZ / interval - 1e-9);
  const kMax = Math.floor(maxZ / interval + 1e-9);
  for (let k = kMin; k <= kMax; k++) {
    specs.push({
      level: Math.round(k * interval * 1000) / 1000,
      index: ((k % 5) + 5) % 5 === 0,
    });
  }
  return specs;
}

/**
 * 標高グリッド（values + latLonOfNode）→ 等高線オブジェクト列。
 * グリッドの約束は dem.js／elevation-tile.js 共通（row=北→南）。
 * @returns {{objects: Array, minZ: number|null, maxZ: number|null, validCount: number}}
 */
function gridContoursToObjects(grid, interval, rect, zone) {
  let minZ = Infinity;
  let maxZ = -Infinity;
  let validCount = 0;
  for (const row of grid.values) {
    for (const v of row) {
      if (v === null || v === undefined) continue;
      validCount++;
      if (v < minZ) minZ = v;
      if (v > maxZ) maxZ = v;
    }
  }
  if (validCount === 0) return { objects: [], minZ: null, maxZ: null, validCount: 0 };

  const specs = contourLevelSpecs(minZ, maxZ, interval);
  const contours = generateContours(grid.values, specs.map((s) => s.level));
  const objects = [];
  for (const spec of specs) {
    for (const line of contours.get(spec.level) || []) {
      // グリッド座標 [col, row] → 緯度経度（latLonOfNode は (row, col) の順）
      const latLon = line.points.map(([gx, gy]) => {
        const p = grid.latLonOfNode(gy, gx);
        return [p.lat, p.lon];
      });
      // 閉リングはクリップ前に先頭点を末尾へ足し、終端セグメントも対象にする
      if (line.closed && latLon.length > 2) latLon.push(latLon[0]);
      for (const seg of clipLine(latLon, rect)) {
        let pts = seg;
        let closed = false;
        if (pts.length > 2 && sameLatLon(pts[0], pts[pts.length - 1])) {
          pts = pts.slice(0, -1);
          closed = true;
        }
        if (pts.length < 2) continue;
        objects.push({
          kind: 'line',
          symbolCode: spec.index ? '102' : '101',
          closed,
          coordsXY: pts.map((p) => toXY(p, zone)),
        });
      }
    }
  }
  return { objects, minZ, maxZ, validCount };
}

/**
 * 読み込み済みファイル（loadInputFile の結果）を処理し、オブジェクト・
 * 警告・ファイル情報を acc に蓄積する。DEM からは等高線も生成する。
 * @returns {number} このファイルの DEM から生成した等高線の本数
 */
function applyLoadedFile(loaded, name, rect, zone, interval, acc) {
  for (const info of loaded.fileInfos) acc.fileReports.push({ name, ...info });
  if (loaded.parseErrors) acc.warnings.push(...loaded.parseErrors);
  if (loaded.features.length) {
    const clipped = clipFeatures(loaded.features, rect);
    const conv = featuresToObjects(clipped, (p) => toXY(p, zone));
    acc.objects.push(...conv.objects);
    acc.warnings.push(...conv.warnings);
    acc.skipped.push(...conv.skipped);
  }
  let demContours = 0;
  for (const d of loaded.dems) {
    const r = gridContoursToObjects(d.dem, interval, rect, zone);
    acc.objects.push(...r.objects);
    demContours += r.objects.length;
  }
  return demContours;
}

/**
 * 矩形から .omap を生成する。
 * @param {object} opts
 * @param {{south:number, west:number, north:number, east:number}} opts.rect 緯度経度矩形
 * @param {number} [opts.scale=10000] 縮尺分母
 * @param {number} [opts.contourInterval=5] 等高線間隔 (m)
 * @param {number} [opts.zone] 平面直角の系番号（省略時は矩形中心から自動決定）
 * @param {Array<{name:string, data:Buffer|string}>} [opts.inputFiles] 補助入力
 *   （基盤地図情報 ZIP／XML、DEM XML）
 * @param {string} [opts.demType] DEM 種別の選択（'DEM1A'＝1m／'DEM5A'＝5m／
 *   'DEM10B'＝10m）。地理院からの DEM 検索の優先順に変換して使う。
 *   opts.gsiDownload.demTypePriority が明示された場合はそちらが優先
 * @param {{client: object, demTypePriority?: string[]}} [opts.gsiDownload]
 *   地理院ダウンロードサービスからの自動取得。client は
 *   gsi-download.js の createGsiClient の戻り値（ログイン用セッションに
 *   接続されたもの）。ログインしていない場合は警告を出してスキップする
 * @param {(url:string)=>Promise<Buffer>} [opts.fetchTile] 標高タイル取得の差し替え
 * @param {number} [opts.maxTiles] 標高タイルの上限枚数
 * @param {(p:{stage:string, label:string, detail?:string})=>void} [opts.onProgress]
 * @returns {Promise<{xml: string, report: object}>}
 */
async function generateFromRect(opts, onProgress) {
  const progress = (stage, detail) => {
    if (!onProgress) return;
    const s = STAGES.find((x) => x.id === stage);
    onProgress({ stage, label: s ? s.label : stage, detail });
  };
  const rect = opts.rect;
  const scale = opts.scale || 10000;
  const interval = opts.contourInterval || 5;
  const warnings = [];

  // ---- prepare ----
  progress('prepare');
  const refLat = (rect.south + rect.north) / 2;
  const refLon = (rect.west + rect.east) / 2;
  const zone = opts.zone || recommendZone(refLat, refLon);
  const meshes = {
    level2: meshCodesForRect(rect.south, rect.west, rect.north, rect.east, 2),
    level3: meshCodesForRect(rect.south, rect.west, rect.north, rect.east, 3),
  };

  const objects = [];

  // ---- download（地理院ダウンロードサービス、ログイン済みの場合のみ） ----
  // DEM 種別の選択（未知の値は未選択として扱い、既定の優先順に倒す）
  const demSelection = DEM_TYPE_SELECTIONS[opts.demType] ? opts.demType : null;
  const demTypePriority =
    (opts.gsiDownload && opts.gsiDownload.demTypePriority) ||
    (demSelection ? demTypePriorityForSelection(demSelection) : undefined);
  let gsiReport = null;
  const gsiLoaded = []; // { name, loaded } ダウンロードしたファイルの読み込み結果
  if (opts.gsiDownload && opts.gsiDownload.client) {
    progress('download');
    gsiReport = {
      loggedIn: false,
      downloadedFiles: [],
      itemCount: 0,
      failureCount: 0,
      questionnairePosted: false,
      demGridCount: 0,
      demTypeRequested: demSelection,
      demTypesUsed: [],
    };
    try {
      const dl = await downloadGsiFiles(opts.gsiDownload.client, {
        meshCodes2: meshes.level2,
        demTypePriority,
        onProgress: (d) => progress('download', d),
      });
      gsiReport.loggedIn = dl.loggedIn;
      if (dl.userId) gsiReport.userId = dl.userId;
      gsiReport.itemCount = dl.items.length;
      gsiReport.failureCount = dl.failures.length;
      gsiReport.questionnairePosted = dl.questionnairePosted;
      if (!dl.loggedIn) {
        warnings.push(
          dl.loginCheckError
            ? `地理院のログイン状態を確認できませんでした（${dl.loginCheckError}）。自動取得をスキップしました`
            : '地理院にログインしていないため、基本項目・DEM の自動取得をスキップしました',
        );
      }
      for (const f of dl.failures) warnings.push(f.error);
      for (const file of dl.files) {
        gsiReport.downloadedFiles.push(file.name);
        try {
          gsiLoaded.push({ name: file.name, loaded: loadInputFile(file) });
        } catch (e) {
          warnings.push(`ダウンロードしたファイル「${file.name}」を読み込めませんでした（${e.message}）`);
        }
      }
      gsiReport.demGridCount = gsiLoaded.reduce((n, x) => n + x.loaded.dems.length, 0);
      // 実際に読み込めた DEM の種別（完了報告に明示する）
      const usedTypes = [];
      for (const { loaded } of gsiLoaded) {
        for (const info of loaded.fileInfos) {
          if (info.kind === 'DEM' && info.demType && !usedTypes.includes(info.demType)) {
            usedTypes.push(info.demType);
          }
        }
      }
      gsiReport.demTypesUsed = usedTypes;
    } catch (e) {
      warnings.push(`地理院からの取得に失敗しました（${e.message}）`);
    }
  }
  const gsiDemCount = gsiReport ? gsiReport.demGridCount : 0;

  // ---- elevation ----
  progress('elevation');
  let elevGrid = null;
  if (gsiDemCount > 0) {
    // ダウンロードした DEM がある場合はそちらを優先し、標高タイルは使わない
    // （同じ範囲に二重の等高線を引かないため。DEM からの生成は vector 段階）
    progress('elevation', `ダウンロードした DEM（${gsiDemCount} 件）から等高線を生成します`);
  } else {
    try {
      elevGrid = await fetchElevationGrid(rect, {
        fetchTile: opts.fetchTile,
        maxTiles: opts.maxTiles,
        onTileProgress: (p) =>
          progress('elevation', `${p.dataset} z${p.zoom}: ${p.done}/${p.total} タイル`),
      });
    } catch (e) {
      warnings.push(`標高タイルの取得に失敗しました（${e.message}）。等高線は生成しません`);
    }
  }
  let elevationReport = null;
  if (elevGrid) {
    for (const f of elevGrid.failedTiles || []) {
      warnings.push(
        `標高タイルを取得できませんでした: ${f.dataset} z${f.zoom} x=${f.x} y=${f.y}（${f.error}）`,
      );
    }
    if (elevGrid.values) {
      elevationReport = {
        dataset: elevGrid.dataset,
        datasetLabel: elevGrid.datasetLabel,
        zoom: elevGrid.zoom,
        tileCount: elevGrid.tileCount,
        failedTiles: (elevGrid.failedTiles || []).length,
        validCount: elevGrid.validCount,
        minZ: elevGrid.minZ,
        maxZ: elevGrid.maxZ,
        nx: elevGrid.nx,
        ny: elevGrid.ny,
      };
    } else {
      warnings.push('標高タイルから有効な標高が得られなかったため、等高線は生成しませんでした');
    }
  }

  // ---- DEM 種別の注記（選択と実際に使った種別・経路が食い違う場合） ----
  // 標高タイル経路は DEM5A 相当（取得できなければ DEM10B）しか使えないため、
  // 1m などを選んでいてもタイル経路では選択どおりにならない。その場合は
  // 黙って済ませず、完了報告で分かるようにする。
  let demNote = null;
  if (demSelection) {
    const selLabel = DEM_TYPE_SELECTIONS[demSelection].label;
    if (gsiDemCount > 0 && gsiReport && !gsiReport.demTypesUsed.includes(demSelection)) {
      demNote =
        `DEM は「${selLabel}」を選択しましたが、取得できたのは ` +
        `${gsiReport.demTypesUsed.join('・') || '種別不明の DEM'} でした`;
    } else if (elevGrid && elevGrid.values && elevGrid.datasetLabel !== demSelection) {
      demNote =
        `DEM は「${selLabel}」を選択していますが、今回は標高タイル` +
        `（${elevGrid.datasetLabel}）から等高線を生成しました`;
    }
  }

  // ---- contour（標高タイルから） ----
  progress('contour');
  let tileContourCount = 0;
  if (elevGrid && elevGrid.values) {
    const r = gridContoursToObjects(elevGrid, interval, rect, zone);
    objects.push(...r.objects);
    tileContourCount = r.objects.length;
    if (r.objects.length === 0) {
      warnings.push('標高の範囲から等高線が1本も生成できませんでした');
    }
  }

  // ---- vector（補助入力ファイル＋ダウンロードしたファイル） ----
  progress('vector');
  const fileReports = [];
  const skipped = [];
  const acc = { objects, warnings, skipped, fileReports };
  let demFileContourCount = 0;
  for (const file of opts.inputFiles || []) {
    try {
      const loaded = loadInputFile(file);
      demFileContourCount += applyLoadedFile(loaded, file.name, rect, zone, interval, acc);
    } catch (e) {
      warnings.push(`ファイル「${file.name}」を読み込めませんでした（${e.message}）`);
    }
  }
  for (const { name, loaded } of gsiLoaded) {
    demFileContourCount += applyLoadedFile(loaded, name, rect, zone, interval, acc);
  }

  // ---- omap ----
  progress('omap');
  const refXY = latLonToXY(refLat, refLon, zone);
  const xml = buildOmap({
    scale,
    zone,
    refLat,
    refLon,
    refX: refXY.X,
    refY: refXY.Y,
    objects,
  });
  if (objects.length === 0) {
    warnings.push('取り込めたオブジェクトが0件です（地物・等高線のない .omap になります）');
  }

  const objectCounts = {};
  let generatedObjects = 0;
  for (const o of objects) {
    objectCounts[o.symbolCode] = (objectCounts[o.symbolCode] || 0) + 1;
    generatedObjects += 1;
    if (o.kind === 'spotheight' && o.textSymbolCode) {
      // 標高点ペアはドット＋標高テキストの2オブジェクトに展開される。
      // テキスト側も内訳に数え、内訳の合計を総オブジェクト数と一致させる
      objectCounts[o.textSymbolCode] = (objectCounts[o.textSymbolCode] || 0) + 1;
      generatedObjects += 1;
    }
  }

  // レポートの偏角表示は、ファイルに書かれる丸め済みペアと一致させる
  const anglePair = declinationPairAt(refLat, refLon, zone);

  const report = {
    zone,
    epsg: epsgOfZone(zone),
    scale,
    contourInterval: interval,
    refLat,
    refLon,
    meshes,
    gsi: gsiReport,
    demTypeRequested: demSelection,
    demNote,
    elevation: elevationReport,
    tileContourCount,
    demFileContourCount,
    files: fileReports,
    objectCounts,
    inputObjects: objects.length,
    generatedObjects,
    skipped,
    warnings,
    declination: anglePair.declination,
    grivation: anglePair.grivation,
  };
  return { xml, report };
}

module.exports = { STAGES, generateFromRect, gridContoursToObjects, contourLevelSpecs };
