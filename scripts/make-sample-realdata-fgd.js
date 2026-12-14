'use strict';
/**
 * サンプル生成（実データ検証・基本項目編）: 実物の基盤地図情報 ALL
 * （2次メッシュ 544000、2026-04-01 版）から、メッシュ内の一部矩形の地物を
 * クリップ→記号変換して .omap にする。パイプラインと同じ部品
 * （loadInputFile → clipFeatures → featuresToObjects → buildOmap）を使う。
 * 実行: node --max-old-space-size=6144 scripts/make-sample-realdata-fgd.js [出力パス]
 * 入力: realdata/FG-GML-544000-ALL-20260401.zip（実データ、約18MB）
 * 検証の記録: realdata/VERIFICATION.md（基本項目編）
 */
const fs = require('fs');
const path = require('path');
const { loadInputFile } = require('../src/input-files');
const { clipFeatures } = require('../src/clip');
const { featuresToObjects } = require('../src/convert');
const { countByType } = require('../src/fgd');
const { latLonToXY, recommendZone, epsgOfZone } = require('../src/plane-rect');
const { buildOmap } = require('../src/omap');

const ZIP = path.join(__dirname, '..', 'realdata', 'FG-GML-544000-ALL-20260401.zip');
const OUT = process.argv[2] || path.join(__dirname, '..', 'examples', 'sample-realdata-fgd.omap');
// DEM サンプルと同じ矩形（メッシュ 544000 内の一部、つくば南部）
const RECT = { south: 36.02, west: 140.03, north: 36.06, east: 140.09 };
const SCALE = 10000;

const loaded = loadInputFile({ name: path.basename(ZIP), data: fs.readFileSync(ZIP) });
if (loaded.parseErrors.length) {
  console.error('読み込みエラー:', loaded.parseErrors);
  process.exit(1);
}
console.log(`読み込み: 地物 ${loaded.features.length} 件`, JSON.stringify(countByType(loaded.features)));

const refLat = (RECT.south + RECT.north) / 2;
const refLon = (RECT.west + RECT.east) / 2;
const zone = recommendZone(refLat, refLon);

const clipped = clipFeatures(loaded.features, RECT);
console.log(`クリップ後: ${clipped.length} 件`, JSON.stringify(countByType(clipped)));

const conv = featuresToObjects(clipped, (p) => {
  const { X, Y } = latLonToXY(p[0], p[1], zone);
  return [X, Y];
});
const counts = {};
for (const o of conv.objects) counts[o.symbolCode] = (counts[o.symbolCode] || 0) + 1;
console.log('オブジェクト（記号別）:', JSON.stringify(counts));
console.log(`オブジェクト入力 ${conv.objects.length} 件 / 警告 ${conv.warnings.length} 件`);
for (const w of conv.warnings.slice(0, 5)) console.log('  警告例:', w);

const skippedBy = {};
for (const s of conv.skipped) {
  const key = `${s.type}｜${s.reason}`;
  skippedBy[key] = (skippedBy[key] || 0) + 1;
}
console.log(`スキップ: ${conv.skipped.length} 件`);
for (const [k, v] of Object.entries(skippedBy).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${v} 件: ${k}`);
}

const refXY = latLonToXY(refLat, refLon, zone);
const xml = buildOmap({
  scale: SCALE,
  zone,
  refLat,
  refLon,
  refX: refXY.X,
  refY: refXY.Y,
  objects: conv.objects,
});
if (/NaN|Infinity/.test(xml)) {
  console.error('異常値（NaN/Infinity）が含まれています');
  process.exit(1);
}
fs.writeFileSync(OUT, xml);
console.log(`出力: ${OUT} (${xml.length} bytes) zone=${zone} EPSG=${epsgOfZone(zone)} scale=1:${SCALE}`);
