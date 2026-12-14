'use strict';
/**
 * 偏角（磁気偏角）の取得と grivation の計算。
 *
 * 出典は NOAA/WMM ではなく、国土地理院が地磁気測量に基づいて公表する
 * 「磁気図2020.0年値」の偏角一覧の数値データ（2次メッシュごと・10′単位）。
 * データは data/declination-gsi-2020.txt に同梱し、版が更新されたら
 * そのファイルを差し替えるだけでよい（独立ファイル）。
 *
 * 符号の約束:
 *  - 地理院データ: 西偏が正（例: 奥日光で 8°0′ → +8.0）
 *  - Mapper の declination 属性: 東が正（西偏は負）。よって符号を反転する。
 *  - grivation = declination − 子午線収差（convergence）。
 *    収差 γ = atan(tan(λ−λ0)・sinφ)（λ0 は平面直角の系の中央経度）。
 *    中央経度より西では γ は負になり、grivation は declination より大きくなる。
 *    （実物照合: 奥日光 declination -7.83 / grivation -7.6、差 0.23 ≒ −γ）
 *
 * 引き方: 緯度経度→2次メッシュコード（mesh.js）で該当メッシュの値を引く。
 * 一覧に無いメッシュ（海上・島嶼等）では、収録点の最近傍にフォールバックする。
 * 値はメッシュ代表値（中心の値、10′単位に丸め）であり、内挿はしない。
 *
 * ファイル出力時の丸め（declinationPairAt / pairedGrivation）:
 *  Mapper 0.9.5 は .omap 読み込み時に整合チェックを行う
 *  （XMLFileImporter::validateGeoreferencing）。grivation を正として
 *  declination = roundDeclination(grivation + 収差) を再計算し、読み込んだ
 *  declination と qFuzzyCompare（この大きさでは実質完全一致）で比較して、
 *  食い違えば警告を出して declination を再計算値に置き換える。収差は
 *  Mapper が CRS から数値計算する（Georeferencing::updateGridCompensation）。
 *  そのため、未丸めの「declination − 収差」を最後に小数2桁へ丸めただけの
 *  ペアは、ペアの含む収差が Mapper の収差と 0.01 ずれる組み合わせで
 *  チェックに落ちる（2026-12-10 実機で警告を確認。つくば基準点で
 *  -7.83/-7.98 → 含む収差 0.15 対 Mapper 計算 0.14）。
 *  対策として、declination は丸め済みの値を正とし、収差も小数2桁に丸めて
 *  から引いて grivation を作る（ペアの含む収差と真値の差は最大 0.005、
 *  Mapper の再計算で必ず元の declination に戻る）。
 *  なお、grivation 属性を省略して Mapper に補完させる手は使えない:
 *  load() には欠けた側をもう片方から導く処理が無く、省略した属性は
 *  既定値 0.0 になる。grivation を省略すると検証側が grivation=0 を正として
 *  declination を約 0.14 に書き換えてしまい、地理院の偏角が失われる
 *  （declination を省略しても警告自体は出る）。必ず両方を書くこと。
 */
const fs = require('fs');
const path = require('path');
const { latLonToMeshCode } = require('./mesh');
const { ORIGINS } = require('./plane-rect');

const DEFAULT_DATA_PATH = path.join(__dirname, '..', 'data', 'declination-gsi-2020.txt');
const DATA_META = {
  source: '国土地理院「磁気図2020.0年値」偏角一覧の数値データ',
  sourceUrl: 'https://web1.gsi.go.jp/common/000237031.txt',
  pageUrl: 'https://web1.gsi.go.jp/buturisokuchi/menu03_magnetic_chart.html',
  epoch: '2020.0',
  version: 'gsigeomag2020_dec_ver1.0_20220111',
};

/**
 * 偏角一覧テキストをパースする。
 * 1行: 緯度 経度 偏角 2次メッシュコード。偏角は「8°30′」「11° 0′」「10°」
 * （0分は空白区切り、または分そのものが省略）の表記ゆれがあるため、
 * 緯度・経度・コードを除いた中間トークンから数値（度・分）を抽出する。
 * 度分記号が文字化けしても数字だけは ASCII で残るため、この方式は
 * Shift_JIS 原文のまま差し替えられても数字の抽出は成立する。
 * @returns {Array<{lat:number, lon:number, westDeg:number, code:string}>}
 */
function parseDeclinationText(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 4) continue;
    const code = tokens[tokens.length - 1];
    if (!/^\d{6}$/.test(code)) continue;
    const lat = Number(tokens[0]);
    const lon = Number(tokens[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const declText = tokens.slice(2, -1).join(' ');
    const nums = declText.match(/-?\d+(?:\.\d+)?/g);
    if (!nums) continue;
    const deg = Number(nums[0]);
    const min = nums.length > 1 ? Number(nums[1]) : 0;
    const sign = declText.trimStart().startsWith('-') || deg < 0 ? -1 : 1;
    const westDeg = sign * (Math.abs(deg) + min / 60);
    rows.push({ lat, lon, westDeg, code });
  }
  return rows;
}

let cache = null;

/** 同梱データを読み込む（遅延・キャッシュ）。 */
function loadData(dataPath = DEFAULT_DATA_PATH) {
  if (cache && cache.path === dataPath) return cache;
  const rows = parseDeclinationText(fs.readFileSync(dataPath, 'utf8'));
  if (rows.length === 0) throw new Error(`偏角データが読めませんでした: ${dataPath}`);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  cache = { path: dataPath, rows, byCode, meta: DATA_META };
  return cache;
}

/**
 * 地理院の偏角（西偏が正、度）を返す。該当メッシュ→最近傍の順で引く。
 * データ範囲外（日本域外）では null。
 */
function declinationWestAt(lat, lon, dataPath) {
  const { rows, byCode } = loadData(dataPath);
  try {
    const hit = byCode.get(latLonToMeshCode(lat, lon, 2));
    if (hit) return hit.westDeg;
  } catch {
    // 日本域外など、メッシュコードが作れない場合は最近傍へ
  }
  let best = null;
  let bestD = Infinity;
  for (const r of rows) {
    const d = (r.lat - lat) ** 2 + ((r.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  // 最近傍でも 1メッシュ分（約0.15度）以上離れていたら範囲外として null
  if (!best || bestD > 0.15 ** 2) return null;
  return best.westDeg;
}

/** Mapper 形式の declination（東が正＝西偏は負、度）。範囲外では null。 */
function mapperDeclinationAt(lat, lon, dataPath) {
  const west = declinationWestAt(lat, lon, dataPath);
  return west === null ? null : -west + 0; // +0 は -0 防止
}

/**
 * 子午線収差（度）。γ = atan(tan(λ−λ0)・sinφ)。
 * 中央経度 λ0 は平面直角の系原点の経度。
 */
function convergenceAt(lat, lon, zone) {
  const origin = ORIGINS[zone];
  if (!origin) throw new RangeError(`系番号は 1..19: ${zone}`);
  const phi = (lat * Math.PI) / 180;
  const dLam = ((lon - origin[1]) * Math.PI) / 180;
  return (Math.atan(Math.tan(dLam) * Math.sin(phi)) * 180) / Math.PI;
}

/**
 * Mapper 形式の grivation（度）= declination − 子午線収差。
 * declination が引けない地点では null。
 * 注意: これは未丸めの理論値。.omap への出力には使わず、
 * declinationPairAt（ペアとして整合する丸め）を使うこと。
 */
function grivationAt(lat, lon, zone, dataPath) {
  const dec = mapperDeclinationAt(lat, lon, dataPath);
  if (dec === null) return null;
  return dec - convergenceAt(lat, lon, zone);
}

/**
 * Mapper の roundDeclination と同じ丸め（小数2桁）。
 * 公式ソース georeferencing.cpp の実装 floor(value*100.0+0.5)/100.0 を
 * そのまま使う（JS の Math.round や toFixed とは負数の扱いが異なる）。
 */
function roundDeclination2(value) {
  return Math.floor(value * 100 + 0.5) / 100;
}

/**
 * 与えられた declination（未丸め可）に対し、Mapper の整合チェックを
 * 通る grivation を作る: 丸め済み declination − 丸め済み収差。
 * ペアの含む収差と真の収差の差は最大 0.005 に収まり、Mapper が
 * grivation + 自身の収差（≒真値）から再計算した declination は
 * 必ず元の丸め済み declination に一致する。
 */
function pairedGrivation(declination, lat, lon, zone) {
  const d = roundDeclination2(declination);
  const c = roundDeclination2(convergenceAt(lat, lon, zone));
  return roundDeclination2(d - c);
}

/**
 * .omap 出力用の {declination, grivation} ペア（いずれも小数2桁に
 * 丸め済みで、Mapper の整合チェックを通る組み合わせ）。
 * declination が引けない地点では両方 null（属性自体を出さない）。
 */
function declinationPairAt(lat, lon, zone, dataPath) {
  const dec = mapperDeclinationAt(lat, lon, dataPath);
  if (dec === null) return { declination: null, grivation: null };
  return {
    declination: roundDeclination2(dec),
    grivation: pairedGrivation(dec, lat, lon, zone),
  };
}

module.exports = {
  DEFAULT_DATA_PATH,
  DATA_META,
  parseDeclinationText,
  loadData,
  declinationWestAt,
  mapperDeclinationAt,
  convergenceAt,
  grivationAt,
  roundDeclination2,
  pairedGrivation,
  declinationPairAt,
};
