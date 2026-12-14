'use strict';
/**
 * .omap（OpenOrienteering Mapper ネイティブ形式、XML version 9）生成。
 *
 * 形式の要点（Mapper 公式ソース src/core/georeferencing.cpp 等で確認済み）:
 *  - ルート: <map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">
 *  - <colors> の後に <barrier> が <symbols> <parts> <templates> <view> を包む。
 *  - georeferencing: <georeferencing scale="10000" grid_scale_factor="..."
 *      auxiliary_scale_factor="1" declination="..." grivation="...">
 *    ※ declination は地理院「磁気図2020.0年値」偏角一覧（declination.js）から
 *      自動設定する。grivation は「丸め済み declination − 丸め済み子午線収差」
 *      で作る（ペアとして整合する丸め。未丸め同士の引き算を最後に丸めると
 *      Mapper 0.9.5 の読み込み整合チェックで警告＋自動書き換えが起きるため。
 *      詳細は declination.js の冒頭コメント）。小数2桁・末尾ゼロ省略。
 *    ※ ref_point_deg は小数8桁固定。いずれも本人の実物ファイルの書式に合わせた。
 *      <projected_crs id="EPSG">
 *        <spec language="PROJ.4">+init=epsg:6677</spec>
 *        <parameter>6677</parameter>
 *        <ref_point x="(東方m)" y="(北方m)"/>
 *      </projected_crs>
 *    ※ id="EPSG"＋spec テンプレート "+init=epsg:%1"＋parameter の形にしないと、
 *      Mapper の CRS テンプレート照合に失敗し「カスタム PROJ4」表示になる
 *      （crs_template_implementation.cpp / georeferencing.cpp の save 形式に合わせる。
 *       要素順も save() どおり spec→parameter→ref_point）。
 *      <geographic_crs id="Geographic coordinates">
 *        <spec language="PROJ.4">+proj=latlong +datum=WGS84</spec>
 *        <ref_point_deg lat=".." lon=".."/>
 *      </geographic_crs>
 *    </georeferencing>
 *    ※ geographic_crs の spec は Mapper 側がこの文字列と完全一致を要求する。
 *    ※ 紙面基準点 (0,0) のとき <ref_point>（紙面側）は省略される（公式の書き出しと同じ）。
 *  - オブジェクト座標: 紙面座標 0.001mm 単位の整数。x=東、y=南（画面方向）。
 *    紙面換算: dx_mm = (Y - Yref) * 1000 / (scale * k), dy_mm = -(X - Xref) * 1000 / (scale * k)
 *    ここで k は基準点の縮尺係数（grid_scale_factor）。投影座標の距離は地表距離×k で
 *    あるため、k で割ることで紙面距離が地表距離と一致する。
 *  - 線・面オブジェクト: <object type="1" symbol="(symbol id)"><coords count="n">x y;x y ...</coords></object>
 *    閉合リングの最終点は先頭点の複写にフラグ 18（ClosePoint=2 | HolePoint=16）を付ける。
 *    点オブジェクト: type="0"、coords は1点。
 *  - テキストオブジェクト: type="4"、coords はアンカー1点で、本文は <text> に入る:
 *      <object type="4" symbol="(id)" h_align="0" v_align="0"><coords count="1">x y;</coords><text>本文</text></object>
 *    （本人の実物ファイル reference/sample_okunikko.omap のテキストオブジェクトで
 *      構造を確認済み。h_align/v_align は実物の値 0/0 をそのまま使う）
 *  - 標高点ペア（kind='spotheight'）: ドット（点オブジェクト、例 603.0）と
 *    標高値テキスト（例 603.1）を2オブジェクトで生成する。テキストのアンカーは
 *    ドットから紙面で右へ SPOT_HEIGHT_TEXT_OFFSET.dx、下へ同 dy ずらす
 *    （実物の配置例: ドット (-107850,115970) に対しテキスト (-105370,116980)、
 *      すなわち +2480/+1010。当初これに倣い +2500/+1000 としたが、
 *      利用者フィードバック（2026-12-09）で1mm寄せ、現在は +1500/+1000）。
 *
 * 記号セット: assets/ISOM2017-2_10000.omap（Mapper 公式リポジトリの
 * 「symbol sets/10000/ISOM 2017-2_10000.omap」）をスケルトンとして読み、
 * その colors / symbols / templates / view をそのまま使い、
 * georeferencing と parts だけを差し替える。
 */
const fs = require('fs');
const path = require('path');
const { epsgOfZone, scaleFactorAt } = require('./plane-rect');
const { declinationPairAt, pairedGrivation } = require('./declination');

const DEFAULT_SKELETON = path.join(__dirname, '..', 'assets', 'ISOM2017-2_10000.omap');

/** スケルトンから code → symbol id の対応表を作る。 */
function symbolIdByCode(skeletonXml, code) {
  const re = new RegExp(`<symbol type="\\d+" id="(\\d+)" code="${code}"`);
  const m = skeletonXml.match(re);
  if (!m) throw new Error(`スケルトンに記号 code=${code} がありません`);
  return Number(m[1]);
}

function fmt(n, digits = 6) {
  return Number(n.toFixed(digits)).toString();
}

/** 標高点テキストのアンカーをドットからずらす量（紙面 0.001mm 単位）。
 *  当初は実物の配置例（+2480/+1010）に倣い +2500/+1000 としたが、
 *  利用者の実機確認フィードバック（2026-12-09「あと1mmドットに近づけて良い」）
 *  を受けて +1500/+1000 に変更した。 */
const SPOT_HEIGHT_TEXT_OFFSET = { dx: 1500, dy: 1000 };

function escapeXmlText(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 紙面座標変換器を作る。
 * @param {{scale:number, zone:number, refLat:number, refLon:number, refX:number, refY:number}} geo
 *   refX/refY は基準点の平面直角座標（m）。refLat/refLon は同じ点の緯度経度。
 */
function makePaperTransform(geo) {
  const k = scaleFactorAt(geo.refLat, geo.refLon, geo.zone);
  const factor = 1e6 / (geo.scale * k); // 投影m → 紙面 0.001mm
  return {
    k,
    /** 平面直角 (X=北, Y=東) → 紙面 [x, y]（0.001mm整数） */
    toPaper(X, Y) {
      return [
        Math.round((Y - geo.refY) * factor) + 0, // +0 は -0 の混入防止
        Math.round(-(X - geo.refX) * factor) + 0,
      ];
    },
    /** 紙面 [x, y] → 平面直角 {X, Y}（検証・逆変換用） */
    toProjected(px, py) {
      return {
        X: geo.refX - (py / factor),
        Y: geo.refY + px / factor,
      };
    },
  };
}

function georeferencingXml(geo, k, angles) {
  const epsg = epsgOfZone(geo.zone);
  // 属性順と書式は Mapper の save() と実物ファイル（本人の保存例）に合わせる:
  // scale → grid_scale_factor → auxiliary_scale_factor → declination → grivation。
  // auxiliary_scale_factor は grid_scale_factor を書くとき常に併記される（実物: "1"）。
  // declination/grivation は小数2桁に丸め、末尾のゼロは落とす（実物: -7.83 / -7.6）。
  let attrs = `scale="${geo.scale}" grid_scale_factor="${fmt(k, 8)}" auxiliary_scale_factor="1"`;
  if (angles && angles.declination !== null && angles.declination !== undefined) {
    attrs += ` declination="${fmt(angles.declination, 2)}"`;
    if (angles.grivation !== null && angles.grivation !== undefined) {
      attrs += ` grivation="${fmt(angles.grivation, 2)}"`;
    }
  }
  return (
    `<georeferencing ${attrs}>` +
    `<projected_crs id="EPSG">` +
    `<spec language="PROJ.4">+init=epsg:${epsg}</spec>` +
    `<parameter>${epsg}</parameter>` +
    `<ref_point x="${fmt(geo.refY)}" y="${fmt(geo.refX)}"/>` +
    `</projected_crs>` +
    `<geographic_crs id="Geographic coordinates">` +
    `<spec language="PROJ.4">+proj=latlong +datum=WGS84</spec>` +
    // ref_point_deg は実物どおり小数8桁固定（末尾ゼロも落とさない）
    `<ref_point_deg lat="${geo.refLat.toFixed(8)}" lon="${geo.refLon.toFixed(8)}"/>` +
    `</geographic_crs>` +
    `</georeferencing>`
  );
}

function textObjectXml(symbolId, px, py, text) {
  return (
    `<object type="4" symbol="${symbolId}" h_align="0" v_align="0">` +
    `<coords count="1">${px} ${py};</coords><text>${escapeXmlText(text)}</text></object>`
  );
}

/** オブジェクト1件を XML 文字列の配列にする（標高点ペアは2件になる）。
 *  最終防御: 有限でない座標を含むオブジェクト、および線として成立しない
 *  オブジェクト（2点未満・全点同一）は書き出さず空配列を返す
 *  （NaN が1つでも混入すると Mapper がファイル全体を開けなくなるため。
 *   2026-12-09 の実データ等高線 NaN 混入の再発防止）。 */
function objectXml(obj, transform) {
  const pts = obj.coordsXY.map(([X, Y]) => transform.toPaper(X, Y));
  if (pts.length === 0) return [];
  if (pts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return [];
  if (obj.kind === 'point') {
    return [`<object type="0" symbol="${obj.symbolId}"><coords count="1">${pts[0][0]} ${pts[0][1]};</coords></object>`];
  }
  if (obj.kind === 'text') {
    return [textObjectXml(obj.symbolId, pts[0][0], pts[0][1], obj.text || '')];
  }
  if (obj.kind === 'spotheight') {
    const dot =
      `<object type="0" symbol="${obj.symbolId}"><coords count="1">${pts[0][0]} ${pts[0][1]};</coords></object>`;
    const text = textObjectXml(
      obj.textSymbolId,
      pts[0][0] + SPOT_HEIGHT_TEXT_OFFSET.dx,
      pts[0][1] + SPOT_HEIGHT_TEXT_OFFSET.dy,
      obj.text || '',
    );
    return [dot, text];
  }
  // 線・面: 2点未満、または全点が同一座標だけの線はオブジェクト化しない
  if (pts.length < 2) return [];
  if (pts.every(([x, y]) => x === pts[0][0] && y === pts[0][1])) return [];
  let coords = pts.map(([x, y]) => `${x} ${y}`).join(';') + ';';
  let count = pts.length;
  if (obj.closed) {
    coords += `${pts[0][0]} ${pts[0][1]} 18;`;
    count += 1;
  }
  return [`<object type="1" symbol="${obj.symbolId}"><coords count="${count}">${coords}</coords></object>`];
}

/**
 * .omap 文字列を生成する。
 * @param {object} opts
 * @param {number} opts.scale 縮尺分母（10000 等）
 * @param {number} opts.zone 平面直角の系番号
 * @param {number} opts.refLat 基準点緯度 / opts.refLon 基準点経度
 * @param {number} opts.refX 基準点の平面直角 X / opts.refY 同 Y
 * @param {Array<object>} opts.objects オブジェクト列。各要素:
 *   {kind:'line'|'area'|'point', symbolCode, coordsXY, closed?}
 *   {kind:'text', symbolCode（テキスト記号）, coordsXY（アンカー1点）, text}
 *   {kind:'spotheight', symbolCode（ドット記号）, textSymbolCode（テキスト記号）,
 *    coordsXY（1点）, text} … ドット＋テキストの2オブジェクトに展開される
 * @param {string} [opts.skeletonPath] 記号セット .omap のパス
 * @param {number} [opts.declination] Mapper形式の偏角（度）。省略時は基準点の緯度経度から
 *   地理院データ（declination.js）で自動計算する。データ範囲外では属性自体を出さない
 * @param {number} [opts.grivation] 省略時は declination とペアで整合する丸め
 *   （丸め済み declination − 丸め済み子午線収差）で自動計算する
 * @returns {string} .omap XML
 */
function buildOmap(opts) {
  const skeletonPath = opts.skeletonPath || DEFAULT_SKELETON;
  const skeleton = fs.readFileSync(skeletonPath, 'utf8');
  const geo = {
    scale: opts.scale,
    zone: opts.zone,
    refLat: opts.refLat,
    refLon: opts.refLon,
    refX: opts.refX,
    refY: opts.refY,
  };
  const transform = makePaperTransform(geo);

  // 偏角・grivation: 明示指定が無ければ基準点位置から自動計算する。
  // grivation は必ずペアとして整合する丸め（declination.js の
  // pairedGrivation）で作る。未丸めの declination − 収差を最後に丸めると、
  // ペアの含む収差が Mapper 自身の収差計算と 0.01 ずれる組み合わせがあり、
  // Mapper 0.9.5 の読み込みで「Inconsistent declination/grivation」の警告と
  // declination の自動書き換えが起きる（2026-12-10 実機で確認）。
  const pair = declinationPairAt(geo.refLat, geo.refLon, geo.zone);
  const declination =
    opts.declination !== undefined ? opts.declination : pair.declination;
  const angles = {
    declination,
    grivation:
      opts.grivation !== undefined
        ? opts.grivation
        : declination === null || declination === undefined
          ? null
          : pairedGrivation(declination, geo.refLat, geo.refLon, geo.zone),
  };

  const objects = opts.objects.map((o) => ({
    kind: o.kind,
    closed: o.kind === 'area' ? true : !!o.closed,
    coordsXY: o.coordsXY,
    text: o.text,
    symbolId: symbolIdByCode(skeleton, o.symbolCode),
    textSymbolId: o.textSymbolCode ? symbolIdByCode(skeleton, o.textSymbolCode) : undefined,
  }));
  // 標高点ペアは2オブジェクトに展開されるため、件数は展開後に数える
  const objectXmlList = objects.flatMap((o) => objectXml(o, transform));
  const objectsXml = objectXmlList.join('\n');
  const partsXml =
    `<parts count="1" current="0">\n<part name="default layer"><objects count="${objectXmlList.length}">\n` +
    objectsXml +
    `\n</objects></part>\n</parts>`;

  let out = skeleton.replace(
    /<georeferencing[^>]*>(?:<\/georeferencing>|<projected_crs[^>]*\/><\/georeferencing>)/,
    georeferencingXml(geo, transform.k, angles),
  );
  if (out === skeleton) throw new Error('スケルトンの georeferencing 差し替えに失敗しました');
  const before = out;
  out = out.replace(/<parts count="1" current="0">[\s\S]*?<\/parts>/, partsXml);
  if (out === before) throw new Error('スケルトンの parts 差し替えに失敗しました');
  return out;
}

module.exports = { buildOmap, makePaperTransform, symbolIdByCode, DEFAULT_SKELETON, SPOT_HEIGHT_TEXT_OFFSET };
