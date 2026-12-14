'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clipLine, clipRing, clipFeature, clipFeatures, pointInRect } = require('../src/clip');

const RECT = { south: 36.0, west: 140.0, north: 36.01, east: 140.01 };
const approx = (a, b) => Math.abs(a - b) < 1e-9;

test('線: 矩形を横切る線は境界で切れる', () => {
  const lines = clipLine([[36.005, 139.99], [36.005, 140.02]], RECT);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, 2);
  assert.ok(approx(lines[0][0][1], 140.0));
  assert.ok(approx(lines[0][1][1], 140.01));
});

test('線: 矩形外→内→外→内 と通る線は2本に分割される', () => {
  const coords = [
    [36.005, 139.995], [36.005, 140.004], // 入って
    [36.02, 140.004],                      // 北へ出て
    [36.02, 140.008],                      // 矩形外を東へ移動
    [36.005, 140.008],                     // 別の場所から戻ってくる
  ];
  const lines = clipLine(coords, RECT);
  assert.equal(lines.length, 2);
  for (const l of lines) {
    for (const [lat, lon] of l) {
      assert.ok(lat >= RECT.south - 1e-9 && lat <= RECT.north + 1e-9);
      assert.ok(lon >= RECT.west - 1e-9 && lon <= RECT.east + 1e-9);
    }
  }
});

test('線: 完全に矩形外の線は消える／矩形内はそのまま', () => {
  assert.deepEqual(clipLine([[37, 141], [37.1, 141.1]], RECT), []);
  const inside = [[36.002, 140.002], [36.008, 140.008]];
  assert.deepEqual(clipLine(inside, RECT), [inside]);
});

test('面: 矩形と一部重なる四角形リングは矩形で切り取られる', () => {
  const ring = [
    [35.995, 139.995], [35.995, 140.005], [36.005, 140.005], [36.005, 139.995],
  ];
  const clipped = clipRing(ring, RECT);
  assert.ok(clipped.length >= 4);
  for (const [lat, lon] of clipped) {
    assert.ok(lat >= RECT.south - 1e-9 && lat <= RECT.north + 1e-9, `lat=${lat}`);
    assert.ok(lon >= RECT.west - 1e-9 && lon <= RECT.east + 1e-9, `lon=${lon}`);
  }
  // 切り取り後は矩形の南西角を含む形になる
  assert.ok(clipped.some(([lat, lon]) => approx(lat, 36.0) && approx(lon, 140.0)));
});

test('面: 矩形をすっぽり含むリングは矩形そのものになる', () => {
  const ring = [[35.9, 139.9], [35.9, 140.1], [36.1, 140.1], [36.1, 139.9]];
  const clipped = clipRing(ring, RECT);
  assert.equal(clipped.length, 4);
  const keys = new Set(clipped.map(([la, lo]) => `${la.toFixed(6)},${lo.toFixed(6)}`));
  assert.ok(keys.has('36.000000,140.000000'));
  assert.ok(keys.has('36.010000,140.010000'));
});

test('地物クリップ: 点の内外、線の分割への _split 付与、面の穴保持', () => {
  assert.equal(pointInRect([36.005, 140.005], RECT), true);
  assert.equal(pointInRect([36.02, 140.005], RECT), false);

  const pointOut = { type: 'ElevPt', id: 'p1', attributes: {}, geometry: { kind: 'point', coordinates: [37, 141] } };
  assert.deepEqual(clipFeature(pointOut, RECT), []);

  const area = {
    type: 'BldA', id: 'a1', attributes: {},
    geometry: {
      kind: 'area',
      exterior: [[35.995, 139.995], [35.995, 140.005], [36.005, 140.005], [36.005, 139.995]],
      interiors: [[[36.002, 140.002], [36.002, 140.004], [36.004, 140.004], [36.004, 140.002]]],
    },
  };
  const out = clipFeatures([area], RECT);
  assert.equal(out.length, 1);
  assert.equal(out[0].geometry.interiors.length, 1); // 穴は矩形内にあるので残る
});

const bldlFeature = (coordinates) => ({
  type: 'BldL', id: 'b1', attributes: { type: '普通建物' },
  geometry: { kind: 'line', coordinates },
});

test('BldL: 境界で切れる閉合リングは、境界線に沿って閉じた面として切り取られる', () => {
  // 西側（lon < 140.0）が矩形外にはみ出す建物リング
  const ring = [
    [36.002, 139.999], [36.002, 140.005], [36.008, 140.005], [36.008, 139.999], [36.002, 139.999],
  ];
  const out = clipFeature(bldlFeature(ring), RECT);
  assert.equal(out.length, 1);
  assert.equal(out[0].geometry.kind, 'area', '線ではなく面になる');
  const ext = out[0].geometry.exterior;
  assert.ok(ext.length >= 4);
  for (const [lat, lon] of ext) {
    assert.ok(lat >= RECT.south - 1e-9 && lat <= RECT.north + 1e-9, `lat=${lat}`);
    assert.ok(lon >= RECT.west - 1e-9 && lon <= RECT.east + 1e-9, `lon=${lon}`);
  }
  // 境界線（西辺 lon=140.0）に沿った点が含まれ、そこで閉じている
  assert.ok(
    ext.filter(([, lon]) => approx(lon, RECT.west)).length >= 2,
    '西の境界線に沿って閉じている',
  );
});

test('BldL: 矩形内の閉合リングはそのまま面になる／矩形外は消える', () => {
  const inside = [
    [36.002, 140.002], [36.002, 140.005], [36.005, 140.005], [36.005, 140.002], [36.002, 140.002],
  ];
  const outIn = clipFeature(bldlFeature(inside), RECT);
  assert.equal(outIn.length, 1);
  assert.equal(outIn[0].geometry.kind, 'area');
  assert.equal(outIn[0].geometry.exterior.length, 4);

  const outside = [
    [36.02, 140.02], [36.02, 140.03], [36.03, 140.03], [36.03, 140.02], [36.02, 140.02],
  ];
  assert.deepEqual(clipFeature(bldlFeature(outside), RECT), []);
});

test('BldL: 開いた線は従来どおり線として切り取られる', () => {
  const open = [[36.005, 139.99], [36.005, 140.005], [36.005, 140.02]];
  const out = clipFeature(bldlFeature(open), RECT);
  assert.ok(out.length >= 1);
  assert.ok(out.every((f) => f.geometry.kind === 'line'));
});

test('BldL以外: 閉合した線でも面にはせず、従来どおり線として切り取る', () => {
  const wl = {
    type: 'WL', id: 'w1', attributes: {},
    geometry: {
      kind: 'line',
      coordinates: [
        [36.002, 139.999], [36.002, 140.005], [36.008, 140.005], [36.008, 139.999], [36.002, 139.999],
      ],
    },
  };
  const out = clipFeature(wl, RECT);
  assert.ok(out.length >= 1);
  assert.ok(out.every((f) => f.geometry.kind === 'line'));
});
