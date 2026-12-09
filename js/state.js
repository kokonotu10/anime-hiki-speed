/**
 * アニメ引き速度検証ツール — 単一状態管理ストア
 *
 * 全パラメータをこのモジュール1か所で管理する。第2〜4段階
 * （カメラ距離・焦点距離・パララックス・入力モード、モデル種別・
 * 接地マーカー・オニオンスキン、URL パラメータ・JSON 入出力）は
 * 各セクションと extensions を破壊的変更なしで追加できる構造を前提とする。
 *
 * 修正1（スキーマ v2）：subject セクション（被写体の種類・進む向き・
 * 歩き/走りの1歩のコマ数）を追加。向きは符号ではなくこの状態で持ち、
 * 引き量の数値そのものは向きで変えない（符号は描画側の責務）。
 *
 * 依存ゼロ。DOM やグローバル状態には触れない。
 * すべての公開関数は不正入力に対して例外を投げない。
 */

import {
  FPS,
  FRAME_WIDTH_MM,
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  VALID_KOMA,
  DEFAULT_MM_PER_FRAME,
  MIN_MODEL_OFFSET,
  MAX_MODEL_OFFSET,
} from './constants.js?v=1.0';

import {
  clampMmPerFrame,
  pxToMm,
  computeSpeedMetricsFromMm,
} from './units.js?v=1.0';

/**
 * 状態スキーマのバージョン（serializeState / deserializeState の互換判定に使う）
 *
 * v2（修正1）：subject（被写体の種類・進む向き・歩き/走りの1歩のコマ数）を追加。
 * v1 の保存データには subject がないため、normalizeState が subject を初期値で
 * 補って v2 へ移行する（v1 の speed / timing / view / extensions は保持する）。
 */
export const SCHEMA_VERSION = 2;

/** 被写体の種類の有効値（球・歩き・走り） */
export const VALID_SUBJECT_TYPES = Object.freeze(['ball', 'walk', 'run']);

/** 被写体の種類の初期値 */
export const DEFAULT_SUBJECT_TYPE = 'ball';

/** 進む向きの有効値（画面上で被写体が進む方向） */
export const VALID_DIRECTIONS = Object.freeze(['right-to-left', 'left-to-right']);

/** 進む向きの初期値（被写体が画面の右から左へ進む） */
export const DEFAULT_DIRECTION = 'right-to-left';

/** 歩きの1歩にかかるコマ数の下限 */
export const MIN_WALK_FRAMES_PER_STEP = 4;

/** 歩きの1歩にかかるコマ数の上限 */
export const MAX_WALK_FRAMES_PER_STEP = 24;

/** 歩きの1歩にかかるコマ数の初期値 */
export const DEFAULT_WALK_FRAMES_PER_STEP = 12;

/** 走りの1歩にかかるコマ数の下限 */
export const MIN_RUN_FRAMES_PER_STEP = 2;

/** 走りの1歩にかかるコマ数の上限 */
export const MAX_RUN_FRAMES_PER_STEP = 12;

/** 走りの1歩にかかるコマ数の初期値 */
export const DEFAULT_RUN_FRAMES_PER_STEP = 6;

/** extensions の再帰クローンで除外するキー（プロトタイプ汚染防止） */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** sanitizeValue が「この値は保持しない」を表すセンチネル */
const SKIP = Symbol('state/skip');

/**
 * プレーンオブジェクトかどうか（プロトタイプが Object.prototype または null）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 有限数値かどうか。
 * @param {unknown} value
 * @returns {boolean}
 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * extensions 以下を再帰的に安全クローンする。
 * - プレーンオブジェクトは危険キー（__proto__ / constructor / prototype）を除外して複製。
 * - 配列は要素ごとに安全クローン（危険キーも除外）。
 * - 保持するのは null / 真偽値 / 文字列 / 有限数値のみ（JSON で安定して扱える値）。
 * - undefined / 関数 / シンボル / BigInt / 非有限数値 / プレーンでないオブジェクトは保持しない。
 * - 循環参照（オブジェクト・配列とも）は検出した枝を切り捨てる（例外を投げない）。
 *
 * @param {unknown} value
 * @param {WeakSet<object>} seen 現在の再帰経路（循環参照検出用）
 * @returns {unknown} クローン済みの値、または SKIP
 */
function sanitizeValue(value, seen) {
  if (value === null) return null;
  const type = typeof value;

  if (type === 'string') return value;
  if (type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? value : SKIP;

  if (type === 'object') {
    if (Array.isArray(value)) {
      // プレーンオブジェクト分岐と同じく循環参照を検出して、循環枝だけを打ち切る。
      // これを欠くと循環配列で再帰が無限に入り、RangeError から既定値への巻き戻りが起きる。
      if (seen.has(value)) return SKIP;
      seen.add(value);
      const items = [];
      for (const item of value) {
        const clean = sanitizeValue(item, seen);
        if (clean !== SKIP) items.push(clean);
      }
      seen.delete(value);
      return items;
    }
    if (isPlainObject(value)) {
      if (seen.has(value)) return SKIP;
      seen.add(value);
      const out = {};
      for (const key of Object.keys(value)) {
        if (DANGEROUS_KEYS.has(key)) continue;
        const clean = sanitizeValue(value[key], seen);
        if (clean !== SKIP) out[key] = clean;
      }
      seen.delete(value);
      return out;
    }
    return SKIP;
  }

  return SKIP;
}

/**
 * extensions 値として安全なプレーンオブジェクトへ正規化する。
 * プレーンオブジェクト以外（配列・null・プリミティブ・関数など）は {}。
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function normalizeExtensions(value) {
  const clean = sanitizeValue(value, new WeakSet());
  return isPlainObject(clean) ? clean : {};
}

/**
 * mmPerFrame を正規化する。
 * 未指定・非数値・NaN・Infinity は既定値。明示的な 0 は 0 を保持する。
 * 有限数値は clampMmPerFrame で 0〜MAX_MM_PER_FRAME にクランプする。
 * @param {unknown} value
 * @returns {number}
 */
function normalizeMmPerFrame(value) {
  if (!isFiniteNumber(value)) return DEFAULT_MM_PER_FRAME;
  return clampMmPerFrame(value);
}

/**
 * 入力単位を正規化する。'px' のみ特別扱い、それ以外はすべて 'mm'。
 * @param {unknown} value
 * @returns {'mm' | 'px'}
 */
function normalizeInputUnit(value) {
  return value === 'px' ? 'px' : 'mm';
}

/**
 * コマ打ちを正規化する。VALID_KOMA 内の値のみ許可、それ以外は 1。
 * @param {unknown} value
 * @returns {number}
 */
function normalizeKoma(value) {
  return VALID_KOMA.includes(value) ? value : 1;
}

/**
 * モデル位置を正規化する。有限数値は Math.trunc → MIN..MAX にクランプ（-0 は +0）。
 * それ以外（未指定・非数値・NaN・Infinity・文字列など）は 0。
 * @param {unknown} value
 * @returns {number}
 */
function normalizeModelOffset(value) {
  if (!isFiniteNumber(value)) return 0;
  const truncated = Math.trunc(value);
  const clamped = Math.min(MAX_MODEL_OFFSET, Math.max(MIN_MODEL_OFFSET, truncated));
  return clamped === 0 ? 0 : clamped;
}

/**
 * 被写体の種類を正規化する。VALID_SUBJECT_TYPES 内の値のみ許可、それ以外は 'ball'。
 * @param {unknown} value
 * @returns {'ball' | 'walk' | 'run'}
 */
function normalizeSubjectType(value) {
  return VALID_SUBJECT_TYPES.includes(value) ? value : DEFAULT_SUBJECT_TYPE;
}

/**
 * 進む向きを正規化する。VALID_DIRECTIONS 内の値のみ許可、それ以外は既定（右から左）。
 * @param {unknown} value
 * @returns {'right-to-left' | 'left-to-right'}
 */
function normalizeDirection(value) {
  return VALID_DIRECTIONS.includes(value) ? value : DEFAULT_DIRECTION;
}

/**
 * 1歩のコマ数を正規化する。有限数値は Math.trunc → min..max にクランプ
 * （modelOffset と同じ「丸める」流儀）。それ以外（未指定・非数値・NaN・Infinity・
 * 文字列など）は既定値。
 * @param {unknown} value
 * @param {number} min 下限
 * @param {number} max 上限
 * @param {number} fallback 既定値
 * @returns {number}
 */
function normalizeFramesPerStep(value, min, max, fallback) {
  if (!isFiniteNumber(value)) return fallback;
  const truncated = Math.trunc(value);
  return Math.min(max, Math.max(min, truncated));
}

/**
 * 歩きの1歩のコマ数を正規化する（4〜24、既定値 12）。
 * @param {unknown} value
 * @returns {number}
 */
function normalizeWalkFramesPerStep(value) {
  return normalizeFramesPerStep(
    value,
    MIN_WALK_FRAMES_PER_STEP,
    MAX_WALK_FRAMES_PER_STEP,
    DEFAULT_WALK_FRAMES_PER_STEP,
  );
}

/**
 * 走りの1歩のコマ数を正規化する（2〜12、既定値 6）。
 * @param {unknown} value
 * @returns {number}
 */
function normalizeRunFramesPerStep(value) {
  return normalizeFramesPerStep(
    value,
    MIN_RUN_FRAMES_PER_STEP,
    MAX_RUN_FRAMES_PER_STEP,
    DEFAULT_RUN_FRAMES_PER_STEP,
  );
}

/**
 * 表示トグルを正規化する。boolean のみ受け付け、それ以外は true。
 * @param {unknown} value
 * @returns {boolean}
 */
function normalizeBoolean(value) {
  return typeof value === 'boolean' ? value : true;
}

/**
 * normalizeState の本体。raw はプレーンオブジェクトの想定（それ以外は既定値）。
 * @param {unknown} raw
 * @returns {object} 正規化済み状態
 */
function normalizeStateImpl(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const speedSource = isPlainObject(source.speed) ? source.speed : {};
  const timingSource = isPlainObject(source.timing) ? source.timing : {};
  const subjectSource = isPlainObject(source.subject) ? source.subject : {};
  const viewSource = isPlainObject(source.view) ? source.view : {};

  return {
    schemaVersion: SCHEMA_VERSION,
    fps: FPS,
    frameWidthMm: FRAME_WIDTH_MM,
    canvasWidthPx: CANVAS_WIDTH_PX,
    canvasHeightPx: CANVAS_HEIGHT_PX,
    speed: {
      mmPerFrame: normalizeMmPerFrame(speedSource.mmPerFrame),
      inputUnit: normalizeInputUnit(speedSource.inputUnit),
    },
    timing: {
      kbg: normalizeKoma(timingSource.kbg),
      kmodel: normalizeKoma(timingSource.kmodel),
      modelOffset: normalizeModelOffset(timingSource.modelOffset),
    },
    subject: {
      type: normalizeSubjectType(subjectSource.type),
      direction: normalizeDirection(subjectSource.direction),
      walkFramesPerStep: normalizeWalkFramesPerStep(subjectSource.walkFramesPerStep),
      runFramesPerStep: normalizeRunFramesPerStep(subjectSource.runFramesPerStep),
    },
    view: {
      showGrid: normalizeBoolean(viewSource.showGrid),
      showHud: normalizeBoolean(viewSource.showHud),
    },
    extensions: normalizeExtensions(source.extensions),
  };
}

/**
 * 既定の状態を作る。呼ぶたびに新しいオブジェクト（ディープコピー）を返す。
 *
 * @returns {object} 既定状態
 */
export function createDefaultState() {
  // 既定値の生成を normalizeState に一元化し、常に新しい完全な状態を作る。
  return normalizeState(undefined);
}

/**
 * 任意の入力を安全な正規化済み状態に変換する。例外を投げない。
 * 未定義・null・部分オブジェクト・JSON パース結果・配列・プリミティブ・
 * 不正値混入すべてを受け付け、常に既定値で補完した完全な状態を返す。
 * 出力は毎回新しいオブジェクトで、入力と参照を共有しない。
 *
 * @param {unknown} raw
 * @returns {object} 正規化済み状態
 */
export function normalizeState(raw) {
  try {
    return normalizeStateImpl(raw);
  } catch {
    // 想定外の入力（読み取り時に例外を投げるオブジェクト等）でも既定値に倒す。
    return createDefaultState();
  }
}

/**
 * normalizeStateImpl を試し、失敗したら例外ではなく undefined を返す。
 * updateState が「正規化に失敗したら既定値へ巻き戻して既存状態を壊す」ことを
 * 防ぐための内部ガード（公開関数の normalizeState とは失敗時の扱いが違う）。
 * @param {unknown} raw
 * @returns {object | undefined} 正規化済み状態（失敗時は undefined）
 */
function tryNormalizeState(raw) {
  try {
    return normalizeStateImpl(raw);
  } catch {
    return undefined;
  }
}

/**
 * 状態から表示用の指標一式を導出する。
 * state が undefined / null でも落ちない（全ゼロの指標を返す）。
 *
 * @param {unknown} state
 * @returns {{ mmPerFrame: number, pxPerFrame: number, screensPerSec: number }}
 */
export function getDerivedMetrics(state) {
  return computeSpeedMetricsFromMm(state?.speed?.mmPerFrame);
}

/**
 * 状態を安定したキー順の JSON 文字列にする（同一状態 → 同一文字列）。
 * @param {unknown} state
 * @returns {string}
 */
export function serializeState(state) {
  return JSON.stringify(normalizeState(state));
}

/**
 * 失敗結果を組み立てる。state は常に既定状態の新しいオブジェクト。
 * @param {string} error 人が読める短い理由
 * @returns {{ ok: false, error: string, state: object }}
 */
function deserializeFailure(error) {
  return { ok: false, error, state: createDefaultState() };
}

/**
 * JSON 文字列またはプレーンオブジェクトから状態を復元する。例外を投げない。
 * 配列・null・プリミティブ・構文不正 JSON・パース結果がオブジェクトでないものは失敗。
 *
 * @param {unknown} input
 * @returns {{ ok: true, state: object } | { ok: false, error: string, state: object }}
 */
export function deserializeState(input) {
  try {
    if (typeof input === 'string') {
      const parsed = JSON.parse(input);
      if (!isPlainObject(parsed)) {
        return deserializeFailure('JSON の結果がプレーンオブジェクトではありません');
      }
      return { ok: true, state: normalizeState(parsed) };
    }
    if (isPlainObject(input)) {
      return { ok: true, state: normalizeState(input) };
    }
    return deserializeFailure('入力は JSON 文字列かプレーンオブジェクトではありません');
  } catch {
    return deserializeFailure('JSON の解析に失敗しました');
  }
}

/**
 * 2 つの値が（キー順を問わず）構造的に等しいかどうか。
 * 正規化済み状態は JSON 安全な値しか持たない前提の軽量比較。
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function deepEquals(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  const keysOfA = Object.keys(a);
  const keysOfB = Object.keys(b);
  if (keysOfA.length !== keysOfB.length) return false;

  for (const key of keysOfA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEquals(a[key], b[key])) return false;
  }
  return true;
}

/**
 * 単一状態管理ストアを作る。
 *
 * 内部状態は normalizeState(initialState) で初期化する。取得時は常にディープ
 * クローンを返すので、外部が返却値を書き換えても内部状態は壊れない。
 * リスナーは (state, metrics) を受け取り、通知時にもクローンを渡す。
 * 通知は「状態が実際に変わったとき」だけ行う（同値設定では発火しない）。
 *
 * @param {unknown} initialState
 * @returns {object} ストア
 */
export function createStateStore(initialState) {
  let current = normalizeState(initialState);
  const listeners = [];

  /**
   * 登録済みの全リスナーに（状態のクローンと指標を）通知する。
   * 反復中に解除・追加されても壊れないよう、配列をコピーして回し、
   * 解除済みのリスナーは呼ばない。リスナーが例外を投げても伝播しない。
   */
  function notifyListeners() {
    if (listeners.length === 0) return;
    const snapshot = listeners.slice();
    for (const listener of snapshot) {
      if (!listeners.includes(listener)) continue;
      try {
        listener(normalizeState(current), getDerivedMetrics(current));
      } catch {
        // リスナーの例外が他のリスナーとストアを壊さないように無視する。
      }
    }
  }

  /**
   * 状態を差し替える。実際に変わったときだけ通知する。
   * @param {object} next 正規化済みの新しい状態
   * @returns {boolean} 変わったかどうか
   */
  function applyNext(next) {
    if (deepEquals(current, next)) return false;
    current = next;
    notifyListeners();
    return true;
  }

  return {
    /** 現在状態のディープクローンを返す。 */
    getState() {
      return normalizeState(current);
    },

    /** 現在状態から導出した指標一式を返す。 */
    getMetrics() {
      return getDerivedMetrics(current);
    },

    /**
     * mm/コマ を設定する。有限数値のみ受理（クランプして inputUnit='mm'）。
     * 同値設定でも true を返すが、通知は状態が変わったときだけ行う。
     * @param {unknown} mm
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setMmPerFrame(mm) {
      if (!isFiniteNumber(mm)) return false;
      applyNext(
        normalizeState({
          ...current,
          speed: { mmPerFrame: clampMmPerFrame(mm), inputUnit: 'mm' },
        }),
      );
      return true;
    },

    /**
     * px/コマ を設定する。有限数値のみ受理（pxToMm 換算して inputUnit='px'）。
     * 同値設定でも true を返すが、通知は状態が変わったときだけ行う。
     * @param {unknown} px
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setPxPerFrame(px) {
      if (!isFiniteNumber(px)) return false;
      applyNext(
        normalizeState({
          ...current,
          speed: { mmPerFrame: pxToMm(px), inputUnit: 'px' },
        }),
      );
      return true;
    },

    /**
     * 背景のコマ打ちを設定する。VALID_KOMA 内の値のみ受理。
     * 同値設定でも true を返すが、通知は状態が変わったときだけ行う。
     * @param {unknown} k
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setKbg(k) {
      if (!VALID_KOMA.includes(k)) return false;
      applyNext(
        normalizeState({ ...current, timing: { ...current.timing, kbg: k } }),
      );
      return true;
    },

    /**
     * モデルのコマ打ちを設定する。VALID_KOMA 内の値のみ受理。
     * 同値設定でも true を返すが、通知は状態が変わったときだけ行う。
     * @param {unknown} k
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setKmodel(k) {
      if (!VALID_KOMA.includes(k)) return false;
      applyNext(
        normalizeState({ ...current, timing: { ...current.timing, kmodel: k } }),
      );
      return true;
    },

    /**
     * モデル位置（フレームオフセット）を設定する。有限数値のみ受理
     * （Math.trunc → 0..23 にクランプ）。同値設定でも true を返すが、
     * 通知は状態が変わったときだけ行う。
     * @param {unknown} offset
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setModelOffset(offset) {
      if (!isFiniteNumber(offset)) return false;
      applyNext(
        normalizeState({
          ...current,
          timing: { ...current.timing, modelOffset: normalizeModelOffset(offset) },
        }),
      );
      return true;
    },

    /**
     * 被写体の種類を設定する。VALID_SUBJECT_TYPES（'ball' | 'walk' | 'run'）内の
     * 値のみ受理。同値設定でも true を返すが、通知は状態が変わったときだけ行う。
     * @param {unknown} type
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setSubjectType(type) {
      if (!VALID_SUBJECT_TYPES.includes(type)) return false;
      applyNext(
        normalizeState({
          ...current,
          subject: { ...current.subject, type },
        }),
      );
      return true;
    },

    /**
     * 進む向きを設定する。VALID_DIRECTIONS（'right-to-left' | 'left-to-right'）内の
     * 値のみ受理。引き量（mmPerFrame・指標）は向きで変えない（符号は描画側の責務）。
     * 同値設定でも true を返すが、通知は状態が変わったときだけ行う。
     * @param {unknown} direction
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setDirection(direction) {
      if (!VALID_DIRECTIONS.includes(direction)) return false;
      applyNext(
        normalizeState({
          ...current,
          subject: { ...current.subject, direction },
        }),
      );
      return true;
    },

    /**
     * 歩きの1歩のコマ数を設定する。有限数値のみ受理
     * （Math.trunc → 4..24 にクランプ）。同値設定でも true を返すが、
     * 通知は状態が変わったときだけ行う。
     * @param {unknown} frames
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setWalkFramesPerStep(frames) {
      if (!isFiniteNumber(frames)) return false;
      applyNext(
        normalizeState({
          ...current,
          subject: {
            ...current.subject,
            walkFramesPerStep: normalizeWalkFramesPerStep(frames),
          },
        }),
      );
      return true;
    },

    /**
     * 走りの1歩のコマ数を設定する。有限数値のみ受理
     * （Math.trunc → 2..12 にクランプ）。同値設定でも true を返すが、
     * 通知は状態が変わったときだけ行う。
     * @param {unknown} frames
     * @returns {boolean} 有効な値として受理・反映したかどうか
     */
    setRunFramesPerStep(frames) {
      if (!isFiniteNumber(frames)) return false;
      applyNext(
        normalizeState({
          ...current,
          subject: {
            ...current.subject,
            runFramesPerStep: normalizeRunFramesPerStep(frames),
          },
        }),
      );
      return true;
    },

    /**
     * 現在状態に部分オブジェクト（speed / timing / subject / view / extensions）を
     * 安全にマージし、normalizeState を通して通知する。未知キーは無視。
     * extensions は置換（汚染防止は normalizeState が担う）。
     * パッチの読み取りや正規化に失敗した（例外を投げるゲッター等の）ときは、
     * 既存状態を一切壊さず false を返す（既定値への巻き戻しをしない）。
     * @param {unknown} partial
     * @returns {object | false} 更新後状態のクローン（パッチが読み取れないときは false）
     */
    updateState(partial) {
      let raw;
      try {
        const patch = isPlainObject(partial) ? partial : {};
        raw = {
          ...current,
          speed: {
            ...current.speed,
            ...(isPlainObject(patch.speed) ? patch.speed : {}),
          },
          timing: {
            ...current.timing,
            ...(isPlainObject(patch.timing) ? patch.timing : {}),
          },
          subject: {
            ...current.subject,
            ...(isPlainObject(patch.subject) ? patch.subject : {}),
          },
          view: {
            ...current.view,
            ...(isPlainObject(patch.view) ? patch.view : {}),
          },
          extensions: Object.prototype.hasOwnProperty.call(patch, 'extensions')
            ? patch.extensions
            : current.extensions,
        };
      } catch {
        // 読み取り時に例外を投げるゲッター等でも、既存状態を壊さず false に倒す。
        return false;
      }
      const next = tryNormalizeState(raw);
      if (next === undefined) {
        // 正規化が失敗した場合も、既定値へ巻き戻さず false に倒す。
        return false;
      }
      applyNext(next);
      return normalizeState(current);
    },

    /** 既定状態に戻し、変わっていれば通知する。 */
    reset() {
      applyNext(createDefaultState());
    },

    /**
     * リスナーを登録する。関数でなければ何もせず、解除関数を返す。
     * 同一関数を複数回登録した場合は登録ごとに別の解除関数が返り、
     * どれか 1 つを 2 回呼んでも他の登録までは解除しない（解除は冪等）。
     * @param {unknown} listener
     * @returns {() => void} 登録を解除する関数
     */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        return function unsubscribe() {};
      }
      listeners.push(listener);
      let active = true;
      return function unsubscribe() {
        if (!active) return;
        active = false;
        const index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
      };
    },

    /** 現在状態を JSON 文字列化する（serializeState と同一形式）。 */
    toJSON() {
      return serializeState(current);
    },

    /**
     * JSON 文字列またはプレーンオブジェクトから状態を読み込む。
     * ok:true のときだけ状態を差し替えて通知する。失敗時は現在の状態を壊さない。
     * 成功時、内部状態には result.state のディープクローンを持たせて完全分離する
     * （返却値の result.state とそのネストを書き換えてもストアは汚染されない）。
     * @param {unknown} input
     * @returns {{ ok: boolean, error?: string, state: object }} deserializeState の結果
     */
    loadJSON(input) {
      const result = deserializeState(input);
      if (result.ok) {
        // 内部保持分はクローンを作り、返却値 result.state とは参照を共有しない。
        applyNext(normalizeState(result.state));
      }
      return result;
    },
  };
}
