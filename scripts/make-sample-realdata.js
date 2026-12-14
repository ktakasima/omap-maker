'use strict';
/**
 * サンプル生成（実データ検証用）: 実物の基盤地図情報 DEM10B（2次メッシュ
 * 544000）から、メッシュ内の一部矩形の等高線を生成して
 * .omap にする。パイプラインと同じ部品（loadInputFile → gridContoursToObjects
 * → buildOmap）を使う。
 * 実行: node scripts/make-sample-realdata.js [出力パス]
 * 入力: realdata/FG-GML-544000-DEM10B-20161001.zip（実データ、約0.54MB）
 * 検証の記録: realdata/VERIFICATION.md
 */
const fs = require('fs');
const path = require('path');
const { loadInputFile } = require('../src/input-files');
const { gridContoursToObjects } = require('../src/pipeline');
const { latLonToXY, recommendZone, epsgOfZone } = require('../src/plane-rect');
const { buildOmap } = require('../src/omap');

const ZIP = path.join(__dirname, '..', 'realdata', 'FG-GML-544000-DEM10B-20161001.zip');
const OUT = process.argv[2] || path.join(__dirname, '..', 'examples', 'sample-realdata-dem10b.omap');
// メッシュ 544000（北緯36.000–36.0833、東経140.000–140.125）内の一部
const RECT = { south: 36.02, west: 140.03, north: 36.06, east: 140.09 };
const INTERVAL = 5; // 等高線間隔 (m)。5本ごとに計曲線 102
const SCALE = 10000;

const loaded = loadInputFile({ name: path.basename(ZIP), data: fs.readFileSync(ZIP) });
if (loaded.parseErrors.length) {
  console.error('読み込みエラー:', loaded.parseErrors);
  process.exit(1);
}
const dem = loaded.dems[0].dem;
console.log(`DEM: mesh=${dem.meshCode} type=${dem.demType} grid=${dem.nx}x${dem.ny} tuples=${dem.tupleCount}`);

const refLat = (RECT.south + RECT.north) / 2;
const refLon = (RECT.west + RECT.east) / 2;
const zone = recommendZone(refLat, refLon);

const r = gridContoursToObjects(dem, INTERVAL, RECT, zone);
console.log(`矩形内標高: min=${r.minZ} max=${r.maxZ} 有効点=${r.validCount}`);
const counts = {};
for (const o of r.objects) counts[o.symbolCode] = (counts[o.symbolCode] || 0) + 1;
console.log('等高線オブジェクト:', JSON.stringify(counts));

const refXY = latLonToXY(refLat, refLon, zone);
const xml = buildOmap({
  scale: SCALE,
  zone,
  refLat,
  refLon,
  refX: refXY.X,
  refY: refXY.Y,
  objects: r.objects,
});
fs.writeFileSync(OUT, xml);
console.log(`出力: ${OUT} (${xml.length} bytes) zone=${zone} EPSG=${epsgOfZone(zone)} scale=1:${SCALE}`);
