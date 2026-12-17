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
 * 節点座標（latLonOfNode）: GML の格子定義から真の位置を返す。
 *  - origin＋offsetVector がある形式（フィクスチャ等）では、それらを
 *    そのまま使う（origin が節点 (low, low) の位置、offsetVector[0] が
 *    列方向、[1] が行方向の節点間ベクトル）。
 *  - origin／offsetVector の無い実データ形式（FGD_GMLSchema 2008 の
 *    DEM10B 等、gml:Grid のみ）では、節点 (0,0) が範囲の北西角に乗り、
 *    間隔は「範囲 ÷ 点数」で決まる（点数＝間隔数。隣接ファイルは境界の
 *    節点列を共有せず、隣のファイルの先頭列がちょうど1間隔先に来る）。
 *    旧実装は「範囲 ÷（点数−1）」で両端に節点を置く近似で、実格子とは
 *    最大で約1セルずれていた（2026-12-16 v0.1.1 で修正）。
 *
 * 並びの前提（実データ確認事項として明記）:
 *  - tupleList は北西側から東へ、次行は南へ、の行優先で並ぶ。
 *  - startPoint はその並びの開始位置（グリッド添字 [col, row]、北西原点）。
 *    部分的にしかデータが無いファイルでは (0,0) にならないことがある。
 *  - 原点（gml:origin）が南西側を指すファイルでは行を反転して北端起点に揃える。
 */
const { parseXml, firstDescendant, descendants, parseNumberList } = require('./xml-lite');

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
  let originPos = null; // [lat, lon]（origin の gml:pos）
  const originEl = firstDescendant(root, 'origin');
  if (originEl) {
    const posEl = firstDescendant(originEl, 'pos');
    if (posEl) {
      const pos = parseNumberList(posEl.text);
      if (pos.length >= 2 && pos.every(Number.isFinite)) {
        originPos = [pos[0], pos[1]];
        if (Math.abs(pos[0] - south) < Math.abs(pos[0] - north)) {
          rowsSouthFirst = true;
        }
      }
    }
  }

  // 節点間ベクトル（offsetVector）。[0] が列方向、[1] が行方向で、
  // 各要素は [dLat, dLon]。実データ形式には無いことがある。
  const offsetVectors = descendants(root, 'offsetVector')
    .map((el) => parseNumberList(el.text))
    .filter((v) => v.length >= 2 && v.every(Number.isFinite));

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

  // 節点座標の線形モデル: 節点 (row, col) の位置は
  //   anchor + gridCol * offX + gridRow * offY
  // （gridCol/gridRow は GridEnvelope の添字。values の行は北端起点に
  //   揃えてあるため、rowsSouthFirst のときは添字を反転して対応づける）。
  // anchor は origin（節点 (low, low) の位置）。origin が無い形式では
  // 節点 (0,0) が範囲の北西角に乗るものとし、ベクトルは「範囲÷点数」
  // から作る（上部のモジュールコメント参照）。
  const stepLatFallback = (north - south) / ny;
  const stepLonFallback = (east - west) / nx;
  const anchor = originPos || [north, west];
  const offX = offsetVectors[0] || [0, stepLonFallback];
  const offY = offsetVectors[1] || [-stepLatFallback, 0];
  const nodeLatLon = (row, col) => {
    const gridCol = low[0] + col;
    const gridRow = low[1] + (rowsSouthFirst ? ny - 1 - row : row);
    return {
      lat: anchor[0] + gridCol * offX[0] + gridRow * offY[0],
      lon: anchor[1] + gridCol * offX[1] + gridRow * offY[1],
    };
  };
  // 間隔は節点モデルから導く（cellLat/cellLon の従来定義＝正の大きさ）
  const p00 = nodeLatLon(0, 0);
  const pRow = nodeLatLon(1, 0);
  const pCol = nodeLatLon(0, 1);
  const cellLat = Math.abs(pRow.lat - p00.lat) || stepLatFallback;
  const cellLon = Math.abs(pCol.lon - p00.lon) || stepLonFallback;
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
    /** グリッド節点（行列）の緯度経度。GML の格子定義に基づく真の位置。
     *  行・列は小数も可（等高線の補間点の変換に使うため線形に外挿する）。 */
    latLonOfNode: nodeLatLon,
  };
}

/**
 * グリッドの格子情報（節点 (0,0) の位置と間隔）を返す。
 * 間隔は符号つきで、stepLat は「行が1つ増える（南へ進む）ときの緯度
 * 減少量」、stepLon は「列が1つ増える（東へ進む）ときの経度増加量」。
 * 通常の DEM ではどちらも正になる。引けない場合は null。
 */
function gridStep(dem) {
  if (!dem || typeof dem.latLonOfNode !== 'function' || !(dem.nx > 1) || !(dem.ny > 1)) {
    return null;
  }
  const p00 = dem.latLonOfNode(0, 0);
  const pRow = dem.latLonOfNode(1, 0);
  const pCol = dem.latLonOfNode(0, 1);
  const step = {
    lat0: p00.lat,
    lon0: p00.lon,
    stepLat: p00.lat - pRow.lat,
    stepLon: pCol.lon - p00.lon,
  };
  if (![step.lat0, step.lon0, step.stepLat, step.stepLon].every(Number.isFinite)) return null;
  if (!(step.stepLat > 0) || !(step.stepLon > 0)) return null;
  return step;
}

/**
 * 複数の DEM グリッドを、共通格子上で1枚に結合する。
 *
 * 前提: 全グリッドの間隔が一致し（相対差 1e-6 以内）、各グリッドの
 * 節点 (0,0) が共通格子上に乗る（ずれが間隔の 1e-3 以内）。満たさない
 * 場合は null を返し、呼び出し側が個別処理に倒す。
 * 重なる節点は先勝ち（最初に置かれた非欠測の値を残す）。通常、隣接
 * ファイル同士は境界の節点列を共有しないため重なり自体が発生しない。
 *
 * 戻り値は parseDemXml の戻り値と同じ形（values／latLonOfNode 等）。
 * これにより境界をまたぐセルも処理され、等高線がメッシュ境界で
 * 切れなくなる（v0.1.1 の修正の核）。
 */
function mergeDemGrids(dems) {
  if (!Array.isArray(dems) || dems.length === 0) return null;
  if (dems.length === 1) return dems[0];
  const infos = dems.map(gridStep);
  if (infos.some((i) => i === null)) return null;
  const { stepLat, stepLon } = infos[0];
  for (const inf of infos) {
    if (Math.abs(inf.stepLat - stepLat) > stepLat * 1e-6) return null;
    if (Math.abs(inf.stepLon - stepLon) > stepLon * 1e-6) return null;
  }
  const originLat = Math.max(...infos.map((i) => i.lat0));
  const originLon = Math.min(...infos.map((i) => i.lon0));
  const ALIGN_TOL = 1e-3; // 間隔に対する節点位置のずれ許容（割合）
  const placements = [];
  let nx = 0;
  let ny = 0;
  for (let i = 0; i < dems.length; i++) {
    const colOffF = (infos[i].lon0 - originLon) / stepLon;
    const rowOffF = (originLat - infos[i].lat0) / stepLat;
    const colOff = Math.round(colOffF);
    const rowOff = Math.round(rowOffF);
    if (Math.abs(colOffF - colOff) > ALIGN_TOL || Math.abs(rowOffF - rowOff) > ALIGN_TOL) {
      return null;
    }
    placements.push({ dem: dems[i], rowOff, colOff });
    nx = Math.max(nx, colOff + dems[i].nx);
    ny = Math.max(ny, rowOff + dems[i].ny);
  }
  const values = Array.from({ length: ny }, () => Array(nx).fill(null));
  let placedCount = 0;
  for (const { dem, rowOff, colOff } of placements) {
    for (let r = 0; r < dem.ny; r++) {
      const srcRow = dem.values[r];
      const dstRow = values[rowOff + r];
      for (let c = 0; c < dem.nx; c++) {
        const v = srcRow[c];
        if (v === null || v === undefined) continue;
        if (dstRow[colOff + c] === null) {
          dstRow[colOff + c] = v; // 先勝ち
          placedCount++;
        }
      }
    }
  }
  const demType = dems.every((d) => d.demType === dems[0].demType) ? dems[0].demType : null;
  return {
    meshCode: null,
    demType,
    bounds: {
      north: originLat,
      west: originLon,
      south: originLat - (ny - 1) * stepLat,
      east: originLon + (nx - 1) * stepLon,
    },
    nx,
    ny,
    values,
    startPoint: [0, 0],
    tupleCount: placedCount,
    placedCount,
    cellLat: stepLat,
    cellLon: stepLon,
    latLonOfNode(row, col) {
      return { lat: originLat - row * stepLat, lon: originLon + col * stepLon };
    },
  };
}

module.exports = { parseDemXml, NO_DATA, demTypeFromFileName, gridStep, mergeDemGrids };
