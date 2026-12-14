'use strict';
/**
* 国土地理院 基盤地図情報ダウンロードサービス（https://service.gsi.go.jp/kiban/）
* の Web API クライアントと、矩形ぶんのファイル取得オーケストレーション。
*
*
* エンドポイントとリクエスト形式は、サービスの公開ページが読み込む公式 JS
* 資産（contents/screen/basismap/js/map_e.js 等）のエンドポイント対応表と
* 呼び出しコードから特定した。さらに、未ログインで実行できる範囲は実際に
* API を呼んで応答形式を確認した（isLogin、base/types、dem/types、
* base/latest、dem/latest、baskets の GET、questionnaire/status と
* download/file が未ログインでは HTTP 428 になること）。
* アンケートについては 2026-12-14 に公式 JS を再取得して精査した:
* 公式 JS は status／送信とも応答の `.results` を取り出すだけで、
* HTTP ステータスも `result.status` も検証せず、状態は results の
* truthiness で「回答済み」を判定し、送信は例外が出なければ成功として
* 扱う（戻り値は未使用）。実機運用で POST の応答に results キーが無い
* 形が返り、当アプリの厳格な形式チェックが誤って失敗扱いしたため、
* アンケート系だけは公式 JS と同じ寛容な扱いにしてある（詳細は
* requestJson の requireResults と isQuestionnaireApplied のコメント）。
* ログインが必要な部分（バスケット追加の永続化、ダウンロード実行）は
* 実アカウントでの確認がまだのため、TODO に残してある。
*
*
* このモジュールは認証情報を一切扱わない。ログインは Electron の専用
* ウィンドウで公式ログインページを開き、利用者本人が ID／パスワードを
* 入力する（main.js 側）。ここでは、そのセッション（Cookie）を使う
* fetch 実装を注入して API を呼ぶだけである。通信先は国土地理院のみ。
*
*
* - 応答の包み: { result: { status: "success", message}, results:...}
* - 検索は未ログインでも可能。ダウンロード実行にはログインと
* 利用目的アンケートの送信が前提で、未達の場合は HTTP 428 が返る
* - 基本項目は type_codes=ALL で 2次メッシュ単位の全項目 ZIP が返る
* - DEM も dem/latest に 2次メッシュコードを渡すと、2次メッシュ単位の
* ZIP（FG-GML-<2次>-DEM5A-<日付>.zip 等）が返る（実地確認済み。
* ZIP の中身が3次メッシュ別 XML であることは未ログインでは未確認）
* - バスケット（ダウンロードリスト）への追加は PUT baskets?id=<id>、
* CSRF トークンは csrftoken Cookie の値を X-CSRFToken ヘッダで送る
* - 個別ダウンロードは GET download/file/<id>（検索結果の id を使う。
* 公式 UI も検索結果から直接ダウンロードできる）
*/

const ORIGIN = 'https://service.gsi.go.jp';
const API_BASE = `${ORIGIN}/kiban/app/api/`;
const BLANK_PAGE_URL = `${ORIGIN}/kiban/app/blank/`;
/** 公式ログインウィンドウで開く URL（認証後に blank ページへ戻る）。 */
const LOGIN_PAGE_URL = `${API_BASE}Login?next=${encodeURIComponent(BLANK_PAGE_URL)}`;

/**
* 利用目的アンケートの選択肢（公式 JS の送信フィールドと表示ラベルの対応）。
* 注意: バスケットページの HTML には purpose_env（環境）のチェックボックスと
* purpose_other_text（その他・自由記述）の入力欄も存在するが、公式 JS の
* 送信オブジェクトには含まれていないことを確認した（2026-12-09）。
* そのため送信は公式 JS と同じ下記10項目で行う。詳細は TODO 参照。
*/
const QUESTIONNAIRE_FIELDS = [
{ name: 'purpose_survey', label: '測量・地質調査'},
{ name: 'purpose_city', label: '都市・建設・建築'},
{ name: 'purpose_river', label: '河川砂防海岸'},
{ name: 'purpose_traffic', label: '交通'},
{ name: 'purpose_agri', label: '農林・環境'},
{ name: 'purpose_disaster', label: '防災'},
{ name: 'purpose_edu', label: '教育・研究'},
{ name: 'purpose_dev', label: 'システム開発'},
{ name: 'purpose_koho', label: '広報'},
{ name: 'purpose_other', label: 'その他（上記以外）'},
];

/**
* アンケートの自動回答プリセット。
* 「測量・地質調査」のみ true とする。オリエンテーリング地図作成は測量行為に
* 最も近いためこの選択肢を選んだが、**利用者の最終判断待ち**である
* （README／TODO に明記。変更する場合はこの定数を書き換える）。
*/
const QUESTIONNAIRE_PRESET = Object.freeze({
purpose_survey: true,
purpose_city: false,
purpose_river: false,
purpose_traffic: false,
purpose_agri: false,
purpose_disaster: false,
purpose_edu: false,
purpose_dev: false,
purpose_koho: false,
purpose_other: false,
});

/** 基本項目の検索に使う種別コード（全項目 ZIP）。 */
const BASE_TYPE_ALL = 'ALL';

/**
* DEM の種別優先順（先に見つかった種別をメッシュごとに採用する）。
* 5m 系（航空レーザ／写真測量）を優先し、無ければ 10m に落とす。
* DEM1A は1ファイルが非常に大きく処理性能の検証が済んでいないため
* 既定には含めない（設定で「1m」を選んだ場合のみ検索する。TODO #9）。
*/
const DEFAULT_DEM_TYPE_PRIORITY = ['DEM5A', 'DEM5B', 'DEM5C', 'DEM10B'];

/**
* 設定画面の DEM 種別セレクタの選択肢。キーは代表種別コードで、
* 公式 API の dem/latest の type_codes に対応する（種別コードは
* dem/types の一覧と実ファイル名 FG-GML-<2次>-DEM5A-<日付>.zip 等で
* 確認済み。DEM1A＝1m、DEM5A＝5m、DEM10B＝10m）。
* priority は downloadGsiFiles の demTypePriority として使う:
* - 1m（DEM1A）: 1m DEM は独立した高精度製品のため DEM1A のみ。
*   見つからないメッシュは失敗として記録され、DEM が1件も無ければ
*   パイプライン側が標高タイル経路へフォールバックする
* - 5m（DEM5A）: 従来の既定と同じ優先順（5m 系→10m）
* - 10m（DEM10B）: DEM10B のみ
*/
const DEM_TYPE_SELECTIONS = Object.freeze({
  DEM1A: Object.freeze({ label: '1m（高精度）', priority: Object.freeze(['DEM1A']) }),
  DEM5A: Object.freeze({ label: '5m（標準）', priority: DEFAULT_DEM_TYPE_PRIORITY }),
  DEM10B: Object.freeze({ label: '10m（軽量）', priority: Object.freeze(['DEM10B']) }),
});

/** DEM 種別の既定の選択（5m）。 */
const DEFAULT_DEM_TYPE = 'DEM5A';

/**
 * DEM 種別の選択キー → 検索の優先順。未知のキーは既定（5m）に倒す。
 * @param {string} [selection] 'DEM1A' | 'DEM5A' | 'DEM10B'
 * @returns {string[]} demTypePriority として使える配列（コピー）
 */
function demTypePriorityForSelection(selection) {
  const sel = DEM_TYPE_SELECTIONS[selection] || DEM_TYPE_SELECTIONS[DEFAULT_DEM_TYPE];
  return [...sel.priority];
}

function httpError(status, path) {
const e = new Error(
status === 428
? `前提条件を満たしていません（HTTP 428: ${path}）。ログインまたは利用目的アンケートが未完了の可能性があります`
: `HTTP ${status}（${path}）`,
);
e.status = status;
e.code = status === 428? 'PRECONDITION': 'HTTP';
return e;
}

/**
 * API クライアントを作る。
 * @param {object} deps
 * @param {(url:string, init:object)=>Promise<object>} [deps.fetchImpl]
 *   fetch 互換の実装（戻り値は ok/status/json()/text()/arrayBuffer() を持つこと）。
 *   Electron では session.fetch（セッションの Cookie を使う）を注入する。
 *   省略時は Node の global fetch（Cookie は付かないので、実サービスでは
 *   ログイン状態にならない。テスト・調査用）。
 * @param {()=>Promise<string>|string} [deps.getCsrfToken]
 *   csrftoken Cookie の値を返す関数（Electron では session.cookies から読む）。
 * @param {string} [deps.baseUrl] API ベース URL（末尾スラッシュ付き）。
 */
function createGsiClient(deps = {}) {
  const baseUrl = deps.baseUrl || API_BASE;
  const fetchImpl =
    deps.fetchImpl ||
    (async (url, init) => {
      if (typeof fetch !== 'function') throw new Error('fetch が利用できません');
      return fetch(url, init);
    });
  const getCsrfToken = deps.getCsrfToken || (async () => '');

  async function csrfToken() {
    let token = await getCsrfToken();
    if (!token) {
      // Cookie がまだ無い場合は、軽い GET でセッションに Cookie を付けてもらう
      try {
        await rawRequest('isLogin', { method: 'GET' });
        token = await getCsrfToken();
      } catch (e) {
        /* トークン無しで続行し、サーバー側の応答で判断する */
      }
    }
    return token || '';
  }

  async function rawRequest(path, init = {}) {
    const { csrf, ...rest } = init;
    const headers = { ...(rest.headers || {}) };
    if (csrf) {
      const token = await csrfToken();
      if (token) headers['X-CSRFToken'] = token;
    }
    return fetchImpl(baseUrl + path, { ...rest, headers });
  }

  /**
   * JSON 応答を包みごと検証して返す。
   * @param {object} [opts]
   * @param {boolean} [opts.requireResults=true] 応答 JSON に results キーが
   *   無いことを形式エラーとするか。アンケート系（questionnaire/status と
   *   POST questionnaire）は公式 JS 自身が results の有無を検証しておらず、
   *   実応答にも results キーが無い形がある（2026-12-14 実機で確認）ため、
   *   false を指定する。その場合でも HTTP エラーと、包みの result.status が
   *   'success' 以外の明示的な API エラーは失敗として投げる。
   */
  async function requestJson(path, init = {}, opts = {}) {
    const requireResults = opts.requireResults !== false;
    const res = await rawRequest(path, init);
    let json = null;
    try {
      json = await res.json();
    } catch (e) {
      /* 空ボディ（428 等）では null のまま */
    }
    if (!res.ok) throw httpError(res.status, path);
    if (json && json.result && json.result.status && json.result.status !== 'success') {
      throw new Error(json.result.message || `API がエラーを返しました（${path}）`);
    }
    if (requireResults && (!json || !('results' in json))) {
      throw new Error(`API の応答形式が想定と異なります（${path}）`);
    }
    return json;
  }

  const client = {
    /**
     * ログイン状態。公式 JS の検証規則に合わせ、results が
     * { login: boolean, userId?: string } の形であることを確認する。
     * @returns {Promise<{login: boolean, userId?: string}>}
     */
    async getLoginState() {
      const json = await requestJson('isLogin', { method: 'GET' });
      const r = json.results;
      const valid =
        r &&
        typeof r === 'object' &&
        typeof r.login === 'boolean' &&
        (!r.login || (typeof r.userId === 'string' && r.userId.length > 0));
      if (!valid) throw new Error('ログイン情報を取得できませんでした');
      return r.login ? { login: true, userId: r.userId } : { login: false };
    },

    /**
     * 基本項目（最新データ）を2次メッシュで検索する。
     * @param {string[]} meshCodes2 2次メッシュコード
     * @param {string} [typeCode='ALL'] 種別コード（ALL で全項目 ZIP）
     * @returns {Promise<Array>} 検索結果の item 配列
     *   （{id, file_name, place_code, type_code, file_size_kbyte, ...}）
     */
    async searchBaseLatest(meshCodes2, typeCode = BASE_TYPE_ALL) {
      if (!meshCodes2.length) return [];
      const q = `type_codes=${encodeURIComponent(typeCode)}&mesh_codes=${encodeURIComponent(meshCodes2.join(','))}`;
      const json = await requestJson(`base/latest?${q}`, { method: 'GET' });
      return Array.isArray(json.results) ? json.results : [];
    },

    /**
     * DEM（最新データ）を2次メッシュで検索する。2次メッシュ単位の
     * ZIP が返る（実地確認済み）。
     * @param {string[]} meshCodes2 2次メッシュコード
     * @param {string} typeCode DEM 種別（DEM1A/DEM5A/DEM5B/DEM5C/DEM10B 等）
     */
    async searchDemLatest(meshCodes2, typeCode) {
      if (!meshCodes2.length) return [];
      const q = `type_codes=${encodeURIComponent(typeCode)}&mesh_codes=${encodeURIComponent(meshCodes2.join(','))}`;
      const json = await requestJson(`dem/latest?${q}`, { method: 'GET' });
      return Array.isArray(json.results) ? json.results : [];
    },

    /** バスケット（ダウンロードリスト）の現在内容。 */
    async getBasket() {
      const json = await requestJson('baskets', { method: 'GET' });
      return {
        items: Array.isArray(json.results) ? json.results : [],
        total: json.resultset ? json.resultset.total_count : undefined,
      };
    },

    /** バスケットへ1件追加する（PUT baskets?id=<id>、CSRF ヘッダ付き）。 */
    async addToBasket(id) {
      const json = await requestJson(`baskets?id=${encodeURIComponent(String(id))}`, {
        method: 'PUT',
        csrf: true,
      });
      return json;
    },

    /**
     * 利用目的アンケートの回答状態（生の results を返す）。
     * 公式 JS は `.results` を取り出すだけで形式を検証しないため、
     * ここでも results キーの欠如や空ボディはエラーにせず、
     * 判定は isQuestionnaireApplied に委ねる。
     */
    async getQuestionnaireStatus() {
      const json = await requestJson(
        'questionnaire/status',
        { method: 'GET' },
        { requireResults: false },
      );
      return json ? json.results : undefined;
    },

    /**
     * アンケート回答状態の results が「回答済み」を表すかの判定。
     * 公式 JS は results をそのまま真偽値として使う（truthy なら
     * 回答済みとしてダイアログを出さない）ため、それに合わせる:
     * boolean／数値／文字列は真偽として解釈し、オブジェクトは
     * 既知の回答済みフラグ（applied 等）があればその値を優先し、
     * 無ければ「キーが1つでもあれば回答済み」（公式の truthiness と
     * 同じ）とする。空オブジェクト・null・undefined は未回答。
     * 判定を誤って回答済みに倒しても、その後のダウンロードが
     * HTTP 428 で失敗して failures に残るため、黙って欠けることはない。
     */
    isQuestionnaireApplied(results) {
      if (results === null || results === undefined) return false;
      if (typeof results === 'boolean') return results;
      if (typeof results === 'number') return results !== 0;
      if (typeof results === 'string') {
        const s = results.trim().toLowerCase();
        return s !== '' && s !== 'false' && s !== '0';
      }
      if (Array.isArray(results)) return results.length > 0;
      if (typeof results === 'object') {
        const flagKeys = [
          'applied',
          'answered',
          'is_applied',
          'is_answered',
          'isAnswered',
          'has_answered',
        ];
        for (const k of flagKeys) {
          if (k in results) return client.isQuestionnaireApplied(results[k]);
        }
        return Object.keys(results).length > 0;
      }
      return false;
    },

    /**
     * 利用目的アンケートを送信する。公式 JS と同じく、10項目の
     * boolean を FormData（"true"/"false" 文字列）で送る。
     * 公式 JS は送信応答の内容を一切検証せず（戻り値も未使用）、
     * 例外が出なければ成功として扱う。実応答には results キーが
     * 無い形があるため、ここでも results の有無は問わない。
     * 失敗として投げるのは HTTP エラーと、包みの result.status が
     * 'success' 以外の明示的な API エラーのみ（その場合は送信の
     * 成否が本当に不明／失敗なので、呼び出し側で警告に残す）。
     * @param {object} [answers] 項目名→boolean（省略時はプリセット）
     * @returns {Promise<*>} 応答の results（無い場合は undefined）
     */
    async postQuestionnaire(answers = QUESTIONNAIRE_PRESET) {
      const fd = new FormData();
      for (const f of QUESTIONNAIRE_FIELDS) {
        fd.append(f.name, answers[f.name] ? 'true' : 'false');
      }
      const json = await requestJson(
        'questionnaire',
        {
          method: 'POST',
          csrf: true,
          body: fd,
        },
        { requireResults: false },
      );
      return json ? json.results : undefined;
    },

    /**
     * 個別ダウンロード（その場で ZIP が返る方式のみを使う。
     * まとめダウンロードはメールリンク方式のため使わない）。
     * @param {number|string} id 検索結果の item.id
     * @returns {Promise<Buffer>} ZIP の中身
     */
    async downloadFile(id) {
      const path = `download/file/${encodeURIComponent(String(id))}`;
      const res = await rawRequest(path, { method: 'GET' });
      if (!res.ok) throw httpError(res.status, path);
      return Buffer.from(await res.arrayBuffer());
    },
  };
  return client;
}

/**
 * 矩形ぶん（2次メッシュ一覧）の基本項目＋DEM を取得する。
 * 流れ: ログイン確認 → 検索 → バスケット追加 → アンケート確認・送信
 * （初回のみ）→ 個別ダウンロード。失敗したファイルは黙って落とさず、
 * failures に理由つきで残す（呼び出し側が警告として表示する）。
 *
 * @param {object} client createGsiClient の戻り値（または同名メソッドを持つモック）
 * @param {object} opts
 * @param {string[]} opts.meshCodes2 2次メッシュコード一覧
 * @param {string[]} [opts.demTypePriority] DEM 種別の優先順
 * @param {(detail:string)=>void} [opts.onProgress]
 * @returns {Promise<{loggedIn: boolean, userId?: string, loginCheckError?: string,
 *   files: Array<{name: string, data: Buffer}>, items: Array,
 *   failures: Array<object>, questionnairePosted: boolean}>}
 */
async function downloadGsiFiles(client, opts = {}) {
  const meshCodes2 = opts.meshCodes2 || [];
  const demPriority = opts.demTypePriority || DEFAULT_DEM_TYPE_PRIORITY;
  const onProgress = opts.onProgress || (() => {});
  const failures = [];
  const files = [];
  const items = [];

  let state;
  try {
    state = await client.getLoginState();
  } catch (e) {
    return {
      loggedIn: false,
      loginCheckError: e.message,
      files,
      items,
      failures,
      questionnairePosted: false,
    };
  }
  if (!state.login) {
    return { loggedIn: false, files, items, failures, questionnairePosted: false };
  }

  // ---- 検索（基本項目） ----
  onProgress('基本項目を検索中');
  let baseItems = [];
  try {
    baseItems = await client.searchBaseLatest(meshCodes2);
  } catch (e) {
    failures.push({ kind: 'base-search', error: `基本項目の検索に失敗しました（${e.message}）` });
  }
  const baseFound = new Set(baseItems.map((i) => i.place_code));
  for (const mesh of meshCodes2) {
    if (!baseFound.has(mesh)) {
      failures.push({
        kind: 'base',
        mesh,
        error: `基本項目が見つかりませんでした（メッシュ ${mesh}）`,
      });
    }
  }
  items.push(...baseItems.map((i) => ({ ...i, kind: 'base' })));

  // ---- 検索（DEM、種別優先順にメッシュを埋める） ----
  let missing = [...meshCodes2];
  for (const type of demPriority) {
    if (!missing.length) break;
    onProgress(`DEM（${type}）を検索中`);
    let found = [];
    try {
      found = await client.searchDemLatest(missing, type);
    } catch (e) {
      failures.push({
        kind: 'dem-search',
        demType: type,
        error: `DEM（${type}）の検索に失敗しました（${e.message}）`,
      });
      continue;
    }
    const got = new Set(found.map((i) => i.place_code));
    items.push(...found.map((i) => ({ ...i, kind: 'dem' })));
    missing = missing.filter((m) => !got.has(m));
  }
  for (const mesh of missing) {
    failures.push({
      kind: 'dem',
      mesh,
      error: `DEM が見つかりませんでした（メッシュ ${mesh}、種別 ${demPriority.join('／')}）`,
    });
  }

  // ---- バスケット（ダウンロードリスト）へ追加 ----
  for (const item of items) {
    try {
      await client.addToBasket(item.id);
    } catch (e) {
      failures.push({
        kind: 'basket',
        fileName: item.file_name,
        error: `ダウンロードリストへの追加に失敗しました: ${item.file_name}（${e.message}）`,
      });
    }
  }

  // ---- 利用目的アンケート（初回のみ送信される前提） ----
  let questionnairePosted = false;
  if (items.length) {
    let applied = false;
    try {
      applied = client.isQuestionnaireApplied(await client.getQuestionnaireStatus());
    } catch (e) {
      // 状態が取得できない場合は、未回答として送信を試みる
      applied = false;
    }
    if (!applied) {
      try {
        await client.postQuestionnaire(QUESTIONNAIRE_PRESET);
        questionnairePosted = true;
      } catch (e) {
        failures.push({
          kind: 'questionnaire',
          error: `利用目的アンケートの送信に失敗しました（${e.message}）`,
        });
      }
    }
  }

  // ---- 個別ダウンロード ----
  for (const item of items) {
    onProgress(`${item.file_name} をダウンロード中`);
    try {
      const data = await client.downloadFile(item.id);
      files.push({ name: item.file_name, data });
    } catch (e) {
      failures.push({
        kind: 'download',
        fileName: item.file_name,
        error: `ダウンロードに失敗しました: ${item.file_name}（${e.message}）`,
      });
    }
  }

  return {
    loggedIn: true,
    userId: state.userId,
    files,
    items,
    failures,
    questionnairePosted,
  };
}

module.exports = {
  ORIGIN,
  API_BASE,
  BLANK_PAGE_URL,
  LOGIN_PAGE_URL,
  QUESTIONNAIRE_FIELDS,
  QUESTIONNAIRE_PRESET,
  BASE_TYPE_ALL,
  DEFAULT_DEM_TYPE_PRIORITY,
  DEM_TYPE_SELECTIONS,
  DEFAULT_DEM_TYPE,
  demTypePriorityForSelection,
  createGsiClient,
  downloadGsiFiles,
};
