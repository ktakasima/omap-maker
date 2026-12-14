'use strict';
// 標高タイル（src/elevation-tile.js）の検証。タイル取得はスタブに差し替え、
// ネットワークには依存しない（実タイルでの検証は開発時に別途実施済み）。
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  decodeElevation,
  encodeElevation,
  tileUrl,
  tileRangeForRect,
  pixelToLatLon,
  chooseAttempts,
  fetchElevationGrid,
} = require('../src/elevation-tile');
const { encodePngRgb } = require('./png-test-helper');

test('標高の RGB デコード（地理院の標高タイル仕様）', () => {
  assert.equal(decodeElevation(0, 0, 0), 0);
  assert.ok(Math.abs(decodeElevation(...encodeElevation(123.45)) - 123.45) < 1e-9);
  assert.ok(Math.abs(decodeElevation(...encodeElevation(-5.5)) + 5.5) < 1e-9);
  assert.equal(decodeElevation(0x80, 0x00, 0x00), null); // x = 2^23 は無効値
  // 100m: x = 10000 → R=0, G=39, B=16
  assert.equal(decodeElevation(0, 39, 16), 100);
});

test('タイル URL と範囲（つくば付近）', () => {
  assert.equal(
    tileUrl('dem5a_png', 15, 29134, 12854),
    'https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/15/29134/12854.png',
  );
  // 筑波大学付近 (36.114323, 140.077064): z14 では x=14567, y=6427
  const range = tileRangeForRect(
    { south: 36.11, west: 140.07, north: 36.12, east: 140.08 }, 14,
  );
  assert.ok(range.xMin <= 14567 && 14567 <= range.xMax);
  assert.ok(range.yMin <= 6427 && 6427 <= range.yMax);
});

test('pixelToLatLon はタイル中心で概ね緯度経度に戻る', () => {
  // z14 タイル (14567, 6427) の中心画素
  const p = pixelToLatLon(14567 * 256 + 128, 6427 * 256 + 128, 14);
  assert.ok(Math.abs(p.lat - 36.114) < 0.01, `lat=${p.lat}`);
  assert.ok(Math.abs(p.lon - 140.077) < 0.01, `lon=${p.lon}`);
});

test('chooseAttempts は DEM5A を優先し枚数上限を守る', () => {
  const rect = { south: 36.108, west: 140.070, north: 36.120, east: 140.085 };
  const attempts = chooseAttempts(rect, 120);
  assert.equal(attempts[0].dataset.id, 'dem5a');
  assert.equal(attempts[0].zoom, 15);
  assert.ok(attempts[0].tileCount <= 120);
  // 広い矩形ではズームが下がる
  const wide = chooseAttempts({ south: 35.0, west: 139.0, north: 36.5, east: 141.0 }, 120);
  assert.ok(wide.every((a) => a.tileCount <= 120));
});

// --- モザイク合成（スタブ取得） ---
const TSUKUBA_RECT = { south: 36.1128, west: 140.06, north: 36.1172, east: 140.09 };
const elevFn = (lat, lon) => 30 + 12 * Math.sin((lon - 140.06) * 40) + 6 * Math.cos((lat - 36.11) * 60);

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

test('モザイク合成: グリッドの範囲と標高が整合する', async () => {
  const grid = await fetchElevationGrid(TSUKUBA_RECT, { fetchTile: makeStubFetcher() });
  assert.equal(grid.dataset, 'dem5a');
  assert.equal(grid.zoom, 15);
  assert.equal(grid.failedTiles.length, 0);
  assert.equal(grid.validCount, grid.nx * grid.ny);
  const b = grid.bounds;
  assert.ok(b.south <= TSUKUBA_RECT.south && b.north >= TSUKUBA_RECT.north);
  assert.ok(b.west <= TSUKUBA_RECT.west && b.east >= TSUKUBA_RECT.east);
  const c = grid.latLonOfNode(Math.floor(grid.ny / 2), Math.floor(grid.nx / 2));
  assert.ok(Math.abs(grid.values[Math.floor(grid.ny / 2)][Math.floor(grid.nx / 2)] - elevFn(c.lat, c.lon)) < 0.011);
});

test('モザイク合成: 失敗タイルは記録され画素は欠測になる', async () => {
  const range = tileRangeForRect(TSUKUBA_RECT, 15);
  const failUrl = tileUrl('dem5a_png', 15, range.xMin, range.yMin);
  const grid = await fetchElevationGrid(TSUKUBA_RECT, {
    fetchTile: makeStubFetcher(new Set([failUrl])),
  });
  assert.equal(grid.dataset, 'dem5a');
  assert.equal(grid.failedTiles.length, 1);
  assert.equal(grid.failedTiles[0].x, range.xMin);
  assert.ok(grid.validCount < grid.nx * grid.ny);
  assert.equal(grid.values[0][0], null); // 左上タイルの画素は欠測
});

test('モザイク合成: DEM5A が全滅なら DEM10B に切り替える', async () => {
  const stub = makeStubFetcher();
  const fetchTile = async (url) => {
    if (url.includes('dem5a_png')) throw new Error('HTTP 503');
    return stub(url);
  };
  const grid = await fetchElevationGrid(TSUKUBA_RECT, { fetchTile });
  assert.equal(grid.dataset, 'dem');
  assert.ok(grid.validCount > 0);
  assert.ok(grid.failedTiles.length > 0); // dem5a の失敗は記録に残る
});

test('モザイク合成: 全部失敗なら values=null で失敗を返す', async () => {
  const grid = await fetchElevationGrid(TSUKUBA_RECT, {
    fetchTile: async () => { throw new Error('network down'); },
  });
  assert.equal(grid.values, null);
  assert.ok(grid.failedTiles.length > 0);
  assert.equal(grid.failures.length, 2); // dem5a と dem の両方
});
