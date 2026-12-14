'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseDeclinationText,
  loadData,
  declinationWestAt,
  mapperDeclinationAt,
  convergenceAt,
  grivationAt,
  roundDeclination2,
  pairedGrivation,
  declinationPairAt,
} = require('../src/declination');

// 奥日光の実物ファイル（本人の Mapper 保存例）の基準点
const OKUNIKKO = { lat: 36.79250222, lon: 139.45235629, zone: 9 };
// つくば（サンプルの基準点）
const TSUKUBA = { lat: 36.114323, lon: 140.077064, zone: 9 };

test('同梱データ（地理院 磁気図2020.0年値 偏角一覧）が全件パースできる', () => {
  const { rows, meta } = loadData();
  assert.equal(rows.length, 4909);
  assert.equal(meta.epoch, '2020.0');
  // 全行に 2次メッシュコードと妥当な偏角（日本域: 0〜12度・西偏正）が入っている
  for (const r of rows) {
    assert.match(r.code, /^\d{6}$/);
    assert.ok(r.westDeg > 0 && r.westDeg < 12, `westDeg=${r.westDeg}`);
  }
});

test('パース: 表記ゆれ（分の空白区切り・分の省略・負値）を吸収する', () => {
  const rows = parseDeclinationText(
    [
      '45.5417  148.9375   8°30′  684827',
      '45.2917  142.3125  11° 0′  674272',
      '35.0000  139.0000  10°  533900',
      '24.0000  124.0000  -0°30′  362200',
      'gsigeomag2020_dec_ver1.0_20220111', // ヘッダ行は読み飛ばす
      '# コメント行も読み飛ばす',
    ].join('\n'),
  );
  assert.equal(rows.length, 4);
  assert.equal(rows[0].westDeg, 8.5);
  assert.equal(rows[1].westDeg, 11);
  assert.equal(rows[2].westDeg, 10);
  assert.equal(rows[3].westDeg, -0.5);
});

test('奥日光: 該当メッシュ（553913）の値は 8°0′、Mapper形式では -8', () => {
  // 注意: 本人の実物ファイルの declination は -7.83 だが、これは地理院の
  // 偏角一覧（メッシュ代表値・10′単位）とは出所が異なる値とみられる
  // （地理院の近似式でも同地点は約7.99°）。一覧ベースでは -8.00 が正しい。
  assert.equal(declinationWestAt(OKUNIKKO.lat, OKUNIKKO.lon), 8);
  assert.equal(mapperDeclinationAt(OKUNIKKO.lat, OKUNIKKO.lon), -8);
});

test('奥日光: 子午線収差は約 -0.23度、grivation は declination と約0.23差', () => {
  const conv = convergenceAt(OKUNIKKO.lat, OKUNIKKO.lon, OKUNIKKO.zone);
  assert.ok(Math.abs(conv - -0.23) < 0.01, `convergence=${conv}`);
  const dec = mapperDeclinationAt(OKUNIKKO.lat, OKUNIKKO.lon);
  const griv = grivationAt(OKUNIKKO.lat, OKUNIKKO.lon, OKUNIKKO.zone);
  assert.ok(Math.abs(griv - (dec - conv)) < 1e-9);
  assert.ok(Math.abs(Math.abs(griv - dec) - 0.23) < 0.01, `grivation=${griv}, declination=${dec}`);
});

test('つくば: 西偏 約7°50′（Mapper形式 -7.83）、-7度台の妥当な値になる', () => {
  const dec = mapperDeclinationAt(TSUKUBA.lat, TSUKUBA.lon);
  assert.ok(Math.abs(dec - -7.83) < 0.01, `declination=${dec}`);
  assert.ok(dec < -7 && dec > -8);
  const griv = grivationAt(TSUKUBA.lat, TSUKUBA.lon, TSUKUBA.zone);
  // つくばは中央経度より東なので収差は正、grivation は declination より小さい
  assert.ok(griv < dec, `grivation=${griv}, declination=${dec}`);
});

test('データ範囲外（日本域外）では null を返す', () => {
  assert.equal(mapperDeclinationAt(0, 0), null);
  assert.equal(grivationAt(0, 0, 9), null);
  assert.deepEqual(declinationPairAt(0, 0, 9), { declination: null, grivation: null });
});

test('roundDeclination2: Mapper の roundDeclination（floor(v*100+0.5)/100）と同じ', () => {
  assert.equal(roundDeclination2(-7.8333333), -7.83);
  assert.equal(roundDeclination2(-7.8366), -7.84);
  assert.equal(roundDeclination2(0.13336), 0.13);
  assert.equal(roundDeclination2(0.143655), 0.14);
  assert.equal(roundDeclination2(-0.228176), -0.23);
  assert.equal(roundDeclination2(-8), -8);
  assert.equal(roundDeclination2(0), 0);
});

test('declinationPairAt: つくばは declination -7.83 / grivation -7.97', () => {
  // 旧方式（未丸め declination − 未丸め収差 ≒ -7.977 を最後に丸める）では
  // grivation が -7.98 になり、ペアの含む収差は 0.15。Mapper 自身の収差計算
  // （約0.144）で再計算すると declination が -7.84 になってしまい、
  // Mapper 0.9.5 の読み込み整合チェックで警告＋自動書き換えが起きた
  // （2026-12-10 実機確認）。新方式は収差も先に丸める（0.144→0.14）ため
  // grivation は -7.97 になり、再計算で必ず -7.83 に戻る。
  const pair = declinationPairAt(TSUKUBA.lat, TSUKUBA.lon, TSUKUBA.zone);
  assert.equal(pair.declination, -7.83);
  assert.equal(pair.grivation, -7.97);
});

test('declinationPairAt: 奥日光は declination -8 / grivation -7.77（旧方式と同値）', () => {
  // 収差は約 -0.228 → 丸めて -0.23。-8 − (-0.23) = -7.77 で、
  // 未丸め計算（-7.7718→-7.77）と同じ値になる地点もある。
  const pair = declinationPairAt(OKUNIKKO.lat, OKUNIKKO.lon, OKUNIKKO.zone);
  assert.equal(pair.declination, -8);
  assert.equal(pair.grivation, -7.77);
});

test('declinationPairAt: Mapper の整合チェック（模擬）を通過する', () => {
  // Mapper 0.9.5 XMLFileImporter::validateGeoreferencing の再現:
  // grivation を正とし、declination' = roundDeclination(grivation + 収差) が
  // ファイルの declination と一致すること（qFuzzyCompare は実質完全一致）。
  // 収差は当アプリの解析値で代用する（投影から数値計算した収差との差は
  // 1e-6 度未満であることを別途確認済み）。
  for (const p of [TSUKUBA, OKUNIKKO, { lat: 36.04, lon: 140.06, zone: 9 }]) {
    const pair = declinationPairAt(p.lat, p.lon, p.zone);
    const conv = convergenceAt(p.lat, p.lon, p.zone);
    const reDec = roundDeclination2(pair.grivation + conv);
    assert.equal(reDec, pair.declination, `lat=${p.lat}, lon=${p.lon}`);
    // 旧方式（未丸め差の丸め）ではつくば・実データ矩形中心で落ちることの確認
    const raw = grivationAt(p.lat, p.lon, p.zone);
    const oldGriv = roundDeclination2(raw);
    if (p.lat === TSUKUBA.lat || p.lat === 36.04) {
      assert.notEqual(roundDeclination2(oldGriv + conv), pair.declination);
    }
  }
});

test('pairedGrivation: 明示 declination からも整合ペアが作れる', () => {
  // 本人の実物ファイル相当の declination -7.83 を奥日光に置くと、
  // 収差 -0.23（丸め済み）から grivation は -7.6 になる（実物と一致）
  assert.equal(pairedGrivation(-7.83, OKUNIKKO.lat, OKUNIKKO.lon, OKUNIKKO.zone), -7.6);
});
