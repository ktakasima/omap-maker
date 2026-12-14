'use strict';
/**
 * 依存なしの最小 ZIP リーダー（基盤地図情報の配布 ZIP 読解専用）。
 * 対応: store（無圧縮）／deflate、ZIP64 は非対応（基盤地図情報の単体 ZIP は通常該当しない）。
 * 暗号化・分割アーカイブは非対応で、その場合は例外を投げる。
 */
const zlib = require('zlib');

function readZipEntries(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  // End of Central Directory を末尾から探す
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP: End of Central Directory が見つかりません');
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('ZIP: Central Directory の署名が不正です');
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x1) throw new Error(`ZIP: 暗号化エントリは非対応です: ${name}`);
    if (compSize === 0xffffffff) throw new Error(`ZIP: ZIP64 は非対応です: ${name}`);
    // ローカルヘッダから実データ位置を求める
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP: ローカルヘッダが不正です: ${name}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error(`ZIP: 未対応の圧縮方式 ${method}: ${name}`);
    entries.push({ name, data });
  }
  return entries;
}

module.exports = { readZipEntries };
