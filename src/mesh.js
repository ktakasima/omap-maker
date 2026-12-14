'use strict';
/**
 * 地域メッシュコード（標準地域メッシュ）計算。
 *
 * 仕様（統計に用いる標準地域メッシュコード）:
 *  - 1次メッシュ: 緯度 40分(2/3度) × 経度 1度。コード = [floor(lat*1.5), floor(lon)-100] 各2桁。
 *  - 2次メッシュ: 1次を緯度・経度とも8等分（緯度5分 × 経度7分30秒）。各1桁。
 *  - 3次メッシュ: 2次を緯度・経度とも10等分（緯度30秒 × 経度45秒）。各1桁。
 *
 * 基盤地図情報との対応:
 *  - 基本項目 … 2次メッシュ単位で提供
 *  - DEM       … 種別により単位が異なる（DEM1Aは3次メッシュ単位など）
 *
 * 浮動小数の境界誤差を避けるため、内部計算では秒単位に寄せて桁落ちを抑えている。
 */

const PRIMARY_LAT_SPAN = 2 / 3; // 度
const PRIMARY_LON_SPAN = 1; // 度

function pad(n, w) {
  return String(n).padStart(w, '0');
}

/** 緯度経度 → メッシュコード。level は 1, 2, 3。 */
function latLonToMeshCode(lat, lon, level) {
  if (!(lat >= 0 && lat < 66.7 && lon >= 100 && lon < 180)) {
    throw new RangeError(`日本域外の座標です: lat=${lat}, lon=${lon}`);
  }
  if (![1, 2, 3].includes(level)) throw new RangeError(`level は 1..3: ${level}`);

  const pLat = Math.floor(lat / PRIMARY_LAT_SPAN);
  const pLon = Math.floor(lon / PRIMARY_LON_SPAN) - 100;
  let code = pad(pLat, 2) + pad(pLon, 2);
  if (level === 1) return code;

  // 2次: 1次内を8等分
  const latRem1 = lat - pLat * PRIMARY_LAT_SPAN;
  const lonRem1 = lon - Math.floor(lon / PRIMARY_LON_SPAN);
  const sLat = Math.min(7, Math.floor(latRem1 / (PRIMARY_LAT_SPAN / 8)));
  const sLon = Math.min(7, Math.floor(lonRem1 / (PRIMARY_LON_SPAN / 8)));
  code += String(sLat) + String(sLon);
  if (level === 2) return code;

  // 3次: 2次内を10等分
  const latRem2 = latRem1 - sLat * (PRIMARY_LAT_SPAN / 8);
  const lonRem2 = lonRem1 - sLon * (PRIMARY_LON_SPAN / 8);
  const tLat = Math.min(9, Math.floor(latRem2 / (PRIMARY_LAT_SPAN / 80)));
  const tLon = Math.min(9, Math.floor(lonRem2 / (PRIMARY_LON_SPAN / 80)));
  code += String(tLat) + String(tLon);
  return code;
}

/** メッシュコード → 南西角の緯度経度とスパン。 */
function meshCodeToBounds(code) {
  if (!/^\d{4}(\d{2}(\d{2})?)?$/.test(code)) {
    throw new RangeError(`不正なメッシュコードです: ${code}`);
  }
  const pLat = Number(code.slice(0, 2));
  const pLon = Number(code.slice(2, 4));
  let south = pLat * PRIMARY_LAT_SPAN;
  let west = pLon + 100;
  let latSpan = PRIMARY_LAT_SPAN;
  let lonSpan = PRIMARY_LON_SPAN;
  if (code.length >= 6) {
    const sLat = Number(code[4]);
    const sLon = Number(code[5]);
    south += sLat * (PRIMARY_LAT_SPAN / 8);
    west += sLon * (PRIMARY_LON_SPAN / 8);
    latSpan = PRIMARY_LAT_SPAN / 8;
    lonSpan = PRIMARY_LON_SPAN / 8;
  }
  if (code.length >= 8) {
    const tLat = Number(code[6]);
    const tLon = Number(code[7]);
    south += tLat * (PRIMARY_LAT_SPAN / 80);
    west += tLon * (PRIMARY_LON_SPAN / 80);
    latSpan = PRIMARY_LAT_SPAN / 80;
    lonSpan = PRIMARY_LON_SPAN / 80;
  }
  return { south, west, north: south + latSpan, east: west + lonSpan, latSpan, lonSpan };
}

/**
 * 矩形（south, west, north, east: 度）と交差するメッシュコードの一覧を返す。
 * 並びは南西→北東（緯度昇順、同緯度では経度昇順）。
 */
function meshCodesForRect(south, west, north, east, level) {
  if (!(south < north && west < east)) {
    throw new RangeError(`不正な矩形です: ${south},${west} - ${north},${east}`);
  }
  // 北東角は境界上の点が東・北の隣メッシュに落ちないよう僅かに内側へ寄せる
  const EPS = 1e-9;
  const sw = latLonToMeshCode(south, west, level);
  const ne = latLonToMeshCode(north - EPS, east - EPS, level);
  const swB = meshCodeToBounds(sw);
  const neB = meshCodeToBounds(ne);
  const codes = [];
  // 南西角メッシュの南西から、スパンの整数倍で走査する
  const latSteps = Math.round((neB.south - swB.south) / swB.latSpan);
  const lonSteps = Math.round((neB.west - swB.west) / swB.lonSpan);
  for (let i = 0; i <= latSteps; i++) {
    for (let j = 0; j <= lonSteps; j++) {
      const lat = swB.south + i * swB.latSpan + swB.latSpan / 2;
      const lon = swB.west + j * swB.lonSpan + swB.lonSpan / 2;
      codes.push(latLonToMeshCode(lat, lon, level));
    }
  }
  return codes;
}

module.exports = { latLonToMeshCode, meshCodeToBounds, meshCodesForRect };
