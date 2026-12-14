'use strict';
// パイプライン統合テスト: 矩形 → メッシュ → 標高グリッド合成 → 等高線 →
// 基盤地図情報の変換 → .omap を通しで検証する。
// 標高タイルの取得はスタブに差し替える（ネットワーク非依存）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { generateFromRect, contourLevelSpecs } = require('../src/pipeline');
const { pixelToLatLon, encodeElevation, tileUrl, tileRangeForRect } = require('../src/elevation-tile');
const { encodePngRgb } = require('./png-test-helper');

const FIXTURES = path.join(__dirname, 'fixtures');
const RECT = { south: 36.1128, west: 140.06, north: 36.1172, east: 140.09 };

// なだらかな丘陵状の標高関数（約31〜49m、等高線が複数本出る）
const elevFn = (lat, lon) =>
  40 + 12 * Math.sin((lon - 140.075) * 60) * Math.cos((lat - 36.115) * 90);

function makeStubFetcher(failUrls = new Set()) {
  return async (url) => {
    if (failUrls.has(url)) throw new Error('HTTP 404');
    const m = url.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
    const [, z, x, y] = m.map(Number);
    const rgb = Buffer.alloc(256 * 256 * 3);
    for (let py = 0; py < 256; py++) {
      for (let px = 0; px < 256; px++) {
        const ll = pixelToLatLon(x * 256 + px + 0.5, y * 256 + py + 0.5, z);
        const [r, g, b] = encodeElevation(elevFn(ll.lat, ll.lon));
        const o = (py * 256 + px) * 3;
        rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b;
      }
    }
    return encodePngRgb(256, 256, rgb);
  };
}

const inputFiles = () =>
  ['fgd-bldl.xml', 'fgd-blda.xml', 'fgd-road-water.xml', 'dem-basic.xml'].map((name) => ({
    name,
    data: fs.readFileSync(path.join(FIXTURES, name)),
  }));

test('contourLevelSpecs: 間隔×5 の倍数のレベルが計曲線になる', () => {
  // 間隔 5m なら計曲線は 25m ごと（…,-25, 0, 25, 50,…）
  const specs = contourLevelSpecs(31.2, 49.8, 5);
  assert.deepEqual(specs.map((s) => s.level), [35, 40, 45]);
  assert.deepEqual(specs.map((s) => s.index), [false, false, false]);
  const withIndex = contourLevelSpecs(20, 55, 5);
  assert.deepEqual(
    withIndex.filter((s) => s.index).map((s) => s.level),
    [25, 50],
  );
  const neg = contourLevelSpecs(-12, 3, 5);
  assert.deepEqual(neg.map((s) => s.level), [-10, -5, 0]);
  assert.deepEqual(neg.map((s) => s.index), [false, false, true]); // 0m のみ計曲線
});

test('統合: 矩形から .omap まで一貫して生成できる', async () => {
  const stages = [];
  const { xml, report } = await generateFromRect(
    {
      rect: RECT,
      scale: 10000,
      contourInterval: 5,
      inputFiles: inputFiles(),
      fetchTile: makeStubFetcher(),
    },
    (p) => stages.push(p.stage),
  );

  // 段階通知が順に来る
  assert.deepEqual(
    [...new Set(stages)],
    ['prepare', 'elevation', 'contour', 'vector', 'omap'],
  );

  // 座標系とメッシュ
  assert.equal(report.zone, 9);
  assert.equal(report.epsg, 6677);
  assert.ok(report.meshes.level2.includes('544010'));
  assert.ok(report.meshes.level3.length >= 1);

  // 標高タイル
  assert.equal(report.elevation.dataset, 'dem5a');
  assert.equal(report.elevation.failedTiles, 0);
  assert.ok(report.elevation.minZ < 40 && report.elevation.maxZ > 40);

  // 等高線（タイル由来＋DEMファイル由来）
  assert.ok(report.tileContourCount > 0, 'タイル由来の等高線がある');
  assert.ok(report.objectCounts['101'] > 0, '主曲線101がある');
  assert.ok(report.objectCounts['102'] > 0, '計曲線102がある');

  // 基盤地図情報の変換（フィクスチャ）
  assert.equal(report.objectCounts['521'], 3); // 建物 BldL 2 + BldA 1
  assert.equal(report.objectCounts['509'], 1); // 鉄道
  assert.equal(report.objectCounts['301'], 1); // 水域
  assert.equal(report.files.length, 4);
  assert.ok(report.files.some((f) => f.kind === 'DEM' && f.meshCode === '54401000'));

  // 偏角・真北方向角が設定されている
  assert.ok(report.declination < -6 && report.declination > -9, `declination=${report.declination}`);
  assert.ok(report.grivation < -6 && report.grivation > -9);

  // .omap の構造: EPSG プリセット形式（実 Mapper の保存形式に一致）
  assert.match(xml, /<projected_crs id="EPSG">/);
  assert.match(xml, /<spec language="PROJ\.4">\+init=epsg:6677<\/spec>/);
  assert.match(xml, /<parameter>6677<\/parameter>/);
  assert.match(xml, /scale="10000"/);
  assert.match(xml, /declination="-?\d/);
  // オブジェクト総数がレポートと一致する
  // （骨格ファイル側にも <object を含むため、parts の objects count 属性で照合する）
  const m = xml.match(/<objects count="(\d+)">/);
  assert.ok(m, 'objects count 属性がある');
  assert.equal(Number(m[1]), report.generatedObjects);
});

test('統合: 失敗タイルは警告に出て、生成は続く', async () => {
  const range = tileRangeForRect(RECT, 15);
  const failUrl = tileUrl('dem5a_png', 15, range.xMax, range.yMax);
  const { xml, report } = await generateFromRect({
    rect: RECT,
    inputFiles: [],
    fetchTile: makeStubFetcher(new Set([failUrl])),
  });
  assert.equal(report.elevation.failedTiles, 1);
  assert.ok(report.warnings.some((w) => w.includes('標高タイルを取得できませんでした')));
  assert.ok(report.tileContourCount > 0); // 残りのタイルで等高線は出る
  assert.match(xml, /<map[^>]*version="9"/);
});

test('統合: 標高が全滅でも .omap は作られ警告が出る', async () => {
  const { xml, report } = await generateFromRect({
    rect: RECT,
    inputFiles: inputFiles().filter((f) => f.name.startsWith('fgd')),
    fetchTile: async () => { throw new Error('network down'); },
  });
  assert.equal(report.elevation, null);
  assert.equal(report.tileContourCount, 0);
  assert.ok(report.warnings.some((w) => w.includes('等高線は生成しませんでした')));
  assert.equal(report.objectCounts['521'], 3); // ベクトル側は生きている
  assert.doesNotMatch(xml, /symbol="0"/); // 等高線101のオブジェクトはない
});

test('統合: 入力が無くても矩形だけで等高線入りの .omap ができる', async () => {
  const { report } = await generateFromRect({ rect: RECT, fetchTile: makeStubFetcher() });
  assert.equal(report.files.length, 0);
  assert.ok(report.inputObjects > 0);
  assert.ok(report.warnings.every((w) => !w.includes('0件')));
});

test('統合: 内訳に標高テキスト 603.1 も入り、合計が総オブジェクト数と一致する', async () => {
  const files = [
    ...inputFiles(),
    { name: 'fgd-points.xml', data: fs.readFileSync(path.join(FIXTURES, 'fgd-points.xml')) },
  ];
  const { report } = await generateFromRect({
    rect: RECT,
    inputFiles: files,
    fetchTile: makeStubFetcher(),
  });
  // 標高点ペア: ElevPt×2 + GCP（標高つき）×1 = 3組 → 603.0/603.1 が3件ずつ、
  // 標高なし GCP×1 はドットのみで 603.0 がもう1件
  assert.equal(report.objectCounts['603.1'], 3);
  assert.equal(report.objectCounts['603.0'], 4);
  const sum = Object.values(report.objectCounts).reduce((a, b) => a + b, 0);
  assert.equal(sum, report.generatedObjects, '内訳の合計 = 総オブジェクト数');
});
