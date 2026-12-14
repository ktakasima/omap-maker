'use strict';
/**
 * 緯度経度矩形によるクリップ。
 *
 * 座標は [lat, lon]、矩形は {south, west, north, east}（度）。
 * 平面（x=lon, y=lat）上での直線クリップであり、数km四方の O-MAP 範囲では
 * 地球の曲率による誤差は無視できる（最終座標は平面直角変換側で処理する）。
 *
 * - 線: 矩形境界で分割し、矩形内の部分だけを複数のポリラインとして返す
 *   ただし、対応表で「線→面」（line→area）の種別（BldL 建物外周線）の
 *   閉合リングは例外で、面としてリングクリップする。線のまま境界で切ると
 *   未閉合の断片になり建物が丸ごと落ちてしまうためで、境界上に建つ
 *   大きな建物・駅舎も、矩形内の部分が境界線に沿って閉じた面になる。
 *   リングクリップで面にならなかった場合（退化・微小）は通常の線
 *   クリップに落とし、変換側（convert.js）の集約警告に委ねる。
 * - 面: 外周・内周リングをそれぞれ Sutherland–Hodgman 法でクリップする。
 *   注意: 凹リングや穴が矩形境界を跨ぐ場合、厳密な位相（穴と外周の包含関係）の
 *   再構築までは行わない。実データで問題が出たら位相処理を追加すること（TODO）。
 * - 点: 矩形内のみ残す
 */

const { resolveSymbol } = require('./symbol-map');

function pointInRect([lat, lon], rect) {
  return lat >= rect.south && lat <= rect.north && lon >= rect.west && lon <= rect.east;
}

/** 線分を矩形で切り取る（Liang–Barsky）。矩形内の [a,b] か null。入力は [lat,lon]。 */
function clipSegment(a, b, rect) {
  let x0 = a[1], y0 = a[0];
  const dx = b[1] - a[1];
  const dy = b[0] - a[0];
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - rect.west, rect.east - x0, y0 - rect.south, rect.north - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
      continue;
    }
    const r = q[i] / p[i];
    if (p[i] < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  const at = (t) => [y0 + dy * t, x0 + dx * t];
  return [at(t0), at(t1)];
}

function samePoint(a, b) {
  return a && b && Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12;
}

/**
 * ポリラインを矩形でクリップする。
 * @returns {Array<Array<[number,number]>>} 矩形内のポリライン列（2点未満は捨てる）
 */
function clipLine(coords, rect) {
  const out = [];
  let current = null;
  const flush = () => {
    if (current && current.length >= 2) out.push(current);
    current = null;
  };
  for (let i = 0; i + 1 < coords.length; i++) {
    const seg = clipSegment(coords[i], coords[i + 1], rect);
    if (!seg) {
      flush();
      continue;
    }
    const [a, b] = seg;
    if (samePoint(a, b)) continue;
    if (current && samePoint(current[current.length - 1], a)) {
      current.push(b);
    } else {
      flush();
      current = [a, b];
    }
  }
  flush();
  return out;
}

/** リング（閉合は座標繰り返しなし）を矩形でクリップする（Sutherland–Hodgman）。 */
function clipRing(ring, rect) {
  const edges = [
    { inside: (p) => p[1] >= rect.west, intersect: (a, b) => crossAt(a, b, 'lon', rect.west) },
    { inside: (p) => p[1] <= rect.east, intersect: (a, b) => crossAt(a, b, 'lon', rect.east) },
    { inside: (p) => p[0] >= rect.south, intersect: (a, b) => crossAt(a, b, 'lat', rect.south) },
    { inside: (p) => p[0] <= rect.north, intersect: (a, b) => crossAt(a, b, 'lat', rect.north) },
  ];
  let poly = ring.slice();
  for (const e of edges) {
    if (!poly.length) break;
    const input = poly;
    poly = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const curIn = e.inside(cur);
      const prevIn = e.inside(prev);
      if (curIn) {
        if (!prevIn) poly.push(e.intersect(prev, cur));
        poly.push(cur);
      } else if (prevIn) {
        poly.push(e.intersect(prev, cur));
      }
    }
  }
  return poly;
}

function crossAt(a, b, axis, value) {
  const ai = axis === 'lat' ? 0 : 1;
  const t = (value - a[ai]) / (b[ai] - a[ai]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * 基盤地図情報の地物（fgd.js の形式）を矩形でクリップする。
 * @returns {Array} クリップ後の地物列（線は分割され複数地物になりうる。
 *   分割された地物には attributes に _split: 連番 が付く）
 */
function clipFeature(feature, rect) {
  const g = feature.geometry;
  if (!g) return [];
  if (g.kind === 'point') {
    return pointInRect(g.coordinates, rect) ? [feature] : [];
  }
  if (g.kind === 'line') {
    // 「線→面」の種別（BldL）の閉合リングは面として切り取る（冒頭コメント参照）
    const map = resolveSymbol(feature);
    if (
      map.geometry === 'line→area' &&
      g.coordinates.length >= 4 &&
      samePoint(g.coordinates[0], g.coordinates[g.coordinates.length - 1])
    ) {
      const ring = clipRing(g.coordinates.slice(0, -1), rect);
      if (ring.length >= 3) {
        return [{ ...feature, geometry: { kind: 'area', exterior: ring, interiors: [] } }];
      }
      // 面にならなかった場合は下の通常の線クリップに落ちる
    }
    return clipLine(g.coordinates, rect).map((coords, i, arr) => ({
      ...feature,
      attributes: arr.length > 1 ? { ...feature.attributes, _split: String(i) } : feature.attributes,
      geometry: { kind: 'line', coordinates: coords },
    }));
  }
  if (g.kind === 'area') {
    const exterior = clipRing(g.exterior, rect);
    if (exterior.length < 3) return [];
    const interiors = (g.interiors || [])
      .map((r) => clipRing(r, rect))
      .filter((r) => r.length >= 3);
    return [{ ...feature, geometry: { kind: 'area', exterior, interiors } }];
  }
  return [];
}

function clipFeatures(features, rect) {
  return features.flatMap((f) => clipFeature(f, rect));
}

module.exports = { pointInRect, clipSegment, clipLine, clipRing, clipFeature, clipFeatures };
