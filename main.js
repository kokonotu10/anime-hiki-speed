/**
 * アニメ引き速度検証ツール — アプリ結合（エントリポイント）
 *
 * index.html の DOM ID 契約に従って、単一状態ストア（js/state.js）・
 * 24fps 仮想クロック（js/clock.js）・Canvas 2D レンダラ（js/renderer.js）を
 * UI へ配線する（第1段階・最終結合）。
 *
 * 修正1 チケットD：被写体（球／歩き／走り）・進む向き・1歩のコマ数の UI を
 * state.subject へ結線し、renderFrame へ subject / direction / framesPerStep
 * を渡す。あわせて「足が滑らない引き量の目安」（歩幅 ÷ 1歩のコマ数）を
 * mm/コマ・px/コマで表示する（いまの引き量へは自動合わせしない）。
 *
 * - 依存ゼロ・ビルド不要。index.html は <script type="module" src="./main.js?v=1.1">
 *   で読み込む。
 * - Node.js（node:test）から import しても自動起動しない。自動起動は
 *   document / window が存在するブラウザ環境かつ #stage-canvas があるときのみ。
 * - DOM / window は options.documentRef / options.windowRef で差し替え可能で、
 *   モックDOMによる統合テストに対応する。
 * - 公開 API は createApp(options) のみ。戻り値は
 *   { store, clock, renderer, renderOnce, startLoop, stopLoop, destroy }。
 *   destroy() は登録済みイベントリスナー・store 購読・requestAnimationFrame を
 *   すべて解放する（リーク防止）。
 */

import { CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX } from './js/constants.js?v=1.1';
import {
  formatMetric,
  clampPxPerFrame,
  pxToMm,
  computeStridePxPerFrame,
} from './js/units.js?v=1.1';
import { createVirtualClock } from './js/clock.js?v=1.1';
import {
  createStateStore,
  MIN_WALK_FRAMES_PER_STEP,
  MAX_WALK_FRAMES_PER_STEP,
  MIN_RUN_FRAMES_PER_STEP,
  MAX_RUN_FRAMES_PER_STEP,
} from './js/state.js?v=1.1';
import { createRenderer } from './js/renderer.js?v=1.1';
import { FIGURE_STRIDE_PX } from './js/figure.js?v=1.1';

/** Space キー（event.key） */
const SPACE_KEY = ' ';

/** Space キー（event.code） */
const SPACE_CODE = 'Space';

/** Space キーでの再生切替を無視する要素（入力欄・ボタン等） */
const NON_TOGGLE_TAGS = new Set(['input', 'button', 'select', 'textarea']);

/**
 * documentRef から要素を取得する。docRef が無効な環境では null を返す。
 * @param {object | null | undefined} docRef
 * @param {string} id
 * @returns {object | null}
 */
function getElementByIdSafe(docRef, id) {
  if (!docRef || typeof docRef.getElementById !== 'function') return null;
  return docRef.getElementById(id);
}

/**
 * ルート要素配下の [data-xxx] 属性を持つ要素一覧を取得する。
 * @param {object | null | undefined} root
 * @param {string} attrName 例: 'data-kbg'
 * @returns {object[]}
 */
function queryDataButtons(root, attrName) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  return Array.from(root.querySelectorAll(`[${attrName}]`));
}

/**
 * 入力値を数値にパースする。空文字・非数値は NaN。
 * （空文字や途中入力で状態を壊さないため、NaN は「何もしない」判定に使う）
 * @param {unknown} raw
 * @returns {number}
 */
function parseInputNumber(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : NaN;
  }
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  if (trimmed === '') return NaN;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * 要素の data-* 属性値（dataset）を数値として読む。不正値は NaN。
 * @param {object | null | undefined} el
 * @param {string} key dataset キー（例: 'kbg'）
 * @returns {number}
 */
function parseDataNumber(el, key) {
  const raw = el && el.dataset ? el.dataset[key] : undefined;
  return parseInputNumber(raw);
}

/** 歩き・走りの1歩のコマ数の入力範囲（js/state.js の定数と同じ値） */
const SUBJECT_FRAME_RANGES = Object.freeze({
  walk: { min: MIN_WALK_FRAMES_PER_STEP, max: MAX_WALK_FRAMES_PER_STEP },
  run: { min: MIN_RUN_FRAMES_PER_STEP, max: MAX_RUN_FRAMES_PER_STEP },
});

/**
 * アプリ全体を組み立てて操作ハンドルを返す。
 *
 * @param {{ documentRef?: object, windowRef?: object, store?: object,
 *   clock?: object, renderer?: object }} [options]
 *   省略時はブラウザの document / window と各モジュールの既定実装を使う。
 * @returns {{ store: object, clock: object, renderer: object,
 *   renderOnce: () => unknown, startLoop: () => void, stopLoop: () => void,
 *   destroy: () => void }}
 */
export function createApp(options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {};

  const doc = opts.documentRef ?? (typeof document !== 'undefined' ? document : null);
  const win = opts.windowRef ?? (typeof window !== 'undefined' ? window : null);
  const store = opts.store ?? createStateStore();
  const clock = opts.clock ?? createVirtualClock();

  const canvas = getElementByIdSafe(doc, 'stage-canvas');
  const renderer = opts.renderer ?? createRenderer(canvas);

  // ---- index.html の DOM ID 契約 ----
  const playBtn = getElementByIdSafe(doc, 'btn-play-pause');
  const resetBtn = getElementByIdSafe(doc, 'btn-reset');
  const mmInput = getElementByIdSafe(doc, 'input-mm-per-frame');
  const pxInput = getElementByIdSafe(doc, 'input-px-per-frame');
  const sliderEl = getElementByIdSafe(doc, 'slider-mm-per-frame');
  const screensOut = getElementByIdSafe(doc, 'output-screens-per-sec');
  const offsetInput = getElementByIdSafe(doc, 'input-model-offset');
  const readoutFrame = getElementByIdSafe(doc, 'readout-frame');
  const readoutBgFrame = getElementByIdSafe(doc, 'readout-bg-frame');
  const readoutModelFrame = getElementByIdSafe(doc, 'readout-model-frame');
  const readoutModelLabel = getElementByIdSafe(doc, 'readout-model-label');
  const groupKbg = getElementByIdSafe(doc, 'group-kbg');
  const groupKmodel = getElementByIdSafe(doc, 'group-kmodel');
  const groupModelOffset = getElementByIdSafe(doc, 'group-model-offset');
  const groupSubject = getElementByIdSafe(doc, 'group-subject');
  const groupDirection = getElementByIdSafe(doc, 'group-direction');
  const framesInput = getElementByIdSafe(doc, 'input-frames-per-step');
  const subgroupFrames = getElementByIdSafe(doc, 'subgroup-frames-per-step');
  const strideGuideOut = getElementByIdSafe(doc, 'output-stride-guide');
  const subgroupStride = getElementByIdSafe(doc, 'subgroup-stride-guide');

  const kbgButtons = queryDataButtons(groupKbg, 'data-kbg');
  const kmodelButtons = queryDataButtons(groupKmodel, 'data-kmodel');
  const offsetButtons = queryDataButtons(groupModelOffset, 'data-offset');
  const subjectButtons = queryDataButtons(groupSubject, 'data-subject');
  const directionButtons = queryDataButtons(groupDirection, 'data-direction');

  /** 登録済みイベントリスナー（destroy で一括解除する） */
  const attachedListeners = [];

  /** input イベント処理中の要素（編集中の欄は上書きしない＝カーソル飛び防止） */
  let editingElement = null;

  /** RAF ループの生存フラグ（多重起動禁止）と保留中のハンドル */
  let loopActive = false;
  let rafHandle = null;

  /**
   * 編集中の要素を mark して fn を実行する。
   * この間の store 通知による UI 同期は、mark された要素自身を上書きしない。
   * @param {object | null} el
   * @param {() => void} fn
   */
  function withEditing(el, fn) {
    editingElement = el;
    try {
      fn();
    } finally {
      editingElement = null;
    }
  }

  /** テキスト表示を更新する（要素が無い環境では何もしない） */
  function setText(el, text) {
    if (el) el.textContent = text;
  }

  /** 属性を更新する（要素が無い環境では何もしない） */
  function setAttr(el, name, value) {
    if (el && typeof el.setAttribute === 'function') el.setAttribute(name, value);
  }

  /** イベントリスナーを登録して destroy 用に記録する */
  function bindEvent(el, type, handler) {
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener(type, handler);
    attachedListeners.push({ el, type, handler });
  }

  /** イベント委譲先用: target から [data-xxx] 要素を探す */
  function findClosest(event, selector) {
    const target = event ? event.target : null;
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest(selector);
  }

  // ---- 被写体（subject）まわりのヘルパー ----

  /**
   * 現在の被写体の1歩のコマ数を状態から読む（球では歩きの値を返すが描画で無視される）。
   * @param {object} state 正規化済み状態
   * @returns {number}
   */
  function framesPerStepOf(state) {
    return state.subject.type === 'run'
      ? state.subject.runFramesPerStep
      : state.subject.walkFramesPerStep;
  }

  /**
   * 足が滑らない引き量の目安（px/コマ・mm/コマ）を状態から計算する。
   * px 側は clampPxPerFrame、mm 側は pxToMm（→ clampPxPerFrame）を通して
   * mm/コマ入力と同じ上限にそろえる。向きは値に影響しない（符号は描画側の責務）。
   * @param {object} state 正規化済み状態
   * @returns {{ pxPerFrame: number, mmPerFrame: number }}
   */
  function computeStrideGuideValues(state) {
    const stridePx =
      state.subject.type === 'run' ? FIGURE_STRIDE_PX.run : FIGURE_STRIDE_PX.walk;
    // チケットAの式：歩幅 ÷ 1歩のコマ数。球のときは呼ばれない。
    const pxPerFrame = clampPxPerFrame(computeStridePxPerFrame(stridePx, framesPerStepOf(state)));
    return { pxPerFrame, mmPerFrame: pxToMm(pxPerFrame) };
  }

  /**
   * 要素の表示／非表示を hidden プロパティで切り替える（要素が無い環境では何もしない）。
   * @param {object | null | undefined} el
   * @param {boolean} hidden
   */
  function setHidden(el, hidden) {
    if (el) el.hidden = !!hidden;
  }

  // ---- 描画とフレーム表示 ----

  /**
   * 現在の store / clock の状態でキャンバスを1フレーム描画し、
   * フレーム表示（現在・背景・球）を更新する。
   * @returns {unknown} renderer.render の戻り値（描画サマリ、または null）
   */
  function renderOnce() {
    const state = store.getState();
    const metrics = store.getMetrics();
    const snapshot = clock.getSnapshot(
      state.timing.kbg,
      state.timing.kmodel,
      state.timing.modelOffset,
    );

    let renderResult = null;
    if (renderer && typeof renderer.render === 'function') {
      renderResult = renderer.render({
        frame: snapshot.frame,
        bgFrame: snapshot.bgFrame,
        modelFrame: snapshot.modelFrame,
        isPlaying: snapshot.isPlaying,
        kbg: state.timing.kbg,
        kmodel: state.timing.kmodel,
        modelOffset: state.timing.modelOffset,
        mmPerFrame: metrics.mmPerFrame,
        pxPerFrame: metrics.pxPerFrame,
        screensPerSec: metrics.screensPerSec,
        // 修正1 チケットD: 被写体・向き・1歩のコマ数を必ず渡す
        // （向きを渡さないと renderer は旧既定の「左→右」に落ちる）
        subject: state.subject.type,
        direction: state.subject.direction,
        framesPerStep: framesPerStepOf(state),
        showGrid: state.view.showGrid,
        showHud: state.view.showHud,
        width: CANVAS_WIDTH_PX,
        height: CANVAS_HEIGHT_PX,
      });
    }

    setText(readoutFrame, String(snapshot.frame));
    setText(readoutBgFrame, String(snapshot.bgFrame));
    setText(readoutModelFrame, String(snapshot.modelFrame));
    return renderResult;
  }

  // ---- UI 同期 ----

  /** スライダーの min〜max（既定 0〜50）へクランプする */
  function clampToSliderRange(mm) {
    const min = parseInputNumber(sliderEl ? sliderEl.min : 0);
    const max = parseInputNumber(sliderEl ? sliderEl.max : 50);
    const lo = Number.isFinite(min) ? min : 0;
    const hi = Number.isFinite(max) ? max : 50;
    return Math.min(hi, Math.max(lo, mm));
  }

  /**
   * 引き速度まわり（mm・px・スライダー・秒間画面数）を指標に同期する。
   * exclude に指定した要素は上書きしない（編集中カーソル保護）。
   */
  function syncSpeedUI(metrics, exclude) {
    if (mmInput && mmInput !== exclude) {
      mmInput.value = formatMetric(metrics.mmPerFrame, 2);
    }
    if (pxInput && pxInput !== exclude) {
      pxInput.value = formatMetric(metrics.pxPerFrame, 2);
    }
    if (sliderEl && sliderEl !== exclude) {
      sliderEl.value = String(clampToSliderRange(metrics.mmPerFrame));
    }
    setText(screensOut, `${formatMetric(metrics.screensPerSec, 2)} 画面/秒`);
  }

  /** コマ打ちボタンの aria-pressed を状態へ同期する */
  function syncKomaUI(state) {
    for (const btn of kbgButtons) {
      const k = parseDataNumber(btn, 'kbg');
      setAttr(btn, 'aria-pressed', k === state.timing.kbg ? 'true' : 'false');
    }
    for (const btn of kmodelButtons) {
      const k = parseDataNumber(btn, 'kmodel');
      setAttr(btn, 'aria-pressed', k === state.timing.kmodel ? 'true' : 'false');
    }
  }

  /**
   * オフセットまわり（入力欄・クイックボタン）を状態へ同期する。
   * クイックボタンは 0/+1/+2 のみ: 3〜23 のときはすべて false。
   */
  function syncOffsetUI(state, exclude) {
    if (offsetInput && offsetInput !== exclude) {
      offsetInput.value = String(state.timing.modelOffset);
    }
    for (const btn of offsetButtons) {
      const value = parseDataNumber(btn, 'offset');
      setAttr(btn, 'aria-pressed', value === state.timing.modelOffset ? 'true' : 'false');
    }
  }

  /**
   * 被写体まわり（被写体ボタン・向きボタン・1歩のコマ数入力・引き量の目安・
   * ヘッダーの被写体ラベル）を状態へ同期する。
   * - 球のときは 1歩のコマ数入力と目安を隠す（入力は無効化もする）。
   * - 1歩のコマ数の丸め・クランプは state（setWalk/RunFramesPerStep）に従う。
   * - exclude に指定した要素は上書きしない（編集中カーソル保護）。
   */
  function syncSubjectUI(state, exclude) {
    for (const btn of subjectButtons) {
      const value = btn && btn.dataset ? btn.dataset.subject : undefined;
      setAttr(btn, 'aria-pressed', value === state.subject.type ? 'true' : 'false');
    }
    for (const btn of directionButtons) {
      const value = btn && btn.dataset ? btn.dataset.direction : undefined;
      setAttr(btn, 'aria-pressed', value === state.subject.direction ? 'true' : 'false');
    }

    const type = state.subject.type;
    const isFigure = type === 'walk' || type === 'run';

    // 1歩のコマ数（球では隠す＋無効化）
    setHidden(subgroupFrames, !isFigure);
    if (framesInput) {
      framesInput.disabled = !isFigure;
      if (isFigure) {
        const range = SUBJECT_FRAME_RANGES[type];
        framesInput.min = String(range.min);
        framesInput.max = String(range.max);
        if (framesInput !== exclude) {
          framesInput.value = String(framesPerStepOf(state));
        }
      }
    }

    // 足が滑らない引き量の目安（球では隠す。いまの引き量へは合わせない）
    setHidden(subgroupStride, !isFigure);
    if (isFigure) {
      const guide = computeStrideGuideValues(state);
      setText(
        strideGuideOut,
        `${formatMetric(guide.mmPerFrame, 2)} mm/コマ・${formatMetric(guide.pxPerFrame, 2)} px/コマ`,
      );
    }

    // ヘッダーの被写体ラベル（球／人形）
    setText(readoutModelLabel, isFigure ? '人形' : '球');
  }

  /** 再生ボタンの aria-pressed とラベルを再生状態へ同期する */
  function syncPlayButton(playing) {
    setAttr(playBtn, 'aria-pressed', playing ? 'true' : 'false');
    setText(playBtn, playing ? '一時停止' : '再生');
  }

  /** 起動時の全 UI 同期＋フレーム0描画 */
  function syncAllUI() {
    const state = store.getState();
    const metrics = store.getMetrics();
    syncSpeedUI(metrics, null);
    syncKomaUI(state);
    syncOffsetUI(state, null);
    syncSubjectUI(state, null);
    syncPlayButton(clock.getIsPlaying());
    renderOnce();
  }

  /** store の変更通知: 全 UI を同期して即座に描画し直す（停止中でも即時反映） */
  function onStoreChange() {
    const state = store.getState();
    const metrics = store.getMetrics();
    syncSpeedUI(metrics, editingElement);
    syncKomaUI(state);
    syncOffsetUI(state, editingElement);
    syncSubjectUI(state, editingElement);
    renderOnce();
  }

  // ---- 再生ループ ----

  /**
   * requestAnimationFrame ループを開始する。再生中のみ・多重起動禁止。
   * clock.tick(timestamp) で24fps仮想クロックを進め、フレームが進んだときだけ描画する。
   */
  function startLoop() {
    if (!win || typeof win.requestAnimationFrame !== 'function') return;
    if (loopActive || !clock.getIsPlaying()) return;
    loopActive = true;
    const step = (timestamp) => {
      if (!loopActive) {
        rafHandle = null;
        return;
      }
      const result = clock.tick(timestamp);
      if (result && result.advancedFrames > 0) {
        renderOnce();
      }
      rafHandle = win.requestAnimationFrame(step);
    };
    rafHandle = win.requestAnimationFrame(step);
  }

  /** RAF ループを停止し、保留中のコールバックをキャンセルする */
  function stopLoop() {
    loopActive = false;
    const handle = rafHandle;
    rafHandle = null;
    if (handle !== null && handle !== undefined && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(handle);
    }
  }

  // ---- 再生操作 ----

  /** 再生／一時停止を切り替え、ボタン表示とループとHUDを更新する */
  function togglePlayPause() {
    const playing = clock.toggle();
    syncPlayButton(playing);
    if (playing) {
      startLoop();
    } else {
      stopLoop();
    }
    renderOnce();
  }

  /** 0コマに戻す（再生中は0コマから再生継続、停止中は0コマで停止） */
  function onResetClick() {
    clock.reset();
    renderOnce();
  }

  // ---- 引き速度入力 ----

  /** mm/コマ入力（input）: 有効値のみ store へ。編集中の自身の欄は上書きしない */
  function onMmInput() {
    const value = parseInputNumber(mmInput.value);
    if (!Number.isFinite(value)) return;
    withEditing(mmInput, () => store.setMmPerFrame(value));
  }

  /** mm/コマ欄の確定時（change / blur）: 正規化済み値へ整形する */
  function normalizeMmField() {
    if (!mmInput) return;
    mmInput.value = formatMetric(store.getMetrics().mmPerFrame, 2);
  }

  /** px/コマ入力（input）: 有効値のみ store へ。編集中の自身の欄は上書きしない */
  function onPxInput() {
    const value = parseInputNumber(pxInput.value);
    if (!Number.isFinite(value)) return;
    withEditing(pxInput, () => store.setPxPerFrame(value));
  }

  /** px/コマ欄の確定時（change / blur）: 正規化済み値へ整形する */
  function normalizePxField() {
    if (!pxInput) return;
    pxInput.value = formatMetric(store.getMetrics().pxPerFrame, 2);
  }

  /** スライダー入力（input）: mm/コマ として store へ反映する */
  function onSliderInput() {
    const value = parseInputNumber(sliderEl.value);
    if (!Number.isFinite(value)) return;
    withEditing(sliderEl, () => store.setMmPerFrame(value));
  }

  // ---- コマ打ち・オフセット ----

  /** 背景コマ打ちボタン（委譲）: store.setKbg → 通知で全ボタンと描画が同期する */
  function onKbgGroupClick(event) {
    const btn = findClosest(event, '[data-kbg]');
    if (!btn) return;
    store.setKbg(parseDataNumber(btn, 'kbg'));
  }

  /** 球コマ打ちボタン（委譲）: store.setKmodel → 通知で全ボタンと描画が同期する */
  function onKmodelGroupClick(event) {
    const btn = findClosest(event, '[data-kmodel]');
    if (!btn) return;
    store.setKmodel(parseDataNumber(btn, 'kmodel'));
  }

  /** オフセット入力（input）: 有効値のみ store へ。編集中の自身の欄は上書きしない */
  function onOffsetInput() {
    const value = parseInputNumber(offsetInput.value);
    if (!Number.isFinite(value)) return;
    withEditing(offsetInput, () => store.setModelOffset(value));
  }

  /** オフセット欄の確定時（change / blur）: 値を反映してから正規化表示へ整形する */
  function onOffsetCommit() {
    onOffsetInput();
    if (!offsetInput) return;
    offsetInput.value = String(store.getState().timing.modelOffset);
  }

  /** オフセットクイックボタン（委譲）: store.setModelOffset → 通知で同期する */
  function onOffsetGroupClick(event) {
    const btn = findClosest(event, '[data-offset]');
    if (!btn) return;
    const value = parseDataNumber(btn, 'offset');
    if (!Number.isFinite(value)) return;
    store.setModelOffset(value);
  }

  // ---- 被写体・向き・1歩のコマ数 ----

  /** 被写体ボタン（委譲）: store.setSubjectType → 通知で全 UI と描画が同期する */
  function onSubjectGroupClick(event) {
    const btn = findClosest(event, '[data-subject]');
    if (!btn) return;
    store.setSubjectType(btn.dataset ? btn.dataset.subject : undefined);
  }

  /** 向きボタン（委譲）: store.setDirection → 通知で全 UI と描画が同期する */
  function onDirectionGroupClick(event) {
    const btn = findClosest(event, '[data-direction]');
    if (!btn) return;
    store.setDirection(btn.dataset ? btn.dataset.direction : undefined);
  }

  /**
   * 1歩のコマ数入力（input）: 有効値のみ store へ。種類ごとのセッターが
   * 丸め（Math.trunc）と範囲クランプを担う。球では入力が無効なので何もしない。
   * 編集中の自身の欄は上書きしない（blur で正規化表示になる）。
   */
  function onFramesInput() {
    if (!framesInput || framesInput.disabled === true) return;
    const type = store.getState().subject.type;
    if (type !== 'walk' && type !== 'run') return;
    const value = parseInputNumber(framesInput.value);
    if (!Number.isFinite(value)) return;
    withEditing(framesInput, () => {
      if (type === 'run') {
        store.setRunFramesPerStep(value);
      } else {
        store.setWalkFramesPerStep(value);
      }
    });
  }

  /** 1歩のコマ数欄の確定時（change / blur）: クランプ済みの正規化値へ整形する */
  function onFramesCommit() {
    if (!framesInput) return;
    onFramesInput();
    const type = store.getState().subject.type;
    if (type !== 'walk' && type !== 'run') return;
    framesInput.value = String(framesPerStepOf(store.getState()));
  }

  // ---- キーボード補助 ----

  /**
   * Space キーで再生／一時停止を切り替える。
   * 入力欄・ボタン・セレクト・テキストエリア等にフォーカスしているときは無視する。
   */
  function onDocKeyDown(event) {
    if (!event || (event.key !== SPACE_KEY && event.code !== SPACE_CODE)) return;
    const target = event.target;
    const tag = target && target.tagName ? String(target.tagName).toLowerCase() : '';
    if (NON_TOGGLE_TAGS.has(tag)) return;
    if (target && target.isContentEditable === true) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    togglePlayPause();
  }

  // ---- 配線 ----

  bindEvent(playBtn, 'click', togglePlayPause);
  bindEvent(resetBtn, 'click', onResetClick);
  bindEvent(mmInput, 'input', onMmInput);
  bindEvent(mmInput, 'change', normalizeMmField);
  bindEvent(mmInput, 'blur', normalizeMmField);
  bindEvent(pxInput, 'input', onPxInput);
  bindEvent(pxInput, 'change', normalizePxField);
  bindEvent(pxInput, 'blur', normalizePxField);
  bindEvent(sliderEl, 'input', onSliderInput);
  bindEvent(groupKbg, 'click', onKbgGroupClick);
  bindEvent(groupKmodel, 'click', onKmodelGroupClick);
  bindEvent(offsetInput, 'input', onOffsetInput);
  bindEvent(offsetInput, 'change', onOffsetCommit);
  bindEvent(offsetInput, 'blur', onOffsetCommit);
  bindEvent(groupModelOffset, 'click', onOffsetGroupClick);
  bindEvent(groupSubject, 'click', onSubjectGroupClick);
  bindEvent(groupDirection, 'click', onDirectionGroupClick);
  bindEvent(framesInput, 'input', onFramesInput);
  bindEvent(framesInput, 'change', onFramesCommit);
  bindEvent(framesInput, 'blur', onFramesCommit);
  bindEvent(doc, 'keydown', onDocKeyDown);

  const unsubscribeStore =
    store && typeof store.subscribe === 'function'
      ? store.subscribe(onStoreChange)
      : function unsubscribe() {};

  // ---- 破棄 ----

  /**
   * アプリを破棄する。全イベントリスナー・store 購読・RAF を解放する。
   * 複数回呼んでも安全（冪等）。
   */
  function destroy() {
    for (const entry of attachedListeners.splice(0)) {
      if (entry.el && typeof entry.el.removeEventListener === 'function') {
        entry.el.removeEventListener(entry.type, entry.handler);
      }
    }
    if (typeof unsubscribeStore === 'function') {
      unsubscribeStore();
    }
    stopLoop();
  }

  syncAllUI();

  return { store, clock, renderer, renderOnce, startLoop, stopLoop, destroy };
}

/**
 * ブラウザ環境（document / window が存在し、#stage-canvas がある）でのみ自動起動する。
 * Node.js（node:test）から import した場合は何もしない。
 */
if (
  typeof document !== 'undefined' &&
  typeof window !== 'undefined' &&
  typeof document.getElementById === 'function' &&
  document.getElementById('stage-canvas')
) {
  createApp();
}
