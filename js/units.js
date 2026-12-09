/**
 * アニメ引き速度検証ツール — 単位換算モジュール
 *
 * すべて純粋関数。DOM やグローバル状態には触れない。
 * 異常値（NaN / Infinity / 文字列 / null / undefined など）は 0 として扱う。
 */

import {
  FPS,
  FRAME_WIDTH_MM,
  CANVAS_WIDTH_PX,
  PX_PER_MM,
  MM_PER_PX,
  MIN_MM_PER_FRAME,
  MAX_MM_PER_FRAME,
  MAX_PX_PER_FRAME,
} from './constants.js?v=1.1';

/**
 * 有限数値かどうか。
 * @param {unknown} value
 * @returns {boolean}
 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * -0 を 0 に揃える（表示・比較の一貫性のため）。
 * @param {number} value
 * @returns {number}
 */
function normalizeZero(value) {
  return value === 0 ? 0 : value;
}

/**
 * 1コマあたりの移動量（mm）を 0〜MAX_MM_PER_FRAME にクランプする。
 * 有限数値以外は 0。
 * @param {unknown} value
 * @returns {number}
 */
export function clampMmPerFrame(value) {
  if (!isFiniteNumber(value)) return 0;
  const clamped = Math.min(MAX_MM_PER_FRAME, Math.max(MIN_MM_PER_FRAME, value));
  return normalizeZero(clamped);
}

/**
 * 1コマあたりの移動量（px）を 0〜MAX_PX_PER_FRAME にクランプする。
 * 有限数値以外は 0。
 * @param {unknown} value
 * @returns {number}
 */
export function clampPxPerFrame(value) {
  if (!isFiniteNumber(value)) return 0;
  const clamped = Math.min(MAX_PX_PER_FRAME, Math.max(0, value));
  return normalizeZero(clamped);
}

/**
 * mm/コマ → px/コマ。クランプしてから換算するので、結果は常に 0〜MAX_PX_PER_FRAME。
 * @param {unknown} mmPerFrame
 * @returns {number}
 */
export function mmToPx(mmPerFrame) {
  return normalizeZero(clampMmPerFrame(mmPerFrame) * PX_PER_MM);
}

/**
 * px/コマ → mm/コマ。クランプしてから換算するので、結果は常に 0〜MAX_MM_PER_FRAME。
 * @param {unknown} pxPerFrame
 * @returns {number}
 */
export function pxToMm(pxPerFrame) {
  return normalizeZero(clampPxPerFrame(pxPerFrame) * MM_PER_PX);
}

/**
 * mm/コマ → 画面/秒。
 * @param {unknown} mmPerFrame
 * @returns {number}
 */
export function mmToScreensPerSec(mmPerFrame) {
  return normalizeZero((clampMmPerFrame(mmPerFrame) * FPS) / FRAME_WIDTH_MM);
}

/**
 * px/コマ → 画面/秒。
 * @param {unknown} pxPerFrame
 * @returns {number}
 */
export function pxToScreensPerSec(pxPerFrame) {
  return normalizeZero((clampPxPerFrame(pxPerFrame) * FPS) / CANVAS_WIDTH_PX);
}

/**
 * mm/コマ を正規化し、表示用の指標一式にまとめる。
 * @param {unknown} mmPerFrame
 * @returns {{ mmPerFrame: number, pxPerFrame: number, screensPerSec: number }}
 */
export function computeSpeedMetricsFromMm(mmPerFrame) {
  const mm = clampMmPerFrame(mmPerFrame);
  return {
    mmPerFrame: mm,
    pxPerFrame: normalizeZero(mm * PX_PER_MM),
    screensPerSec: normalizeZero((mm * FPS) / FRAME_WIDTH_MM),
  };
}

/**
 * px/コマ を正規化し、表示用の指標一式にまとめる。
 * @param {unknown} pxPerFrame
 * @returns {{ mmPerFrame: number, pxPerFrame: number, screensPerSec: number }}
 */
export function computeSpeedMetricsFromPx(pxPerFrame) {
  const px = clampPxPerFrame(pxPerFrame);
  return {
    mmPerFrame: normalizeZero(px * MM_PER_PX),
    pxPerFrame: px,
    screensPerSec: normalizeZero((px * FPS) / CANVAS_WIDTH_PX),
  };
}

/**
 * 正の整数かどうか（1歩にかかるコマ数の検証用）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * 足が滑らない引き量（px/コマ）＝ 画面上の1歩の歩幅(px) ÷ 1歩にかかるコマ数。
 * 歩幅は内部解像度（1920×1080）基準。向きには関係せず、常に正の大きさを返す。
 * 歩幅が負・有限数値でない、または1歩のコマ数が正の整数でない場合は 0。
 * @param {unknown} stridePx 画面上の1歩の歩幅（px）
 * @param {unknown} framesPerStep 1歩にかかるコマ数（正の整数）
 * @returns {number} px/コマ
 */
export function computeStridePxPerFrame(stridePx, framesPerStep) {
  if (!isFiniteNumber(stridePx) || stridePx < 0) return 0;
  if (!isPositiveInteger(framesPerStep)) return 0;
  return normalizeZero(stridePx / framesPerStep);
}

/**
 * 足が滑らない引き量（mm/コマ）＝ 歩幅(px) ÷ 1歩のコマ数を既存の px→mm 換算で変換した値。
 * @param {unknown} stridePx 画面上の1歩の歩幅（px）
 * @param {unknown} framesPerStep 1歩にかかるコマ数（正の整数）
 * @returns {number} mm/コマ
 */
export function computeStrideMmPerFrame(stridePx, framesPerStep) {
  return normalizeZero(pxToMm(computeStridePxPerFrame(stridePx, framesPerStep)));
}

/**
 * 足が滑らない引き量の指標一式（px/コマ と mm/コマ）を返す。
 * 入力が不正な場合は px・mm とも 0。
 * @param {unknown} stridePx 画面上の1歩の歩幅（px）
 * @param {unknown} framesPerStep 1歩にかかるコマ数（正の整数）
 * @returns {{ pxPerFrame: number, mmPerFrame: number }}
 */
export function computeStrideMetrics(stridePx, framesPerStep) {
  const pxPerFrame = computeStridePxPerFrame(stridePx, framesPerStep);
  return {
    pxPerFrame,
    mmPerFrame: normalizeZero(pxToMm(pxPerFrame)),
  };
}

/**
 * 表示用の数値フォーマット。有限数値以外は 0 を桁数どおりに返す。
 * -0 は "-0.00" ではなく "0.00" になる。
 * @param {unknown} value
 * @param {number} [decimals=2]
 * @returns {string}
 */
export function formatMetric(value, decimals = 2) {
  const digits =
    typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0 && decimals <= 20
      ? decimals
      : 2;
  if (!isFiniteNumber(value)) return (0).toFixed(digits);

  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  if (!Number.isFinite(rounded)) return (0).toFixed(digits);
  return normalizeZero(rounded).toFixed(digits);
}
