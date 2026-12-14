'use strict';
/**
 * サンプル生成: 合成DEM（円錐）→ 等高線 → .omap の一貫処理デモ。
 * 実行: node scripts/make-sample.js [出力パス]
 * 実データではなく検証用の合成地形であることを、地図の notes にも明記する。
 */
const fs = require('fs');
const path = require('path');
const { generateContours, levelsForRange } = require('../src/contour');
const { latLonToXY } = require('../src/plane-rect');
const { buildOmap } = require('../src/omap');

const REF = { lat: 36.114323, lon: 140.077064, zone: 9, scale: 10000 };
const refXY = latLonToXY(REF.lat, REF.lon, REF.zone);

// 合成DEM: 41x41、セル50m、中心が標高180mの円錐
const N = 41, CELL = 50, C = (N - 1) / 2;
const grid = Array.from({ length: N }, (_, r) =>
  Array.from({ length: N }, (_, c) =>
    Math.max(0, 180 - Math.hypot(c - C, r - C) * CELL * 0.08),
  ),
);

const levels = levelsForRange(5, 175, 5);
const contours = generateContours(grid, levels);
const objects = [];
for (const [level, lines] of contours) {
  for (const line of lines) {
    objects.push({
      kind: 'line',
      symbolCode: level % 25 === 0 ? '102' : '101', // 25mごとに計曲線
      closed: line.closed,
      coordsXY: line.points.map(([gx, gy]) => [
        refXY.X + (C - gy) * CELL, // 行は北→南なので X は反転
        refXY.Y + (gx - C) * CELL,
      ]),
    });
  }
}
// 道路のダミー（東西の直線）
objects.push({
  kind: 'line', symbolCode: '503',
  coordsXY: [[refXY.X - 500, refXY.Y - 1000], [refXY.X - 480, refXY.Y + 1000]],
});

const xml = buildOmap({
  scale: REF.scale, zone: REF.zone,
  refLat: REF.lat, refLon: REF.lon, refX: refXY.X, refY: refXY.Y,
  objects,
});
const out = process.argv[2] || path.join(__dirname, '..', 'examples', 'sample-tsukuba.omap');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, xml);
console.log(`wrote ${out} (${xml.length} bytes, objects=${objects.length})`);
