'use strict';
/**
 * 基盤地図情報（基本項目）JPGIS GML パーサ。
 *
 * 対象形式: FGD_GMLSchema（2008、GML 3.2）の実データと公開仕様に基づく。
 * フィクスチャ（test/fixtures/fgd-*.xml）に加え、実データ ALL
 * （2026-04-01 版、2次メッシュ 544000）でも検証済み
 * （realdata/VERIFICATION.md の基本項目編参照）。
 *
 * 実データの構造（種別ごとに1ファイル、Dataset 直下に同種の地物が並ぶ。
 * 2026-04-01 版 ALL（2次メッシュ 544000）で実証済み）:
 *   <Dataset>
 *     <BldL gml:id="...">
 *       <fid>...</fid><lfSpanFr>...</lfSpanFr><tmpFlg>...</tmpFlg>
 *       <orgGILvl>2500</orgGILvl><type>普通建物</type>...   ← 属性（形状要素以外を汎用に採取）
 *       <loc><gml:Curve><gml:segments><gml:LineStringSegment>
 *         <gml:posList>緯度 経度 緯度 経度 ...</gml:posList>
 *       </gml:LineStringSegment></gml:segments></gml:Curve></loc>
 *     </BldL>
 *     ...
 *   </Dataset>
 *   形状要素の名前はジオメトリ種別で異なる（実データで確認）:
 *     線 = <loc>（中身は gml:Curve）、点 = <pos>（中身は gml:Point）、
 *     面 = <area>（中身は gml:Surface。exterior/interior の Ring、
 *     複数 curveMember の連結あり）。
 *   合成フィクスチャは全種別 <loc> で統一していたため、実データの点・面が
 *   読めない不具合があった（2026-12-09 修正。realdata/VERIFICATION.md 参照）。
 *
 * 座標の約束: GML 内は「緯度 経度」の順。本モジュールの出力座標も [lat, lon] で統一する。
 * ジオメトリ表現:
 *   point: { kind:'point', coordinates:[lat,lon] }
 *   line:  { kind:'line',  coordinates:[[lat,lon],...] }
 *   area:  { kind:'area',  exterior:[[lat,lon],...], interiors:[[[lat,lon],...],...] }
 *          リングは先頭点の複写なし（閉合は座標の繰り返しで表さない）。
 */
const { parseXml, attr, child, descendants, firstDescendant, parseNumberList } = require('./xml-lite');
const { readZipEntries } = require('./zip-lite');

/** 基本項目の主な種別コード（ファイル名・要素名に出るもの）。 */
const FGD_TYPES = [
  'BldL', 'BldA', 'RdEdg', 'RdCompt', 'RdArea', 'RdASL', 'RailCL',
  'WA', 'WL', 'Cstline', 'WStrL', 'WStrA',
  'AdmArea', 'AdmBdry', 'AdmPt', 'CommBdry', 'CommPt', 'SbBdry', 'SbPtA', 'SbPt',
  'ElevPt', 'GCP', 'Cntr', 'LeveeEdge', 'Sba', 'Park',
];

/** 形状要素の名前（ジオメトリ種別で異なる）: 線=loc、点=pos、面=area。 */
const GEOMETRY_ELEMENTS = ['loc', 'pos', 'area'];

/** ファイル名（FG-GML-5440-…-BldL-20240101.xml 等）から種別コードを引く。 */
function typeFromFileName(name) {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop().replace(/\.xml$/i, '');
  const parts = base.split('-');
  for (const p of parts) {
    if (FGD_TYPES.includes(p)) return p;
  }
  return null;
}

function pairsFromPosList(text) {
  const nums = parseNumberList(text);
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  return pts;
}

function dropDuplicateJoint(pts, next) {
  if (pts.length && next.length) {
    const a = pts[pts.length - 1];
    const b = next[0];
    if (a[0] === b[0] && a[1] === b[1]) return pts.concat(next.slice(1));
  }
  return pts.concat(next);
}

function dropClosingDuplicate(pts) {
  if (pts.length > 1) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) return pts.slice(0, -1);
  }
  return pts;
}

/** Curve 相当の要素から座標列を取り出す（複数セグメントは連結）。 */
function curvePoints(curveEl) {
  let pts = [];
  for (const pl of descendants(curveEl, 'posList')) {
    pts = dropDuplicateJoint(pts, pairsFromPosList(pl.text));
  }
  return pts;
}

/** Ring 要素（複数 curveMember の連結あり）からリング座標を取り出す。 */
function ringPoints(ringEl) {
  let pts = [];
  const members = descendants(ringEl, 'curveMember');
  const targets = members.length ? members : [ringEl];
  for (const t of targets) {
    pts = dropDuplicateJoint(pts, curvePoints(t));
  }
  return dropClosingDuplicate(pts);
}

function geometryFromLoc(loc) {
  const point = firstDescendant(loc, 'Point');
  const surface = firstDescendant(loc, 'Surface');
  if (point) {
    const pos = firstDescendant(point, 'pos');
    if (!pos) return null;
    const nums = parseNumberList(pos.text);
    if (nums.length < 2) return null;
    return { kind: 'point', coordinates: [nums[0], nums[1]] };
  }
  if (surface) {
    const exteriorEl = firstDescendant(surface, 'exterior');
    if (!exteriorEl) return null;
    const exterior = ringPoints(exteriorEl);
    const interiors = descendants(surface, 'interior').map(ringPoints).filter((r) => r.length >= 3);
    return { kind: 'area', exterior, interiors };
  }
  // 線: Curve / LineString / CompositeCurve のいずれか
  const pts = curvePoints(loc);
  if (pts.length >= 2) return { kind: 'line', coordinates: pts };
  return null;
}

/** 地物要素の形状要素（loc/pos/area のいずれか）を返す。無ければ null。 */
function geometryElement(el) {
  for (const name of GEOMETRY_ELEMENTS) {
    const g = child(el, name);
    if (g) return g;
  }
  return null;
}

/** 地物要素1件をパースする。形状要素を持たない要素は null。 */
function parseFeature(el) {
  const loc = geometryElement(el);
  if (!loc) return null;
  const geometry = geometryFromLoc(loc);
  if (!geometry) return null;
  const attributes = {};
  for (const c of el.children) {
    if (GEOMETRY_ELEMENTS.includes(c.tag)) continue;
    // 子要素がテキストだけのものを属性として採取する（入れ子は文字列化しない）
    if (c.children.length === 0) attributes[c.tag] = c.text;
  }
  const fidEl = child(el, 'fid');
  return {
    type: el.tag,
    id: attr(el, 'id') || (fidEl ? fidEl.text : null),
    attributes,
    geometry,
  };
}

/**
 * 基盤地図情報 XML 文字列をパースする。
 * @returns {{fileType: string|null, features: Array}}
 *   fileType はファイル名から分かる種別（引数 fileName がある場合）。無ければ
 *   地物が全て同種ならその種別、混在すれば null。
 */
function parseFgdXml(xml, fileName) {
  const root = parseXml(xml);
  const features = [];
  const walk = (node) => {
    for (const c of node.children) {
      if (geometryElement(c)) {
        const f = parseFeature(c);
        if (f) features.push(f);
      } else {
        walk(c);
      }
    }
  };
  walk(root);
  let fileType = typeFromFileName(fileName);
  if (!fileType && features.length) {
    const types = new Set(features.map((f) => f.type));
    if (types.size === 1) fileType = features[0].type;
  }
  return { fileType, features };
}

/** 複数ファイル（{name, xml}）をまとめてパースする。 */
function parseFgdFiles(files) {
  const features = [];
  const perFile = files.map((f) => {
    const r = parseFgdXml(f.xml, f.name);
    features.push(...r.features);
    return { name: f.name, fileType: r.fileType, count: r.features.length };
  });
  return { features, perFile };
}

/** ZIP（Buffer）内の .xml を全てパースする。 */
function parseFgdZip(buf) {
  const entries = readZipEntries(buf).filter((e) => /\.xml$/i.test(e.name));
  return parseFgdFiles(entries.map((e) => ({ name: e.name, xml: e.data.toString('utf8') })));
}

/** 種別ごとに件数を集計する。 */
function countByType(features) {
  const out = {};
  for (const f of features) out[f.type] = (out[f.type] || 0) + 1;
  return out;
}

module.exports = { FGD_TYPES, typeFromFileName, parseFgdXml, parseFgdFiles, parseFgdZip, countByType };
