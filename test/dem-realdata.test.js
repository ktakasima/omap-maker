'use strict';
/**
 * 実データ検証（DEM10B）: 利用者が用意した実物の基盤地図情報
 * realdata/FG-GML-544000-DEM10B-20161001.zip を既存パーサで読む。
 * 実データファイルが無い環境ではスキップする（検証の記録は
 * realdata/VERIFICATION.md）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadInputFile } = require('../src/input-files');
const { demTypeFromFileName } = require('../src/dem');

const ZIP = path.join(__dirname, '..', 'realdata', 'FG-GML-544000-DEM10B-20161001.zip');
const HAS_REAL = fs.existsSync(ZIP);

test('DEM種別判定: 実データの内部ファイル名（小文字 dem10b）も判定できる', () => {
  assert.equal(demTypeFromFileName('FG-GML-5440-00-dem10b-20161001.xml'), 'DEM10B');
  assert.equal(demTypeFromFileName('FG-GML-544010-DEM5A-20250620.zip'), 'DEM5A');
  assert.equal(demTypeFromFileName('FG-GML-5440-10-BldL-20240101.xml'), null);
  assert.equal(demTypeFromFileName(null), null);
});

test('実データ DEM10B: ZIP→DEMパーサで全点読み込める', { skip: !HAS_REAL }, () => {
  const loaded = loadInputFile({ name: path.basename(ZIP), data: fs.readFileSync(ZIP) });
  assert.deepEqual(loaded.parseErrors, []);
  assert.equal(loaded.dems.length, 1);
  const info = loaded.fileInfos[0];
  assert.equal(info.kind, 'DEM');
  assert.equal(info.meshCode, '544000');
  assert.equal(info.demType, 'DEM10B');

  const dem = loaded.dems[0].dem;
  assert.equal(dem.meshCode, '544000'); // 2次メッシュ（6桁）
  assert.deepEqual(dem.bounds, { south: 36, west: 140, north: 36.083333333, east: 140.125 });
  assert.equal(dem.nx, 1125); // 経度 7.5分 / 0.4秒
  assert.equal(dem.ny, 750); // 緯度 5分 / 0.4秒
  assert.deepEqual(dem.startPoint, [0, 0]);
  assert.equal(dem.tupleCount, 1125 * 750);
  assert.equal(dem.placedCount, 1125 * 750); // このファイルは欠測なし

  let min = Infinity, max = -Infinity, nulls = 0;
  for (const row of dem.values) {
    for (const v of row) {
      if (v === null) { nulls++; continue; }
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  assert.equal(nulls, 0); // -9999 を含まないファイル
  assert.equal(min, 5);
  assert.equal(max, 30.8);
  // 行方向: row=0 が北端（実地照合は realdata/VERIFICATION.md）
  assert.equal(dem.values[0][0], 14.9); // 北西角
  assert.equal(dem.values[dem.ny - 1][dem.nx - 1], 21); // 南東角
});
