'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SYMBOL_MAP, symbolFor, confirmedMappings, resolveSymbol } = require('../src/symbol-map');
const { symbolIdByCode, DEFAULT_SKELETON } = require('../src/omap');

test('confirmed の記号コードは同梱スケルトンに実在する', () => {
  const skel = fs.readFileSync(DEFAULT_SKELETON, 'utf8');
  for (const e of confirmedMappings()) {
    assert.ok(e.symbolCode, `${e.fgdType} は confirmed なのに symbolCode が無い`);
    assert.doesNotThrow(() => symbolIdByCode(skel, e.symbolCode), `${e.fgdType} -> ${e.symbolCode}`);
    if (e.textSymbolCode) {
      assert.doesNotThrow(() => symbolIdByCode(skel, e.textSymbolCode), `${e.fgdType} のテキスト記号 ${e.textSymbolCode}`);
    }
  }
  // 属性規則の confirmed 分もスケルトンに実在すること
  for (const e of SYMBOL_MAP) {
    for (const r of e.attributeRules || []) {
      if (r.status === 'confirmed') {
        assert.ok(r.symbolCode, `${e.fgdType}/${r.value} は confirmed なのに symbolCode が無い`);
        assert.doesNotThrow(() => symbolIdByCode(skel, r.symbolCode), `${e.fgdType}/${r.value} -> ${r.symbolCode}`);
      }
    }
  }
});

test('確定できる対応: 建物 521 / 鉄道 509 / 水域 301 / 等高線 101・102', () => {
  assert.equal(symbolFor('BldA').symbolCode, '521');
  assert.equal(symbolFor('BldA').status, 'confirmed');
  assert.equal(symbolFor('BldL').symbolCode, '521');
  assert.equal(symbolFor('RailCL').symbolCode, '509');
  assert.equal(symbolFor('RailCL').status, 'confirmed');
  assert.equal(symbolFor('WA').symbolCode, '301');
  assert.equal(symbolFor('(DEM) Contour').symbolCode, '101');
  assert.equal(symbolFor('(DEM) IndexContour').symbolCode, '102');
});

test('判断が要るものは candidate（要確認）で、自動割当て対象に含めない', () => {
  for (const t of ['RdCompt', 'RdEdg', 'RdArea', 'WL', 'Cstline', 'WStrA', 'WStrL']) {
    assert.equal(symbolFor(t).status, 'candidate', `${t} は candidate のはず`);
  }
  const confirmedTypes = new Set(confirmedMappings().map((e) => e.fgdType));
  for (const t of ['RdCompt', 'RdEdg', 'RdArea', 'WL', 'Cstline', 'WStrA', 'WStrL']) {
    assert.ok(!confirmedTypes.has(t), `${t} が confirmed に混入していないこと`);
  }
});

test('対応記号が無いものは unmapped、未登録種別も unmapped に倒す', () => {
  for (const t of ['AdmPt', 'CommPt']) {
    assert.equal(symbolFor(t).status, 'unmapped', `${t} は unmapped のはず`);
    assert.equal(symbolFor(t).symbolCode, null);
  }
  assert.equal(symbolFor('UnknownType').status, 'unmapped');
});

test('利用者決定（2026-12-09）: 行政界は 707、標高点・基準点は 603 ペアで確定', () => {
  for (const t of ['AdmBdry', 'AdmArea', 'CommBdry']) {
    assert.equal(symbolFor(t).status, 'confirmed', `${t} は confirmed のはず`);
    assert.equal(symbolFor(t).symbolCode, '707', `${t} は 707`);
  }
  for (const t of ['ElevPt', 'GCP']) {
    const e = symbolFor(t);
    assert.equal(e.status, 'confirmed', `${t} は confirmed のはず`);
    assert.equal(e.symbolCode, '603.0', `${t} のドットは 603.0`);
    assert.equal(e.textSymbolCode, '603.1', `${t} のテキストは 603.1`);
    assert.equal(e.textAttribute, 'alti', `${t} の標高は alti 属性`);
  }
});

test('RdEdg は種別属性で解決する: 軽車道→504 / 徒歩道→505 / 真幅道路→501.2 は確定、庭園路等は candidate のまま', () => {
  const keisha = resolveSymbol({ type: 'RdEdg', attributes: { type: '軽車道' } });
  assert.equal(keisha.status, 'confirmed');
  assert.equal(keisha.symbolCode, '504');
  const hosoko = resolveSymbol({ type: 'RdEdg', attributes: { type: '徒歩道' } });
  assert.equal(hosoko.status, 'confirmed');
  assert.equal(hosoko.symbolCode, '505');
  const shinpuku = resolveSymbol({ type: 'RdEdg', attributes: { type: '真幅道路' } });
  assert.equal(shinpuku.status, 'confirmed', '真幅道路は道路縁そのままを 501.2 で描く暫定割当てとして確定（利用者決定 2026-12-09）');
  assert.equal(shinpuku.symbolCode, '501.2');
  const teienro = resolveSymbol({ type: 'RdEdg', attributes: { type: '庭園路等' } });
  assert.equal(teienro.status, 'candidate');
  // 規則に無い属性値・属性なしは種別レベルの candidate に倒れる
  assert.equal(resolveSymbol({ type: 'RdEdg', attributes: { type: 'その他' } }).status, 'candidate');
  assert.equal(resolveSymbol({ type: 'RdEdg', attributes: {} }).status, 'candidate');
  // 属性規則のない種別は resolveSymbol でも symbolFor と同じ
  assert.equal(resolveSymbol({ type: 'RailCL', attributes: {} }).symbolCode, '509');
});

test('全エントリに根拠（basis）と status が明記されている', () => {
  for (const e of SYMBOL_MAP) {
    assert.ok(['confirmed', 'candidate', 'unmapped'].includes(e.status), `${e.fgdType} の status`);
    assert.ok(e.basis && e.basis.length > 0, `${e.fgdType} の basis`);
    assert.ok(e.note && e.note.length > 0, `${e.fgdType} の note`);
  }
});
