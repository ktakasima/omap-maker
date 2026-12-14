'use strict';
/**
 * 実データ検証（基本項目）: 形状要素の名前がジオメトリ種別で異なる
 * （線=loc／点=pos／面=area）という実データの構造への対応。
 *
 * 合成フィクスチャは全種別 <loc> で統一していたため、実データの点・面が
 * 0件になる不具合があった（2026-12-09 修正）。ここでは実データ形式を
 * 再現したフィクスチャで常時検証し、加えて利用者が用意した実物の
 * ALL（realdata/FG-GML-544000-ALL-20260401.zip）があれば実件数でも検証する
 * （無い環境ではスキップ。記録は realdata/VERIFICATION.md の基本項目編）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseFgdXml, typeFromFileName } = require('../src/fgd');
const { readZipEntries } = require('../src/zip-lite');

const FIX = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const ZIP = path.join(__dirname, '..', 'realdata', 'FG-GML-544000-ALL-20260401.zip');
const HAS_REAL = fs.existsSync(ZIP);

function realEntry(namePart) {
  const buf = fs.readFileSync(ZIP);
  const e = readZipEntries(buf).find((x) => x.name.includes(namePart));
  assert.ok(e, `${namePart} のエントリが ZIP にある`);
  return { name: e.name, xml: e.data.toString('utf8') };
}

test('実データ形式: 点は <pos> 要素から読む（GCP の alti・属性つき）', () => {
  const { features } = parseFgdXml(FIX('fgd-realstyle-points.xml'));
  assert.equal(features.length, 2);
  const gcp = features.find((f) => f.type === 'GCP');
  assert.equal(gcp.geometry.kind, 'point');
  assert.deepEqual(gcp.geometry.coordinates, [36.078101667, 140.109311028]);
  assert.equal(gcp.attributes.alti, '23.821');
  assert.equal(gcp.attributes.gcpClass, '一等水準点');
  assert.equal(gcp.attributes.type, '水準点');
  // 形状要素や入れ子要素（lfSpanFr 等）は属性に混入しない
  assert.equal(gcp.attributes.pos, undefined);
  assert.equal(gcp.attributes.lfSpanFr, undefined);
  const elev = features.find((f) => f.type === 'ElevPt');
  assert.equal(elev.geometry.kind, 'point');
  assert.equal(elev.attributes.alti, '12'); // 実データの標高点は整数文字列
});

test('実データ形式: 面は <area> 要素から読む（外周＋穴、閉合複写なし）', () => {
  const { features } = parseFgdXml(FIX('fgd-realstyle-area.xml'));
  assert.equal(features.length, 1);
  const g = features[0].geometry;
  assert.equal(g.kind, 'area');
  assert.equal(g.exterior.length, 4); // 閉合複写（先頭点の繰り返し）は除かれる
  assert.deepEqual(g.exterior[0], [36.025, 140.041]);
  assert.equal(g.interiors.length, 1);
  assert.equal(g.interiors[0].length, 4);
  assert.equal(features[0].attributes.type, '普通建物');
  assert.equal(features[0].attributes.area, undefined);
});

test('ファイル名から種別コードを引く（実データの分割ファイル名・Cntr）', () => {
  assert.equal(typeFromFileName('FG-GML-544000-Cntr-20260401-0001.xml'), 'Cntr');
  assert.equal(typeFromFileName('FG-GML-544000-BldA-20260401-0001.xml'), 'BldA');
  assert.equal(typeFromFileName('FG-GML-544000-GCP-20260401-0001.xml'), 'GCP');
});

test('実データ ALL: 全17項目が読め、座標に NaN が無い', { skip: !HAS_REAL }, () => {
  const expected = {
    AdmArea: 5, AdmBdry: 434, AdmPt: 5, BldA: 66365, BldL: 71909,
    Cntr: 1248, CommBdry: 2650, CommPt: 238, ElevPt: 128, GCP: 29,
    RailCL: 128, RdCompt: 5479, RdEdg: 25678, WA: 1250, WL: 3825,
    WStrA: 42, WStrL: 69,
  };
  const buf = fs.readFileSync(ZIP);
  const entries = readZipEntries(buf).filter((e) => /\.xml$/i.test(e.name));
  let total = 0;
  for (const e of entries) {
    const { fileType, features } = parseFgdXml(e.data.toString('utf8'), e.name);
    if (e.name.startsWith('fmdid')) {
      assert.equal(features.length, 0); // メタデータは地物なし
      continue;
    }
    assert.equal(features.length, expected[fileType], `${fileType} の件数`);
    total += features.length;
    for (const f of features) {
      const g = f.geometry;
      const pts = g.kind === 'point' ? [g.coordinates]
        : g.kind === 'line' ? g.coordinates
        : [...g.exterior, ...(g.interiors || []).flat()];
      for (const p of pts) {
        assert.ok(Number.isFinite(p[0]) && Number.isFinite(p[1]), `${fileType} に有限でない座標`);
      }
    }
  }
  assert.equal(total, 179482);
});

test('実データ ALL: 道路縁の種別分布', { skip: !HAS_REAL }, () => {
  const { features } = parseFgdXml(realEntry('RdEdg').xml, 'RdEdg');
  const dist = {};
  for (const f of features) dist[f.attributes.type] = (dist[f.attributes.type] || 0) + 1;
  // このメッシュでは軽車道・建設中の道路・その他・不明は 0 件
  assert.deepEqual(dist, { 真幅道路: 19583, 庭園路等: 5990, 徒歩道: 39, トンネル内の道路: 66 });
});

test('実データ ALL: GCP は全件 alti を持ち、ElevPt の alti は整数文字列', { skip: !HAS_REAL }, () => {
  const gcp = parseFgdXml(realEntry('GCP').xml, 'GCP').features;
  assert.equal(gcp.length, 29);
  for (const f of gcp) {
    assert.ok(f.attributes.alti !== undefined && f.attributes.alti !== '', 'GCP に alti がある');
    assert.ok(Number.isFinite(Number(f.attributes.alti)), 'GCP の alti が数値');
  }
  const elev = parseFgdXml(realEntry('ElevPt').xml, 'ElevPt').features;
  assert.equal(elev.length, 128);
  for (const f of elev) assert.match(f.attributes.alti, /^-?\d+$/);
});

test('実データ ALL: AdmArea は穴なし面、Cntr は alti つき線', { skip: !HAS_REAL }, () => {
  const adm = parseFgdXml(realEntry('AdmArea').xml, 'AdmArea').features;
  assert.equal(adm.length, 5);
  for (const f of adm) {
    assert.equal(f.geometry.kind, 'area');
    assert.equal((f.geometry.interiors || []).length, 0);
    assert.ok(f.geometry.exterior.length >= 3);
  }
  const cntr = parseFgdXml(realEntry('Cntr').xml, 'Cntr').features;
  assert.equal(cntr.length, 1248);
  for (const f of cntr) {
    assert.equal(f.geometry.kind, 'line');
    assert.equal(f.attributes.type, '一般等高線');
    assert.ok(Number.isFinite(Number(f.attributes.alti)), 'Cntr に alti がある');
  }
});
