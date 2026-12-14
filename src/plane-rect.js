'use strict';
/**
 * 平面直角座標系（世界測地系／JGD2011）への換算。
 *
 * 実装方式: ガウス・クリューゲル図法の n 系列展開（Engsager & Poder 方式、
 * 国土地理院の換算式および EPSG Guidance Note 7-2 の Japan Plane Rectangular と同系）。
 * 楕円体は GRS80、縮尺係数 m0 = 0.9999（全系共通）。
 * 座標の約束: 戻り値の X は北方（m）、Y は東方（m）。日本の平面直角の慣例どおり。
 *
 * 精度: test/fixtures-plane-rect.json（pyproj = PROJ による EPSG:6669..6687 の
 * 変換結果）に対して検証する。テストの許容誤差はテスト側に明記。
 */

// 系原点（公式値）: [緯度(度), 経度(度)]
const ORIGINS = {
  1: [33, 129.5],
  2: [33, 131],
  3: [36, 132 + 10 / 60],
  4: [33, 133.5],
  5: [36, 134 + 20 / 60],
  6: [36, 136],
  7: [36, 137 + 10 / 60],
  8: [36, 138.5],
  9: [36, 139 + 50 / 60],
  10: [40, 140 + 50 / 60],
  11: [44, 140 + 15 / 60],
  12: [44, 142 + 15 / 60],
  13: [44, 144 + 15 / 60],
  14: [26, 142],
  15: [26, 127.5],
  16: [26, 124],
  17: [26, 131],
  18: [20, 136],
  19: [26, 154],
};

const A = 6378137.0; // GRS80 長半径
const F = 1 / 298.257222101; // GRS80 扁平率
const M0 = 0.9999;
const N = F / (2 - F);
const E = Math.sqrt(F * (2 - F));
const DEG = Math.PI / 180;

// Abar: 子午線弧長計算に現れる定数（m0 を含む）
const ABAR =
  (A * M0) / (1 + N) * (1 + (N ** 2) / 4 + (N ** 4) / 64);

// α 系列（順変換: 等角球面 → 平面）
const ALPHA = [
  (1 / 2) * N - (2 / 3) * N ** 2 + (5 / 16) * N ** 3 + (41 / 180) * N ** 4 - (127 / 288) * N ** 5,
  (13 / 48) * N ** 2 - (3 / 5) * N ** 3 + (557 / 1440) * N ** 4 + (281 / 630) * N ** 5,
  (61 / 240) * N ** 3 - (103 / 140) * N ** 4 + (15061 / 26880) * N ** 5,
  (49561 / 161280) * N ** 4 - (179 / 168) * N ** 5,
  (34729 / 80640) * N ** 5,
];
// δ 系列（逆変換: 平面 → 等角球面）
const DELTA = [
  (1 / 2) * N - (2 / 3) * N ** 2 + (37 / 96) * N ** 3 - (1 / 360) * N ** 4 - (81 / 512) * N ** 5,
  (1 / 48) * N ** 2 + (1 / 15) * N ** 3 - (437 / 1440) * N ** 4 + (46 / 105) * N ** 5,
  (17 / 480) * N ** 3 - (37 / 840) * N ** 4 - (209 / 4480) * N ** 5,
  (4397 / 161280) * N ** 4 - (11 / 504) * N ** 5,
  (4583 / 161280) * N ** 5,
];

const atanh = (x) => 0.5 * Math.log((1 + x) / (1 - x));

function originOf(zone) {
  const o = ORIGINS[zone];
  if (!o) throw new RangeError(`系番号は 1..19: ${zone}`);
  return { lat0: o[0], lon0: o[1] };
}

/** JGD2011 平面直角座標系の EPSG コード（系 n → EPSG:6668+n）。 */
function epsgOfZone(zone) {
  originOf(zone);
  return 6668 + zone;
}

/** 緯度経度（度）→ 平面直角 {X, Y}（m）。 */
function latLonToXY(lat, lon, zone) {
  const { lat0, lon0 } = originOf(zone);
  const phi = lat * DEG;
  const dLam = (lon - lon0) * DEG;
  void lat0; // 原点緯度は本図法では X の平行移動のみ（原点で X=0 になるよう ABAR*xi から差し引く）

  // 等角緯度 beta
  const q = atanh(Math.sin(phi)) - E * atanh(E * Math.sin(phi));
  const beta = Math.atan(Math.sinh(q));
  // 球面横メルカトル
  const xi0 = Math.atan(Math.tan(beta) / Math.cos(dLam));
  const eta0 = atanh(Math.cos(beta) * Math.sin(dLam));
  let xi = xi0;
  let eta = eta0;
  for (let j = 1; j <= 5; j++) {
    xi += ALPHA[j - 1] * Math.sin(2 * j * xi0) * Math.cosh(2 * j * eta0);
    eta += ALPHA[j - 1] * Math.cos(2 * j * xi0) * Math.sinh(2 * j * eta0);
  }
  // 原点緯度における xi（X の原点合わせ）
  const phi0 = ORIGINS[zone][0] * DEG;
  const q0 = atanh(Math.sin(phi0)) - E * atanh(E * Math.sin(phi0));
  const beta0 = Math.atan(Math.sinh(q0));
  // 原点では eta=0 なので系列は xi 方向のみ（cosh(0)=1）
  let xiAtOrigin = beta0;
  for (let j = 1; j <= 5; j++) {
    xiAtOrigin += ALPHA[j - 1] * Math.sin(2 * j * beta0);
  }
  return { X: ABAR * (xi - xiAtOrigin), Y: ABAR * eta };
}

/** 平面直角 {X, Y}（m）→ 緯度経度（度）。 */
function xyToLatLon(X, Y, zone) {
  const { lon0 } = originOf(zone);
  const phi0 = ORIGINS[zone][0] * DEG;
  const q0 = atanh(Math.sin(phi0)) - E * atanh(E * Math.sin(phi0));
  const beta0 = Math.atan(Math.sinh(q0));
  let xiAtOrigin = beta0;
  for (let j = 1; j <= 5; j++) {
    xiAtOrigin += ALPHA[j - 1] * Math.sin(2 * j * beta0);
  }
  const xi = X / ABAR + xiAtOrigin;
  const eta = Y / ABAR;
  let xi0 = xi;
  let eta0 = eta;
  for (let j = 1; j <= 5; j++) {
    xi0 -= DELTA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta0 -= DELTA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const beta = Math.asin(Math.sin(xi0) / Math.cosh(eta0));
  const dLam = Math.atan(Math.sinh(eta0) / Math.cos(xi0));
  // 等角緯度 beta → 地理緯度 phi（e の級数）
  const e2 = E * E;
  const phi =
    beta +
    (e2 / 2 + (5 * e2 ** 2) / 24 + e2 ** 3 / 12 + (13 * e2 ** 4) / 360) * Math.sin(2 * beta) +
    ((7 * e2 ** 2) / 48 + (29 * e2 ** 3) / 240 + (811 * e2 ** 4) / 11520) * Math.sin(4 * beta) +
    ((7 * e2 ** 3) / 120 + (81 * e2 ** 4) / 1120) * Math.sin(6 * beta) +
    ((4279 * e2 ** 4) / 161280) * Math.sin(8 * beta);
  return { lat: phi / DEG, lon: lon0 + dLam / DEG };
}

/**
 * 場所から系番号の候補を返す（最も近い系原点を採用する単純規則）。
 * 県境付近では公式の適用区域と異なる場合があるため、UIでは必ず確認・変更可能にすること。
 */
function recommendZone(lat, lon) {
  let best = null;
  let bestD = Infinity;
  for (const [z, [la, lo]] of Object.entries(ORIGINS)) {
    const d = (lat - la) ** 2 + ((lon - lo) * Math.cos(lat * DEG)) ** 2;
    if (d < bestD) {
      bestD = d;
      best = Number(z);
    }
  }
  return best;
}

/**
 * 基準点における縮尺係数 k（平面上の距離 / 地表の距離）を数値微分で求める。
 * .omap の grid_scale_factor の初期値に使う。
 */
function scaleFactorAt(lat, lon, zone) {
  const d = 1e-5; // 度（約1.1m）
  const p0 = latLonToXY(lat, lon, zone);
  const pN = latLonToXY(lat + d, lon, zone);
  const pE = latLonToXY(lat, lon + d, zone);
  // 地表距離は曲率半径で求める（子午線曲率半径 M、卯酉線曲率半径 Np）
  const sinPhi = Math.sin(lat * DEG);
  const w = Math.sqrt(1 - E * E * sinPhi * sinPhi);
  const meridianRadius = (A * (1 - E * E)) / w ** 3;
  const primeVerticalRadius = A / w;
  const groundN = d * DEG * meridianRadius;
  const groundE = d * DEG * primeVerticalRadius * Math.cos(lat * DEG);
  const kN = Math.hypot(pN.X - p0.X, pN.Y - p0.Y) / groundN;
  const kE = Math.hypot(pE.X - p0.X, pE.Y - p0.Y) / groundE;
  return (kN + kE) / 2;
}

module.exports = { ORIGINS, epsgOfZone, latLonToXY, xyToLatLon, recommendZone, scaleFactorAt };
