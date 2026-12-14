'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { latLonToMeshCode, meshCodeToBounds, meshCodesForRect } = require('../src/mesh');

test('既知地点の1次メッシュ: 東京駅は 5339、つくばは 5440', () => {
  assert.equal(latLonToMeshCode(35.681236, 139.767125, 1), '5339');
  assert.equal(latLonToMeshCode(36.114323, 140.077064, 1), '5440');
});

test('2次・3次メッシュは上位コードを接頭辞として含む', () => {
  const lat = 36.114323, lon = 140.077064;
  const m2 = latLonToMeshCode(lat, lon, 2);
  const m3 = latLonToMeshCode(lat, lon, 3);
  assert.equal(m2.length, 6);
  assert.equal(m3.length, 8);
  assert.ok(m2.startsWith('5440'));
  assert.ok(m3.startsWith(m2));
});

test('meshCodeToBounds はその地点を含む', () => {
  const lat = 35.681236, lon = 139.767125;
  for (const level of [1, 2, 3]) {
    const b = meshCodeToBounds(latLonToMeshCode(lat, lon, level));
    assert.ok(b.south <= lat && lat < b.north, `level ${level} lat`);
    assert.ok(b.west <= lon && lon < b.east, `level ${level} lon`);
  }
});

test('2次メッシュの大きさは緯度5分×経度7分30秒', () => {
  const b = meshCodeToBounds('533946'.slice(0, 6));
  assert.ok(Math.abs(b.latSpan - 5 / 60) < 1e-12);
  assert.ok(Math.abs(b.lonSpan - 7.5 / 60) < 1e-12);
});

test('矩形→メッシュ一覧: 1つの2次メッシュに収まる小矩形は1件', () => {
  const b = meshCodeToBounds('544010');
  const codes = meshCodesForRect(
    b.south + 0.001, b.west + 0.001, b.north - 0.001, b.east - 0.001, 2,
  );
  assert.deepEqual(codes, ['544010']);
});

test('矩形→メッシュ一覧: 2次メッシュ境界を跨ぐと複数件、重複なし', () => {
  const b = meshCodeToBounds('544010');
  // 北東へ少しはみ出す矩形（北と東の隣接メッシュに跨る）
  const codes = meshCodesForRect(
    b.south + 0.001, b.west + 0.001, b.north + 0.001, b.east + 0.001, 2,
  );
  assert.equal(codes.length, 4);
  assert.equal(new Set(codes).size, 4);
  assert.ok(codes.includes('544010'));
});

test('矩形→3次メッシュ一覧: 2次メッシュ全域は100件', () => {
  const b = meshCodeToBounds('544010');
  const codes = meshCodesForRect(b.south, b.west, b.north - 1e-9, b.east - 1e-9, 3);
  assert.equal(codes.length, 100);
});

test('不正な座標・矩形は例外', () => {
  assert.throws(() => latLonToMeshCode(10, 50, 1), RangeError);
  assert.throws(() => meshCodesForRect(36, 140, 35, 141, 2), RangeError);
});
