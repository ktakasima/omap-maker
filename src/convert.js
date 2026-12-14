'use strict';
/**
 * 基盤地図情報の地物（fgd.js の形式）→ .omap オブジェクト（omap.js の入力形式）
 * への変換。記号の解決は symbol-map.js（resolveSymbol: 属性規則つき）。
 *
 * confirmed 以外（candidate / unmapped、記号コードなし）は自動割当てせず、
 * skipped に理由つきで残す。変換時に気づいた不備（標高属性のない基準点、
 * 面化できない建物外周線など）は warnings に文字列で残す（生成時の備考）。
 * ただし面化できない建物外周線（BldL）は実データでは矩形境界で切断された
 * ものが数百件規模になりうるため、個別列挙せず種別ごとの件数サマリ
 * 1行に集約する（クリップで分割された同一地物は ID で重複除去して数える）。
 *
 * ジオメトリの扱い:
 *  - 面（通常）: 外周リングを面オブジェクトにする。穴（interiors）は現行の
 *    omap.js が単一リングしか書けないため対象外（TODO の既存制限）。
 *  - AdmArea（対応表で geometry='area→line'）: 外周だけを閉合線にする。
 *  - BldL（geometry='line→area'）: 通常経路では clip.js が閉合リングを
 *    面として切り取ってから渡す。ここでの面化は未クリップの線が直接
 *    渡された場合の経路で、閉合線なら面化する。開いた線は対象外とし、
 *    警告は個別列挙せず種別ごとの件数サマリに集約する。
 *  - 線: 先頭と末尾が一致する閉合線は閉合フラグつき線として扱う。
 *  - 点: textSymbolCode のある種別（ElevPt / GCP）は標高点ペア
 *    （kind='spotheight'）にする。標高が読めない場合はドットのみ＋警告。
 */
const { resolveSymbol } = require('./symbol-map');

/**
 * 標高属性値をテキスト用に整える。データの値をそのまま使い、小数は第1位まで
 * （例: "25.6"、"1406" → "1406.0"）。読めない値・欠落は null。
 */
function formatElevation(alti) {
  if (alti === undefined || alti === null || String(alti).trim() === '') return null;
  const n = Number(alti);
  if (!Number.isFinite(n)) return null;
  return n.toFixed(1);
}

function isClosedRing(coords) {
  if (coords.length < 2) return false;
  const a = coords[0];
  const b = coords[coords.length - 1];
  return a[0] === b[0] && a[1] === b[1];
}

/**
 * @param {Array} features fgd.js の地物列（クリップ済みを想定）
 * @param {(p:[number,number])=>[number,number]} toXY [lat,lon] → [X,Y] 変換
 * @returns {{objects: Array, warnings: string[], skipped: Array<{type:string, reason:string}>}}
 */
// 面化できなかった線の種別ラベル（警告サマリ用）
const UNCLOSED_LABELS = { BldL: '建物外周線' };

function featuresToObjects(features, toXY) {
  const objects = [];
  const warnings = [];
  const skipped = [];
  // 面化できない開いた線は個別に警告せず、種別ごとに集約する。
  // クリップで分割された同一地物は ID で重複除去して数える（ID のない
  // 地物は出現ごとに1件）。type -> { ids: Set, anonymous: number }
  const unclosed = new Map();
  const xy = (coords) => coords.map((p) => toXY(p));

  for (const f of features) {
    const map = resolveSymbol(f);
    if (map.status !== 'confirmed' || !map.symbolCode) {
      const detail = map.attributeRule
        ? `種別属性「${map.attributeRule.value}」が ${map.status} のため`
        : `対応表で ${map.status} のため`;
      skipped.push({ type: f.type, reason: `${detail}自動割当てしません` });
      continue;
    }
    const g = f.geometry;
    if (g.kind === 'area') {
      if (map.geometry === 'area→line') {
        // 行政区画: 外周のみを 707 の閉合線にする（穴は対象外）
        objects.push({ kind: 'line', symbolCode: map.symbolCode, closed: true, coordsXY: xy(g.exterior) });
      } else {
        objects.push({ kind: 'area', symbolCode: map.symbolCode, coordsXY: xy(g.exterior) });
      }
    } else if (g.kind === 'line') {
      if (map.geometry === 'line→area') {
        // 建物外周線: 閉合線だけを面化する
        if (isClosedRing(g.coordinates)) {
          objects.push({ kind: 'area', symbolCode: map.symbolCode, coordsXY: xy(g.coordinates.slice(0, -1)) });
        } else {
          let entry = unclosed.get(f.type);
          if (!entry) {
            entry = { ids: new Set(), anonymous: 0 };
            unclosed.set(f.type, entry);
          }
          if (f.id) entry.ids.add(String(f.id));
          else entry.anonymous += 1;
          skipped.push({ type: f.type, reason: '閉合していない線のため面化しません' });
        }
      } else if (isClosedRing(g.coordinates) && g.coordinates.length > 2) {
        objects.push({ kind: 'line', symbolCode: map.symbolCode, closed: true, coordsXY: xy(g.coordinates.slice(0, -1)) });
      } else {
        objects.push({ kind: 'line', symbolCode: map.symbolCode, coordsXY: xy(g.coordinates) });
      }
    } else if (g.kind === 'point') {
      const pointXY = [toXY(g.coordinates)];
      if (map.textSymbolCode) {
        const text = formatElevation(f.attributes ? f.attributes[map.textAttribute] : undefined);
        if (text !== null) {
          objects.push({
            kind: 'spotheight',
            symbolCode: map.symbolCode,
            textSymbolCode: map.textSymbolCode,
            coordsXY: pointXY,
            text,
          });
        } else {
          objects.push({ kind: 'point', symbolCode: map.symbolCode, coordsXY: pointXY });
          warnings.push(
            `${f.type}（${f.id || 'id不明'}）には標高属性（${map.textAttribute}）がないため、ドットのみにしました`,
          );
        }
      } else {
        objects.push({ kind: 'point', symbolCode: map.symbolCode, coordsXY: pointXY });
      }
    }
  }
  // 面化できなかった開いた線は、種別ごとに件数サマリ1行で警告する
  for (const [type, entry] of unclosed) {
    const n = entry.ids.size + entry.anonymous;
    const label = UNCLOSED_LABELS[type] ? `（${UNCLOSED_LABELS[type]}）` : '';
    warnings.push(
      `${type}${label} が閉合しておらず面化できなかったもの： ${n} 件（矩形境界で切断されたものを含みます）`,
    );
  }
  return { objects, warnings, skipped };
}

module.exports = { featuresToObjects, formatElevation };
