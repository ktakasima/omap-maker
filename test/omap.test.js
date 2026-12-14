'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildOmap, makePaperTransform, symbolIdByCode, DEFAULT_SKELETON, SPOT_HEIGHT_TEXT_OFFSET } = require('../src/omap');
const { latLonToXY } = require('../src/plane-rect');
const { convergenceAt, roundDeclination2 } = require('../src/declination');
const fs = require('fs');

const REF = { lat: 36.114323, lon: 140.077064, zone: 9, scale: 10000 };
const refXY = latLonToXY(REF.lat, REF.lon, REF.zone);

function sampleObjects() {
  // 基準点から北へ100m・東へ100mの正方形（道路=面の代用として閉合線）と、
  // 東へ200mの等高線（開いた線）、基準点そのもの（点）
  const { X, Y } = refXY;
  return [
    {
      kind: 'line', symbolCode: '101',
      coordsXY: [[X, Y], [X + 50, Y + 200], [X + 120, Y + 400]],
    },
    {
      kind: 'line', symbolCode: '102', closed: true,
      coordsXY: [[X, Y], [X + 100, Y], [X + 100, Y + 100], [X, Y + 100]],
    },
    {
      kind: 'line', symbolCode: '503',
      coordsXY: [[X - 100, Y - 100], [X + 100, Y - 100]],
    },
  ];
}

function build() {
  return buildOmap({
    scale: REF.scale, zone: REF.zone,
    refLat: REF.lat, refLon: REF.lon, refX: refXY.X, refY: refXY.Y,
    objects: sampleObjects(),
  });
}

test('公式スケルトンから記号IDを引ける: 101→0, 102→2, 503→117', () => {
  const skel = fs.readFileSync(DEFAULT_SKELETON, 'utf8');
  assert.equal(symbolIdByCode(skel, '101'), 0);
  assert.equal(symbolIdByCode(skel, '102'), 2);
  assert.equal(symbolIdByCode(skel, '503'), 117);
});

test('生成物は XML として妥当な骨格を持つ (version=9, symbols を含む)', () => {
  const xml = build();
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">'));
  assert.ok(xml.includes('<symbols count="191" id="ISOM 2017-2">'));
  assert.ok(xml.includes('<colors count="35">'));
  assert.ok(xml.trimEnd().endsWith('</map>'));
});

test('georeferencing: scale, EPSG, 基準点が仕様通り入る', () => {
  const xml = build();
  assert.ok(xml.includes('<georeferencing scale="10000" grid_scale_factor="'));
  assert.ok(xml.includes('<projected_crs id="EPSG">'));
  assert.ok(xml.includes('<spec language="PROJ.4">+init=epsg:6677</spec>'));
  assert.ok(xml.includes('<spec language="PROJ.4">+proj=latlong +datum=WGS84</spec>'));
  // ref_point_deg は実物どおり小数8桁固定（末尾ゼロを落とさない）
  assert.ok(xml.includes(`<ref_point_deg lat="${REF.lat.toFixed(8)}" lon="${REF.lon.toFixed(8)}"/>`));
  // projected ref_point は x=東方, y=北方
  const m = xml.match(/<projected_crs id="EPSG"><spec[^<]*<\/spec><parameter>6677<\/parameter><ref_point x="([\d.-]+)" y="([\d.-]+)"\/>/);
  assert.ok(m, 'projected ref_point が見つかること');
  assert.ok(Math.abs(Number(m[1]) - refXY.Y) < 1e-4);
  assert.ok(Math.abs(Number(m[2]) - refXY.X) < 1e-4);
});

test('georeferencing: EPSGプリセット形式 (id / spec / parameter の3点と要素順)', () => {
  const xml = build();
  // Mapper の CRS テンプレート照合に必要な3点
  assert.ok(xml.includes('<projected_crs id="EPSG">'), 'id は "EPSG"（コードを含めない）');
  assert.ok(!xml.includes('<projected_crs id="EPSG:'), '旧形式 id="EPSG:6677" を出さない');
  assert.ok(xml.includes('<spec language="PROJ.4">+init=epsg:6677</spec>'), 'spec はテンプレート通り（+no_defs なし）');
  assert.ok(!xml.includes('+init=epsg:6677 +no_defs'), '旧形式の spec を出さない');
  assert.ok(xml.includes('<parameter>6677</parameter>'), 'parameter に EPSG コードが入る');
  // 要素順は save() の実装どおり spec → parameter → ref_point
  const iSpec = xml.indexOf('<spec language="PROJ.4">+init=epsg:');
  const iParam = xml.indexOf('<parameter>');
  const iRef = xml.indexOf('<ref_point x=');
  assert.ok(iSpec >= 0 && iParam > iSpec && iRef > iParam, '要素順 spec→parameter→ref_point');
});

test('georeferencing: auxiliary_scale_factor と declination/grivation が実物書式で入る', () => {
  const xml = build();
  // grid_scale_factor を書くときは auxiliary_scale_factor="1" を常に併記（実物の save 形式）
  assert.ok(/<georeferencing scale="10000" grid_scale_factor="[\d.]+" auxiliary_scale_factor="1"/.test(xml));
  // つくば: 地理院データで 7°50′西偏 → declination -7.83。
  // grivation は「丸め済み declination − 丸め済み収差（+0.144→+0.14）」で -7.97。
  // 旧方式（未丸め同士の引き算 ≒-7.977 を最後に丸めて -7.98）では、ペアの含む
  // 収差が 0.15 となり、Mapper 0.9.5 が自身の収差計算（約0.144）で再計算した
  // declination が -7.84 にずれて、読み込み時に「Inconsistent declination/
  // grivation」の警告＋自動書き換えが起きた（2026-12-10 実機確認）。
  // ペアとして整合する丸めに変更したため -7.97 が正しい。
  assert.ok(xml.includes('declination="-7.83"'), 'declination が小数2桁で入る');
  assert.ok(xml.includes('grivation="-7.97"'), 'grivation = 丸め済み declination − 丸め済み収差');
  // 属性順は実物どおり grid_scale_factor → auxiliary → declination → grivation
  const iG = xml.indexOf('grid_scale_factor');
  const iA = xml.indexOf('auxiliary_scale_factor');
  const iD = xml.indexOf('declination=');
  const iGr = xml.indexOf('grivation=');
  assert.ok(iG >= 0 && iA > iG && iD > iA && iGr > iD, '属性順');
});

test('georeferencing: 奥日光の基準点では declination=-8 / grivation=-7.77（地理院一覧ベース）', () => {
  const lat = 36.79250222, lon = 139.45235629;
  const xy = latLonToXY(lat, lon, 9);
  const xml = buildOmap({
    scale: 10000, zone: 9, refLat: lat, refLon: lon, refX: xy.X, refY: xy.Y,
    objects: sampleObjects(),
  });
  // 一覧の該当メッシュ値は 8°0′。本人の実物ファイルの -7.83/-7.6 とは出所が
  // 異なる（実物は一覧以外の方法で得た値とみられる）ため、ここでは一覧ベースの
  // 正しい値を固定する。grivation との差 0.23 は実物と一致する（収差分）。
  // ペア丸めでも同値: 収差 約-0.228 → 丸めて -0.23、-8 − (-0.23) = -7.77。
  assert.ok(xml.includes('declination="-8"'));
  assert.ok(xml.includes('grivation="-7.77"'));
  assert.ok(xml.includes('<ref_point_deg lat="36.79250222" lon="139.45235629"/>'));
});

test('georeferencing: 生成ペアが Mapper 0.9.5 の整合チェック（模擬）を通過する', () => {
  // Mapper 0.9.5 の XMLFileImporter::validateGeoreferencing は、grivation を
  // 正として declination' = roundDeclination(grivation + Mapper計算の収差) を
  // 求め、ファイルの declination と一致しなければ警告＋置き換えを行う。
  // ここでは収差に当アプリの解析値を用いて同じ計算を模擬し、つくば・
  // 奥日光・実データサンプルの矩形中心の3地点で一致することを確認する。
  const points = [
    { lat: 36.114323, lon: 140.077064 }, // つくば
    { lat: 36.79250222, lon: 139.45235629 }, // 奥日光
    { lat: 36.04, lon: 140.06 }, // 実データサンプル（544000）の矩形中心
  ];
  for (const p of points) {
    const xy = latLonToXY(p.lat, p.lon, 9);
    const xml = buildOmap({
      scale: 10000, zone: 9, refLat: p.lat, refLon: p.lon, refX: xy.X, refY: xy.Y,
      objects: sampleObjects(),
    });
    const dec = Number(xml.match(/declination="(-?[\d.]+)"/)[1]);
    const griv = Number(xml.match(/grivation="(-?[\d.]+)"/)[1]);
    const reDec = roundDeclination2(griv + convergenceAt(p.lat, p.lon, 9));
    assert.equal(reDec, dec, `lat=${p.lat}: grivation ${griv} から再計算した declination が一致する`);
  }
});

test('オブジェクト: 件数・記号・閉合フラグ 18 が入る', () => {
  const xml = build();
  assert.ok(xml.includes('<objects count="3">'));
  assert.ok(xml.includes('<object type="1" symbol="0">')); // 101 主曲線
  assert.ok(xml.includes('<object type="1" symbol="2">')); // 102 計曲線
  assert.ok(xml.includes('<object type="1" symbol="117">')); // 503 道路
  // 閉合オブジェクトの最終点にフラグ 18
  assert.ok(/<object type="1" symbol="2"><coords count="5">[^<]* 18;<\/coords><\/object>/.test(xml));
});

test('スケルトンの記号ID: 603.0→171, 603.1→172, 707→179, 504→118, 505→119', () => {
  const skel = fs.readFileSync(DEFAULT_SKELETON, 'utf8');
  assert.equal(symbolIdByCode(skel, '603.0'), 171); // Spot height, dot
  assert.equal(symbolIdByCode(skel, '603.1'), 172); // Spot height, text
  assert.equal(symbolIdByCode(skel, '707'), 179); // Marked route
  assert.equal(symbolIdByCode(skel, '504'), 118); // Vehicle track
  assert.equal(symbolIdByCode(skel, '505'), 119); // Footpath
});

test('テキストオブジェクトと標高点ペア: type=4 の形式・オフセット・展開後の件数', () => {
  const { X, Y } = refXY;
  const xml = buildOmap({
    scale: REF.scale, zone: REF.zone,
    refLat: REF.lat, refLon: REF.lon, refX: X, refY: Y,
    objects: [
      { kind: 'spotheight', symbolCode: '603.0', textSymbolCode: '603.1', coordsXY: [[X, Y]], text: '25.6' },
      { kind: 'text', symbolCode: '603.1', coordsXY: [[X + 100, Y + 100]], text: 'a<b' },
    ],
  });
  // 入力2件 → 標高点ペアが2オブジェクトに展開されるため生成は3件
  assert.ok(xml.includes('<objects count="3">'));
  // ドットは基準点なので紙面 (0,0)
  assert.ok(xml.includes('<object type="0" symbol="171"><coords count="1">0 0;</coords></object>'));
  // テキストはドットの右横（オフセット位置）に、実物と同じ h_align/v_align=0 で入る
  const { dx, dy } = SPOT_HEIGHT_TEXT_OFFSET;
  assert.ok(xml.includes(
    `<object type="4" symbol="172" h_align="0" v_align="0"><coords count="1">${dx} ${dy};</coords><text>25.6</text></object>`,
  ));
  // テキスト本文は XML エスケープされる
  assert.ok(xml.includes('<text>a&lt;b</text>'));
});

test('最終防御: NaN 座標・1点だけ・全点同一の線オブジェクトは書き出されない', () => {
  // 2026-12-09: 等高線に NaN 座標が混入し、Mapper がファイル全体を
  // 開けなくなった。再発防止として、omap 層でも不正な線を落とす。
  const { X, Y } = refXY;
  const xml = buildOmap({
    scale: REF.scale, zone: REF.zone,
    refLat: REF.lat, refLon: REF.lon, refX: X, refY: Y,
    objects: [
      { kind: 'line', symbolCode: '101', coordsXY: [[X, Y], [X + 50, Y + 200]] },
      { kind: 'line', symbolCode: '101', coordsXY: [[NaN, NaN], [NaN, NaN]] },
      { kind: 'line', symbolCode: '101', coordsXY: [[X, Y]] },
      { kind: 'line', symbolCode: '101', coordsXY: [[X, Y], [X, Y]] },
    ],
  });
  assert.ok(!xml.includes('NaN'), 'NaN が出力に含まれないこと');
  assert.ok(xml.includes('<objects count="1">'), '正常な1件だけが数えられること');
});

test('紙面座標変換: 基準点は (0,0)、東100mは x≈+100mm相当 (0.001mm単位)', () => {
  const t = makePaperTransform({
    scale: REF.scale, zone: REF.zone,
    refLat: REF.lat, refLon: REF.lon, refX: refXY.X, refY: refXY.Y,
  });
  assert.deepEqual(t.toPaper(refXY.X, refXY.Y), [0, 0]);
  const [px, py] = t.toPaper(refXY.X, refXY.Y + 100);
  // 100m / (10000 * k) * 1e6 = 10000/k (0.001mm)。k≈0.9999 なので約 10001
  assert.ok(Math.abs(px - 10000 / t.k) < 1.5, `px=${px}, k=${t.k}`);
  assert.equal(py, 0);
  // 北100mは紙面では y が負（南向き正）
  const [, py2] = t.toPaper(refXY.X + 100, refXY.Y);
  assert.ok(py2 < 0 && Math.abs(py2 + 10000 / t.k) < 1.5, `py2=${py2}`);
  // 逆変換の往復
  const back = t.toProjected(px, py);
  assert.ok(Math.abs(back.Y - (refXY.Y + 100)) < 0.001);
  assert.ok(Math.abs(back.X - refXY.X) < 0.001);
});
