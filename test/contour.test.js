'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateContours, levelsForRange, _cellSegments, _cleanLine } = require('../src/contour');

test('levelsForRange: 5m間隔で倍数レベルを返す', () => {
  assert.deepEqual(levelsForRange(3, 27, 5), [5, 10, 15, 20, 25]);
  assert.deepEqual(levelsForRange(0, 10, 5), [0, 5, 10]);
});

test('平面斜面 (z = 列番号): 等高線は期待位置の直線になる', () => {
  // 11x11、z = col（0..10m）。level 5 の線は x=5 の縦線1本のはず
  const grid = Array.from({ length: 11 }, () => Array.from({ length: 11 }, (_, c) => c));
  const contours = generateContours(grid, [5]);
  const lines = contours.get(5);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].closed, false);
  for (const [x] of lines[0].points) {
    assert.ok(Math.abs(x - 5) < 1e-9, `x=${x}`);
  }
  // 南北端まで届く（y=0 と y=10 を含む）
  const ys = lines[0].points.map((p) => p[1]);
  assert.ok(ys.includes(0) && ys.includes(10));
});

test('円錐 (z = 100 - 距離): 等高線は閉じたリングになる', () => {
  const n = 21, c0 = 10;
  const grid = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => 100 - Math.hypot(c - c0, r - c0)),
  );
  const contours = generateContours(grid, [95, 90]);
  for (const level of [95, 90]) {
    const lines = contours.get(level);
    assert.ok(lines.length >= 1, `level ${level}`);
    assert.ok(lines.some((l) => l.closed), `level ${level} に閉リングがあること`);
  }
  // level 90 のリング半径は約10セル（中心から全方向）
  const ring = contours.get(90).find((l) => l.closed);
  for (const [x, y] of ring.points) {
    const r = Math.hypot(x - c0, y - c0);
    assert.ok(Math.abs(r - 10) < 0.75, `r=${r}`);
  }
});

test('欠測 (null) に接するセルには線を引かない', () => {
  const grid = Array.from({ length: 5 }, () => Array.from({ length: 5 }, (_, c) => c * 3));
  grid[2][2] = null;
  const contours = generateContours(grid, [6]);
  const lines = contours.get(6);
  // 欠測セル周辺で線が途切れるため、欠測点 (2,2) の近傍を通る点はない
  for (const l of lines) {
    for (const [x, y] of l.points) {
      assert.ok(!(Math.abs(x - 2) < 1 && Math.abs(y - 2) < 1), `(${x},${y})`);
    }
  }
});

test('レベルが標高範囲外ならラインなし', () => {
  const grid = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => 100));
  const contours = generateContours(grid, [50]);
  assert.equal(contours.get(50).length, 0);
});

test('回帰: サドルセル（idx 5 / idx 10）のセグメント端点は評価済みの有限座標である', () => {
  // 2026-12-09 実データ DEM10B で発覚した不具合: サドル分岐が辺関数を
  // 評価せずに返し、端点が関数オブジェクトになって NaN 座標の線が
  // 生成された。実データで実際に現れた値の組み合わせで検証する。
  // idx 5: NW・SE がレベル以上（z00=25.3, z10=24.9, z01=24.7, z11=26.4 / level 25）
  const segs5 = _cellSegments(25.3, 24.9, 24.7, 26.4, 25);
  assert.equal(segs5.length, 2);
  // idx 10: NE・SW がレベル以上（z00=24.7, z10=25.3, z01=26.4, z11=24.9 / level 25）
  const segs10 = _cellSegments(24.7, 25.3, 26.4, 24.9, 25);
  assert.equal(segs10.length, 2);
  for (const segs of [segs5, segs10]) {
    for (const seg of segs) {
      for (const p of seg) {
        assert.ok(Array.isArray(p), '端点は座標配列であること（関数ではない）');
        assert.ok(Number.isFinite(p[0]) && Number.isFinite(p[1]), `(${p})`);
      }
    }
  }
});

test('回帰: 量子化DEM（同値セル・サドル・平坦部・レベルちょうどの値）でも NaN 座標を生成しない', () => {
  // 0.1m 量子化を模したグリッド。サドル配置、レベルちょうどの 25.0 の
  // 平坦部、同値の隣接セルを含む。
  const grid = [
    [25.3, 24.9, 25.3, 25.0, 25.0],
    [24.7, 26.4, 24.7, 25.0, 25.0],
    [25.3, 24.9, 25.3, 24.9, 25.3],
    [24.7, 26.4, 24.7, 26.4, 24.7],
  ];
  const lines = generateContours(grid, [25]).get(25);
  assert.ok(lines.length >= 1, '等高線が生成されること');
  for (const l of lines) {
    assert.ok(
      l.closed ? l.points.length >= 3 : l.points.length >= 2,
      'ラインの点数が下限を満たすこと',
    );
    for (const [x, y] of l.points) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `(${x},${y})`);
    }
    for (let i = 1; i < l.points.length; i++) {
      assert.ok(
        l.points[i][0] !== l.points[i - 1][0] || l.points[i][1] !== l.points[i - 1][1],
        '連続する同一座標が残らないこと',
      );
    }
  }
  // 完全に平坦でレベルちょうどのグリッドでは線を引かない
  const flat = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => 25));
  assert.equal(generateContours(flat, [25]).get(25).length, 0);
});

test('回帰: サドル判定は漸近線方式（双線形の鞍点値）で接続を決める', () => {
  // v0.1.1 で中心平均の簡易判定から漸近線方式に置き換えた。
  // 中心平均と鞍点値で判定が食い違うケースで、鞍点値側の配線になること。
  // idx 5: NW=6, NE=4.9, SW=0, SE=6 / level 5
  //   中心平均 = 4.225（< 5 なら [L,T],[R,B]）、鞍点値 = 36/7.1 ≒ 5.07
  //   （>= 5 なので、レベル未満の角を囲む [L,B],[T,R] が正しい）
  const key = (p) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const segKeys = (segs) =>
    segs.map((s) => [key(s[0]), key(s[1])].sort().join('~')).sort();
  const segs5 = _cellSegments(6, 4.9, 0, 6, 5);
  // T=(0.9091,0) R=(1,0.0909) B=(0.8333,1) L=(0,0.1667)
  assert.deepEqual(segKeys(segs5), ['0,1667~8333,10000', '10000,909~9091,0']);
  // idx 10（鏡像）: NW=0, NE=6, SW=6, SE=4.9 / level 5、鞍点値 ≒ 5.07
  const segs10 = _cellSegments(0, 6, 6, 4.9, 5);
  // T=(0.8333,0) R=(1,0.9091) B=(0.9091,1) L=(0,0.8333)
  assert.deepEqual(segKeys(segs10), ['0,8333~8333,0', '10000,9091~9091,10000']);
});

test('_cleanLine: 非有限点を含むライン・退化したラインを捨て、連続同一座標を除く', () => {
  assert.equal(_cleanLine({ points: [[0, 0], [NaN, NaN]], closed: false }), null);
  assert.equal(_cleanLine({ points: [[1, 1]], closed: false }), null);
  assert.equal(_cleanLine({ points: [[1, 1], [1, 1]], closed: false }), null);
  assert.equal(_cleanLine({ points: [[0, 0], [1, 0]], closed: true }), null); // 閉リングは3点未満不可
  const cleaned = _cleanLine({ points: [[0, 0], [0, 0], [1, 0], [2, 0]], closed: false });
  assert.deepEqual(cleaned.points, [[0, 0], [1, 0], [2, 0]]);
  assert.equal(cleaned.closed, false);
});
