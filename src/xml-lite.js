'use strict';
/**
 * 依存なしの最小 XML パーサ（基盤地図情報／DEM の JPGIS GML 読解専用）。
 *
 * 完全な XML 仕様実装ではない。GML の実データで現れる範囲
 * （宣言・コメント・名前空間付き要素・属性・自己終了タグ・CDATA・実体参照）に絞る。
 * ノード形式: { tag: ローカル名, rawTag: 接頭辞付きタグ, attrs: {rawName: value},
 *               children: [node], text: 直接のテキスト連結 }
 */

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[body] !== undefined ? ENTITIES[body] : m;
  });
}

function localName(raw) {
  const i = raw.indexOf(':');
  return i >= 0 ? raw.slice(i + 1) : raw;
}

function parseXml(xml) {
  if (typeof xml !== 'string') throw new TypeError('parseXml: 文字列が必要です');
  let pos = 0;
  const len = xml.length;
  const stack = [];
  let root = null;

  const attach = (node) => {
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (!root) root = node;
    else throw new Error('XML: ルート要素が複数あります');
  };

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    if (lt > pos && stack.length) {
      stack[stack.length - 1].text += decodeEntities(xml.slice(pos, lt));
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) throw new Error('XML: コメントが閉じていません');
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new Error('XML: CDATAが閉じていません');
      if (stack.length) stack[stack.length - 1].text += xml.slice(lt + 9, end);
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new Error('XML: 処理命令が閉じていません');
      pos = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end < 0) throw new Error('XML: 宣言が閉じていません');
      pos = end + 1;
      continue;
    }
    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) throw new Error('XML: タグが閉じていません');
    let inner = xml.slice(lt + 1, gt);
    pos = gt + 1;
    if (inner.startsWith('/')) {
      const raw = inner.slice(1).trim();
      const node = stack.pop();
      if (!node || node.rawTag !== raw) {
        throw new Error(`XML: 終了タグ不一致 </${raw}>`);
      }
      node.text = node.text.trim();
      continue;
    }
    let selfClosing = false;
    if (inner.endsWith('/')) {
      selfClosing = true;
      inner = inner.slice(0, -1);
    }
    const sp = inner.search(/\s/);
    const rawTag = sp < 0 ? inner : inner.slice(0, sp);
    const attrSrc = sp < 0 ? '' : inner.slice(sp + 1);
    const attrs = {};
    const attrRe = /([^\s=]+)\s*=\s*"([^"]*)"|([^\s=]+)\s*=\s*'([^']*)'/g;
    let am;
    while ((am = attrRe.exec(attrSrc))) {
      attrs[am[1] || am[3]] = decodeEntities(am[2] !== undefined ? am[2] : am[4]);
    }
    const node = { tag: localName(rawTag), rawTag, attrs, children: [], text: '' };
    attach(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length) throw new Error(`XML: 未閉鎖の要素があります: ${stack[stack.length - 1].rawTag}`);
  if (!root) throw new Error('XML: ルート要素がありません');
  return root;
}

/** 属性をローカル名で引く（接頭辞の有無を吸収）。 */
function attr(node, name) {
  if (node.attrs[name] !== undefined) return node.attrs[name];
  for (const k of Object.keys(node.attrs)) {
    if (localName(k) === name) return node.attrs[k];
  }
  return undefined;
}

/** 子要素をローカル名で探す（直接の子のみ）。 */
function child(node, name) {
  return node.children.find((c) => c.tag === name) || null;
}

function children(node, name) {
  return node.children.filter((c) => c.tag === name);
}

/** 子孫をローカル名で全て集める（深さ優先、文書順）。 */
function descendants(node, name, out = []) {
  for (const c of node.children) {
    if (c.tag === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

function firstDescendant(node, name) {
  for (const c of node.children) {
    if (c.tag === name) return c;
    const hit = firstDescendant(c, name);
    if (hit) return hit;
  }
  return null;
}

/** 数値列テキスト（"36.1 140.2 ..." 等）を数値配列にする。 */
function parseNumberList(text) {
  return text.trim().split(/[\s,]+/).filter(Boolean).map(Number);
}

module.exports = { parseXml, attr, child, children, descendants, firstDescendant, parseNumberList, localName };
