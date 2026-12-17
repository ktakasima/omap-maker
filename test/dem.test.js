'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseDemXml } = require('../src/dem');
const { generateContours } = require('../src/contour');

const FIX = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');

test('DEM基本: メッシュ・範囲・寸法・グリッド復元（欠測は null）', () => {
  const dem = parseDemXml(FIX('dem-basic.xml'), 'FG-GML-5440-1000-DEM5A-20240101.xml');
  assert.equal(dem.meshCode, '54401000');
  assert.deepEqual(dem.bounds, { south: 36.1, west: 140.06, north: 36.13, east: 140.09 });
  assert.equal(dem.nx, 5);
  assert.equal(dem.ny, 4);
  assert.equal(dem.tupleCount, 20);
  assert.deepEqual(dem.values[0], [10, 12, 14, 12, 10]); // 北端行
  assert.deepEqual(dem.values[1], [12, 20, 28, 20, 12]);
  assert.equal(dem.values[2][4], null); // -9999 は欠測
  assert.equal(dem.placedCount, 19);
  assert.deepEqual(dem.startPoint, [0, 0]);
});

test('DEM基本: 節点の緯度経度（origin＋offsetVector による真の位置）', () => {
  const dem = parseDemXml(FIX('dem-basic.xml'));
  // origin (36.13, 140.06) が節点 (0,0)。offsetVector は列方向 +0.0075°、
  // 行方向 -0.0075° なので、最終節点 (3,4) は南端 (36.10) ではなく
  // 36.13 - 3*0.0075 = 36.1075（v0.1.1 で旧・等分近似から修正）。
  const nw = dem.latLonOfNode(0, 0);
  assert.ok(Math.abs(nw.lat - 36.13) < 1e-9 && Math.abs(nw.lon - 140.06) < 1e-9);
  const se = dem.latLonOfNode(3, 4);
  assert.ok(Math.abs(se.lat - 36.1075) < 1e-9 && Math.abs(se.lon - 140.09) < 1e-9);
  const mid = dem.latLonOfNode(1, 2);
  assert.ok(Math.abs(mid.lat - 36.1225) < 1e-9 && Math.abs(mid.lon - 140.075) < 1e-9);
  // 間隔も格子定義どおり
  assert.ok(Math.abs(dem.cellLat - 0.0075) < 1e-12);
  assert.ok(Math.abs(dem.cellLon - 0.0075) < 1e-12);
});

test('DEM部分データ: startPoint (1,1) から配置される', () => {
  const dem = parseDemXml(FIX('dem-offset.xml'));
  assert.equal(dem.nx, 4);
  assert.equal(dem.ny, 3);
  assert.deepEqual(dem.startPoint, [1, 1]);
  assert.equal(dem.values[0].every((v) => v === null), true);
  assert.deepEqual(dem.values[1], [null, 50, 51, 52]);
  assert.deepEqual(dem.values[2], [53, null, null, null]);
  assert.equal(dem.placedCount, 4);
});

test('DEM実データ形式: origin／offsetVector が無い場合は北西角＋「範囲÷点数」の格子', () => {
  // FGD_GMLSchema 2008 の実データ（DEM10B）は gml:Grid のみで
  // origin／offsetVector を持たない。節点 (0,0) は北西角、間隔は
  // 範囲÷点数（点数＝間隔数）で決まる。
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Dataset xmlns:gml="http://www.opengis.net/gml/3.2" xmlns="http://fgd.gsi.go.jp/spec/2008/FGD_GMLSchema">
  <DEM>
    <mesh>544000</mesh>
    <coverage>
      <gml:boundedBy>
        <gml:Envelope srsName="fguuid:jgd2000.bl">
          <gml:lowerCorner>36.0 140.0</gml:lowerCorner>
          <gml:upperCorner>36.04 140.04</gml:upperCorner>
        </gml:Envelope>
      </gml:boundedBy>
      <gml:gridDomain>
        <gml:Grid dimension="2">
          <gml:limits>
            <gml:GridEnvelope>
              <gml:low>0 0</gml:low>
              <gml:high>3 3</gml:high>
            </gml:GridEnvelope>
          </gml:limits>
          <gml:axisLabels>x y</gml:axisLabels>
        </gml:Grid>
      </gml:gridDomain>
      <gml:rangeSet>
        <gml:DataBlock>
          <gml:rangeParameters/>
          <gml:tupleList>${Array.from({ length: 16 }, (_, i) => `その他,${10 + i}`).join('\n')}</gml:tupleList>
        </gml:DataBlock>
      </gml:rangeSet>
      <gml:coverageFunction>
        <gml:GridFunction>
          <gml:sequenceRule order="+x-y">Linear</gml:sequenceRule>
          <gml:startPoint>0 0</gml:startPoint>
        </gml:GridFunction>
      </gml:coverageFunction>
    </coverage>
  </DEM>
</Dataset>`;
  const dem = parseDemXml(xml);
  assert.equal(dem.nx, 4);
  assert.equal(dem.ny, 4);
  // 間隔は 0.04/4 = 0.01。最終節点は南東角ではなく1間隔手前に来る
  const nw = dem.latLonOfNode(0, 0);
  assert.ok(Math.abs(nw.lat - 36.04) < 1e-9 && Math.abs(nw.lon - 140.0) < 1e-9);
  const se = dem.latLonOfNode(3, 3);
  assert.ok(Math.abs(se.lat - 36.01) < 1e-9 && Math.abs(se.lon - 140.03) < 1e-9);
  assert.ok(Math.abs(dem.cellLat - 0.01) < 1e-12);
  assert.ok(Math.abs(dem.cellLon - 0.01) < 1e-12);
});

test('DEM→等高線: 復元グリッドを contour.js にそのまま渡せる', () => {
  const dem = parseDemXml(FIX('dem-basic.xml'));
  const contours = generateContours(dem.values, [15, 25]);
  // 標高28のピークを囲む等高線ができる。25m は閉リングになる。
  // 15m は欠測セル（row2,col4）に接するためリングが開く（欠測の正しい振る舞い）。
  for (const level of [15, 25]) {
    const lines = contours.get(level);
    assert.ok(lines.length >= 1, `level=${level} で等高線があること`);
  }
  assert.ok(contours.get(25).some((l) => l.closed), 'level=25 で閉リングがあること');
  assert.ok(contours.get(15).every((l) => !l.closed), 'level=15 は欠測に接して開くこと');
});
