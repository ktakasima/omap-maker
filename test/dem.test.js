'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseDemXml } = require('../src/dem');
const { generateContours } = require('../src/contour');

const FIX = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');

test('DEM基本: メッシュ・範囲・寸法・グリッド復元（欠測は null）', () => {
  const dem = parseDemXml(FIX('dem-basic.xml'), 'FG-GML-5440-1000-DEM5A-20240101.xml');
  assert.equal(dem.meshCode, '54401000');
  assert.deepEqual(dem.bounds, { south: 36.1, west: 140.06, north: 36.13, east: 140.09 });
  assert.equal(dem.nx, 5);
  assert.equal(dem.ny, 4);
  assert.equal(dem.tupleCount, 20);
  assert.deepEqual(dem.values[0], [10, 12, 14, 12, 10]); // 北端行
  assert.deepEqual(dem.values[1], [12, 20, 28, 20, 12]);
  assert.equal(dem.values[2][4], null); // -9999 は欠測
  assert.equal(dem.placedCount, 19);
  assert.deepEqual(dem.startPoint, [0, 0]);
});

test('DEM基本: 節点の緯度経度（北西角・南東角）', () => {
  const dem = parseDemXml(FIX('dem-basic.xml'));
  const nw = dem.latLonOfNode(0, 0);
  assert.ok(Math.abs(nw.lat - 36.13) < 1e-9 && Math.abs(nw.lon - 140.06) < 1e-9);
  const se = dem.latLonOfNode(3, 4);
  assert.ok(Math.abs(se.lat - 36.1) < 1e-9 && Math.abs(se.lon - 140.09) < 1e-9);
});

test('DEM部分データ: startPoint (1,1) から配置される', () => {
  const dem = parseDemXml(FIX('dem-offset.xml'));
  assert.equal(dem.nx, 4);
  assert.equal(dem.ny, 3);
  assert.deepEqual(dem.startPoint, [1, 1]);
  assert.equal(dem.values[0].every((v) => v === null), true);
  assert.deepEqual(dem.values[1], [null, 50, 51, 52]);
  assert.deepEqual(dem.values[2], [53, null, null, null]);
  assert.equal(dem.placedCount, 4);
});

test('DEM→等高線: 復元グリッドを contour.js にそのまま渡せる', () => {
  const dem = parseDemXml(FIX('dem-basic.xml'));
  const contours = generateContours(dem.values, [15, 25]);
  // 標高28のピークを囲む等高線ができる。25m は閉リングになる。
  // 15m は欠測セル（row2,col4）に接するためリングが開く（欠測の正しい振る舞い）。
  for (const level of [15, 25]) {
    const lines = contours.get(level);
    assert.ok(lines.length >= 1, `level=${level} で等高線があること`);
  }
  assert.ok(contours.get(25).some((l) => l.closed), 'level=25 で閉リングがあること');
  assert.ok(contours.get(15).every((l) => !l.closed), 'level=15 は欠測に接して開くこと');
});
