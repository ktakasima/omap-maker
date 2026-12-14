'use strict';
/**
 * 地理院 標高タイル（基盤地図情報 数値標高モデルの PNG 形式）の取得と
 * 標高グリッドへの合成。ログイン不要の公開タイルを使う。
 *
 * タイルの所在（地理院タイル一覧、2026-12-09 確認）:
 *   DEM5A : https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/{z}/{x}/{y}.png（ズーム 1〜15）
 *   DEM10B: https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png  （ズーム 1〜14）
 *   ※ 旧来の xyz/dem/{z}/{x}/{y}.png（PNG）は現行では配布されておらず 404 になる
 *     （テキスト形式タイルは xyz/dem5a/*.txt 等で存続するが、令和6年10月で更新停止）。
 *
 * PNG の標高エンコーディング（標高タイルの詳細仕様）:
 *   x = R*2^16 + G*2^8 + B
 *   x < 2^23 のとき 標高 = x * 0.01 (m)
 *   x > 2^23 のとき 標高 = (x - 2^24) * 0.01 (m)
 *   x = 2^23 は無効値（データなし）→ null
 *
 * 取得方針: DEM5A（高解像度）を優先し、タイル枚数が上限を超える場合は
 * ズームを下げ、それでも有効な標高が得られなければ DEM10B に切り替える。
 * 取得できなかったタイルは失敗として記録し、該当画素は欠測（null）にする
 * （黙って落とさない。呼び出し側が警告として表示する）。
 *
 * 出力グリッドは dem.js と同じ約束: values[row][col]、row=0 が北端、
 * latLonOfNode(row, col) で節点（画素中心）の緯度経度が引ける。
 * contour.js へそのまま渡せる。
 */
const { decodePng } = require('./png');

const TILE_SIZE = 256;
const BASE_URL = 'https://cyberjapandata.gsi.go.jp/xyz';
const INVALID_CODE = 2 ** 23;
const DEFAULT_MAX_TILES = 120;
const CONCURRENCY = 6;

const DATASETS = [
  { id: 'dem5a', label: 'DEM5A', layer: 'dem5a_png', maxZoom: 15 },
  { id: 'dem', label: 'DEM10B', layer: 'dem_png', maxZoom: 14 },
];

function tileUrl(layer, z, x, y) {
  return `${BASE_URL}/${layer}/${z}/${x}/${y}.png`;
}

/** RGB → 標高 (m)。無効値は null。 */
function decodeElevation(r, g, b) {
  const x = r * 65536 + g * 256 + b;
  if (x === INVALID_CODE) return null;
  return (x < INVALID_CODE ? x : x - 2 ** 24) * 0.01;
}

/** 標高 (m) → [R, G, B]（テスト・検証用に decodeElevation の逆変換も用意）。 */
function encodeElevation(h) {
  let x = Math.round(h / 0.01);
  if (x < 0) x += 2 ** 24;
  return [(x >> 16) & 0xff, (x >> 8) & 0xff, x & 0xff];
}

function lonToTileX(lon, z) {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

function latToTileY(lat, z) {
  const r = (lat * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z,
  );
}

/** 矩形と交差するタイル範囲（XYZ方式）。 */
function tileRangeForRect(rect, z) {
  const EPS = 1e-12;
  const max = 2 ** z - 1;
  const clamp = (v) => Math.max(0, Math.min(max, v));
  return {
    xMin: clamp(lonToTileX(rect.west, z)),
    xMax: clamp(lonToTileX(rect.east - EPS, z)),
    yMin: clamp(latToTileY(rect.north - EPS, z)),
    yMax: clamp(latToTileY(rect.south, z)),
  };
}

function tileCount(range) {
  return (range.xMax - range.xMin + 1) * (range.yMax - range.yMin + 1);
}

/** グローバルピクセル座標（小数可）→ 緯度経度。 */
function pixelToLatLon(px, py, z) {
  const world = TILE_SIZE * 2 ** z;
  return {
    lon: (px / world) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / world))) * 180) / Math.PI,
  };
}

/**
 * データセット×ズームの試行候補を優先順に返す。
 * 各データセットについて「タイル枚数が上限以下になる最大ズーム」を選び、
 * ズームの大きい順（同点なら DEM5A 優先）に並べる。
 */
function chooseAttempts(rect, maxTiles = DEFAULT_MAX_TILES) {
  const attempts = [];
  for (const ds of DATASETS) {
    for (let z = ds.maxZoom; z >= 4; z--) {
      const range = tileRangeForRect(rect, z);
      const n = tileCount(range);
      if (n <= maxTiles) {
        attempts.push({ dataset: ds, zoom: z, range, tileCount: n });
        break;
      }
    }
  }
  attempts.sort((a, b) => b.zoom - a.zoom || (a.dataset.id === 'dem5a' ? -1 : 1));
  return attempts;
}

/** 既定のタイル取得（Node/Electron の fetch）。失敗時は例外を投げる。 */
async function defaultFetchTile(url) {
  if (typeof fetch !== 'function') throw new Error('fetch が利用できません');
  const res = await fetch(url, {
    headers: { 'User-Agent': 'O-MAP-Maker/0.2 (local app; GSI tile client)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** 並列数を絞ってタスクを実行する。 */
async function runPool(items, worker, concurrency = CONCURRENCY) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 1回の試行（データセット×ズーム）でモザイクを取得し、矩形に切り出す。
 * 戻り値の grid は fetchElevationGrid の説明を参照。失敗タイルは
 * failedTiles に記録され、画素は null のままになる。
 */
async function fetchMosaic(rect, attempt, fetchTile, onTileProgress) {
  const { dataset, zoom, range } = attempt;
  const tilesX = range.xMax - range.xMin + 1;
  const tilesY = range.yMax - range.yMin + 1;
  const mosaicNx = tilesX * TILE_SIZE;
  const mosaicNy = tilesY * TILE_SIZE;
  const mosaic = Array.from({ length: mosaicNy }, () => new Array(mosaicNx).fill(null));
  const failedTiles = [];

  const jobs = [];
  for (let ty = range.yMin; ty <= range.yMax; ty++) {
    for (let tx = range.xMin; tx <= range.xMax; tx++) jobs.push({ tx, ty });
  }
  let done = 0;
  await runPool(jobs, async ({ tx, ty }) => {
    const url = tileUrl(dataset.layer, zoom, tx, ty);
    try {
      const buf = await fetchTile(url);
      const png = decodePng(buf);
      if (png.width !== TILE_SIZE || png.height !== TILE_SIZE) {
        throw new Error(`タイルサイズが想定外です (${png.width}x${png.height})`);
      }
      const baseCol = (tx - range.xMin) * TILE_SIZE;
      const baseRow = (ty - range.yMin) * TILE_SIZE;
      for (let py = 0; py < TILE_SIZE; py++) {
        const row = mosaic[baseRow + py];
        for (let px = 0; px < TILE_SIZE; px++) {
          const o = (py * TILE_SIZE + px) * 4;
          row[baseCol + px] = decodeElevation(png.data[o], png.data[o + 1], png.data[o + 2]);
        }
      }
    } catch (e) {
      failedTiles.push({ dataset: dataset.id, zoom, x: tx, y: ty, error: e.message });
    }
    done++;
    if (onTileProgress) onTileProgress({ dataset: dataset.id, zoom, done, total: jobs.length });
  });

  // 矩形への切り出し: 節点（画素中心）が矩形＋1画素マージンに入る範囲を残す。
  // マージンは、矩形の縁を横切る等高線が途切れないようにするため。
  const nodeLatLon = (row, col) =>
    pixelToLatLon(
      range.xMin * TILE_SIZE + col + 0.5,
      range.yMin * TILE_SIZE + row + 0.5,
      zoom,
    );
  // 経度は列に対して単調増加、緯度は行に対して単調減少なので端から範囲を決める
  const stepLon = Math.abs(
    pixelToLatLon(range.xMin * TILE_SIZE + 1.5, 0, zoom).lon -
      pixelToLatLon(range.xMin * TILE_SIZE + 0.5, 0, zoom).lon,
  );
  let colMin = 0;
  let colMax = mosaicNx - 1;
  while (colMin < mosaicNx && nodeLatLon(0, colMin).lon < rect.west - stepLon) colMin++;
  while (colMax >= 0 && nodeLatLon(0, colMax).lon > rect.east + stepLon) colMax--;
  let rowMin = 0;
  let rowMax = mosaicNy - 1;
  // 緯度のステップは行位置で変わるため、代表として先頭行で見積もる
  const stepLat = Math.abs(nodeLatLon(0, 0).lat - nodeLatLon(1, 0).lat);
  while (rowMin < mosaicNy && nodeLatLon(rowMin, 0).lat > rect.north + stepLat) rowMin++;
  while (rowMax >= 0 && nodeLatLon(rowMax, 0).lat < rect.south - stepLat) rowMax--;
  if (colMax - colMin < 1 || rowMax - rowMin < 1) {
    // 切り出しが小さすぎる場合はモザイク全体を使う（呼び出し側でクリップされる）
    colMin = 0; colMax = mosaicNx - 1; rowMin = 0; rowMax = mosaicNy - 1;
  }

  const nx = colMax - colMin + 1;
  const ny = rowMax - rowMin + 1;
  const values = mosaic.slice(rowMin, rowMax + 1).map((row) => row.slice(colMin, colMax + 1));

  let validCount = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const row of values) {
    for (const v of row) {
      if (v === null) continue;
      validCount++;
      if (v < minZ) minZ = v;
      if (v > maxZ) maxZ = v;
    }
  }

  const originCol = colMin;
  const originRow = rowMin;
  const originTx = range.xMin;
  const originTy = range.yMin;
  return {
    dataset: dataset.id,
    datasetLabel: dataset.label,
    zoom,
    values,
    nx,
    ny,
    failedTiles,
    tileCount: jobs.length,
    validCount,
    minZ: validCount ? minZ : null,
    maxZ: validCount ? maxZ : null,
    /** 節点（画素中心）の緯度経度。row/col は小数でもよい（等高線の補間点用）。 */
    latLonOfNode(row, col) {
      return pixelToLatLon(
        originTx * TILE_SIZE + originCol + col + 0.5,
        originTy * TILE_SIZE + originRow + row + 0.5,
        zoom,
      );
    },
    get bounds() {
      const nw = this.latLonOfNode(0, 0);
      const se = this.latLonOfNode(ny - 1, nx - 1);
      return { south: se.lat, west: nw.lon, north: nw.lat, east: se.lon };
    },
  };
}

/**
 * 矩形の標高グリッドを取得する。
 * @param {{south:number, west:number, north:number, east:number}} rect
 * @param {object} [opts]
 * @param {(url:string)=>Promise<Buffer>} [opts.fetchTile] タイル取得の差し替え（テスト用）
 * @param {number} [opts.maxTiles] 1データセットあたりの最大タイル枚数
 * @param {(p:{dataset:string, zoom:number, done:number, total:number})=>void} [opts.onTileProgress]
 * @returns {Promise<object>} 成功時は fetchMosaic のグリッド（dataset/zoom/failedTiles 等）。
 *   どのデータセットでも有効な標高が得られなかった場合は
 *   { values: null, failedTiles: [...], failures: [{dataset, zoom, reason}] } を返す。
 */
async function fetchElevationGrid(rect, opts = {}) {
  const fetchTile = opts.fetchTile || defaultFetchTile;
  const attempts = chooseAttempts(rect, opts.maxTiles || DEFAULT_MAX_TILES);
  const failedTiles = [];
  const failures = [];
  for (const attempt of attempts) {
    const grid = await fetchMosaic(rect, attempt, fetchTile, opts.onTileProgress);
    failedTiles.push(...grid.failedTiles);
    if (grid.validCount > 0) {
      grid.failedTiles = failedTiles;
      grid.failures = failures;
      return grid;
    }
    failures.push({
      dataset: attempt.dataset.id,
      zoom: attempt.zoom,
      reason: '有効な標高データが得られませんでした',
    });
  }
  return { values: null, failedTiles, failures };
}

module.exports = {
  TILE_SIZE,
  DATASETS,
  tileUrl,
  decodeElevation,
  encodeElevation,
  lonToTileX,
  latToTileY,
  tileRangeForRect,
  tileCount,
  pixelToLatLon,
  chooseAttempts,
  defaultFetchTile,
  fetchElevationGrid,
};
