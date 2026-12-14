'use strict';
// パイプライン統合テスト（地理院ダウンロード経路）:
// 矩形 → ログイン確認 → 検索 → バスケット追加 → アンケート →
// 個別ダウンロード → 解凍 → 既存パーサ → .omap を通しで検証する。
// API と標高タイルはモック／スタブに差し替える（ネットワーク非依存、
// 認証情報は扱わない）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { generateFromRect } = require('../src/pipeline');
const { createGsiClient } = require('../src/gsi-download');
const { pixelToLatLon, encodeElevation } = require('../src/elevation-tile');
const { encodePngRgb } = require('./png-test-helper');

const FIXTURES = path.join(__dirname, 'fixtures');
const RECT = { south: 36.1128, west: 140.06, north: 36.1172, east: 140.09 };
const FIX = (name) => fs.readFileSync(path.join(FIXTURES, name));

// テスト用に最小 ZIP を組み立てる（store 形式。fgd.test.js と同じ方式）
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
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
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

const BASE_ZIP = buildZip([
  { name: 'FG-GML-544010-BldL-20260701.xml', data: FIX('fgd-bldl.xml') },
  { name: 'FG-GML-544010-BldA-20260701.xml', data: FIX('fgd-blda.xml') },
]);
const DEM_ZIP = buildZip([
  { name: 'FG-GML-54401000-DEM5A-20250620.xml', data: FIX('dem-basic.xml') },
]);
/** 種別ごとの DEM ZIP（中身の XML 名で種別が判定される）。 */
function demZipFor(type) {
  return buildZip([
    { name: `FG-GML-54401000-${type}-20250620.xml`, data: FIX('dem-basic.xml') },
  ]);
}

const envelope = (results, extra = {}) => ({
  result: { status: 'success', message: '' },
  results,
  ...extra,
});
function jsonResponse(obj) {
  return {
    ok: true,
    status: 200,
    async json() { return obj; },
    async text() { return JSON.stringify(obj); },
    async arrayBuffer() { return new TextEncoder().encode(JSON.stringify(obj)).buffer; },
  };
}

/** 地理院 API のモック（ダウンロードで本物の ZIP を返す）。
 *  demTypes は dem/latest で返せる DEM 種別の一覧（既定は DEM5A のみ）。 */
function createApiMock({ login = true, demTypes = ['DEM5A'] } = {}) {
  const downloads = { 101: BASE_ZIP };
  const demItems = demTypes.map((type, i) => {
    const id = 102 + i;
    downloads[id] = type === 'DEM5A' ? DEM_ZIP : demZipFor(type);
    return {
      id, place_code: '544010', type_code: type,
      file_name: `FG-GML-544010-${type}-20250620.zip`, file_size_kbyte: 50,
    };
  });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    if (p.endsWith('/isLogin')) {
      return jsonResponse(envelope(login ? { login: true, userId: 'test-user' } : { login: false }));
    }
    if (p.endsWith('/base/latest')) {
      return jsonResponse(envelope([{
        id: 101, place_code: '544010', type_code: 'ALL',
        file_name: 'FG-GML-544010-ALL-20260701.zip', file_size_kbyte: 100,
      }]));
    }
    if (p.endsWith('/dem/latest')) {
      const type = u.searchParams.get('type_codes');
      const item = demItems.find((d) => d.type_code === type);
      return jsonResponse(envelope(item ? [item] : []));
    }
    if (p.endsWith('/baskets')) return jsonResponse(envelope([]));
    if (p.endsWith('/questionnaire/status')) return jsonResponse(envelope(false));
    if (p.endsWith('/questionnaire')) return jsonResponse(envelope(true));
    const dm = p.match(/\/download\/file\/(\d+)$/);
    if (dm && downloads[dm[1]]) {
      const buf = downloads[dm[1]];
      return {
        ok: true,
        status: 200,
        async json() { throw new Error('not json'); },
        async text() { return ''; },
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      };
    }
    return {
      ok: false,
      status: 404,
      async json() { throw new Error('empty'); },
      async text() { return ''; },
      async arrayBuffer() { return new ArrayBuffer(0); },
    };
  };
  return createGsiClient({ fetchImpl, getCsrfToken: async () => 'csrf-token-xyz' });
}

/** 標高タイルのスタブ。呼び出し回数を数える。 */
function makeCountingTileFetcher(counter) {
  const elevFn = (lat, lon) =>
    40 + 12 * Math.sin((lon - 140.075) * 60) * Math.cos((lat - 36.115) * 90);
  return async (url) => {
    counter.count++;
    const m = url.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
    const [, z, x, y] = m.map(Number);
    const rgb = Buffer.alloc(256 * 256 * 3);
    for (let py = 0; py < 256; py++) {
      for (let px = 0; px < 256; px++) {
        const ll = pixelToLatLon(x * 256 + px + 0.5, y * 256 + py + 0.5, z);
        const [r, g, b] = encodeElevation(elevFn(ll.lat, ll.lon));
        const o = (py * 256 + px) * 3;
        rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b;
      }
    }
    return encodePngRgb(256, 256, rgb);
  };
}

test('統合（地理院取得）: ログイン済みなら DL した地物と DEM で生成する', async () => {
  const stages = [];
  const counter = { count: 0 };
  const { xml, report } = await generateFromRect(
    {
      rect: RECT,
      scale: 10000,
      contourInterval: 5,
      inputFiles: [],
      fetchTile: makeCountingTileFetcher(counter),
      gsiDownload: { client: createApiMock({ login: true }) },
    },
    (p) => stages.push(p.stage),
  );

  // 段階通知に download が prepare の次に入る
  assert.deepEqual(
    [...new Set(stages)],
    ['prepare', 'download', 'elevation', 'contour', 'vector', 'omap'],
  );

  // 取得レポート
  assert.equal(report.gsi.loggedIn, true);
  assert.deepEqual(report.gsi.downloadedFiles, [
    'FG-GML-544010-ALL-20260701.zip',
    'FG-GML-544010-DEM5A-20250620.zip',
  ]);
  assert.equal(report.gsi.failureCount, 0);
  assert.equal(report.gsi.questionnairePosted, true);
  assert.equal(report.gsi.demGridCount, 1);
  // 種別未指定でも、実際に使った DEM 種別はレポートに残る
  assert.equal(report.gsi.demTypeRequested, null);
  assert.deepEqual(report.gsi.demTypesUsed, ['DEM5A']);
  assert.equal(report.demNote, null);

  // ダウンロードした基本項目が変換されている（建物 BldL 2 + BldA 1）
  assert.equal(report.objectCounts['521'], 3);
  assert.ok(report.files.some((f) => f.entry === 'FG-GML-544010-BldL-20260701.xml'));
  assert.ok(report.files.some((f) => f.kind === 'DEM' && f.meshCode === '54401000'));

  // DEM を取得した場合はタイルを使わず、等高線は DEM ファイル由来のみ
  assert.equal(counter.count, 0);
  assert.equal(report.elevation, null);
  assert.equal(report.tileContourCount, 0);
  assert.ok(report.demFileContourCount > 0, 'DEM 由来の等高線がある');

  assert.match(xml, /<projected_crs id="EPSG">/);
});

test('統合（DEM種別選択）: 1m 選択で DEM1A を取得し、レポートに実使用種別が残る', async () => {
  const counter = { count: 0 };
  const { report } = await generateFromRect({
    rect: RECT,
    scale: 10000,
    contourInterval: 5,
    inputFiles: [],
    demType: 'DEM1A',
    fetchTile: makeCountingTileFetcher(counter),
    gsiDownload: { client: createApiMock({ login: true, demTypes: ['DEM1A', 'DEM5A'] }) },
  });
  assert.equal(report.demTypeRequested, 'DEM1A');
  assert.equal(report.gsi.demTypeRequested, 'DEM1A');
  assert.deepEqual(report.gsi.demTypesUsed, ['DEM1A']);
  assert.deepEqual(report.gsi.downloadedFiles, [
    'FG-GML-544010-ALL-20260701.zip',
    'FG-GML-544010-DEM1A-20250620.zip',
  ]);
  assert.equal(report.gsi.demGridCount, 1);
  assert.equal(report.demNote, null);
  // DEM を取得したのでタイルは使わない
  assert.equal(counter.count, 0);
  assert.ok(report.demFileContourCount > 0);
});

test('統合（DEM種別選択）: 1m 選択で DEM1A が無ければタイル経路に落ち、注記が出る', async () => {
  const counter = { count: 0 };
  const { report } = await generateFromRect({
    rect: RECT,
    inputFiles: [],
    demType: 'DEM1A',
    fetchTile: makeCountingTileFetcher(counter),
    gsiDownload: { client: createApiMock({ login: true, demTypes: ['DEM5A'] }) },
  });
  assert.equal(report.demTypeRequested, 'DEM1A');
  assert.deepEqual(report.gsi.demTypesUsed, []);
  assert.equal(report.gsi.demGridCount, 0);
  // DEM が見つからなかったことは警告に残る
  assert.ok(report.warnings.some((w) => w.includes('DEM が見つかりませんでした')));
  // フォールバックとして標高タイル（DEM5A）から生成し、選択との食い違いを注記する
  assert.ok(counter.count > 0);
  assert.equal(report.elevation.datasetLabel, 'DEM5A');
  assert.ok(report.demNote);
  assert.match(report.demNote, /1m（高精度）/);
  assert.match(report.demNote, /標高タイル（DEM5A）/);
});

test('統合（DEM種別選択）: 10m 選択で DEM10B を取得する', async () => {
  const counter = { count: 0 };
  const { report } = await generateFromRect({
    rect: RECT,
    inputFiles: [],
    demType: 'DEM10B',
    fetchTile: makeCountingTileFetcher(counter),
    gsiDownload: { client: createApiMock({ login: true, demTypes: ['DEM5A', 'DEM10B'] }) },
  });
  assert.equal(report.demTypeRequested, 'DEM10B');
  assert.deepEqual(report.gsi.demTypesUsed, ['DEM10B']);
  assert.equal(report.demNote, null);
  assert.equal(counter.count, 0);
});

test('統合（DEM種別選択）: 未ログインで 1m 選択ならタイル経路との食い違いが注記される', async () => {
  const counter = { count: 0 };
  const { report } = await generateFromRect({
    rect: RECT,
    inputFiles: [],
    demType: 'DEM1A',
    fetchTile: makeCountingTileFetcher(counter),
    gsiDownload: { client: createApiMock({ login: false }) },
  });
  assert.equal(report.gsi.loggedIn, false);
  assert.equal(report.elevation.datasetLabel, 'DEM5A');
  assert.ok(report.demNote);
  assert.match(report.demNote, /1m（高精度）/);
});

test('統合（地理院取得）: 未ログインなら警告してタイル経路で生成する', async () => {
  const stages = [];
  const counter = { count: 0 };
  const { report } = await generateFromRect(
    {
      rect: RECT,
      inputFiles: [],
      fetchTile: makeCountingTileFetcher(counter),
      gsiDownload: { client: createApiMock({ login: false }) },
    },
    (p) => stages.push(p.stage),
  );
  assert.deepEqual(
    [...new Set(stages)],
    ['prepare', 'download', 'elevation', 'contour', 'vector', 'omap'],
  );
  assert.equal(report.gsi.loggedIn, false);
  assert.deepEqual(report.gsi.downloadedFiles, []);
  assert.ok(report.warnings.some((w) => w.includes('ログインしていないため')));
  // フォールバックとして標高タイルから等高線が生成される
  assert.ok(counter.count > 0);
  assert.ok(report.tileContourCount > 0);
});
