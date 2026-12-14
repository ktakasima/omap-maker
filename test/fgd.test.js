'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { parseFgdXml, parseFgdFiles, parseFgdZip, typeFromFileName, countByType } = require('../src/fgd');

const FIX = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');

test('ファイル名から種別コードを引く', () => {
  assert.equal(typeFromFileName('FG-GML-5440-10-BldL-20240101.xml'), 'BldL');
  assert.equal(typeFromFileName('FG-GML-5440-10-RdEdg-20240101.xml'), 'RdEdg');
  assert.equal(typeFromFileName('FG-GML-5440-10-DEM5A-20240101.xml'), null); // DEM は種別表に無い
  assert.equal(typeFromFileName('readme.txt'), null);
});

test('BldL: 線ジオメトリ・属性・id を抽出する（複数セグメント連結つき）', () => {
  const { fileType, features } = parseFgdXml(FIX('fgd-bldl.xml'), 'FG-GML-5440-10-BldL-20240101.xml');
  assert.equal(fileType, 'BldL');
  assert.equal(features.length, 2);
  const [b1, b2] = features;
  assert.equal(b1.type, 'BldL');
  assert.equal(b1.id, 'BldL-1');
  assert.equal(b1.attributes.type, '普通建物');
  assert.equal(b1.attributes.orgGILvl, '2500');
  assert.equal(b1.geometry.kind, 'line');
  // 閉合した外周（先頭点の複写込みで5点）
  assert.equal(b1.geometry.coordinates.length, 5);
  assert.deepEqual(b1.geometry.coordinates[0], [36.114, 140.0768]);
  assert.deepEqual(b1.geometry.coordinates[4], b1.geometry.coordinates[0]);
  // 2件目は2セグメントが連結され、継ぎ目の重複が除かれる（3+3-1=5点）
  assert.equal(b2.geometry.coordinates.length, 5);
  assert.equal(b2.attributes.type, '堅ろう建物');
});

test('BldA: 面ジオメトリ（外周＋穴）を抽出する。リングは閉合複写なし', () => {
  const { features } = parseFgdXml(FIX('fgd-blda.xml'));
  assert.equal(features.length, 1);
  const g = features[0].geometry;
  assert.equal(g.kind, 'area');
  assert.equal(g.exterior.length, 4); // 5点（複写込み）→ 4点
  assert.equal(g.interiors.length, 1);
  assert.equal(g.interiors[0].length, 4);
  assert.deepEqual(g.exterior[0], [36.113, 140.075]);
});

test('混在ファイル: RdEdg / RailCL / WA / WL を種別ごとに読む', () => {
  const { features } = parseFgdXml(FIX('fgd-road-water.xml'));
  assert.deepEqual(countByType(features), { RdEdg: 1, RailCL: 1, WA: 1, WL: 1 });
  const wa = features.find((f) => f.type === 'WA');
  assert.equal(wa.geometry.kind, 'area');
  assert.equal(wa.geometry.exterior.length, 4);
  const rd = features.find((f) => f.type === 'RdEdg');
  assert.equal(rd.geometry.kind, 'line');
  assert.equal(rd.geometry.coordinates.length, 4);
  assert.equal(rd.attributes.type, '国道');
});

test('点: ElevPt（標高属性つき）と GCP を読む', () => {
  const { features } = parseFgdXml(FIX('fgd-points.xml'));
  assert.equal(features.length, 4); // ElevPt×2 + GCP×2
  const elev = features.find((f) => f.type === 'ElevPt');
  assert.deepEqual(elev.geometry, { kind: 'point', coordinates: [36.1143, 140.0771] });
  assert.equal(elev.attributes.alti, '25.6');
  const elev2 = features.find((f) => f.id === 'ElevPt-2');
  assert.equal(elev2.attributes.alti, '312.4');
  const gcp = features.find((f) => f.type === 'GCP');
  assert.equal(gcp.attributes.name, 'fixture三角点');
  assert.equal(gcp.attributes.alti, undefined, 'GCP-1（三角点）は標高属性なし');
  const gcp2 = features.find((f) => f.id === 'GCP-2');
  assert.equal(gcp2.attributes.alti, '103.2', 'GCP-2（水準点）は標高属性つき');
});

test('parseFgdFiles: 複数ファイルを集約する', () => {
  const { features, perFile } = parseFgdFiles([
    { name: 'FG-GML-5440-10-BldL-20240101.xml', xml: FIX('fgd-bldl.xml') },
    { name: 'FG-GML-5440-10-BldA-20240101.xml', xml: FIX('fgd-blda.xml') },
  ]);
  assert.equal(features.length, 3);
  assert.deepEqual(perFile.map((p) => p.count), [2, 1]);
  assert.equal(perFile[1].fileType, 'BldA');
});

// テスト用に最小 ZIP を組み立てる（store 形式）
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 フラグ
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralStart = offset;
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

test('ZIP: 中の XML を全てパースする', () => {
  const zip = buildZip([
    { name: 'FG-GML-5440-10-BldL-20240101.xml', data: Buffer.from(FIX('fgd-bldl.xml'), 'utf8') },
    { name: 'FG-GML-5440-10-BldA-20240101.xml', data: Buffer.from(FIX('fgd-blda.xml'), 'utf8') },
    { name: 'FG-GML-5440-10-readme.txt', data: Buffer.from('not xml', 'utf8') },
  ]);
  const { features, perFile } = parseFgdZip(zip);
  assert.equal(perFile.length, 2); // .txt は対象外
  assert.equal(features.length, 3);
});
