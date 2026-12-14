'use strict';
// PNG デコーダ（src/png.js）の検証。エンコーダはテスト専用ヘルパー。
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodePng } = require('../src/png');
const { encodePngRgb, encodePngRaw } = require('./png-test-helper');

function sampleRgb(w, h) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    rgb[i * 3] = (i * 37) % 256;
    rgb[i * 3 + 1] = (i * 91 + 13) % 256;
    rgb[i * 3 + 2] = (i * 53 + 200) % 256;
  }
  return rgb;
}

test('RGB PNG の往復（フィルタなし）', () => {
  const rgb = sampleRgb(17, 9);
  const png = decodePng(encodePngRgb(17, 9, rgb));
  assert.equal(png.width, 17);
  assert.equal(png.height, 9);
  for (let i = 0; i < 17 * 9; i++) {
    assert.equal(png.data[i * 4], rgb[i * 3]);
    assert.equal(png.data[i * 4 + 1], rgb[i * 3 + 1]);
    assert.equal(png.data[i * 4 + 2], rgb[i * 3 + 2]);
    assert.equal(png.data[i * 4 + 3], 255);
  }
});

test('全フィルタ種別（0〜4）の復元', () => {
  const rgb = sampleRgb(31, 10);
  for (const type of [0, 1, 2, 3, 4]) {
    const png = decodePng(encodePngRgb(31, 10, rgb, type));
    for (let i = 0; i < 31 * 10; i++) {
      assert.equal(png.data[i * 4], rgb[i * 3], `filter ${type} px ${i}`);
      assert.equal(png.data[i * 4 + 1], rgb[i * 3 + 1]);
      assert.equal(png.data[i * 4 + 2], rgb[i * 3 + 2]);
    }
  }
  // 行ごとにフィルタを変えたものも復元できること
  const png = decodePng(encodePngRgb(31, 10, rgb, (y) => y % 5));
  for (let i = 0; i < 31 * 10; i++) {
    assert.equal(png.data[i * 4], rgb[i * 3]);
  }
});

test('パレット PNG の展開', () => {
  const palette = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
  const rows = [Buffer.from([0, 1, 2, 3]), Buffer.from([3, 2, 1, 0])];
  const png = decodePng(encodePngRaw({ width: 4, height: 2, bitDepth: 8, colorType: 3, rows, palette }));
  assert.deepEqual([...png.data.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...png.data.slice(4, 8)], [0, 255, 0, 255]);
  assert.deepEqual([...png.data.slice(8, 12)], [0, 0, 255, 255]);
  assert.deepEqual([...png.data.slice(12, 16)], [10, 20, 30, 255]);
});

test('16bit PNG は上位バイトを採用する', () => {
  // 2x1、RGB 16bit: (0x1234, 0xabcd, 0x00ff), (0xff00, 0x8001, 0x7f80)
  const row = Buffer.from([
    0x12, 0x34, 0xab, 0xcd, 0x00, 0xff,
    0xff, 0x00, 0x80, 0x01, 0x7f, 0x80,
  ]);
  const png = decodePng(encodePngRaw({ width: 2, height: 1, bitDepth: 16, colorType: 2, rows: [row] }));
  assert.deepEqual([...png.data], [0x12, 0xab, 0x00, 255, 0xff, 0x80, 0x7f, 255]);
});

test('グレースケール PNG は RGB に展開される', () => {
  const row = Buffer.from([0, 128, 255]);
  const png = decodePng(encodePngRaw({ width: 3, height: 1, bitDepth: 8, colorType: 0, rows: [row] }));
  assert.deepEqual([...png.data], [0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
});

test('壊れた入力は例外になる', () => {
  assert.throws(() => decodePng(Buffer.from('not a png')), /シグネチャ/);
  assert.throws(() => decodePng(Buffer.alloc(0)), /シグネチャ/);
});
