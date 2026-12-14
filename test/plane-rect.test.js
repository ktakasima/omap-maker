'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { latLonToXY, xyToLatLon, epsgOfZone, recommendZone, scaleFactorAt } = require('../src/plane-rect');

// 既知値: PROJ (pyproj 3.8) で EPSG:6669..6687 を変換した結果（X=北, Y=東, m、0.1mm桁まで）
const fixtures = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures-plane-rect.json'), 'utf8'),
);

test('原点は (0, 0) になる（全系）', () => {
  const { ORIGINS } = require('../src/plane-rect');
  for (const [zone, [lat, lon]] of Object.entries(ORIGINS)) {
    const p = latLonToXY(lat, lon, Number(zone));
    assert.ok(Math.abs(p.X) < 1e-6 && Math.abs(p.Y) < 1e-6, `zone ${zone}`);
  }
});

test('既知値 (PROJ) との一致: 許容誤差 1mm', () => {
  for (const f of fixtures) {
    const p = latLonToXY(f.lat, f.lon, f.zone);
    assert.ok(Math.abs(p.X - f.X) <= 0.001, `${f.name} X: got ${p.X}, want ${f.X}`);
    assert.ok(Math.abs(p.Y - f.Y) <= 0.001, `${f.name} Y: got ${p.Y}, want ${f.Y}`);
  }
});

test('往復変換誤差: 緯度経度で 1e-8 度（約1mm）以内', () => {
  for (const f of fixtures) {
    const p = latLonToXY(f.lat, f.lon, f.zone);
    const ll = xyToLatLon(p.X, p.Y, f.zone);
    assert.ok(Math.abs(ll.lat - f.lat) < 1e-8, `${f.name} lat`);
    assert.ok(Math.abs(ll.lon - f.lon) < 1e-8, `${f.name} lon`);
  }
});

test('EPSG コード: 系9 (東京・つくば) は 6677', () => {
  assert.equal(epsgOfZone(9), 6677);
  assert.equal(epsgOfZone(1), 6669);
  assert.equal(epsgOfZone(19), 6687);
  assert.throws(() => epsgOfZone(20), RangeError);
});

test('系番号の推奨: つくば→9、札幌→12、那覇→15', () => {
  assert.equal(recommendZone(36.114323, 140.077064), 9);
  assert.equal(recommendZone(43.0621, 141.3544), 12);
  assert.equal(recommendZone(26.2124, 127.6809), 15);
});

test('縮尺係数: 系原点付近では 0.9999 付近、周辺でも 0.9998..1.0002', () => {
  const k0 = scaleFactorAt(36.0, 139 + 50 / 60, 9);
  assert.ok(Math.abs(k0 - 0.9999) < 0.00005, `k0=${k0}`);
  const kT = scaleFactorAt(36.114323, 140.077064, 9);
  assert.ok(kT > 0.9998 && kT < 1.0002, `kT=${kT}`);
});
