'use strict';
/**
 * テスト専用の最小 PNG エンコーダ。
 * src/png.js（デコーダ）の検証と、標高タイルの合成フィクスチャ生成に使う。
 * 本番コードからは使わない。
 */
const zlib = require('zlib');

// CRC32（PNG チャンク用）
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** 1行に PNG フィルタを適用する（エンコード側）。 */
function filterRow(type, row, prev, bpp) {
  const out = Buffer.alloc(row.length);
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? row[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let v;
    switch (type) {
      case 0: v = row[i]; break;
      case 1: v = row[i] - a; break;
      case 2: v = row[i] - b; break;
      case 3: v = row[i] - Math.floor((a + b) / 2); break;
      case 4: v = row[i] - paeth(a, b, c); break;
      default: throw new Error(`filter type ${type}`);
    }
    out[i] = v & 0xff;
  }
  return out;
}

/**
 * RGB 8bit 画像を PNG にエンコードする。
 * @param {number} width @param {number} height
 * @param {Uint8Array|Buffer} rgb width*height*3（R,G,B 順）
 * @param {number|((y:number)=>number)} [filter] 行フィルタ種別（既定 0）
 */
function encodePngRgb(width, height, rgb, filter = 0) {
  const bpp = 3;
  const rowBytes = width * 3;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  let prev = null;
  for (let y = 0; y < height; y++) {
    const row = Buffer.from(rgb.subarray(y * rowBytes, (y + 1) * rowBytes));
    const type = typeof filter === 'function' ? filter(y) : filter;
    raw[y * (rowBytes + 1)] = type;
    filterRow(type, row, prev, bpp).copy(raw, y * (rowBytes + 1) + 1);
    prev = row;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 2; // colorType RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 汎用エンコーダ（パレット／16bit 等のデコーダ検証用）。
 * rows はフィルタ前のスキャンライン（Buffer の配列、そのまま deflate 時に
 * フィルタ 0 のバイトを前置する）。
 */
function encodePngRaw({ width, height, bitDepth, colorType, rows, palette, trns }) {
  const rowBytes = rows[0].length;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  rows.forEach((row, y) => {
    raw[y * (rowBytes + 1)] = 0;
    row.copy(raw, y * (rowBytes + 1) + 1);
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  const parts = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
  ];
  if (palette) parts.push(chunk('PLTE', palette));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', zlib.deflateSync(raw)));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

module.exports = { encodePngRgb, encodePngRaw, crc32 };
