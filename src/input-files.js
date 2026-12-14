'use strict';
/**
 * 補助入力ファイルの振り分け。
 *
 * ユーザーがファイル選択で追加したファイルを読み、内容で振り分ける:
 *  - ZIP（基盤地図情報の配布形式）: 中の .xml を1件ずつ振り分ける
 *  - 基盤地図情報 XML: fgd.js で地物として読む
 *  - DEM XML（tupleList を含むもの）: dem.js で標高グリッドとして読む
 *
 * 振り分けに失敗した XML は parseErrors に理由つきで残す（黙って落とさない）。
 */
const { parseFgdXml } = require('./fgd');
const { parseDemXml } = require('./dem');
const { readZipEntries } = require('./zip-lite');

function isZip(buf) {
  return buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b; // 'PK'
}

function isDemXml(xml) {
  return /<[^>]*tupleList>/.test(xml) || /<DEM[\s>]/.test(xml);
}

/**
 * @param {{name: string, data: Buffer|string}} file
 * @returns {{features: Array, dems: Array<{name: string, dem: object}>,
 *            fileInfos: Array<object>, parseErrors: string[]}}
 */
function loadInputFile(file) {
  const buf = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
  const out = { features: [], dems: [], fileInfos: [], parseErrors: [] };

  const routeXml = (name, xml) => {
    try {
      if (isDemXml(xml)) {
        const dem = parseDemXml(xml, name);
        out.dems.push({ name, dem });
        out.fileInfos.push({
          entry: name,
          kind: 'DEM',
          meshCode: dem.meshCode,
          demType: dem.demType,
        });
      } else {
        const r = parseFgdXml(xml, name);
        out.features.push(...r.features);
        out.fileInfos.push({
          entry: name,
          kind: '基盤地図情報',
          fileType: r.fileType,
          featureCount: r.features.length,
        });
      }
    } catch (e) {
      out.parseErrors.push(`ファイル「${name}」を読み込めませんでした（${e.message}）`);
    }
  };

  if (isZip(buf)) {
    let entries;
    try {
      entries = readZipEntries(buf);
    } catch (e) {
      throw new Error(`ZIP を展開できませんでした（${e.message}）`);
    }
    const xmlEntries = entries.filter((e) => /\.xml$/i.test(e.name));
    if (xmlEntries.length === 0) {
      out.parseErrors.push(`ファイル「${file.name}」の ZIP 内に XML がありませんでした`);
    }
    for (const e of xmlEntries) routeXml(e.name, e.data.toString('utf8'));
  } else {
    routeXml(file.name, buf.toString('utf8'));
  }
  return out;
}

module.exports = { loadInputFile, isZip, isDemXml };
