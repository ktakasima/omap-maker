'use strict';
// convert.js の単体テスト: 記号変換、面化できない BldL 警告の集約、
// 標高点ペアの扱いを検証する。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { featuresToObjects } = require('../src/convert');

const identity = (p) => p;

const bldl = (id, coordinates) => ({
  type: 'BldL',
  ...(id ? { id } : {}),
  attributes: { type: '普通建物' },
  geometry: { kind: 'line', coordinates },
});

const OPEN_A = [[36.0, 140.0], [36.0, 140.001], [36.001, 140.001]];
const OPEN_B = [[36.002, 140.002], [36.002, 140.003]];
const CLOSED = [
  [36.0, 140.0], [36.0, 140.001], [36.001, 140.001], [36.001, 140.0], [36.0, 140.0],
];

test('変換: 閉合した BldL 線は面化され、警告は出ない', () => {
  const { objects, warnings, skipped } = featuresToObjects([bldl('BldL-1', CLOSED)], identity);
  assert.equal(objects.length, 1);
  assert.equal(objects[0].kind, 'area');
  assert.equal(objects[0].symbolCode, '521');
  assert.deepEqual(warnings, []);
  assert.deepEqual(skipped, []);
});

test('変換: 面化できない BldL は警告が種別サマリ1行に集約され、同一IDは重複除去される', () => {
  // クリップで分割された同一地物（同一ID×3）＋別ID×1＋IDなし×1
  const features = [
    bldl('K18_1', OPEN_A),
    bldl('K18_1', OPEN_B),
    bldl('K18_1', OPEN_A),
    bldl('K18_2', OPEN_B),
    bldl(null, OPEN_A),
  ];
  const { objects, warnings, skipped } = featuresToObjects(features, identity);
  assert.equal(objects.length, 0);
  assert.equal(warnings.length, 1, `警告はサマリ1行のみ: ${JSON.stringify(warnings)}`);
  assert.match(
    warnings[0],
    /^BldL（建物外周線） が閉合しておらず面化できなかったもの： 3 件/,
    'ID重複除去後の件数（K18_1, K18_2, IDなし = 3件）',
  );
  assert.ok(!warnings[0].includes('K18_1'), '個別IDは警告文に列挙しない');
  // skipped は従来どおり地物ごとに残る
  assert.equal(skipped.length, 5);
  assert.ok(skipped.every((s) => s.type === 'BldL'));
});

test('変換: 標高のない基準点の警告は集約されず、従来どおり個別に出る', () => {
  const gcpNoAlti = {
    type: 'GCP',
    id: 'GCP-1',
    attributes: {},
    geometry: { kind: 'point', coordinates: [36.0, 140.0] },
  };
  const { objects, warnings } = featuresToObjects(
    [gcpNoAlti, bldl('K18_9', OPEN_A), bldl('K18_9', OPEN_B)],
    identity,
  );
  assert.equal(objects.length, 1); // GCP はドットのみ
  assert.equal(objects[0].kind, 'point');
  assert.equal(warnings.length, 2);
  assert.ok(warnings.some((w) => w.includes('GCP') && w.includes('ドットのみ')));
  assert.ok(warnings.some((w) => w.startsWith('BldL（建物外周線） が閉合しておらず')));
});
