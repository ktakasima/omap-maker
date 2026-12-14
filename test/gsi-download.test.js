'use strict';
// 地理院ダウンロードサービス API クライアントの単体テスト。
// fetch をモックに差し替える（ネットワーク非依存、認証情報は扱わない）。
// モックの応答形式は、公式 JS 資産の解析と未ログインでの実地確認
// （2026-12-09）に基づく。
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createGsiClient,
  downloadGsiFiles,
  QUESTIONNAIRE_FIELDS,
  QUESTIONNAIRE_PRESET,
  LOGIN_PAGE_URL,
  BLANK_PAGE_URL,
  DEM_TYPE_SELECTIONS,
  DEFAULT_DEM_TYPE,
  demTypePriorityForSelection,
} = require('../src/gsi-download');

function jsonResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return obj; },
    async text() { return JSON.stringify(obj); },
    async arrayBuffer() {
      return new TextEncoder().encode(JSON.stringify(obj)).buffer;
    },
  };
}

function errorResponse(status) {
  return {
    ok: false,
    status,
    async json() { throw new Error('empty body'); },
    async text() { return ''; },
    async arrayBuffer() { return new ArrayBuffer(0); },
  };
}

/** HTTP 200 だがボディが空（json() が失敗する）応答。 */
function emptyOkResponse() {
  return {
    ok: true,
    status: 200,
    async json() { throw new Error('empty body'); },
    async text() { return ''; },
    async arrayBuffer() { return new ArrayBuffer(0); },
  };
}

const envelope = (results, extra = {}) => ({
  result: { status: 'success', message: '' },
  results,
  ...extra,
});

const BASE_ITEM = {
  id: 101,
  place_code: '544010',
  type_code: 'ALL',
  file_name: 'FG-GML-544010-ALL-20260701.zip',
  file_size_kbyte: 100,
};
const DEM5A_ITEM = {
  id: 102,
  place_code: '544010',
  type_code: 'DEM5A',
  file_name: 'FG-GML-544010-DEM5A-20250620.zip',
  file_size_kbyte: 50,
};
const DEM10B_ITEM = {
  id: 103,
  place_code: '544010',
  type_code: 'DEM10B',
  file_name: 'FG-GML-544010-DEM10B-20161001.zip',
  file_size_kbyte: 10,
};
const DEM1A_ITEM = {
  id: 104,
  place_code: '544010',
  type_code: 'DEM1A',
  file_name: 'FG-GML-544010-DEM1A-20250620.zip',
  file_size_kbyte: 5000,
};

/** 公式 API のモックサーバー。呼び出しを記録する。 */
function createMockServer(opts = {}) {
  const calls = [];
  const state = {
    login: opts.login !== false,
    questionnaireApplied: !!opts.questionnaireApplied,
    baseItems: opts.baseItems !== undefined ? opts.baseItems : [BASE_ITEM],
    demItems: opts.demItems !== undefined ? opts.demItems : { DEM5A: [DEM5A_ITEM] },
    downloads: opts.downloads !== undefined
      ? opts.downloads
      : { 101: Buffer.from('BASEZIP'), 102: Buffer.from('DEMZIP') },
    downloadStatus: opts.downloadStatus || {},
    questionnairePosts: [],
    basketAdds: [],
  };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    calls.push({ url, method, headers: init.headers || {}, body: init.body });
    const p = u.pathname;
    if (p.endsWith('/isLogin')) {
      return jsonResponse(envelope(state.login ? { login: true, userId: 'test-user' } : { login: false }));
    }
    if (p.endsWith('/base/latest')) {
      const meshes = (u.searchParams.get('mesh_codes') || '').split(',');
      return jsonResponse(envelope(state.baseItems.filter((i) => meshes.includes(i.place_code))));
    }
    if (p.endsWith('/dem/latest')) {
      const type = u.searchParams.get('type_codes');
      const meshes = (u.searchParams.get('mesh_codes') || '').split(',');
      return jsonResponse(envelope((state.demItems[type] || []).filter((i) => meshes.includes(i.place_code))));
    }
    if (p.endsWith('/baskets') && method === 'PUT') {
      state.basketAdds.push(u.searchParams.get('id'));
      return jsonResponse(envelope([], {
        resultset: { count: 0, total_count: 0, limit: 1000, offset: 0 },
      }));
    }
    if (p.endsWith('/baskets') && method === 'GET') {
      return jsonResponse(envelope([], {
        resultset: { count: 0, total_count: 0, limit: 1000, offset: 0 },
      }));
    }
    if (p.endsWith('/questionnaire/status')) {
      // opts.questionnaireStatusResults で results の形を差し替え可能。
      // '__NO_RESULTS__' は results キー自体が無い応答を表す。
      if ('questionnaireStatusResults' in opts) {
        if (opts.questionnaireStatusResults === '__NO_RESULTS__') {
          return jsonResponse({ result: { status: 'success', message: '' } });
        }
        return jsonResponse(envelope(opts.questionnaireStatusResults));
      }
      return jsonResponse(envelope(state.questionnaireApplied));
    }
    if (p.endsWith('/questionnaire') && method === 'POST') {
      state.questionnairePosts.push(init.body);
      // opts.questionnairePostBehavior で送信応答の形を差し替え可能。
      // 実応答には results キーが無い形がある（2026-12-14 実機で確認）。
      const behavior = opts.questionnairePostBehavior || 'ok';
      if (behavior === 'httpError') return errorResponse(500);
      if (behavior === 'apiError') {
        return jsonResponse({ result: { status: 'error', message: 'アンケートを記録できませんでした' } });
      }
      state.questionnaireApplied = true;
      if (behavior === 'noResults') {
        return jsonResponse({ result: { status: 'success', message: '' } });
      }
      if (behavior === 'empty') return emptyOkResponse();
      return jsonResponse(envelope(true));
    }
    const dm = p.match(/\/download\/file\/(\d+)$/);
    if (dm) {
      const id = dm[1];
      if (state.downloadStatus[id]) return errorResponse(state.downloadStatus[id]);
      const buf = state.downloads[id];
      if (!buf) return errorResponse(404);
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
    return errorResponse(404);
  };
  return { fetchImpl, calls, state };
}

function makeClient(server) {
  return createGsiClient({
    fetchImpl: server.fetchImpl,
    getCsrfToken: async () => 'csrf-token-xyz',
  });
}

test('定数: ログイン URL は blank ページを next に持ち、プリセットは測量のみ', () => {
  assert.ok(LOGIN_PAGE_URL.startsWith('https://service.gsi.go.jp/kiban/app/api/Login?next='));
  assert.ok(LOGIN_PAGE_URL.includes(encodeURIComponent(BLANK_PAGE_URL)));
  assert.equal(QUESTIONNAIRE_FIELDS.length, 10);
  const names = QUESTIONNAIRE_FIELDS.map((f) => f.name);
  assert.deepEqual(Object.keys(QUESTIONNAIRE_PRESET).sort(), [...names].sort());
  assert.equal(QUESTIONNAIRE_PRESET.purpose_survey, true);
  for (const n of names) {
    if (n !== 'purpose_survey') assert.equal(QUESTIONNAIRE_PRESET[n], false, n);
  }
  assert.equal(QUESTIONNAIRE_FIELDS.find((f) => f.name === 'purpose_survey').label, '測量・地質調査');
});

test('getLoginState: ログイン中／未ログイン／形式不正', async () => {
  const s1 = createMockServer({ login: true });
  assert.deepEqual(await makeClient(s1).getLoginState(), { login: true, userId: 'test-user' });
  const s2 = createMockServer({ login: false });
  assert.deepEqual(await makeClient(s2).getLoginState(), { login: false });
  const bad = createGsiClient({
    fetchImpl: async () => jsonResponse(envelope({ login: 'yes' })),
    getCsrfToken: async () => '',
  });
  await assert.rejects(() => bad.getLoginState(), /ログイン情報を取得できませんでした/);
});

test('searchBaseLatest: URL のクエリと結果', async () => {
  const server = createMockServer();
  const client = makeClient(server);
  const items = await client.searchBaseLatest(['544010', '544011']);
  assert.equal(items.length, 1);
  assert.equal(items[0].file_name, 'FG-GML-544010-ALL-20260701.zip');
  const call = server.calls.find((c) => c.url.includes('/base/latest'));
  const u = new URL(call.url);
  assert.equal(u.searchParams.get('type_codes'), 'ALL');
  assert.equal(u.searchParams.get('mesh_codes'), '544010,544011');
});

test('addToBasket: PUT で CSRF ヘッダと id クエリを送る', async () => {
  const server = createMockServer();
  const client = makeClient(server);
  await client.addToBasket(101);
  const call = server.calls.find((c) => c.method === 'PUT');
  assert.ok(call.url.endsWith('/baskets?id=101'));
  assert.equal(call.headers['X-CSRFToken'], 'csrf-token-xyz');
  assert.deepEqual(server.state.basketAdds, ['101']);
});

test('postQuestionnaire: FormData で10項目を "true"/"false" で送る', async () => {
  const server = createMockServer();
  const client = makeClient(server);
  await client.postQuestionnaire();
  const call = server.calls.find((c) => c.method === 'POST');
  assert.ok(call.url.endsWith('/questionnaire'));
  assert.equal(call.headers['X-CSRFToken'], 'csrf-token-xyz');
  assert.ok(call.body instanceof FormData);
  assert.equal(call.body.get('purpose_survey'), 'true');
  for (const f of QUESTIONNAIRE_FIELDS) {
    if (f.name !== 'purpose_survey') assert.equal(call.body.get(f.name), 'false', f.name);
  }
});

test('isQuestionnaireApplied: 公式 JS の truthiness 解釈に合わせる', () => {
  const client = makeClient(createMockServer());
  // boolean／既知フラグ（従来から対応していた形）
  assert.equal(client.isQuestionnaireApplied(true), true);
  assert.equal(client.isQuestionnaireApplied(false), false);
  assert.equal(client.isQuestionnaireApplied({ applied: true }), true);
  assert.equal(client.isQuestionnaireApplied({ answered: true }), true);
  assert.equal(client.isQuestionnaireApplied({ applied: false }), false);
  assert.equal(client.isQuestionnaireApplied({ answered: 'true' }), true);
  // 公式 JS は results をそのまま真偽判定に使うため、それ以外の形も
  // truthiness で解釈する（2026-12-14 公式 JS 再解析に基づく）
  assert.equal(client.isQuestionnaireApplied('true'), true);
  assert.equal(client.isQuestionnaireApplied('false'), false);
  assert.equal(client.isQuestionnaireApplied(''), false);
  assert.equal(client.isQuestionnaireApplied(1), true);
  assert.equal(client.isQuestionnaireApplied(0), false);
  assert.equal(client.isQuestionnaireApplied(['2026-01-01']), true);
  assert.equal(client.isQuestionnaireApplied([]), false);
  // キーはあるが既知フラグでないオブジェクト（回答日時のみ等）も、
  // 公式の truthiness では回答済みになる
  assert.equal(client.isQuestionnaireApplied({ answer_date: '2026-01-01' }), true);
  assert.equal(client.isQuestionnaireApplied(null), false);
  assert.equal(client.isQuestionnaireApplied(undefined), false);
  assert.equal(client.isQuestionnaireApplied({}), false);
});

test('postQuestionnaire: results キーが無い応答でも成功する（実機の実応答形）', async () => {
  const server = createMockServer({ questionnairePostBehavior: 'noResults' });
  const client = makeClient(server);
  const r = await client.postQuestionnaire();
  assert.equal(r, undefined);
  assert.equal(server.state.questionnairePosts.length, 1);
});

test('postQuestionnaire: 空ボディ 200 でも成功する', async () => {
  const server = createMockServer({ questionnairePostBehavior: 'empty' });
  const client = makeClient(server);
  const r = await client.postQuestionnaire();
  assert.equal(r, undefined);
});

test('postQuestionnaire: 明示的な API エラーと HTTP エラーは失敗にする', async () => {
  const s1 = createMockServer({ questionnairePostBehavior: 'apiError' });
  await assert.rejects(() => makeClient(s1).postQuestionnaire(), /アンケートを記録できませんでした/);
  const s2 = createMockServer({ questionnairePostBehavior: 'httpError' });
  await assert.rejects(
    () => makeClient(s2).postQuestionnaire(),
    (e) => e.status === 500,
  );
});

test('getQuestionnaireStatus: results キーが無い応答でも投げず undefined を返す', async () => {
  const server = createMockServer({ questionnaireStatusResults: '__NO_RESULTS__' });
  const client = makeClient(server);
  assert.equal(await client.getQuestionnaireStatus(), undefined);
  assert.equal(client.isQuestionnaireApplied(await client.getQuestionnaireStatus()), false);
});

test('downloadFile: バイト列を返し、428 は専用エラーになる', async () => {
  const server = createMockServer();
  const client = makeClient(server);
  const buf = await client.downloadFile(101);
  assert.equal(buf.toString(), 'BASEZIP');
  const s2 = createMockServer({ downloadStatus: { 101: 428 } });
  await assert.rejects(
    () => makeClient(s2).downloadFile(101),
    (e) => e.status === 428 && e.code === 'PRECONDITION' && /428/.test(e.message),
  );
});

test('downloadGsiFiles: ログイン済みの全フロー（検索→追加→アンケート→DL）', async () => {
  const server = createMockServer();
  const client = makeClient(server);
  const r = await downloadGsiFiles(client, { meshCodes2: ['544010'] });
  assert.equal(r.loggedIn, true);
  assert.equal(r.userId, 'test-user');
  assert.deepEqual(r.failures, []);
  assert.deepEqual(
    r.files.map((f) => f.name),
    ['FG-GML-544010-ALL-20260701.zip', 'FG-GML-544010-DEM5A-20250620.zip'],
  );
  assert.equal(r.files[0].data.toString(), 'BASEZIP');
  assert.deepEqual(server.state.basketAdds, ['101', '102']);
  assert.equal(server.state.questionnairePosts.length, 1);
  assert.equal(r.questionnairePosted, true);
  // アンケート送信後にダウンロードしている（順序の確認）
  const postIdx = server.calls.findIndex(
    (c) => c.method === 'POST' && new URL(c.url).pathname.endsWith('/questionnaire'),
  );
  const dlIdx = server.calls.findIndex((c) => new URL(c.url).pathname.includes('/download/file/'));
  assert.ok(postIdx >= 0 && dlIdx > postIdx);
});

test('downloadGsiFiles: アンケート回答済みなら送信しない', async () => {
  const server = createMockServer({ questionnaireApplied: true });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.equal(server.state.questionnairePosts.length, 0);
  assert.equal(r.questionnairePosted, false);
  assert.equal(r.files.length, 2);
});

test('downloadGsiFiles: status がオブジェクト形の回答済みでも送信しない', async () => {
  const server = createMockServer({
    questionnaireStatusResults: { answer_date: '2026-07-01T00:00:00+09:00' },
  });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.equal(server.state.questionnairePosts.length, 0);
  assert.equal(r.questionnairePosted, false);
  assert.deepEqual(r.failures, []);
  assert.equal(r.files.length, 2);
});

test('downloadGsiFiles: 送信応答に results が無くても警告にせず取得まで進む', async () => {
  // 2026-12-14 実機で出た警告の再現条件: 送信は受理されたのに応答形式の
  // 厳格チェックで失敗扱いになっていた
  const server = createMockServer({ questionnairePostBehavior: 'noResults' });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.equal(r.questionnairePosted, true);
  assert.ok(!r.failures.some((f) => f.kind === 'questionnaire'));
  assert.deepEqual(r.failures, []);
  assert.equal(r.files.length, 2);
});

test('downloadGsiFiles: 送信が本当に失敗したら questionnaire の失敗が残る', async () => {
  const server = createMockServer({ questionnairePostBehavior: 'apiError' });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.equal(r.questionnairePosted, false);
  assert.ok(r.failures.some((f) => f.kind === 'questionnaire'));
});

test('downloadGsiFiles: 未ログインなら検索以降を一切呼ばない', async () => {
  const server = createMockServer({ login: false });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.equal(r.loggedIn, false);
  assert.equal(r.files.length, 0);
  assert.equal(server.calls.length, 1);
  assert.ok(server.calls[0].url.endsWith('/isLogin'));
});

test('downloadGsiFiles: DEM は種別優先順にフォールバックする', async () => {
  const server = createMockServer({
    demItems: { DEM10B: [DEM10B_ITEM] },
    downloads: { 101: Buffer.from('BASEZIP'), 103: Buffer.from('DEM10ZIP') },
  });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.deepEqual(r.failures, []);
  assert.deepEqual(
    r.files.map((f) => f.name),
    ['FG-GML-544010-ALL-20260701.zip', 'FG-GML-544010-DEM10B-20161001.zip'],
  );
  const demSearchTypes = server.calls
    .filter((c) => c.url.includes('/dem/latest'))
    .map((c) => new URL(c.url).searchParams.get('type_codes'));
  assert.deepEqual(demSearchTypes, ['DEM5A', 'DEM5B', 'DEM5C', 'DEM10B']);
});

test('demTypePriorityForSelection: 選択キー→検索優先順の対応', () => {
  // キーは公式 API の dem/latest の type_codes（DEM1A=1m／DEM5A=5m／DEM10B=10m）
  assert.deepEqual(Object.keys(DEM_TYPE_SELECTIONS).sort(), ['DEM10B', 'DEM1A', 'DEM5A']);
  assert.equal(DEM_TYPE_SELECTIONS.DEM1A.label, '1m（高精度）');
  assert.equal(DEM_TYPE_SELECTIONS.DEM5A.label, '5m（標準）');
  assert.equal(DEM_TYPE_SELECTIONS.DEM10B.label, '10m（軽量）');
  assert.equal(DEFAULT_DEM_TYPE, 'DEM5A');
  // 1m と 10m はその種別のみ、5m は従来の既定優先順（5m系→10m）
  assert.deepEqual(demTypePriorityForSelection('DEM1A'), ['DEM1A']);
  assert.deepEqual(demTypePriorityForSelection('DEM5A'), ['DEM5A', 'DEM5B', 'DEM5C', 'DEM10B']);
  assert.deepEqual(demTypePriorityForSelection('DEM10B'), ['DEM10B']);
  // 未指定・未知のキーは既定（5m）に倒す
  assert.deepEqual(demTypePriorityForSelection(undefined), ['DEM5A', 'DEM5B', 'DEM5C', 'DEM10B']);
  assert.deepEqual(demTypePriorityForSelection('DEM99Z'), ['DEM5A', 'DEM5B', 'DEM5C', 'DEM10B']);
});

test('downloadGsiFiles: 1m 選択では DEM1A のみを検索する', async () => {
  const server = createMockServer({
    demItems: { DEM1A: [DEM1A_ITEM], DEM5A: [DEM5A_ITEM] },
    downloads: { 101: Buffer.from('BASEZIP'), 104: Buffer.from('DEM1AZIP') },
  });
  const r = await downloadGsiFiles(makeClient(server), {
    meshCodes2: ['544010'],
    demTypePriority: demTypePriorityForSelection('DEM1A'),
  });
  assert.deepEqual(r.failures, []);
  assert.deepEqual(
    r.files.map((f) => f.name),
    ['FG-GML-544010-ALL-20260701.zip', 'FG-GML-544010-DEM1A-20250620.zip'],
  );
  const demSearchTypes = server.calls
    .filter((c) => c.url.includes('/dem/latest'))
    .map((c) => new URL(c.url).searchParams.get('type_codes'));
  assert.deepEqual(demSearchTypes, ['DEM1A']);
});

test('downloadGsiFiles: 1m 選択で DEM1A が無ければ失敗として残る（他種別に倒さない）', async () => {
  const server = createMockServer({
    demItems: { DEM5A: [DEM5A_ITEM] },
    downloads: { 101: Buffer.from('BASEZIP'), 102: Buffer.from('DEMZIP') },
  });
  const r = await downloadGsiFiles(makeClient(server), {
    meshCodes2: ['544010'],
    demTypePriority: demTypePriorityForSelection('DEM1A'),
  });
  assert.deepEqual(r.files.map((f) => f.name), ['FG-GML-544010-ALL-20260701.zip']);
  const demFailure = r.failures.find((f) => f.kind === 'dem');
  assert.ok(demFailure);
  assert.match(demFailure.error, /種別 DEM1A/);
});

test('downloadGsiFiles: 10m 選択では DEM10B のみを検索する', async () => {
  const server = createMockServer({
    demItems: { DEM5A: [DEM5A_ITEM], DEM10B: [DEM10B_ITEM] },
    downloads: { 101: Buffer.from('BASEZIP'), 103: Buffer.from('DEM10ZIP') },
  });
  const r = await downloadGsiFiles(makeClient(server), {
    meshCodes2: ['544010'],
    demTypePriority: demTypePriorityForSelection('DEM10B'),
  });
  assert.deepEqual(r.failures, []);
  assert.deepEqual(
    r.files.map((f) => f.name),
    ['FG-GML-544010-ALL-20260701.zip', 'FG-GML-544010-DEM10B-20161001.zip'],
  );
  const demSearchTypes = server.calls
    .filter((c) => c.url.includes('/dem/latest'))
    .map((c) => new URL(c.url).searchParams.get('type_codes'));
  assert.deepEqual(demSearchTypes, ['DEM10B']);
});

test('downloadGsiFiles: 見つからないメッシュと DL 失敗は failures に残る', async () => {
  const server = createMockServer({
    baseItems: [],
    demItems: {},
    downloads: {},
  });
  const r = await downloadGsiFiles(makeClient(server), { meshCodes2: ['544010'] });
  assert.equal(r.files.length, 0);
  assert.ok(r.failures.some((f) => f.kind === 'base' && f.mesh === '544010'));
  assert.ok(r.failures.some((f) => f.kind === 'dem' && f.mesh === '544010'));

  const s2 = createMockServer({ downloadStatus: { 102: 500 } });
  const r2 = await downloadGsiFiles(makeClient(s2), { meshCodes2: ['544010'] });
  assert.equal(r2.files.length, 1);
  assert.equal(r2.files[0].name, 'FG-GML-544010-ALL-20260701.zip');
  assert.ok(
    r2.failures.some(
      (f) => f.kind === 'download' && f.fileName === 'FG-GML-544010-DEM5A-20250620.zip',
    ),
  );
});
