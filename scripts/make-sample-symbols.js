'use strict';
/**
 * サンプル生成（第四段階の記号確認用）: フィクスチャの基盤地図情報＋DEM →
 * 矩形クリップ → 等高線 → 記号割当て（confirmed のみ）→ .omap。
 * test/integration.test.js の一貫処理と同じ流れで、実機確認用の成果物を出す。
 * 実行: node scripts/make-sample-symbols.js [出力パス]
 * データはすべてフィクスチャ（合成データ）であり、実データではない。
 *
 * 含まれるもの:
 *  - 行政界 707（AdmBdry / AdmArea 外周 / CommBdry）
 *  - 標高点ペア 603.0 ドット＋603.1 テキスト（標高数字のみ）、標高なし基準点はドットのみ
 *  - 軽車道 504 / 徒歩道 505 / 真幅道路 501.2（道路縁の線そのまま・非表示前提の暫定割当て）
 *  - 等高線 101 / 102（DEMフィクスチャから）
 * 地理参照: つくば付近・平面直角9系（EPSG 6677）・1:10000・偏角は地理院データから自動設定。
 */
const fs = require('fs');
const path = require('path');
const { parseFgdFiles } = require('../src/fgd');
const { parseDemXml } = require('../src/dem');
const { clipFeatures, clipLine } = require('../src/clip');
const { generateContours } = require('../src/contour');
const { featuresToObjects } = require('../src/convert');
const { latLonToXY, recommendZone } = require('../src/plane-rect');
const { buildOmap, symbolIdByCode, DEFAULT_SKELETON } = require('../src/omap');

const FIX = (n) => fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', n), 'utf8');
// 統合テストと同じ矩形（緯度方向の帯で等高線リングを切り、経度方向は DEM 全幅）
const RECT = { south: 36.1128, west: 140.06, north: 36.1172, east: 140.09 };

function toXY([lat, lon], zone) {
  const { X, Y } = latLonToXY(lat, lon, zone);
  return [X, Y];
}

const zone = recommendZone(36.115, 140.077);

// 1) 基盤地図情報（行政・道路・点のフィクスチャ）を読んで矩形クリップ
const { features } = parseFgdFiles([
  { name: 'FG-GML-5440-10-AdmBdry-20240101.xml', xml: FIX('fgd-admin.xml') },
  { name: 'FG-GML-5440-10-RdEdg-20240101.xml', xml: FIX('fgd-roads.xml') },
  { name: 'FG-GML-5440-10-ElevPt-20240101.xml', xml: FIX('fgd-points.xml') },
]);
const clipped = clipFeatures(features, RECT);

// 2) confirmed の対応だけを .omap オブジェクト化する
const { objects, warnings, skipped } = featuresToObjects(clipped, (p) => toXY(p, zone));

// 3) DEMフィクスチャから等高線を作り、矩形でクリップして追加
const dem = parseDemXml(FIX('dem-basic.xml'));
const contours = generateContours(dem.values, [15, 25]);
for (const [level, lines] of contours) {
  for (const line of lines) {
    const latLon = line.points.map(([gx, gy]) => [
      dem.bounds.north - (gy / (dem.ny - 1)) * (dem.bounds.north - dem.bounds.south),
      dem.bounds.west + (gx / (dem.nx - 1)) * (dem.bounds.east - dem.bounds.west),
    ]);
    if (line.closed && latLon.length) latLon.push(latLon[0]);
    for (const seg of clipLine(latLon, RECT)) {
      objects.push({
        kind: 'line',
        symbolCode: level % 25 === 0 ? '102' : '101',
        coordsXY: seg.map((p) => toXY(p, zone)),
      });
    }
  }
}

// 4) .omap 生成（偏角・grivation は buildOmap が基準点位置から自動設定）
const refLat = (RECT.south + RECT.north) / 2;
const refLon = (RECT.west + RECT.east) / 2;
const refXY = latLonToXY(refLat, refLon, zone);
const xml = buildOmap({
  scale: 10000, zone, refLat, refLon, refX: refXY.X, refY: refXY.Y, objects,
});

const out = process.argv[2] || path.join(__dirname, '..', 'examples', 'sample-symbols.omap');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, xml);

// 5) 生成物のオブジェクト内訳を記号コード別に数える（parts 節の symbol id を数え、
//    スケルトンの対応でコードに戻す。標高点ペアはドット＋テキストの2件に展開済み）
const skel = fs.readFileSync(DEFAULT_SKELETON, 'utf8');
const codes = ['707', '603.0', '603.1', '504', '505', '501.2', '101', '102'];
const partsSection = xml.slice(xml.indexOf('<parts count='));
const totalTags = (partsSection.match(/<object type=/g) || []).length;
console.log(`wrote ${out} (${xml.length} bytes)`);
console.log(`地理参照: scale=10000, zone=${zone} (EPSG ${6668 + zone}), ref=(${refLat}, ${refLon})`);
const geo = xml.match(/<georeferencing[^>]*>/);
console.log(`  ${geo[0]}`);
console.log(`オブジェクト総数（生成後）: ${totalTags}`);
for (const code of codes) {
  const id = symbolIdByCode(skel, code);
  const n = (partsSection.match(new RegExp(`<object type="\\d+" symbol="${id}"`, 'g')) || []).length;
  console.log(`  記号 ${code} (id=${id}): ${n} 件`);
}
for (const w of warnings) console.log(`警告: ${w}`);
for (const s of skipped) console.log(`自動割当てせず: ${s.type} — ${s.reason}`);
