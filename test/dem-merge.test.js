'use strict';
/**
 * 回帰テスト（v0.1.1）: 等高線が DEM ファイル（メッシュ）境界で切れる問題。
 *
 * 従来は DEM グリッドごとに等高線を生成していたため、隣接ファイルが
 * 境界の節点列を共有しない DEM では、境界をまたぐセルが処理されず
 * 等高線が切れた。修正後は、格子間隔の一致する全 DEM を共通格子へ
 * 結合してから等高線化する。本テストでは:
 *  a. 連続した合成グリッドを境界の節点列を共有しない2つの DEM に
 *     分割し、パイプライン経路を通して、境界を横切る等高線が
 *     1本につながることを確認する。
 *  b. 結合した2つの DEM から生成した等高線が、同等の単一グリッド
 *     から生成した等高線と一致することを確認する。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseDemXml, mergeDemGrids, gridStep } = require('../src/dem');
const { generateContours } = require('../src/contour');
const { generateFromRect, demContoursToObjects, gridContoursToObjects } = require('../src/pipeline');
const { latLonToXY } = require('../src/plane-rect');

// 合成地形: 緯度方向に下がり、経度方向に緩く上がる斜面。
// 等高線は東西に走り、東西2ファイルの境界（経度 140.04）を横切る。
const ROWS = 5;
const COLS = 8;
const STEP = 0.01;
const WEST = 140.0;
const NORTH = 36.05;
const zAt = (r, c) => 48 - 5 * r + 0.5 * c;

/** フィクスチャ形式（origin＋offsetVector あり）の DEM XML を組み立てる。 */
function demXml({ mesh, west, nx, colBase }) {
  const tuples = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < nx; c++) {
      tuples.push(`地表面,${zAt(r, colBase + c).toFixed(1)}`);
    }
  }
  const east = west + nx * STEP;
  const south = NORTH - ROWS * STEP;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Dataset xmlns:gml="http://www.opengis.net/gml/3.2" xmlns="http://fgd.gsi.go.jp/spec/2008/FGD_GMLSchema">
  <gml:boundedBy>
    <gml:Envelope srsName="http://www.opengis.net/def/crs/EPSG/0/6668">
      <gml:lowerCorner>${south.toFixed(4)} ${west.toFixed(4)}</gml:lowerCorner>
      <gml:upperCorner>${NORTH.toFixed(4)} ${east.toFixed(4)}</gml:upperCorner>
    </gml:Envelope>
  </gml:boundedBy>
  <DEM>
    <mesh>${mesh}</mesh>
    <type>数値標高モデル</type>
  </DEM>
  <gml:RectifiedGridCoverage dimension="2">
    <gml:domainSet>
      <gml:RectifiedGrid dimension="2">
        <gml:limits>
          <gml:GridEnvelope>
            <gml:low>0 0</gml:low>
            <gml:high>${nx - 1} ${ROWS - 1}</gml:high>
          </gml:GridEnvelope>
        </gml:limits>
        <gml:axisLabels>x y</gml:axisLabels>
        <gml:origin>
          <gml:Point gml:id="o"><gml:pos>${NORTH.toFixed(4)} ${west.toFixed(4)}</gml:pos></gml:Point>
        </gml:origin>
        <gml:offsetVector>0 ${STEP}</gml:offsetVector>
        <gml:offsetVector>${-STEP} 0</gml:offsetVector>
      </gml:RectifiedGrid>
    </gml:domainSet>
    <gml:rangeSet>
      <gml:DataBlock>
        <gml:rangeParameters/>
        <gml:tupleList>${tuples.join('\n')}</gml:tupleList>
      </gml:DataBlock>
    </gml:rangeSet>
    <gml:coverageFunction>
      <gml:GridFunction>
        <gml:sequenceRule order="+x +y">Linear</gml:sequenceRule>
        <gml:startPoint>0 0</gml:startPoint>
      </gml:GridFunction>
    </gml:coverageFunction>
  </gml:RectifiedGridCoverage>
</Dataset>`;
}

const WEST_XML = demXml({ mesh: '54401001', west: WEST, nx: 4, colBase: 0 });
const EAST_XML = demXml({ mesh: '54401002', west: WEST + 4 * STEP, nx: 4, colBase: 4 });
const SINGLE_XML = demXml({ mesh: '54401000', west: WEST, nx: COLS, colBase: 0 });
const RECT = { south: 35.999, west: 139.999, north: 36.051, east: 140.081 };
const LEVELS = [30, 35, 40, 45, 50];

test('前提: 分割した2つの DEM は境界の節点列を共有しない', () => {
  const west = parseDemXml(WEST_XML);
  const east = parseDemXml(EAST_XML);
  // 西ファイルの東端の節点は経度 140.03、東ファイルの西端は 140.04。
  // 共有列は無く、ちょうど1間隔あく（実データ DEM と同じ構造）。
  assert.ok(Math.abs(west.latLonOfNode(0, 3).lon - 140.03) < 1e-9);
  assert.ok(Math.abs(east.latLonOfNode(0, 0).lon - 140.04) < 1e-9);
  const sw = gridStep(west);
  const se = gridStep(east);
  assert.equal(sw.stepLat, se.stepLat);
  assert.equal(sw.stepLon, se.stepLon);
});

test('b: 結合グリッドの等高線は単一グリッドの等高線と一致する', () => {
  const west = parseDemXml(WEST_XML);
  const east = parseDemXml(EAST_XML);
  const single = parseDemXml(SINGLE_XML);
  const merged = mergeDemGrids([west, east]);
  assert.ok(merged, '結合できること');
  assert.equal(merged.nx, COLS);
  assert.equal(merged.ny, ROWS);
  assert.deepEqual(merged.values, single.values);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const a = merged.latLonOfNode(r, c);
      const b = single.latLonOfNode(r, c);
      assert.ok(Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9);
    }
  }
  const fromMerged = generateContours(merged.values, LEVELS);
  const fromSingle = generateContours(single.values, LEVELS);
  for (const level of LEVELS) {
    assert.deepEqual(fromMerged.get(level), fromSingle.get(level), `level=${level}`);
  }
});

test('a: パイプライン経路で境界を横切る等高線が1本につながる', () => {
  const entries = [
    { name: 'west.xml', dem: parseDemXml(WEST_XML) },
    { name: 'east.xml', dem: parseDemXml(EAST_XML) },
  ];
  const acc = { objects: [], warnings: [], skipped: [], fileReports: [], dems: [] };
  const count = demContoursToObjects(entries, 5, RECT, 9, acc);
  assert.ok(count > 0);
  assert.deepEqual(acc.warnings, []);
  // 境界（経度 140.04）の東方座標。1本のオブジェクトが境界の両側に
  // またがっていれば、分割処理では得られない「つながった線」である。
  const seamY = latLonToXY(36.045, 140.04, 9).Y;
  const straddling = acc.objects.filter((o) => {
    const ys = o.coordsXY.map((p) => p[1]);
    return Math.min(...ys) < seamY && Math.max(...ys) > seamY;
  });
  assert.ok(straddling.length >= 1, '境界をまたぐ等高線オブジェクトがあること');
  // 単一グリッドを同じ経路に通した結果と、オブジェクト数が一致する
  const single = parseDemXml(SINGLE_XML);
  const ref = gridContoursToObjects(single, 5, RECT, 9);
  assert.equal(count, ref.objects.length);
});

test('a2: generateFromRect でも分割入力と単一入力で等高線数が一致する', async () => {
  const fetchTile = async () => { throw new Error('no tiles in test'); };
  const split = await generateFromRect({
    rect: RECT,
    contourInterval: 5,
    inputFiles: [
      { name: 'FG-GML-54401001-DEM5A-20250101.xml', data: WEST_XML },
      { name: 'FG-GML-54401002-DEM5A-20250101.xml', data: EAST_XML },
    ],
    fetchTile,
  });
  const single = await generateFromRect({
    rect: RECT,
    contourInterval: 5,
    inputFiles: [{ name: 'FG-GML-54401000-DEM5A-20250101.xml', data: SINGLE_XML }],
    fetchTile,
  });
  assert.ok(split.report.demFileContourCount > 0);
  assert.equal(split.report.demFileContourCount, single.report.demFileContourCount);
  assert.equal(split.report.objectCounts['101'], single.report.objectCounts['101']);
  assert.equal(split.report.objectCounts['102'], single.report.objectCounts['102']);
});

test('結合できないグリッド（半セルずらし・間隔違い）は null を返す', () => {
  const west = parseDemXml(WEST_XML);
  // 半セルずらしたグリッド: 節点 (0,0) を経度 +STEP/2 にずらす
  const shiftedXml = EAST_XML.replaceAll('140.0400', '140.0450');
  const shifted = parseDemXml(shiftedXml);
  assert.equal(mergeDemGrids([west, shifted]), null);
  // 間隔の異なるグリッド
  const coarse = parseDemXml(demXml({ mesh: 'x', west: WEST, nx: 4, colBase: 0 })
    .replaceAll('0.01', '0.02'));
  assert.equal(mergeDemGrids([west, coarse]), null);
});
