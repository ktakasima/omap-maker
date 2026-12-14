'use strict';
/**
 * 基盤地図情報（基本項目）種別 → ISOM 記号への対応表。
 *
 * 根拠: ISOM 2017-2 記号一覧、および同梱スケルトン
 * （assets/ISOM2017-2_10000.omap に実在する code。テストで実在を検証する）。
 *
 * status の意味:
 *  - 'confirmed' : 対応が一対一で確定できるもの。自動で .omap 化してよい。
 *  - 'candidate' : 候補記号はあるが、地物の属性（種別・幅員・構造種別等）や
 *                  作図方針の判断が要るもの。「要確認」。自動割当てしない。
 *  - 'unmapped'  : ISOM に対応記号が無いもの。下図（テンプレート）専用。
 * 勝手に断定しないため、迷うものは candidate / unmapped に倒してある。
 *
 * ISOM 2017-2 の主な記号（本表で参照するもの）:
 *   101 Contour / 102 Index contour / 103 Form line
 *   104 Earth bank / 301 Uncrossable body of water / 304 River / 305 Stream
 *   501 Paved area / 501.2 Paved area, bounding line（舗装面の境界線）
 *   502 Paved road / 503 Road / 504 Vehicle track / 505 Footpath
 *   509 Railway / 513 Wall / 521 Building
 *   603.0 Spot height, dot / 603.1 Spot height, text（603 はこの2記号の組）
 *   707 Marked route
 *
 * 属性による振り分け: エントリに attributeRules がある種別（現在は RdEdg）は、
 * 地物の属性値ごとに status／記号が変わる。解決には resolveSymbol(feature) を使う。
 * textSymbolCode を持つエントリ（ElevPt / GCP）は、点記号＋標高値テキスト記号の
 * ペアで表現する（テキスト内容は textAttribute の属性値）。
 */

const SYMBOL_MAP = [
  // ---- 等高線（DEM 由来。fgd 種別ではないが一貫処理のためここにも明記） ----
  {
    fgdType: '(DEM) Contour',
    geometry: 'line',
    symbolCode: '101',
    symbolName: 'Contour（主曲線）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 101 Contour',
    note: 'DEM から生成する主曲線。利用者の実機検証（Mapper 0.9.5）で割当て正しさを確認済み。',
  },
  {
    fgdType: '(DEM) IndexContour',
    geometry: 'line',
    symbolCode: '102',
    symbolName: 'Index contour（計曲線）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 102 Index contour',
    note: '等高線間隔の5本ごと。実機検証で確認済み。',
  },

  // ---- 建物 ----
  {
    fgdType: 'BldA',
    geometry: 'area',
    symbolCode: '521',
    symbolName: 'Building（建物）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 521 Building（面記号）',
    note: '建築物の面そのものが建物記号に対応する。',
  },
  {
    fgdType: 'BldL',
    geometry: 'line→area',
    symbolCode: '521',
    symbolName: 'Building（建物）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 521 Building',
    note: '建物外周線は閉合線なので面化してから 521 を割り当てる前提で確定とする。面化できない開いた線は対象外。',
  },

  // ---- 道路 ----
  {
    fgdType: 'RdCompt',
    geometry: 'line',
    symbolCode: '503',
    symbolName: 'Road（道路）',
    status: 'candidate',
    basis: 'ISOM 2017-2: 503 Road / 504 Vehicle track / 502 Paved road',
    note: '要確認: 道路構成線から中心線相当をどう作るか、および舗装・幅員・種別属性によって 502/503/504 のどれにするかが属性依存。候補の第一は 503。',
  },
  {
    fgdType: 'RdEdg',
    geometry: 'line',
    symbolCode: null,
    symbolName: null,
    status: 'candidate',
    basis: 'ISOM 2017-2: 501.2 Paved area, bounding line / 504 Vehicle track / 505 Footpath',
    note: '種別属性（type）で扱いが分かれる（下記 attributeRules）。軽車道・徒歩道は中心線として記録されているため確定割当てに昇格（利用者決定 2026-12-09）。真幅道路は道路記号（502/503等）へ変換せず、道路縁の線そのままを 501.2 で描く暫定割当てとして確定（同日・第五段階）。庭園路等は、道路域（RdArea）や対向する道路縁ペアからの幅判定と、道路面／中心線の再構成が必要なため candidate のまま。属性値が規則に無いもの（その他・不明・未設定等）も自動割当てしない。',
    attributeRules: [
      {
        attribute: 'type',
        value: '軽車道',
        symbolCode: '504',
        symbolName: 'Vehicle track（車道）',
        status: 'confirmed',
        basis: 'ISOM 2017-2: 504 Vehicle track',
        note: '利用者決定（2026-12-09）: 道路縁の種別「軽車道」は 504 に確定割当て。',
      },
      {
        attribute: 'type',
        value: '徒歩道',
        symbolCode: '505',
        symbolName: 'Footpath（徒歩道）',
        status: 'confirmed',
        basis: 'ISOM 2017-2: 505 Footpath',
        note: '利用者決定（2026-12-09）: 道路縁の種別「徒歩道」は 505 に確定割当て。',
      },
      {
        attribute: 'type',
        value: '真幅道路',
        symbolCode: '501.2',
        symbolName: 'Paved area, bounding line（舗装面の境界線）',
        status: 'confirmed',
        basis: 'ISOM 2017-2: 501.2 Paved area, bounding line（線記号、同梱スケルトンに id=113 で実在）への暫定流用（利用者決定 2026-12-09）',
        note: '利用者決定（2026-12-09・第五段階）で確定: 真幅道路は O-MAP の道路記号（502/503等）に変換しない。道路記号に直すと実際の幅の情報が失われ、現地調査の際に基準位置が不明確になるため（特に 1:3000 では影響が大きい）。代わりに道路縁の線そのままを 501.2 の線オブジェクトとして描く。道路記号でなぞった後に非表示にする前提の暫定割当て。',
      },
      {
        attribute: 'type',
        value: '庭園路等',
        symbolCode: null,
        symbolName: null,
        status: 'candidate',
        basis: 'ISOM 2017-2: 501 Paved area / 503 Road / 505 Footpath',
        note: '要確認のまま（今回の真幅道路の決定の対象外）: 幅判定と道路面／中心線の再構成が必要なため自動割当てしない。',
      },
    ],
  },
  {
    fgdType: 'RdArea',
    geometry: 'area',
    symbolCode: '501',
    symbolName: 'Paved area（舗装面）',
    status: 'candidate',
    basis: 'ISOM 2017-2: 501 Paved area',
    note: '要確認: 道路域が全て舗装とは限らない（未舗装は 401/403 系の可能性）。属性で舗装可否が判別できるか実データで確認が要る。',
  },

  // ---- 鉄道 ----
  {
    fgdType: 'RailCL',
    geometry: 'line',
    symbolCode: '509',
    symbolName: 'Railway（鉄道）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 509 Railway',
    note: '軌道中心線がそのまま鉄道記号の線に対応する。',
  },

  // ---- 水系 ----
  {
    fgdType: 'WA',
    geometry: 'area',
    symbolCode: '301',
    symbolName: 'Uncrossable body of water（渡渉できない水域）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 301 Uncrossable body of water（面記号）',
    note: '水域の面は原則 301 とする。浅くて渡渉できる水域（302）の判別情報は基盤地図情報に無いため、現地調査で修正する前提。',
  },
  {
    fgdType: 'WL',
    geometry: 'line',
    symbolCode: null,
    symbolName: null,
    status: 'candidate',
    basis: 'ISOM 2017-2: 301 の輪郭線／304 River・305 Stream（線状の水系の場合）',
    note: '要確認: 水涯線は面（WA）の輪郭であることが多く、その場合は WA 側で表現され線単独の記号は不要。河川中心線として扱う場合のみ 304/305 候補。',
  },
  {
    fgdType: 'Cstline',
    geometry: 'line',
    symbolCode: null,
    symbolName: null,
    status: 'candidate',
    basis: 'ISOM 2017-2: 301 の輪郭線',
    note: '要確認: 海岸線も水域面の輪郭として扱うのが基本。線単独での自動割当てはしない。',
  },
  {
    fgdType: 'WStrA',
    geometry: 'area',
    symbolCode: null,
    symbolName: null,
    status: 'candidate',
    basis: 'ISOM 2017-2: 513 Wall / 104 Earth bank 等（構造物の種別属性に依存）',
    note: '要確認: 水部構造物面は堤防・護岸・ダム等で記号が異なる。種別属性（type）を見てから決める。',
  },
  {
    fgdType: 'WStrL',
    geometry: 'line',
    symbolCode: null,
    symbolName: null,
    status: 'candidate',
    basis: 'ISOM 2017-2: 513 Wall / 104 Earth bank 等（構造物の種別属性に依存）',
    note: '要確認: WStrA と同じく種別属性依存。',
  },

  // ---- 点 ----
  {
    fgdType: 'ElevPt',
    geometry: 'point',
    symbolCode: '603.0',
    symbolName: 'Spot height, dot（標高点ドット）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 603 Spot height（ドット 603.0＋標高値テキスト 603.1 の組。どちらも同梱スケルトンに実在）',
    note: '利用者決定（2026-12-09）で確定: ドット（603.0）の横に、標高値の数字のみをテキスト（603.1）で置く。標高値の書式はデータの値をそのまま使い、小数は第1位まで。目的は等高線の現地調査時の高さ基準で、最終的には非表示にする前提の暫定割当て。',
    textSymbolCode: '603.1',
    textAttribute: 'alti',
  },
  {
    fgdType: 'GCP',
    geometry: 'point',
    symbolCode: '603.0',
    symbolName: 'Spot height, dot（基準点ドット）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 603 Spot height（ドット 603.0＋標高値テキスト 603.1 の組）',
    note: '利用者決定（2026-12-09）で確定: 基準点も標高点と同じ扱い（603.0 ドット＋603.1 で標高値テキスト）。標高属性（alti）が無い基準点はドットのみとし、生成時に警告（備考）として記録する。目的は現地調査時の高さ基準で、最終的には非表示にする前提の暫定割当て。',
    textSymbolCode: '603.1',
    textAttribute: 'alti',
  },

  // ---- 行政・町字・街区 ----
  {
    fgdType: 'AdmArea',
    geometry: 'area→line',
    symbolCode: '707',
    symbolName: 'Marked route（行政界・暫定）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 707 Marked route（線記号）への暫定流用（利用者決定 2026-12-09）',
    note: '行政区画の外周だけを 707 の線オブジェクトにする（穴は対象外）。競技用ではなく運営者用: 実施許認可を取る自治体の確認、環境省・森林管理署への許可申請の添付書面、警察・消防の管轄区域の確認に使う。最終的には非表示にする前提の暫定割当て。',
  },
  {
    fgdType: 'AdmBdry',
    geometry: 'line',
    symbolCode: '707',
    symbolName: 'Marked route（行政界・暫定）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 707 Marked route（線記号）への暫定流用（利用者決定 2026-12-09）',
    note: '行政区画界線を 707 の線オブジェクトにする。AdmArea と同じく運営者用（許認可・管轄確認）で、最終的には非表示にする前提の暫定割当て。',
  },
  {
    fgdType: 'CommBdry',
    geometry: 'line',
    symbolCode: '707',
    symbolName: 'Marked route（町字界・暫定）',
    status: 'confirmed',
    basis: 'ISOM 2017-2: 707 Marked route（線記号）への暫定流用（利用者決定 2026-12-09）',
    note: '町字界線も行政界と同じ扱い（707）。運営者用で、最終的には非表示にする前提の暫定割当て。',
  },
  {
    fgdType: 'AdmPt',
    geometry: 'point',
    symbolCode: null,
    symbolName: null,
    status: 'unmapped',
    basis: 'ISOM 2017-2 に対応記号なし',
    note: '代表点（名称注記用）。地図記号としては割当てない。名称は将来の注記生成で使う可能性あり。',
  },
  {
    fgdType: 'CommPt',
    geometry: 'point',
    symbolCode: null,
    symbolName: null,
    status: 'unmapped',
    basis: 'ISOM 2017-2 に対応記号なし',
    note: 'AdmPt と同じく下図・注記用。',
  },
];

const byType = new Map(SYMBOL_MAP.map((e) => [e.fgdType, e]));

/** 種別の対応エントリを返す（未登録種別は unmapped 扱いのエントリを合成）。 */
function symbolFor(fgdType) {
  return byType.get(fgdType) || {
    fgdType,
    geometry: null,
    symbolCode: null,
    symbolName: null,
    status: 'unmapped',
    basis: '対応表に未登録',
    note: '要確認: 対応表に無い種別。自動割当てしない。',
  };
}

/** 自動で .omap 化してよい（confirmed の）エントリだけを返す（種別レベルのみ。
 *  attributeRules の確定分はここには含まれないので、属性依存の種別は
 *  resolveSymbol で地物ごとに解決すること）。 */
function confirmedMappings() {
  return SYMBOL_MAP.filter((e) => e.status === 'confirmed');
}

/**
 * 地物1件について対応を解決する。エントリに attributeRules があれば、
 * 地物の属性値に一致する規則を優先し、その規則の status／symbolCode を
 * エントリに重ねて返す（一致しなければエントリそのもの）。
 * 返り値には、規則が当たった場合に attributeRule（当たった規則）が付く。
 */
function resolveSymbol(feature) {
  const entry = symbolFor(feature.type);
  if (entry.attributeRules && feature.attributes) {
    const rule = entry.attributeRules.find(
      (r) => feature.attributes[r.attribute] === r.value,
    );
    if (rule) {
      return {
        ...entry,
        symbolCode: rule.symbolCode,
        symbolName: rule.symbolName,
        status: rule.status,
        basis: rule.basis,
        attributeRule: rule,
      };
    }
  }
  return entry;
}

module.exports = { SYMBOL_MAP, symbolFor, confirmedMappings, resolveSymbol };
