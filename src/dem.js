'use strict';
/**
 * 基盤地図情報 数値標高モデル（DEM）JPGIS GML パーサ。
 *
 * 対象形式: JPGIS(GML) 形式の DEM（DEM1A/5A/5B/5C/10B 等）。
 * 実データ（DEM10B、FGD_GMLSchema 2008 形式）で検証済み（2026-12-09、
 * realdata/VERIFICATION.md 参照）。あわせてフィクスチャ
 * （test/fixtures/dem-*.xml）でも検証している。
 *
 * 実データの構造（要点）:
 *   <Dataset>
 *     <DEM><mesh>54401000</mesh>...</DEM>
 *     ... <gml:boundedBy><gml:Envelope>
 *           <gml:lowerCorner>南端緯度 西端経度</gml:lowerCorner>
 *           <gml:upperCorner>北端緯度 東端経度</gml:upperCorner>
 *         </gml:Envelope></gml:boundedBy>
 *     ... <gml:GridEnvelope><gml:low>0 0</gml:low><gml:high>nx-1 ny-1</gml:high></gml:GridEnvelope>
 *     ... <gml:origin><gml:pos>原点の緯度 経度</gml:pos></gml:origin>
 *         <gml:offsetVector>...</gml:offsetVector>（軸ごとの増分）
 *     ... <gml:tupleList>地表面,123.45
 *                        地表面,124.01 ...</gml:tupleList>
 *     ... <gml:GridFunction><gml:startPoint>sx sy</gml:startPoint></gml:GridFunction>
 *
 * 格子の約束（出力）: values[row][col]、row=0 が北端、col=0 が西端。
 * contour.js の入力形式とそのまま一致する。欠測（-9999）は null。
 *
 * 並びの前提（実データ確認事項として明記）:
 *  - tupleList は北西側から東へ、次行は南へ、の行優先で並ぶ。
 *  - startPoint はその並びの開始位置（グリッド添字 [col, row]、北西原点）。
 *    部分的にしかデータが無いファイルでは (0,0) にならないことがある。
 *  - 原点（gml:origin）が南西側を指すファイルでは行を反転して北端起点に揃える。
 */
const { parseXml, firstDescendant, parseNumberList } = require('./xml-lite');

const NO_DATA = -9999;

/**
 * ファイル名から DEM 種別（DEM1A/5A/5B/5C/10A/10B）を判定する。
 * fgd.js の typeFromFileName は地物種別専用（DEM は対象外）ため、こちらで判定する。
 * 実データの内部 XML 名は小文字混じり（例: FG-GML-5440-00-dem10b-20161001.xml）
 * なので、大文字小文字を区別しない。
 */
function demTypeFromFileName(name) {
  if (!name) return null;
  const m = String(name).match(/DEM(1A|5A|5B|5C|10A|10B)/i);
  return m ? `DEM${m[1].toUpperCase()}` : null;
}

function parseTupleList(text) {
  return text
    .split(/\s+/)
    .map((tok) => tok.trim())
    .filter(Boolean)
    .map((tok) => {
      // "地表面,123.45" 形式（カンマ前は項目名）。数値だけの表記にも対応。
      const i = tok.lastIndexOf(',');
      const numPart = i >= 0 ? tok.slice(i + 1) : tok;
      const v = Number(numPart);
      return Number.isFinite(v) ? v : null;
    })
    .filter((v) => v !== null);
}

/**
 * DEM XML 文字列をパースして標高グリッドに復元する。
 * @returns {{
 *   meshCode: string|null, demType: string|null,
 *   bounds: {south:number, west:number, north:number, east:number},
 *   nx: number, ny: number, values: Array<Array<number|null>>,
 *   startPoint: [number, number], tupleCount: number, placedCount: number,
 *   cellLat: number, cellLon: number,
 *   latLonOfNode: (row:number, col:number) => {lat:number, lon:number}
 * }}
 */
function parseDemXml(xml, fileName) {
  const root = parseXml(xml);

  const meshEl = firstDescendant(root, 'mesh');
  const meshCode = meshEl ? meshEl.text.trim() : null;

  const lowerEl = firstDescendant(root, 'lowerCorner');
  const upperEl = firstDescendant(root, 'upperCorner');
  if (!lowerEl || !upperEl) throw new Error('DEM: lowerCorner/upperCorner がありません');
  const [south, west] = parseNumberList(lowerEl.text);
  const [north, east] = parseNumberList(upperEl.text);

  const lowEl = firstDescendant(root, 'low');
  const highEl = firstDescendant(root, 'high');
  if (!lowEl || !highEl) throw new Error('DEM: GridEnvelope の low/high がありません');
  const low = parseNumberList(lowEl.text);
  const high = parseNumberList(highEl.text);
  // 軸の順は第1軸=経度方向（列）、第2軸=緯度方向（行）とする（実データの一般形）
  const nx = high[0] - low[0] + 1;
  const ny = high[1] - low[1] + 1;
  if (!(nx > 0 && ny > 0)) throw new Error(`DEM: グリッド寸法が不正です (${nx} x ${ny})`);

  const startEl = firstDescendant(root, 'startPoint');
  const start = startEl ? parseNumberList(startEl.text) : [0, 0];
  const startCol = (start[0] || 0) - low[0];
  const startRow = (start[1] || 0) - low[1];

  const tupleEl = firstDescendant(root, 'tupleList');
  if (!tupleEl) throw new Error('DEM: tupleList がありません');
  const tuples = parseTupleList(tupleEl.text);

  // 原点が南側（lowerCorner 寄り）なら、行の並びは南→北とみなす
  let rowsSouthFirst = false;
  const originEl = firstDescendant(root, 'origin');
  if (originEl) {
    const posEl = firstDescendant(originEl, 'pos');
    if (posEl) {
      const [oLat] = parseNumberList(posEl.text);
      if (Number.isFinite(oLat) && Math.abs(oLat - south) < Math.abs(oLat - north)) {
        rowsSouthFirst = true;
      }
    }
  }

  const values = Array.from({ length: ny }, () => Array(nx).fill(null));
  let placed = 0;
  tuples.forEach((v, i) => {
    const idx = startCol + startRow * nx + i;
    const col = idx % nx;
    const rowFromStart = Math.floor(idx / nx);
    const row = rowsSouthFirst ? ny - 1 - rowFromStart : rowFromStart;
    if (row < 0 || row >= ny || col < 0 || col >= nx) return;
    values[row][col] = v <= NO_DATA + 1 ? null : v; // -9999 は欠測（-9999.0 表記ゆれ吸収）
    if (values[row][col] !== null) placed++;
  });

  const cellLat = (north - south) / ny;
  const cellLon = (east - west) / nx;
  return {
    meshCode,
    demType: demTypeFromFileName(fileName),
    bounds: { south, west, north, east },
    nx,
    ny,
    values,
    startPoint: [startCol, startRow],
    tupleCount: tuples.length,
    placedCount: placed,
    cellLat,
    cellLon,
    /** グリッド節点（行列）の緯度経度。values の節点位置を範囲の等分点とする近似。 */
    latLonOfNode(row, col) {
      return {
        lat: ny === 1 ? (south + north) / 2 : north - (row / (ny - 1)) * (north - south),
        lon: nx === 1 ? (west + east) / 2 : west + (col / (nx - 1)) * (east - west),
      };
    },
  };
}

module.exports = { parseDemXml, NO_DATA, demTypeFromFileName };
