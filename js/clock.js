/**
 * アニメ引き速度検証ツール — 24fps 仮想クロック＆コマ打ち計算エンジン
 *
 * ブラウザの描画ループ（60Hz / 120Hz / 144Hz など）とは切り離し、
 * 経過ミリ秒を積み上げて「整数フレーム番号」だけを進める。
 * モジュール全体で状態を持つのは createVirtualClock() が返すクロックだけ。
 */

import {
  FPS,
  FRAME_DURATION_MS,
  VALID_KOMA,
  MIN_MODEL_OFFSET,
  MAX_MODEL_OFFSET,
  MAX_DELTA_MS,
} from './constants.js?v=1.0';

/**
 * 浮動小数点の蓄積誤差で境界ちょうどのコマを取りこぼさないための許容値（コマ単位）。
 * 1e-9 コマ ≒ 4e-8 ms なので、実際のタイミング精度には影響しない。
 */
const FRAME_EPSILON = 1e-9;

/** 有限数値かどうか */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** VALID_KOMA に含まれる厳密な整数かどうか */
function isValidKoma(value) {
  return typeof value === 'number' && Number.isInteger(value) && VALID_KOMA.includes(value);
}

/**
 * コマ打ち（1コマ打ち・2コマ打ち・3コマ打ち）を正規化する。
 * 無効値は fallback（fallback も無効なら 1）を返す。
 *
 * @param {unknown} k
 * @param {unknown} [fallback=1]
 * @returns {number}
 */
export function normalizeKoma(k, fallback = 1) {
  if (isValidKoma(k)) {
    return k;
  }
  return isValidKoma(fallback) ? fallback : 1;
}

/**
 * 背景モデルの位置（引き）を 0〜MAX_MODEL_OFFSET の整数に正規化する。
 * -0 は 0 として返す。
 *
 * @param {number} value
 * @returns {number}
 */
function clampOffset(value) {
  const clamped = Math.min(MAX_MODEL_OFFSET, Math.max(MIN_MODEL_OFFSET, Math.trunc(value)));
  // -0 を 0 に正規化する（Object.is(-0, 0) は false のため）
  return clamped === 0 ? 0 : clamped;
}

/**
 * 背景モデルの位置（引き）を正規化する。
 * 有限数値以外は fallback を同様に正規化して返す（fallback も無効なら 0）。
 *
 * @param {unknown} offset
 * @param {unknown} [fallback=0]
 * @returns {number}
 */
export function normalizeOffset(offset, fallback = 0) {
  if (isFiniteNumber(offset)) {
    return clampOffset(offset);
  }
  if (isFiniteNumber(fallback)) {
    return clampOffset(fallback);
  }
  return clampOffset(0);
}

/**
 * フレーム値を「0 以上の整数」に落とす。異常値は 0。
 *
 * @param {unknown} frame
 * @returns {number}
 */
function toSafeFrame(frame) {
  if (!isFiniteNumber(frame) || frame < 0) {
    return 0;
  }
  const floored = Math.floor(frame);
  return floored > 0 ? floored : 0;
}

/**
 * 背景フレームを求める（設計書の厳密式）。
 * bgFrame = floor(frame / k) * k
 *
 * @param {unknown} frame
 * @param {unknown} kbg
 * @returns {number}
 */
export function computeBgFrame(frame, kbg) {
  const safeFrame = toSafeFrame(frame);
  const k = normalizeKoma(kbg, 1);
  return Math.floor(safeFrame / k) * k;
}

/**
 * 背景モデルのフレームを求める（設計書の厳密式）。
 * modelFrame = floor((frame + offset) / k) * k
 *
 * @param {unknown} frame
 * @param {unknown} kmodel
 * @param {unknown} [offset=0]
 * @returns {number}
 */
export function computeModelFrame(frame, kmodel, offset = 0) {
  const safeFrame = toSafeFrame(frame);
  const k = normalizeKoma(kmodel, 1);
  const safeOffset = normalizeOffset(offset, 0);
  return Math.floor((safeFrame + safeOffset) / k) * k;
}

/**
 * 24fps の仮想クロックを生成する。
 *
 * @param {{ fps?: number, maxDeltaMs?: number }} [options]
 * @returns {{
 *   play: () => void,
 *   pause: () => void,
 *   toggle: () => boolean,
 *   reset: () => void,
 *   step: (deltaFrames?: number) => number,
 *   advanceByMs: (deltaMs: unknown) => { advancedFrames: number, frame: number },
 *   tick: (timestampMs: unknown) => { advancedFrames: number, frame: number },
 *   getFrame: () => number,
 *   getIsPlaying: () => boolean,
 *   getSnapshot: (kbg?: unknown, kmodel?: unknown, offset?: unknown) => {
 *     frame: number, bgFrame: number, modelFrame: number, isPlaying: boolean,
 *   },
 * }}
 */
export function createVirtualClock(options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {};

  const fps = isFiniteNumber(opts.fps) && opts.fps > 0 ? opts.fps : FPS;
  const maxDeltaMs =
    isFiniteNumber(opts.maxDeltaMs) && opts.maxDeltaMs > 0 ? opts.maxDeltaMs : MAX_DELTA_MS;
  const frameDurationMs = fps === FPS ? FRAME_DURATION_MS : 1000 / fps;

  let frame = 0;
  let accumulatorMs = 0;
  let isPlaying = false;
  let lastTimestampMs = null;

  /** 再生開始（再開時は初回デルタが暴走しないようタイムスタンプを捨てる） */
  function play() {
    isPlaying = true;
    lastTimestampMs = null;
  }

  /** 一時停止 */
  function pause() {
    isPlaying = false;
    lastTimestampMs = null;
  }

  /**
   * 再生／一時停止を切り替える。
   * @returns {boolean} 切り替え後の isPlaying
   */
  function toggle() {
    if (isPlaying) {
      pause();
    } else {
      play();
    }
    return isPlaying;
  }

  /** フレームとアキュムレータを初期化する（再生状態は維持） */
  function reset() {
    frame = 0;
    accumulatorMs = 0;
    lastTimestampMs = null;
  }

  /**
   * 整数フレーム数を加算する（第3段階の1コマ送り用）。0 未満にはしない。
   *
   * @param {unknown} [deltaFrames=1]
   * @returns {number} 加算後の frame
   */
  function step(deltaFrames = 1) {
    const delta = isFiniteNumber(deltaFrames) ? Math.trunc(deltaFrames) : 0;
    frame = Math.max(0, frame + delta);
    return frame;
  }

  /**
   * 経過ミリ秒を積み上げてフレームを進める。
   * deltaMs は maxDeltaMs でクランプする（タブ復帰時の暴走防止）。
   *
   * @param {unknown} deltaMs
   * @returns {{ advancedFrames: number, frame: number }}
   */
  function advanceByMs(deltaMs) {
    if (!isPlaying || !isFiniteNumber(deltaMs) || deltaMs <= 0) {
      return { advancedFrames: 0, frame };
    }

    accumulatorMs += Math.min(deltaMs, maxDeltaMs);

    const advancedFrames = Math.floor(accumulatorMs / frameDurationMs + FRAME_EPSILON);
    if (advancedFrames > 0) {
      frame += advancedFrames;
      accumulatorMs = Math.max(0, accumulatorMs - advancedFrames * frameDurationMs);
    }

    return { advancedFrames, frame };
  }

  /**
   * requestAnimationFrame のタイムスタンプを受け取ってフレームを進める。
   *
   * @param {unknown} timestampMs
   * @returns {{ advancedFrames: number, frame: number }}
   */
  function tick(timestampMs) {
    if (!isPlaying || !isFiniteNumber(timestampMs)) {
      return { advancedFrames: 0, frame };
    }

    if (lastTimestampMs === null) {
      lastTimestampMs = timestampMs;
      return { advancedFrames: 0, frame };
    }

    const delta = timestampMs - lastTimestampMs;
    lastTimestampMs = timestampMs;
    return advanceByMs(delta);
  }

  /** @returns {number} 現在の整数フレーム番号 */
  function getFrame() {
    return frame;
  }

  /** @returns {boolean} 再生中かどうか */
  function getIsPlaying() {
    return isPlaying;
  }

  /**
   * 現在の表示用スナップショットを返す。
   *
   * @param {unknown} [kbg=1]
   * @param {unknown} [kmodel=1]
   * @param {unknown} [offset=0]
   */
  function getSnapshot(kbg = 1, kmodel = 1, offset = 0) {
    return {
      frame,
      bgFrame: computeBgFrame(frame, kbg),
      modelFrame: computeModelFrame(frame, kmodel, offset),
      isPlaying,
    };
  }

  return {
    play,
    pause,
    toggle,
    reset,
    step,
    advanceByMs,
    tick,
    getFrame,
    getIsPlaying,
    getSnapshot,
  };
}
