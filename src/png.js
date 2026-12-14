'use strict';
/**
 * 最小 PNG デコーダ（依存なし、Node 標準の zlib のみ使用）。
 *
 * 目的: 地理院の標高タイル（256×256、8bit RGB、非インターレース）を
 * メインプロセスで読み取ること。あわせて一般的な PNG（グレースケール／
 * パレット／RGBA、16bit、フィルタ全種）もデコードできるようにしてある。
 * インターレース（Adam7）には対応しない（標高タイルは非インターレース）。
 *
 * 出力: { width, height, data } — data は RGBA 4バイト/画素の Uint8Array。
 * 16bit 画像は上位バイトを採用する。パレット画像は PLTE／tRNS で展開する。
 */
const zlib = require('zlib');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SAMPLES = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }; // colorType → 画素あたりサンプル数

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** フィルタ済みスキャンライン列を復元する（PNG 仕様の Unfilter）。 */
function unfilter(raw, width, height, bytesPerRow, bpp) {
  const out = Buffer.alloc(bytesPerRow * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (bytesPerRow + 1)];
    const rowOff = y * (bytesPerRow + 1) + 1;
    const outOff = y * bytesPerRow;
    const prevOff = outOff - bytesPerRow;
    for (let i = 0; i < bytesPerRow; i++) {
      const v = raw[rowOff + i];
      const a = i >= bpp ? out[outOff + i - bpp] : 0;
      const b = y > 0 ? out[prevOff + i] : 0;
      const c = y > 0 && i >= bpp ? out[prevOff + i - bpp] : 0;
      let r;
      switch (filter) {
        case 0: r = v; break;
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + Math.floor((a + b) / 2); break;
        case 4: r = v + paeth(a, b, c); break;
        default: throw new Error(`PNG: 未対応のフィルタ種別です (${filter})`);
      }
      out[outOff + i] = r & 0xff;
    }
  }
  return out;
}

/** 低ビット深度（1/2/4）のパック済み行からサンプル値を取り出す。 */
function unpackSample(row, rowOff, index, bitDepth) {
  const bitPos = index * bitDepth;
  const byte = row[rowOff + (bitPos >> 3)];
  const shift = 8 - bitDepth - (bitPos & 7);
  const mask = (1 << bitDepth) - 1;
  return (byte >> shift) & mask;
}

function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('PNG: シグネチャが不正です');
  }
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idat = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (!ihdr) throw new Error('PNG: IHDR がありません');
  if (ihdr.interlace !== 0) throw new Error('PNG: インターレース画像には対応していません');
  const samples = SAMPLES[ihdr.colorType];
  if (samples === undefined) throw new Error(`PNG: 未対応のカラータイプです (${ihdr.colorType})`);
  const { width, height, bitDepth } = ihdr;
  if (![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error(`PNG: 未対応のビット深度です (${bitDepth})`);
  if (ihdr.colorType === 3 && !palette) throw new Error('PNG: パレット（PLTE）がありません');

  const bitsPerPixel = samples * bitDepth;
  const bytesPerRow = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (bytesPerRow + 1) * height) throw new Error('PNG: 画像データが不足しています');
  const recon = unfilter(raw, width, height, bytesPerRow, bpp);

  const out = new Uint8Array(width * height * 4);
  const maxVal = (1 << bitDepth) - 1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * bytesPerRow;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      // サンプル値を 0..255 に正規化して取り出す
      const sample = (s) => {
        if (bitDepth === 8) return recon[rowOff + x * samples + s];
        if (bitDepth === 16) return recon[rowOff + (x * samples + s) * 2];
        const v = unpackSample(recon, rowOff, x * samples + s, bitDepth);
        return Math.round((v * 255) / maxVal);
      };
      switch (ihdr.colorType) {
        case 0: { // グレースケール
          const g = sample(0);
          out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
          break;
        }
        case 2: // RGB
          out[o] = sample(0); out[o + 1] = sample(1); out[o + 2] = sample(2); out[o + 3] = 255;
          break;
        case 3: { // パレット
          const idx = bitDepth === 8 ? recon[rowOff + x] : unpackSample(recon, rowOff, x, bitDepth);
          const p = idx * 3;
          out[o] = palette[p] || 0; out[o + 1] = palette[p + 1] || 0; out[o + 2] = palette[p + 2] || 0;
          out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
          break;
        }
        case 4: { // グレースケール＋アルファ
          const g = sample(0);
          out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = sample(1);
          break;
        }
        case 6: // RGBA
          out[o] = sample(0); out[o + 1] = sample(1); out[o + 2] = sample(2); out[o + 3] = sample(3);
          break;
      }
    }
  }
  return { width, height, data: out };
}

module.exports = { decodePng };
