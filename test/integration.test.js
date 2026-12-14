'use strict';
/**
 * 統合テスト: フィクスチャの基盤地図情報＋DEM → 矩形クリップ → 等高線 →
 * 記号割当て（confirmed のみ）→ .omap 生成までの一貫処理。
 * すべてフィクスチャ（合成データ）での検証であり、実データ未検証。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseFgdFiles } = require('../src/fgd');
const { parseDemXml } = require('../src/dem');
const { clipFeatures, clipLine } = require('../src/clip');
const { generateContours } = require('../src/contour');
const { featuresToObjects } = require('../src/convert');
const { latLonToXY, recommendZone } = require('../src/plane-rect');
const { buildOmap, makePaperTransform, symbolIdByCode, DEFAULT_SKELETON, SPOT_HEIGHT_TEXT_OFFSET } = require('../src/omap');

const FIX = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
// 矩形は緯度方向の帯で等高線リングを切り、経度方向は DEM 全幅を含める
// （狭い矩形だとリングが矩形をすっぽり囲んで線が1本も入らないため）
const RECT = { south: 36.1128, west: 140.06, north: 36.1172, east: 140.09 };

function toXY([lat, lon], zone) {
  const { X, Y } = latLonToXY(lat, lon, zone);
  return [X, Y];
}

test('一貫処理: クリップ→等高線→.omap で記号割当てと件数が期待通り', () => {
  const zone = recommendZone(36.115, 140.077);
  assert.equal(zone, 9);

  // 1) 基盤地図情報を読んで矩形クリップ
  const { features } = parseFgdFiles([
    { name: 'FG-GML-5440-10-BldL-20240101.xml', xml: FIX('fgd-bldl.xml') },
    { name: 'FG-GML-5440-10-BldA-20240101.xml', xml: FIX('fgd-blda.xml') },
    { name: 'FG-GML-5440-10-mixed-20240101.xml', xml: FIX('fgd-road-water.xml') },
  ]);
  assert.equal(features.length, 7); // BldL2 + BldA1 + RdEdg/RailCL/WA/WL 各1
  const clipped = clipFeatures(features, RECT);

  // 2) confirmed の対応だけを .omap オブジェクト化する（convert.js）
  const { objects, skipped } = featuresToObjects(clipped, (p) => toXY(p, zone));
  // 建物: BldL 2件（面化）＋ BldA 1件 = 521 が3件
  assert.equal(objects.filter((o) => o.symbolCode === '521').length, 3);
  // 鉄道: RailCL が矩形を横切り 509 が1件
  assert.equal(objects.filter((o) => o.symbolCode === '509').length, 1);
  // 水域: WA が 301 で1件
  assert.equal(objects.filter((o) => o.symbolCode === '301').length, 1);
  // 候補止まりの RdEdg（種別=国道は規則なし）/ WL は自動割当てされず skipped に残る
  assert.deepEqual(new Set(skipped.map((s) => s.type)), new Set(['RdEdg', 'WL']));

  // 3) DEM から等高線を作り、矩形でクリップして追加
  const dem = parseDemXml(FIX('dem-basic.xml'));
  const contours = generateContours(dem.values, [15, 25]);
  let contourCount = 0;
  for (const [level, lines] of contours) {
    for (const line of lines) {
      const latLon = line.points.map(([gx, gy]) => [
        dem.bounds.north - (gy / (dem.ny - 1)) * (dem.bounds.north - dem.bounds.south),
        dem.bounds.west + (gx / (dem.nx - 1)) * (dem.bounds.east - dem.bounds.west),
      ]);
      // 閉リングはクリップ前に先頭点を末尾へ足して、終端セグメントも対象にする
      if (line.closed && latLon.length) latLon.push(latLon[0]);
      for (const seg of clipLine(latLon, RECT)) {
        objects.push({
          kind: 'line',
          symbolCode: level % 25 === 0 ? '102' : '101',
          coordsXY: seg.map((p) => toXY(p, zone)),
        });
        contourCount++;
      }
    }
  }
  assert.ok(contourCount >= 2, `等高線オブジェクトが2件以上あること (実際 ${contourCount})`);
  assert.ok(objects.some((o) => o.symbolCode === '101'), '主曲線 101 があること');
  assert.ok(objects.some((o) => o.symbolCode === '102'), '計曲線 102 があること');

  // 4) .omap 生成と検証
  const refLat = (RECT.south + RECT.north) / 2;
  const refLon = (RECT.west + RECT.east) / 2;
  const refXY = latLonToXY(refLat, refLon, zone);
  const xml = buildOmap({
    scale: 10000, zone, refLat, refLon, refX: refXY.X, refY: refXY.Y, objects,
  });
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">'));
  assert.ok(xml.trimEnd().endsWith('</map>'));
  assert.ok(xml.includes(`<objects count="${objects.length}">`), 'オブジェクト件数がヘッダと一致');
  // 記号セット定義側にも <object> が現れるため、parts 節の中だけで数える
  const partsSection = xml.slice(xml.indexOf('<parts count='));
  const objectTags = partsSection.match(/<object type=/g) || [];
  assert.equal(objectTags.length, objects.length);
  // 記号ID（スケルトン実測）で割当てを確認: 101→0, 102→2, 301→54, 509→127, 521→146
  const skel = fs.readFileSync(DEFAULT_SKELETON, 'utf8');
  for (const code of ['101', '102', '301', '509', '521']) {
    const id = symbolIdByCode(skel, code);
    assert.ok(xml.includes(`symbol="${id}"`), `記号 ${code} (id=${id}) のオブジェクトが含まれること`);
  }
  // 地理参照は EPSG プリセット形式
  assert.ok(xml.includes('<projected_crs id="EPSG">'));
  assert.ok(xml.includes('<parameter>6677</parameter>'));
});

test('一貫処理（第四・第五段階）: 行政界707・道路504/505/真幅501.2・標高点ペアと警告が期待通り', () => {
  const zone = 9;
  const { features } = parseFgdFiles([
    { name: 'FG-GML-5440-10-AdmBdry-20240101.xml', xml: FIX('fgd-admin.xml') },
    { name: 'FG-GML-5440-10-RdEdg-20240101.xml', xml: FIX('fgd-roads.xml') },
    { name: 'FG-GML-5440-10-ElevPt-20240101.xml', xml: FIX('fgd-points.xml') },
  ]);
  assert.equal(features.length, 10); // 行政3 + 道路3 + 点4
  const clipped = clipFeatures(features, RECT);
  const { objects, warnings, skipped } = featuresToObjects(clipped, (p) => toXY(p, zone));

  // 行政界: AdmBdry（線）・AdmArea（外周を線化）・CommBdry（線）= 707 が3件
  const admin = objects.filter((o) => o.symbolCode === '707');
  assert.equal(admin.length, 3);
  // AdmArea 由来は面ではなく閉合線になっている
  const admAreaObj = admin.find((o) => o.coordsXY.length === 4);
  assert.ok(admAreaObj && admAreaObj.kind === 'line' && admAreaObj.closed === true, 'AdmArea は外周の閉合線');

  // 道路: 軽車道→504、徒歩道→505、真幅道路→501.2（道路縁そのまま）が各1件。
  // 自動割当てできない地物はこのテストでは無く、skipped は空
  assert.equal(objects.filter((o) => o.symbolCode === '504').length, 1);
  assert.equal(objects.filter((o) => o.symbolCode === '505').length, 1);
  const shinpuku = objects.filter((o) => o.symbolCode === '501.2');
  assert.equal(shinpuku.length, 1);
  assert.equal(shinpuku[0].kind, 'line', '真幅道路は道路縁の線オブジェクトとして生成される');
  assert.deepEqual(skipped, []);

  // 標高点ペア: ElevPt×2 + GCP-2（標高つき）= 3件、テキストは標高の数字のみ
  const spots = objects.filter((o) => o.kind === 'spotheight');
  assert.equal(spots.length, 3);
  assert.ok(spots.every((o) => o.symbolCode === '603.0' && o.textSymbolCode === '603.1'));
  assert.deepEqual(new Set(spots.map((o) => o.text)), new Set(['25.6', '312.4', '103.2']));

  // GCP-1（標高なし）はドットのみ＋警告1件
  assert.equal(objects.filter((o) => o.kind === 'point' && o.symbolCode === '603.0').length, 1);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes('GCP') && warnings[0].includes('ドットのみ'), `警告: ${warnings[0]}`);

  // .omap 生成: 記号ID・テキストオブジェクトの形式と内容・件数を検証
  const refLat = (RECT.south + RECT.north) / 2;
  const refLon = (RECT.west + RECT.east) / 2;
  const refXY = latLonToXY(refLat, refLon, zone);
  const xml = buildOmap({
    scale: 10000, zone, refLat, refLon, refX: refXY.X, refY: refXY.Y, objects,
  });
  const skel = fs.readFileSync(DEFAULT_SKELETON, 'utf8');
  const id707 = symbolIdByCode(skel, '707');
  const id5012 = symbolIdByCode(skel, '501.2');
  const idDot = symbolIdByCode(skel, '603.0');
  const idText = symbolIdByCode(skel, '603.1');
  const partsSection = xml.slice(xml.indexOf('<parts count='));
  // 標高点ペアは2オブジェクトに展開されるため、生成件数 = 入力 + ペア数
  const generated = objects.length + spots.length;
  assert.ok(xml.includes(`<objects count="${generated}">`), 'ヘッダ件数が展開後と一致');
  assert.equal((partsSection.match(/<object type=/g) || []).length, generated);
  assert.ok(partsSection.includes(`symbol="${id707}"`), '707 のオブジェクトが含まれる');
  assert.ok(partsSection.includes(`symbol="${id5012}"`), '真幅道路の 501.2 オブジェクトが含まれる');
  assert.equal((partsSection.match(new RegExp(`<object type="0" symbol="${idDot}">`, 'g')) || []).length, 4, 'ドットは標高点3＋基準点1');

  // テキストオブジェクト: 実物と同じ形式で、本文は標高の数字のみ
  const textObjs = [...partsSection.matchAll(
    new RegExp(`<object type="4" symbol="${idText}" h_align="0" v_align="0"><coords count="1">(-?\\d+) (-?\\d+);</coords><text>([^<]*)</text></object>`, 'g'),
  )];
  assert.equal(textObjs.length, 3);
  assert.deepEqual(new Set(textObjs.map((m) => m[3])), new Set(['25.6', '312.4', '103.2']));
  for (const m of textObjs) assert.ok(/^-?\d+\.\d$/.test(m[3]), `テキストは数字のみ（小数第1位まで）: ${m[3]}`);

  // ElevPt-1 のテキストは、ドットの紙面座標＋オフセットの位置にある
  const transform = makePaperTransform({ scale: 10000, zone, refLat, refLon, refX: refXY.X, refY: refXY.Y });
  const elevXY = latLonToXY(36.1143, 140.0771, zone);
  const [dotX, dotY] = transform.toPaper(elevXY.X, elevXY.Y);
  assert.ok(partsSection.includes(`<object type="0" symbol="${idDot}"><coords count="1">${dotX} ${dotY};</coords></object>`));
  const elevText = textObjs.find((m) => m[3] === '25.6');
  assert.equal(Number(elevText[1]), dotX + SPOT_HEIGHT_TEXT_OFFSET.dx);
  assert.equal(Number(elevText[2]), dotY + SPOT_HEIGHT_TEXT_OFFSET.dy);
});
