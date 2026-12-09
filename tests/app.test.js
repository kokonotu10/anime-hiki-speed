import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../main.js?v=1.0';
import {
  FRAME_DURATION_MS,
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  DEFAULT_MM_PER_FRAME,
  VALID_KOMA,
} from '../js/constants.js?v=1.0';
import { createVirtualClock } from '../js/clock.js?v=1.0';
import { createStateStore } from '../js/state.js?v=1.0';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

/** FRAME_DURATION_MS（約41.67ms）を確実に1フレーム進める、余裕のある RAF 間隔（ms） */
const TICK_MS = 42;

/**
 * [data-xxx] セレクターを dataset キーへ変換する最小マッチャ用ヘルパー。
 * @param {string} selector 例: '[data-kbg]'
 * @returns {string | null} dataset キー（例: 'kbg'）。未対応形式は null。
 */
function dataSelectorKey(selector) {
  const m = /^\[data-([a-z0-9-]+)\]$/.exec(selector);
  if (!m) return null;
  return m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/**
 * renderer.js が呼ぶ全 2D コンテキスト API を記録するだけのモック。
 * @returns {object & { calls: Array<{ name: string, args: unknown[] }> }}
 */
function createMockContext2D() {
  const calls = [];
  const makeGradient = () => ({
    stops: [],
    addColorStop(offset, color) {
      this.stops.push([offset, color]);
    },
  });
  const record = (name) => (...args) => {
    calls.push({ name, args });
  };
  return {
    calls,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textBaseline: '',
    textAlign: '',
    save: record('save'),
    restore: record('restore'),
    setTransform: record('setTransform'),
    fillRect: record('fillRect'),
    beginPath: record('beginPath'),
    closePath: record('closePath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    stroke: record('stroke'),
    fill: record('fill'),
    arc: record('arc'),
    arcTo: record('arcTo'),
    ellipse: record('ellipse'),
    clip: record('clip'),
    translate: record('translate'),
    rotate: record('rotate'),
    createLinearGradient(...args) {
      calls.push({ name: 'createLinearGradient', args });
      return makeGradient();
    },
    createRadialGradient(...args) {
      calls.push({ name: 'createRadialGradient', args });
      return makeGradient();
    },
    measureText(text) {
      calls.push({ name: 'measureText', args: [text] });
      return { width: String(text).length * 14 };
    },
    fillText: record('fillText'),
  };
}

/**
 * index.html の DOM ID 契約に対応する最小モック要素。
 * - addEventListener / removeEventListener / dispatch（click は親へバブル）
 * - getAttribute / setAttribute / matches / closest / querySelectorAll（[data-xxx] のみ）
 */
function createMockElement({ tag = 'div', id = '', attrs = {}, initialText = '', children = [] } = {}) {
  const attributes = { ...attrs };
  const listeners = new Map();
  const dataset = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('data-')) {
      dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    }
  }

  const el = {
    tagName: tag.toUpperCase(),
    id,
    children,
    parentElement: null,
    textContent: initialText,
    dataset,
    value: attributes.value !== undefined ? attributes.value : '',
    min: attributes.min !== undefined ? attributes.min : '',
    max: attributes.max !== undefined ? attributes.max : '',
    step: attributes.step !== undefined ? attributes.step : '',
    width: 0,
    height: 0,
    isContentEditable: false,
    __listeners: listeners,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler);
    },
    dispatch(type, eventInit = {}) {
      const event = {
        type,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...eventInit,
      };
      if (event.target === undefined) event.target = el;
      let node = el;
      while (node) {
        const handlers = node.__listeners?.get(type);
        if (handlers) {
          for (const handler of [...handlers]) handler(event);
        }
        node = node.parentElement;
      }
      return event;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null;
    },
    setAttribute(name, value) {
      attributes[name] = String(value);
    },
    matches(selector) {
      const key = dataSelectorKey(selector);
      return key !== null && dataset[key] !== undefined;
    },
    closest(selector) {
      const key = dataSelectorKey(selector);
      if (key === null) return null;
      let node = el;
      while (node) {
        if (node.dataset && node.dataset[key] !== undefined) return node;
        node = node.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const key = dataSelectorKey(selector);
      if (key === null) return [];
      return children.filter((child) => child.dataset && child.dataset[key] !== undefined);
    },
  };

  return el;
}

/**
 * requestAnimationFrame / cancelAnimationFrame のモック。
 * テストは tick(timestamp) で保留中コールバックを手動実行し、
 * pendingCount / scheduledCount で単一起動を検証する。
 */
function createMockWindow() {
  let nextHandle = 1;
  let scheduledTotal = 0;
  const pending = new Map();
  return {
    requestAnimationFrame(callback) {
      const handle = nextHandle;
      nextHandle += 1;
      scheduledTotal += 1;
      pending.set(handle, callback);
      return handle;
    },
    cancelAnimationFrame(handle) {
      pending.delete(handle);
    },
    /** 保留中の RAF コールバックをタイムスタンプ付きで実行する（テスト用） */
    tick(timestamp) {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(timestamp);
    },
    /** 保留中の RAF 数（テスト用） */
    pendingCount() {
      return pending.size;
    },
    /** 累計スケジュール回数（テスト用） */
    scheduledCount() {
      return scheduledTotal;
    },
  };
}

/** keydown を受け取る最小モック document */
function createMockDocument(elements) {
  const listeners = new Map();
  const body = createMockElement({ tag: 'body', id: 'app-body' });
  const doc = {
    body,
    activeElement: body,
    getElementById(id) {
      return Object.prototype.hasOwnProperty.call(elements, id) ? elements[id] : null;
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler);
    },
    dispatch(type, eventInit = {}) {
      const event = {
        type,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...eventInit,
      };
      if (event.target === undefined) event.target = doc.activeElement;
      const handlers = listeners.get(type);
      if (handlers) {
        for (const handler of [...handlers]) handler(event);
      }
      return event;
    },
  };
  return { doc, body };
}

/** index.html と同じ DOM ID 契約・初期値を持つモック DOM 一式を作る */
function buildAppDom() {
  const ctx = createMockContext2D();
  const canvas = createMockElement({
    tag: 'canvas',
    id: 'stage-canvas',
    attrs: { width: String(CANVAS_WIDTH_PX), height: String(CANVAS_HEIGHT_PX), 'aria-label': '引き速度プレビューキャンバス' },
  });
  canvas.width = CANVAS_WIDTH_PX;
  canvas.height = CANVAS_HEIGHT_PX;
  canvas.getContext = (type) => (type === '2d' ? ctx : null);

  const playBtn = createMockElement({
    tag: 'button', id: 'btn-play-pause',
    attrs: { type: 'button', 'aria-pressed': 'false' }, initialText: '再生',
  });
  const resetBtn = createMockElement({
    tag: 'button', id: 'btn-reset',
    attrs: { type: 'button' }, initialText: '0コマに戻す',
  });

  const mmInput = createMockElement({
    tag: 'input', id: 'input-mm-per-frame',
    attrs: { type: 'number', value: '5.00', min: '0', max: '500', step: '0.1' },
  });
  const pxInput = createMockElement({
    tag: 'input', id: 'input-px-per-frame',
    attrs: { type: 'number', value: '37.80', min: '0', max: '3779.53', step: '0.1' },
  });
  const slider = createMockElement({
    tag: 'input', id: 'slider-mm-per-frame',
    attrs: { type: 'range', value: '5', min: '0', max: '50', step: '0.5' },
  });
  const screensOut = createMockElement({
    tag: 'output', id: 'output-screens-per-sec', initialText: '0.47 画面/秒',
  });
  const offsetInput = createMockElement({
    tag: 'input', id: 'input-model-offset',
    attrs: { type: 'number', value: '0', min: '0', max: '23', step: '1' },
  });

  const readoutFrame = createMockElement({ tag: 'span', id: 'readout-frame', initialText: '0' });
  const readoutBgFrame = createMockElement({ tag: 'span', id: 'readout-bg-frame', initialText: '0' });
  const readoutModelFrame = createMockElement({ tag: 'span', id: 'readout-model-frame', initialText: '0' });

  const kbgButtons = VALID_KOMA.map((k) =>
    createMockElement({
      tag: 'button', id: `btn-kbg-${k}`,
      attrs: { type: 'button', 'data-kbg': String(k), 'aria-pressed': k === 1 ? 'true' : 'false' },
      initialText: `${k}コマ`,
    }));
  const kmodelButtons = VALID_KOMA.map((k) =>
    createMockElement({
      tag: 'button', id: `btn-kmodel-${k}`,
      attrs: { type: 'button', 'data-kmodel': String(k), 'aria-pressed': k === 1 ? 'true' : 'false' },
      initialText: `${k}コマ`,
    }));
  const offsetButtons = [0, 1, 2].map((v) =>
    createMockElement({
      tag: 'button', id: `btn-offset-${v}`,
      attrs: { type: 'button', 'data-offset': String(v), 'aria-pressed': v === 0 ? 'true' : 'false' },
      initialText: v === 0 ? '0コマ' : `+${v}コマ`,
    }));

  const groupKbg = createMockElement({ tag: 'div', id: 'group-kbg', children: kbgButtons });
  const groupKmodel = createMockElement({ tag: 'div', id: 'group-kmodel', children: kmodelButtons });
  const groupModelOffset = createMockElement({ tag: 'div', id: 'group-model-offset', children: offsetButtons });
  kbgButtons.forEach((b) => { b.parentElement = groupKbg; });
  kmodelButtons.forEach((b) => { b.parentElement = groupKmodel; });
  offsetButtons.forEach((b) => { b.parentElement = groupModelOffset; });

  const elements = {
    'stage-canvas': canvas,
    'btn-play-pause': playBtn,
    'btn-reset': resetBtn,
    'input-mm-per-frame': mmInput,
    'input-px-per-frame': pxInput,
    'slider-mm-per-frame': slider,
    'output-screens-per-sec': screensOut,
    'input-model-offset': offsetInput,
    'readout-frame': readoutFrame,
    'readout-bg-frame': readoutBgFrame,
    'readout-model-frame': readoutModelFrame,
    'group-kbg': groupKbg,
    'group-kmodel': groupKmodel,
    'group-model-offset': groupModelOffset,
  };

  const { doc, body } = createMockDocument(elements);
  const win = createMockWindow();

  return {
    doc, body, win, ctx, canvas,
    playBtn, resetBtn, mmInput, pxInput, slider, screensOut, offsetInput,
    readoutFrame, readoutBgFrame, readoutModelFrame,
    groupKbg, groupKmodel, groupModelOffset,
    kbgButtons, kmodelButtons, offsetButtons,
  };
}

/** 描画 params を記録するだけのモックレンダラ */
function createCapturingRenderer() {
  const calls = [];
  return {
    calls,
    render(params) {
      calls.push(params && typeof params === 'object' ? { ...params } : params);
      return null;
    },
  };
}

/** モック DOM で createApp を起動する */
function setupApp(overrides = {}) {
  const dom = buildAppDom();
  const app = createApp({ documentRef: dom.doc, windowRef: dom.win, ...overrides });
  return { app, dom };
}

/** 描画 params 検証用の createApp 起動 */
function setupAppWithCapture() {
  const renderer = createCapturingRenderer();
  const { app, dom } = setupApp({ renderer });
  return { app, dom, renderer };
}

// ============================================================
// 1. 初期起動・初期表示
// ============================================================

test('初期起動: フレーム0の描画がちょうど1回行われ、現在/背景/球の表示が 0 で始まること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  assert.equal(renderer.calls.length, 1, '起動直後の描画は1回だけであること');
  const first = renderer.calls[0];
  assert.equal(first.frame, 0);
  assert.equal(first.bgFrame, 0);
  assert.equal(first.modelFrame, 0);
  assert.equal(first.isPlaying, false);
  assert.equal(first.kbg, 1);
  assert.equal(first.kmodel, 1);
  assert.equal(first.modelOffset, 0);
  assert.equal(first.width, CANVAS_WIDTH_PX);
  assert.equal(first.height, CANVAS_HEIGHT_PX);
  assert.equal(dom.readoutFrame.textContent, '0');
  assert.equal(dom.readoutBgFrame.textContent, '0');
  assert.equal(dom.readoutModelFrame.textContent, '0');
  assert.equal(app.clock.getFrame(), 0);
  assert.equal(dom.win.pendingCount(), 0, '起動時に RAF ループは始まらない');
});

test('初期起動: 引き速度の初期表示（5.00 mm / 37.80 px / スライダー5 / 0.47 画面/秒）に同期されること', () => {
  const { dom } = setupApp();
  assert.equal(dom.mmInput.value, '5.00');
  assert.equal(dom.pxInput.value, '37.80');
  assert.equal(dom.slider.value, '5');
  assert.equal(dom.screensOut.textContent, '0.47 画面/秒');
});

test('初期起動: コマ打ち・オフセットの aria-pressed が kbg=1 / kmodel=1 / offset=0 に同期されること', () => {
  const { dom } = setupApp();
  assert.equal(dom.kbgButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.kbgButtons[1].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.kbgButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.kmodelButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.kmodelButtons[1].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.kmodelButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.offsetButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.offsetButtons[1].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.offsetButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.offsetInput.value, '0');
});

test('初期起動: 再生ボタンが aria-pressed="false"・ラベル「再生」で始まること', () => {
  const { dom } = setupApp();
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(dom.playBtn.textContent, '再生');
});

test('初期起動: 実レンダラでキャンバスへ背景と球の描画コールが発生すること', () => {
  const { dom } = setupApp();
  assert.equal(dom.canvas.width, CANVAS_WIDTH_PX);
  assert.equal(dom.canvas.height, CANVAS_HEIGHT_PX);
  assert.ok(dom.ctx.calls.length > 0, '描画コールが記録されていません');
  assert.ok(
    dom.ctx.calls.some((c) => c.name === 'fillRect' && c.args[2] === CANVAS_WIDTH_PX && c.args[3] === CANVAS_HEIGHT_PX),
    '背景の全面塗りつぶしがありません',
  );
  assert.ok(dom.ctx.calls.some((c) => c.name === 'save'), 'save がありません');
  assert.ok(dom.ctx.calls.some((c) => c.name === 'restore'), 'restore がありません');
  assert.ok(dom.ctx.calls.some((c) => c.name === 'rotate'), '球の回転描画がありません');
  assert.ok(dom.ctx.calls.some((c) => c.name === 'arc'), '球体の円描画がありません');
});

test('カスタム store で起動しても初期表示がその状態へ同期されること', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 10 },
    timing: { kbg: 3, kmodel: 2, modelOffset: 7 },
  });
  const dom = buildAppDom();
  const app = createApp({ documentRef: dom.doc, windowRef: dom.win, store });
  assert.equal(app.store, store);
  assert.equal(dom.mmInput.value, '10.00');
  assert.equal(dom.pxInput.value, '75.59');
  assert.equal(dom.screensOut.textContent, '0.94 画面/秒');
  assert.equal(dom.kbgButtons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.kmodelButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.offsetInput.value, '7');
  assert.equal(dom.offsetButtons.every((b) => b.getAttribute('aria-pressed') === 'false'), true);
  // frame=0・kmodel=2・offset=7 → floor(7/2)*2 = 6
  assert.equal(dom.readoutModelFrame.textContent, '6');
});

test('DOM / window 参照が無い環境でも createApp は安全に動作すること', () => {
  let app;
  assert.doesNotThrow(() => {
    app = createApp();
  });
  assert.equal(app.store.getState().speed.mmPerFrame, DEFAULT_MM_PER_FRAME);
  assert.doesNotThrow(() => app.renderOnce());
  assert.doesNotThrow(() => app.startLoop()); // window が無いので RAF は始まらない
  assert.doesNotThrow(() => app.destroy());
});

// ============================================================
// 2. 再生・一時停止・リセット・RAF ループ
// ============================================================

test('再生クリック: aria-pressed=true・ラベル「一時停止」・RAF は1本のみ起動すること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.playBtn.dispatch('click');
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(dom.playBtn.textContent, '一時停止');
  assert.equal(app.clock.getIsPlaying(), true);
  assert.equal(dom.win.pendingCount(), 1);
  assert.equal(renderer.calls.at(-1).isPlaying, true);
});

test('再生中の RAF ティックでフレームが進み、フレーム表示と描画が更新されること', () => {
  const { dom, renderer } = setupAppWithCapture();
  dom.playBtn.dispatch('click');

  dom.win.tick(1000); // 初回ティックはタイムスタンプ確立のみ
  assert.equal(dom.readoutFrame.textContent, '0');
  assert.equal(dom.win.pendingCount(), 1, 'RAF は常に1本');

  dom.win.tick(1000 + TICK_MS);
  assert.equal(dom.readoutFrame.textContent, '1');
  assert.equal(renderer.calls.at(-1).frame, 1);
  assert.equal(dom.win.pendingCount(), 1, 'RAF は常に1本');

  dom.win.tick(1000 + TICK_MS * 2);
  assert.equal(dom.readoutFrame.textContent, '2');
  assert.equal(renderer.calls.at(-1).frame, 2);

  dom.win.tick(1000 + TICK_MS * 3);
  assert.equal(dom.readoutFrame.textContent, '3');
});

test('一時停止クリック: RAF がキャンセルされ、HUD が停止表示へ更新されること', () => {
  const { dom, renderer } = setupAppWithCapture();
  dom.playBtn.dispatch('click');
  dom.win.tick(1000);
  dom.win.tick(1000 + TICK_MS);
  dom.win.tick(1000 + TICK_MS * 2);
  assert.equal(dom.readoutFrame.textContent, '2');

  dom.playBtn.dispatch('click');
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(dom.playBtn.textContent, '再生');
  assert.equal(dom.win.pendingCount(), 0);
  assert.equal(renderer.calls.at(-1).isPlaying, false);
});

test('一時停止後はフレームが変化しないこと', () => {
  const { app, dom } = setupApp();
  dom.playBtn.dispatch('click');
  dom.win.tick(1000);
  dom.win.tick(1000 + TICK_MS);
  dom.playBtn.dispatch('click');
  assert.equal(app.clock.getIsPlaying(), false);

  dom.win.tick(1000 + TICK_MS * 10); // 保留中 RAF が無いので何も起きない
  assert.equal(dom.readoutFrame.textContent, '1');
  assert.equal(app.clock.getFrame(), 1);
});

test('リセット（停止中）: フレーム表示と描画が 0 コマへ戻ること', () => {
  const { dom, renderer } = setupAppWithCapture();
  dom.playBtn.dispatch('click');
  dom.win.tick(1000);
  dom.win.tick(1000 + TICK_MS * 3);
  dom.playBtn.dispatch('click');
  assert.equal(dom.readoutFrame.textContent, '3');

  dom.resetBtn.dispatch('click');
  assert.equal(dom.readoutFrame.textContent, '0');
  assert.equal(renderer.calls.at(-1).frame, 0);
  assert.equal(renderer.calls.at(-1).isPlaying, false);
  assert.equal(dom.win.pendingCount(), 0);
});

test('リセット（再生中）: 0 コマへ戻り、そのまま再生を継続すること', () => {
  const { app, dom } = setupApp();
  dom.playBtn.dispatch('click');
  dom.win.tick(1000);
  dom.win.tick(1000 + TICK_MS * 3);

  dom.resetBtn.dispatch('click');
  assert.equal(dom.readoutFrame.textContent, '0');
  assert.equal(app.clock.getIsPlaying(), true);
  assert.equal(dom.win.pendingCount(), 1);

  dom.win.tick(2000); // タイムスタンプ再確立（frame 0 のまま）
  assert.equal(dom.readoutFrame.textContent, '0');
  dom.win.tick(2000 + TICK_MS);
  assert.equal(dom.readoutFrame.textContent, '1');
});

test('startLoop の多重起動は拒否され、RAF は常に1本であること', () => {
  const { app, dom } = setupApp();
  // 停止中の startLoop は何もしない
  app.startLoop();
  app.startLoop();
  assert.equal(dom.win.pendingCount(), 0);

  dom.playBtn.dispatch('click');
  assert.equal(dom.win.pendingCount(), 1);
  const scheduledBefore = dom.win.scheduledCount();
  app.startLoop();
  app.startLoop();
  assert.equal(dom.win.pendingCount(), 1);
  assert.equal(dom.win.scheduledCount(), scheduledBefore, '二重スケジュールが発生しています');
});

test('Space キー: 入力欄・ボタン以外のフォーカスで再生／一時停止を切替（preventDefault あり）', () => {
  const { dom } = setupApp();
  const downOnBody = dom.doc.dispatch('keydown', { key: ' ', code: 'Space', target: dom.body });
  assert.equal(downOnBody.defaultPrevented, true);
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(dom.win.pendingCount(), 1);

  const downOnCanvas = dom.doc.dispatch('keydown', { key: ' ', code: 'Space', target: dom.canvas });
  assert.equal(downOnCanvas.defaultPrevented, true);
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(dom.win.pendingCount(), 0);
});

test('Space キー: 入力欄・ボタンのフォーカスでは切替しないこと', () => {
  const { dom } = setupApp();
  for (const target of [dom.mmInput, dom.pxInput, dom.slider, dom.offsetInput, dom.playBtn, dom.resetBtn]) {
    const event = dom.doc.dispatch('keydown', { key: ' ', code: 'Space', target });
    assert.equal(event.defaultPrevented, false, `#${target.id} への Space が preventDefault されてはいけません`);
  }
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(dom.win.pendingCount(), 0);
});

// ============================================================
// 3. 引き速度・双方向単位換算
// ============================================================

test('mm/コマ入力 254 → 1920.00 px/コマ・24.00 画面/秒・スライダー 50（クランプ）へ即時同期すること', () => {
  const { app, dom } = setupApp();
  dom.mmInput.value = '254';
  dom.mmInput.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, 254);
  assert.equal(app.store.getState().speed.inputUnit, 'mm');
  assert.equal(dom.mmInput.value, '254', '編集中の自身の欄は上書きしない');
  assert.equal(dom.pxInput.value, '1920.00');
  assert.equal(dom.slider.value, '50');
  assert.equal(dom.screensOut.textContent, '24.00 画面/秒');
});

test('mm/コマ編集中は自身の欄を上書きせず、blur で正規化されること', () => {
  const { dom } = setupApp();
  dom.mmInput.value = '2';
  dom.mmInput.dispatch('input');
  assert.equal(dom.mmInput.value, '2');
  assert.equal(dom.pxInput.value, '15.12');
  assert.equal(dom.screensOut.textContent, '0.19 画面/秒');

  dom.mmInput.value = '25';
  dom.mmInput.dispatch('input');
  assert.equal(dom.mmInput.value, '25');
  assert.equal(dom.pxInput.value, '188.98');
  assert.equal(dom.screensOut.textContent, '2.36 画面/秒');

  dom.mmInput.value = '254';
  dom.mmInput.dispatch('input');
  assert.equal(dom.mmInput.value, '254');

  dom.mmInput.dispatch('blur');
  assert.equal(dom.mmInput.value, '254.00');
});

test('px/コマ入力 1920 → 254.00 mm/コマ・24.00 画面/秒へ即時同期すること', () => {
  const { app, dom } = setupApp();
  dom.pxInput.value = '1920';
  dom.pxInput.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, 254);
  assert.equal(app.store.getState().speed.inputUnit, 'px');
  assert.equal(dom.pxInput.value, '1920', '編集中の自身の欄は上書きしない');
  assert.equal(dom.mmInput.value, '254.00');
  assert.equal(dom.slider.value, '50');
  assert.equal(dom.screensOut.textContent, '24.00 画面/秒');
  dom.pxInput.dispatch('blur');
  assert.equal(dom.pxInput.value, '1920.00');
});

test('px/コマ編集中は自身の欄を上書きせず、blur で正規化されること', () => {
  const { dom } = setupApp();
  dom.pxInput.value = '4';
  dom.pxInput.dispatch('input');
  assert.equal(dom.pxInput.value, '4');
  assert.equal(dom.mmInput.value, '0.53');
  assert.equal(dom.screensOut.textContent, '0.05 画面/秒');

  dom.pxInput.value = '48';
  dom.pxInput.dispatch('input');
  assert.equal(dom.pxInput.value, '48');
  assert.equal(dom.mmInput.value, '6.35');
  assert.equal(dom.screensOut.textContent, '0.60 画面/秒');

  dom.pxInput.dispatch('blur');
  assert.equal(dom.pxInput.value, '48.00');
});

test('スライダー入力 → mm・px・秒間画面数が即時同期されること', () => {
  const { app, dom } = setupApp();
  dom.slider.value = '10';
  dom.slider.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, 10);
  assert.equal(dom.slider.value, '10');
  assert.equal(dom.mmInput.value, '10.00');
  assert.equal(dom.pxInput.value, '75.59');
  assert.equal(dom.screensOut.textContent, '0.94 画面/秒');
});

test('空文字入力では状態を壊さず、blur で復旧すること（mm・px とも）', () => {
  const { app, dom } = setupApp();
  dom.mmInput.value = '';
  dom.mmInput.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, DEFAULT_MM_PER_FRAME);
  assert.equal(dom.mmInput.value, '');
  dom.mmInput.dispatch('blur');
  assert.equal(dom.mmInput.value, '5.00');

  dom.pxInput.value = '';
  dom.pxInput.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, DEFAULT_MM_PER_FRAME);
  dom.pxInput.dispatch('blur');
  assert.equal(dom.pxInput.value, '37.80');
});

test('非数値の途中入力では状態を壊さず、blur で復旧すること', () => {
  const { app, dom } = setupApp();
  for (const raw of ['-', 'abc', '1e', '12a']) {
    dom.mmInput.value = raw;
    dom.mmInput.dispatch('input');
    assert.equal(app.store.getState().speed.mmPerFrame, DEFAULT_MM_PER_FRAME, `入力 "${raw}" で状態が壊れています`);
  }
  dom.mmInput.dispatch('blur');
  assert.equal(dom.mmInput.value, '5.00');
});

test('上限クランプ: mm=600 は 500 へ丸まり、blur で 500.00 に整形されること', () => {
  const { app, dom } = setupApp();
  dom.mmInput.value = '600';
  dom.mmInput.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, 500);
  assert.equal(dom.pxInput.value, '3779.53');
  assert.equal(dom.screensOut.textContent, '47.24 画面/秒');
  assert.equal(dom.mmInput.value, '600');
  dom.mmInput.dispatch('blur');
  assert.equal(dom.mmInput.value, '500.00');
});

test('停止中でも速度変更時に即座に renderOnce が走り、キャンバスHUD へ反映されること', () => {
  const { dom, renderer } = setupAppWithCapture();
  const before = renderer.calls.length;
  dom.mmInput.value = '8';
  dom.mmInput.dispatch('input');
  assert.equal(renderer.calls.length, before + 1);
  assert.equal(renderer.calls.at(-1).mmPerFrame, 8);
  assert.equal(renderer.calls.at(-1).isPlaying, false);
});

// ============================================================
// 4. 背景 1/2/3 コマ打ち
// ============================================================

test('背景コマ打ちボタン: クリックで全ボタンの aria-pressed が同期し、即座に bgFrame 表示と描画が更新されること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  app.clock.step(5);
  app.renderOnce();
  assert.equal(dom.readoutBgFrame.textContent, '5');

  dom.kbgButtons[1].dispatch('click'); // data-kbg="2"
  assert.equal(app.store.getState().timing.kbg, 2);
  assert.equal(dom.kbgButtons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.kbgButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.kbgButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.readoutBgFrame.textContent, '4'); // floor(5/2)*2
  assert.equal(renderer.calls.at(-1).bgFrame, 4);
  assert.equal(renderer.calls.at(-1).kbg, 2);
});

test('kbg=2 の背景フレーム列は 0,0,2,2,4,4,6 であること', () => {
  const { app, dom } = setupApp();
  dom.kbgButtons[1].dispatch('click');
  const bgFrames = [];
  for (let frame = 0; frame <= 6; frame += 1) {
    app.clock.step(frame === 0 ? 0 : 1);
    app.renderOnce();
    bgFrames.push(dom.readoutBgFrame.textContent);
  }
  assert.deepEqual(bgFrames, ['0', '0', '2', '2', '4', '4', '6']);
});

test('kbg=3 の背景フレーム列は 0,0,0,3,3,3,6 であること', () => {
  const { app, dom } = setupApp();
  dom.kbgButtons[2].dispatch('click');
  const bgFrames = [];
  for (let frame = 0; frame <= 6; frame += 1) {
    app.clock.step(frame === 0 ? 0 : 1);
    app.renderOnce();
    bgFrames.push(dom.readoutBgFrame.textContent);
  }
  assert.deepEqual(bgFrames, ['0', '0', '0', '3', '3', '3', '6']);
});

test('再生中にコマ打ちを切り替えると、進行中のフレーム表示へ即時反映されること', () => {
  const { app, dom } = setupApp();
  dom.playBtn.dispatch('click');
  dom.win.tick(1000);
  for (let i = 1; i <= 5; i += 1) {
    dom.win.tick(1000 + TICK_MS * i);
  }
  assert.equal(dom.readoutFrame.textContent, '5');

  dom.kbgButtons[2].dispatch('click'); // 3コマ打ち
  assert.equal(dom.readoutBgFrame.textContent, '3'); // floor(5/3)*3
  dom.kmodelButtons[1].dispatch('click'); // 2コマ打ち
  assert.equal(dom.readoutModelFrame.textContent, '4'); // floor(5/2)*2
  assert.equal(app.store.getState().timing.kbg, 3);
  assert.equal(app.store.getState().timing.kmodel, 2);
});

// ============================================================
// 5. 球 1/2/3 コマ打ち・開始オフセット
// ============================================================

test('球コマ打ちボタン: クリックで全ボタンの aria-pressed が同期し、即座に modelFrame 表示が更新されること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  app.clock.step(5);
  app.renderOnce();
  assert.equal(dom.readoutModelFrame.textContent, '5');

  dom.kmodelButtons[1].dispatch('click'); // data-kmodel="2"
  assert.equal(app.store.getState().timing.kmodel, 2);
  assert.equal(dom.kmodelButtons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.kmodelButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.kmodelButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.readoutModelFrame.textContent, '4'); // floor(5/2)*2
  assert.equal(renderer.calls.at(-1).modelFrame, 4);
  assert.equal(renderer.calls.at(-1).kmodel, 2);
});

test('kmodel=2 の球フレーム列は 0,0,2,2,4,4,6 であること', () => {
  const { app, dom } = setupApp();
  dom.kmodelButtons[1].dispatch('click');
  const modelFrames = [];
  for (let frame = 0; frame <= 6; frame += 1) {
    app.clock.step(frame === 0 ? 0 : 1);
    app.renderOnce();
    modelFrames.push(dom.readoutModelFrame.textContent);
  }
  assert.deepEqual(modelFrames, ['0', '0', '2', '2', '4', '4', '6']);
});

test('kmodel=2・offset=1: frame=1 で modelFrame=2 になること（列は 0,2,2,4,4,6,6）', () => {
  const { app, dom } = setupApp();
  dom.kmodelButtons[1].dispatch('click');
  dom.offsetInput.value = '1';
  dom.offsetInput.dispatch('input');
  assert.equal(app.store.getState().timing.modelOffset, 1);

  const modelFrames = [];
  for (let frame = 0; frame <= 6; frame += 1) {
    app.clock.step(frame === 0 ? 0 : 1);
    app.renderOnce();
    modelFrames.push(dom.readoutModelFrame.textContent);
  }
  assert.deepEqual(modelFrames, ['0', '2', '2', '4', '4', '6', '6']);
});

test('オフセットクイックボタン: 0/+1/+2 の aria-pressed と入力欄・modelFrame が同期されること', () => {
  const { app, dom } = setupApp();
  dom.offsetButtons[1].dispatch('click'); // +1コマ
  assert.equal(app.store.getState().timing.modelOffset, 1);
  assert.equal(dom.offsetInput.value, '1');
  assert.equal(dom.offsetButtons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.offsetButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.offsetButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.readoutModelFrame.textContent, '1'); // frame0・kmodel1 → floor((0+1)/1)*1

  dom.offsetButtons[2].dispatch('click'); // +2コマ
  assert.equal(app.store.getState().timing.modelOffset, 2);
  assert.equal(dom.offsetInput.value, '2');
  assert.equal(dom.offsetButtons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.readoutModelFrame.textContent, '2');

  dom.offsetButtons[0].dispatch('click'); // 0コマ
  assert.equal(app.store.getState().timing.modelOffset, 0);
  assert.equal(dom.offsetInput.value, '0');
  assert.equal(dom.offsetButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.readoutModelFrame.textContent, '0');
});

test('オフセット 3〜23 では全クイックボタンが aria-pressed="false" になること', () => {
  const { app, dom } = setupApp();
  dom.offsetInput.value = '5';
  dom.offsetInput.dispatch('input');
  assert.equal(app.store.getState().timing.modelOffset, 5);
  assert.equal(dom.offsetInput.value, '5');
  for (const btn of dom.offsetButtons) {
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  }
  dom.offsetInput.dispatch('blur');
  assert.equal(dom.offsetInput.value, '5');

  dom.offsetInput.value = '23';
  dom.offsetInput.dispatch('input');
  assert.equal(app.store.getState().timing.modelOffset, 23);
  for (const btn of dom.offsetButtons) {
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  }
  dom.offsetInput.dispatch('blur');
  assert.equal(dom.offsetInput.value, '23');
});

test('オフセットの小数入力は切り捨てられ、blur で整数表示に整形されること', () => {
  const { app, dom } = setupApp();
  dom.offsetInput.value = '2.7';
  dom.offsetInput.dispatch('input');
  assert.equal(app.store.getState().timing.modelOffset, 2);
  assert.equal(dom.offsetInput.value, '2.7', '編集中の欄は上書きしない');
  assert.equal(dom.offsetButtons[2].getAttribute('aria-pressed'), 'true');
  dom.offsetInput.dispatch('blur');
  assert.equal(dom.offsetInput.value, '2');

  // 上限超過は 23 へクランプ
  dom.offsetInput.value = '30';
  dom.offsetInput.dispatch('input');
  assert.equal(app.store.getState().timing.modelOffset, 23);
  dom.offsetInput.dispatch('blur');
  assert.equal(dom.offsetInput.value, '23');
});

test('オフセット入力で modelFrame 表示と描画 params が即時更新されること', () => {
  const { dom, renderer } = setupAppWithCapture();
  dom.offsetInput.value = '5';
  dom.offsetInput.dispatch('input');
  assert.equal(renderer.calls.at(-1).modelOffset, 5);
  assert.equal(renderer.calls.at(-1).modelFrame, 5); // frame0・kmodel1 → floor((0+5)/1)*1
  assert.equal(dom.readoutModelFrame.textContent, '5');
});

// ============================================================
// 6. destroy
// ============================================================

test('destroy: RAF がキャンセルされ、再生・速度・コマ打ち・Space キーがすべて無反応になること', () => {
  const { app, dom } = setupApp();
  dom.playBtn.dispatch('click');
  dom.win.tick(1000);
  dom.win.tick(1000 + TICK_MS);
  assert.equal(dom.win.pendingCount(), 1);

  app.destroy();
  assert.equal(dom.win.pendingCount(), 0);

  // 再生ボタンは反応しない（destroy 前の再生中状態のまま）
  dom.playBtn.dispatch('click');
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(dom.playBtn.textContent, '一時停止');
  assert.equal(app.clock.getIsPlaying(), true);

  // 速度入力も store へ反映されない
  dom.mmInput.value = '100';
  dom.mmInput.dispatch('input');
  assert.equal(app.store.getState().speed.mmPerFrame, DEFAULT_MM_PER_FRAME);

  // コマ打ちボタンも反映されない
  dom.kbgButtons[2].dispatch('click');
  assert.equal(app.store.getState().timing.kbg, 1);

  // Space キーも反応しない
  dom.doc.dispatch('keydown', { key: ' ', code: 'Space', target: dom.body });
  assert.equal(app.clock.getIsPlaying(), true);
  assert.equal(dom.win.pendingCount(), 0);
});

test('destroy: store の購読が解除され、外部からの状態変更でも再描画されないこと', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  app.destroy();
  const before = renderer.calls.length;

  app.store.setKbg(3);
  app.store.setMmPerFrame(20);
  assert.equal(app.store.getState().timing.kbg, 3);
  assert.equal(app.store.getState().speed.mmPerFrame, 20);
  assert.equal(renderer.calls.length, before, '購読解除後に描画が走ってはいけません');
  assert.equal(dom.kbgButtons[2].getAttribute('aria-pressed'), 'false', 'ボタンの aria-pressed も更新されない');
  assert.equal(dom.mmInput.value, '5.00');
});

test('destroy は複数回呼んでも例外を投げず、未再生の状態でも機能すること', () => {
  const { app, dom } = setupApp();
  assert.doesNotThrow(() => {
    app.destroy();
    app.destroy();
  });
  assert.equal(dom.win.pendingCount(), 0);
  dom.playBtn.dispatch('click');
  assert.equal(dom.playBtn.getAttribute('aria-pressed'), 'false', 'destroy 後はクリックに反応しない');
});

// ============================================================
// 7. main.js のソース契約
// ============================================================

test('ソース契約: main.js は5モジュールを ?v=1.0 付き相対パスで import し createApp を export すること', () => {
  const source = fs.readFileSync(path.join(ROOT_DIR, 'main.js'), 'utf8');
  for (const modulePath of [
    './js/constants.js?v=1.0',
    './js/units.js?v=1.0',
    './js/clock.js?v=1.0',
    './js/state.js?v=1.0',
    './js/renderer.js?v=1.0',
  ]) {
    assert.ok(source.includes(`'${modulePath}'`), `${modulePath} の import が見つかりません`);
  }
  assert.match(source, /export function createApp\b/);
  // 外部依存が無いこと
  assert.doesNotMatch(source, /https?:\/\//);
  assert.doesNotMatch(source, /node_modules/);
  // 公開 API 一式を返していること
  for (const api of ['renderOnce', 'startLoop', 'stopLoop', 'destroy']) {
    assert.ok(source.includes(api), `公開 API ${api} が見つかりません`);
  }
});

test('ソース契約: ブラウザ環境（document + window + #stage-canvas）でのみ自動起動すること', () => {
  const source = fs.readFileSync(path.join(ROOT_DIR, 'main.js'), 'utf8');
  assert.match(source, /typeof document !== 'undefined'/);
  assert.match(source, /typeof window !== 'undefined'/);
  assert.ok(source.includes("getElementById('stage-canvas')"), 'stage-canvas の存在確認が見つかりません');
});
