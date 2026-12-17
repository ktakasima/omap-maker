'use strict';
/**
 * DEM グリッド → 等高線（marching squares、最小実装）。
 *
 * 入力グリッドの約束:
 *  - values[row][col]、row は北→南（row=0 が北端）、col は西→東。
 *  - 欠測は null（または NaN）。欠測に接するセルは線を引かない。
 * 出力座標は「グリッド座標系」（x=col 方向、y=row 方向、そのまま返す）。
 * 実座標（平面直角など）への変換は呼び出し側で行う。
 *
 * 線の接続: セグメントの端点をキーにしてポリラインへ連結する。
 * 閉じた等高線は closed=true で返し、先頭点と末尾点は同一点にしない
 * （.omap 側で閉合フラグ付きの重複点を付ける）。
 */

function cellSegments(z00, z10, z01, z11, level) {
  // コーナー: 00=北西, 10=北東, 01=南西, 11=南東。各コーナーの局所座標 (x,y):
  // 00=(0,0) 10=(1,0) 01=(0,1) 11=(1,1)（y は南向き=行方向）
  // 辺上の交点を線形補間で求める。辺: T(00-10), R(10-11), B(01-11), L(00-01)
  const corners = [z00, z10, z11, z01]; // 時計回り NW,NE,SE,SW
  let idx = 0;
  corners.forEach((z, i) => {
    if (z >= level) idx |= 1 << i;
  });
  if (idx === 0 || idx === 15) return [];
  const interp = (a, b, za, zb) => {
    // zb === za（同値）のときは割り算せず始点 a に寄せる（0除算で NaN を
    // 出さないための防御。通常、交差する辺では za≠zb が保証されるが、
    // 量子化 DEM の同値セルでも安全側に倒す）。
    const denom = zb - za;
    const t = denom === 0 ? 0 : (level - za) / denom;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const NW = [0, 0], NE = [1, 0], SE = [1, 1], SW = [0, 1];
  const T = () => interp(NW, NE, z00, z10);
  const R = () => interp(NE, SE, z10, z11);
  const B = () => interp(SW, SE, z01, z11);
  const L = () => interp(NW, SW, z00, z01);
  // idx ビット: 1=NW, 2=NE, 4=SE, 8=SW（>=level のとき立つ）
  const table = {
    1: [[L, T]],
    2: [[T, R]],
    3: [[L, R]],
    4: [[R, B]],
    6: [[T, B]],
    7: [[L, B]],
    8: [[B, L]],
    9: [[T, B]],
    11: [[R, B]],
    12: [[L, R]],
    13: [[T, R]],
    14: [[L, T]],
  };
  if (table[idx]) return table[idx].map(([a, b]) => [a(), b()]);
  // サドル（5: NW+SE, 10: NE+SW）: 双線形補間の鞍点値で接続を決める
  // （漸近線方式）。鞍点値 s = (z00*z11 − z10*z01) / (z00 − z10 − z01 + z11)
  // で、s がレベル以上ならレベル以上の領域がセル中央を通してつながる
  // ため、レベル未満の角を囲む配線にする。分母が 0（鞍点が無限遠）の
  // 場合は中心平均で代用する。中心平均の簡易判定は実データのサドル
  // セルで漸近線方式と食い違う例が少なからずあった（2026-12-16 検証で
  // 94件中12件）ため、v0.1.1 で漸近線方式に置き換えた。
  // ※ table と同じく、辺関数は必ず呼び出して座標に評価すること。
  //   かつて評価せずに関数オブジェクトのまま返したため、呼び出し側で
  //   関数に [0]/[1] アクセスして NaN 座標の線が生成され、実データ
  //   （量子化 DEM ではサドル配置が頻出）で .omap が開けなくなった
  //   （2026-12-09 実機 Mapper エラーで発覚）。
  const denom = z00 - z10 - z01 + z11;
  let decider = (z00 + z10 + z01 + z11) / 4; // 中心平均（フォールバック）
  if (denom !== 0) {
    const saddle = (z00 * z11 - z10 * z01) / denom;
    if (Number.isFinite(saddle)) decider = saddle;
  }
  let pairs = null;
  if (idx === 5) {
    pairs = decider >= level ? [[L, B], [T, R]] : [[L, T], [R, B]];
  } else if (idx === 10) {
    pairs = decider >= level ? [[L, T], [R, B]] : [[L, B], [T, R]];
  }
  if (pairs) return pairs.map(([a, b]) => [a(), b()]);
  return [];
}

function keyOf(p) {
  return `${Math.round(p[0] * 1e6)},${Math.round(p[1] * 1e6)}`;
}

function isFinitePoint(p) {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/**
 * 連結後のラインを整える（最終防御）。
 *  - 非有限な点を含むラインは丸ごと捨てる（NaN が1点でもあると
 *    .omap を Mapper が開けなくなるため、点だけ抜くような中途半端な
 *    処理はしない）。
 *  - 連続する同一座標の点を除く（等高線が格子点をちょうど通る場合に
 *    生じる長さ0のセグメント由来）。
 *  - 残った点が開ラインで2点未満、閉リングで3点未満のものは捨てる。
 * @returns 整えたライン、または捨てる場合は null
 */
function cleanLine(line) {
  if (line.points.some((p) => !isFinitePoint(p))) return null;
  const pts = [];
  for (const p of line.points) {
    if (pts.length && keyOf(pts[pts.length - 1]) === keyOf(p)) continue;
    pts.push(p);
  }
  if (line.closed ? pts.length < 3 : pts.length < 2) return null;
  return { points: pts, closed: line.closed };
}

/** セグメント列をポリラインへ連結する。 */
function joinSegments(segments) {
  const byKey = new Map();
  const segs = segments.map((s, i) => ({ id: i, a: s[0], b: s[1], used: false }));
  for (const s of segs) {
    for (const p of [s.a, s.b]) {
      const k = keyOf(p);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(s);
    }
  }
  const lines = [];
  for (const s of segs) {
    if (s.used) continue;
    s.used = true;
    const line = [s.a, s.b];
    // 末尾側へ延長
    for (;;) {
      const tail = line[line.length - 1];
      const next = (byKey.get(keyOf(tail)) || []).find((c) => !c.used);
      if (!next) break;
      next.used = true;
      const other = keyOf(next.a) === keyOf(tail) ? next.b : next.a;
      line.push(other);
    }
    // 先頭側へ延長
    for (;;) {
      const head = line[0];
      const prev = (byKey.get(keyOf(head)) || []).find((c) => !c.used);
      if (!prev) break;
      prev.used = true;
      const other = keyOf(prev.a) === keyOf(head) ? prev.b : prev.a;
      line.unshift(other);
    }
    const closed =
      line.length > 2 && keyOf(line[0]) === keyOf(line[line.length - 1]);
    if (closed) line.pop();
    lines.push({ points: line, closed });
  }
  return lines;
}

/**
 * @param {Array<Array<number|null>>} values DEMグリッド
 * @param {number[]} levels 等高線の標高値
 * @returns {Map<number, Array<{points: number[][], closed: boolean}>>} 標高値→ライン列
 */
function generateContours(values, levels) {
  const rows = values.length;
  const cols = values[0].length;
  const result = new Map();
  for (const level of levels) {
    const segments = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const z00 = values[r][c];
        const z10 = values[r][c + 1];
        const z01 = values[r + 1][c];
        const z11 = values[r + 1][c + 1];
        if ([z00, z10, z01, z11].some((z) => z === null || z === undefined || Number.isNaN(z))) {
          continue;
        }
        for (const [a, b] of cellSegments(z00, z10, z01, z11, level)) {
          const pa = [a[0] + c, a[1] + r];
          const pb = [b[0] + c, b[1] + r];
          // 防御: 有限でない端点を持つセグメントは連結に回さない
          if (!isFinitePoint(pa) || !isFinitePoint(pb)) continue;
          segments.push([pa, pb]);
        }
      }
    }
    const lines = [];
    for (const line of joinSegments(segments)) {
      const cleaned = cleanLine(line);
      if (cleaned) lines.push(cleaned);
    }
    result.set(level, lines);
  }
  return result;
}

/** 標高範囲から等高線レベル列を作る。interval の倍数を返す。 */
function levelsForRange(minZ, maxZ, interval) {
  const levels = [];
  const start = Math.ceil(minZ / interval) * interval;
  for (let z = start; z <= maxZ; z += interval) levels.push(z);
  return levels;
}

module.exports = { generateContours, levelsForRange, _cellSegments: cellSegments, _joinSegments: joinSegments, _cleanLine: cleanLine };
