import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../main.js?v=1.0';
import {
  createStateStore,
  MIN_WALK_FRAMES_PER_STEP,
  MAX_WALK_FRAMES_PER_STEP,
  MIN_RUN_FRAMES_PER_STEP,
  MAX_RUN_FRAMES_PER_STEP,
} from '../js/state.js?v=1.0';
import { FIGURE_STRIDE_PX } from '../js/figure.js?v=1.0';
import { CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX, VALID_KOMA } from '../js/constants.js?v=1.0';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

// ============================================================
// モックDOMヘルパー（tests/app.test.js と同じ規約の最小実装＋被写体UI分）
// ============================================================

/**
 * [data-xxx] セレクターを dataset キーへ変換する。
 * @param {string} selector 例: '[data-subject]'
 * @returns {string | null}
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
    scale: record('scale'),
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
 * hidden / disabled はプレーンなプロパティとして扱う（本物のDOMでは反映属性）。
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
    hidden: false,
    disabled: false,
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
    removeAttribute(name) {
      delete attributes[name];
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

/** index.html と同じ DOM ID 契約・初期値（被写体・向き・歩幅を含む）を持つモック DOM 一式 */
function buildAppDom() {
  const ctx = createMockContext2D();
  const canvas = createMockElement({
    tag: 'canvas',
    id: 'stage-canvas',
    attrs: { width: String(CANVAS_WIDTH_PX), height: String(CANVAS_HEIGHT_PX) },
  });
  canvas.width = CANVAS_WIDTH_PX;
  canvas.height = CANVAS_HEIGHT_PX;
  canvas.getContext = (type) => (type === '2d' ? ctx : null);

  const playBtn = createMockElement({
    tag: 'button', id: 'btn-play-pause',
    attrs: { type: 'button', 'aria-pressed': 'false' }, initialText: '再生',
  });
  const resetBtn = createMockElement({ tag: 'button', id: 'btn-reset', attrs: { type: 'button' } });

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
  const screensOut = createMockElement({ tag: 'output', id: 'output-screens-per-sec' });
  const offsetInput = createMockElement({
    tag: 'input', id: 'input-model-offset',
    attrs: { type: 'number', value: '0', min: '0', max: '23', step: '1' },
  });

  const readoutFrame = createMockElement({ tag: 'span', id: 'readout-frame', initialText: '0' });
  const readoutBgFrame = createMockElement({ tag: 'span', id: 'readout-bg-frame', initialText: '0' });
  const readoutModelFrame = createMockElement({ tag: 'span', id: 'readout-model-frame', initialText: '0' });
  const readoutModelLabel = createMockElement({ tag: 'dt', id: 'readout-model-label', initialText: '球' });

  const kbgButtons = VALID_KOMA.map((k) =>
    createMockElement({
      tag: 'button', id: `btn-kbg-${k}`,
      attrs: { type: 'button', 'data-kbg': String(k), 'aria-pressed': k === 1 ? 'true' : 'false' },
    }));
  const kmodelButtons = VALID_KOMA.map((k) =>
    createMockElement({
      tag: 'button', id: `btn-kmodel-${k}`,
      attrs: { type: 'button', 'data-kmodel': String(k), 'aria-pressed': k === 1 ? 'true' : 'false' },
    }));
  const offsetButtons = [0, 1, 2].map((v) =>
    createMockElement({
      tag: 'button', id: `btn-offset-${v}`,
      attrs: { type: 'button', 'data-offset': String(v), 'aria-pressed': v === 0 ? 'true' : 'false' },
    }));

  // ---- 修正1 チケットD: 被写体・向き・1歩のコマ数・目安 ----
  const subjectButtons = ['ball', 'walk', 'run'].map((type) =>
    createMockElement({
      tag: 'button', id: `btn-subject-${type}`,
      attrs: {
        type: 'button',
        'data-subject': type,
        'aria-pressed': type === 'ball' ? 'true' : 'false',
      },
      initialText: type === 'ball' ? '球' : type === 'walk' ? '歩き' : '走り',
    }));
  const directionButtons = ['right-to-left', 'left-to-right'].map((direction) =>
    createMockElement({
      tag: 'button', id: `btn-direction-${direction}`,
      attrs: {
        type: 'button',
        'data-direction': direction,
        'aria-pressed': direction === 'right-to-left' ? 'true' : 'false',
      },
      initialText: direction === 'right-to-left' ? '右→左' : '左→右',
    }));
  const framesInput = createMockElement({
    tag: 'input', id: 'input-frames-per-step',
    attrs: { type: 'number', inputmode: 'numeric', value: '12', min: '4', max: '24', step: '1', disabled: '' },
  });
  const strideGuideOut = createMockElement({
    tag: 'output', id: 'output-stride-guide', initialText: '1.76 mm/コマ・13.33 px/コマ',
  });

  const groupKbg = createMockElement({ tag: 'div', id: 'group-kbg', children: kbgButtons });
  const groupKmodel = createMockElement({ tag: 'div', id: 'group-kmodel', children: kmodelButtons });
  const groupModelOffset = createMockElement({ tag: 'div', id: 'group-model-offset', children: offsetButtons });
  const groupSubject = createMockElement({ tag: 'div', id: 'group-subject', children: subjectButtons });
  const groupDirection = createMockElement({ tag: 'div', id: 'group-direction', children: directionButtons });
  const subgroupFrames = createMockElement({ tag: 'div', id: 'subgroup-frames-per-step', children: [framesInput] });
  const subgroupStride = createMockElement({ tag: 'div', id: 'subgroup-stride-guide', children: [strideGuideOut] });

  subgroupFrames.hidden = true;
  subgroupStride.hidden = true;

  const attach = (parent, kids) => kids.forEach((b) => { b.parentElement = parent; });
  attach(groupKbg, kbgButtons);
  attach(groupKmodel, kmodelButtons);
  attach(groupModelOffset, offsetButtons);
  attach(groupSubject, subjectButtons);
  attach(groupDirection, directionButtons);
  attach(subgroupFrames, [framesInput]);
  attach(subgroupStride, [strideGuideOut]);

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
    'readout-model-label': readoutModelLabel,
    'group-kbg': groupKbg,
    'group-kmodel': groupKmodel,
    'group-model-offset': groupModelOffset,
    'group-subject': groupSubject,
    'group-direction': groupDirection,
    'input-frames-per-step': framesInput,
    'subgroup-frames-per-step': subgroupFrames,
    'output-stride-guide': strideGuideOut,
    'subgroup-stride-guide': subgroupStride,
  };

  const { doc, body } = createMockDocument(elements);

  return {
    doc, body, ctx, canvas,
    playBtn, resetBtn, mmInput, pxInput, slider, screensOut, offsetInput,
    readoutFrame, readoutBgFrame, readoutModelFrame, readoutModelLabel,
    groupKbg, groupKmodel, groupModelOffset,
    subjectButtons, directionButtons, groupSubject, groupDirection,
    framesInput, subgroupFrames, strideGuideOut, subgroupStride,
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
  const app = createApp({ documentRef: dom.doc, ...overrides });
  return { app, dom };
}

/** 描画 params 検証用の createApp 起動 */
function setupAppWithCapture() {
  const renderer = createCapturingRenderer();
  const { app, dom } = setupApp({ renderer });
  return { app, dom, renderer };
}

/** index.html のソース（静的契約テスト用） */
const htmlSource = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
/** main.js のソース（静的契約テスト用） */
const mainSource = fs.readFileSync(path.join(ROOT_DIR, 'main.js'), 'utf8');

// ============================================================
// 1. 初期状態（開いた直後は 球・右→左）
// ============================================================

test('初期起動: renderer へ subject="ball"・direction="right-to-left"・framesPerStep=12 が渡ること（向きはストア既定の右→左）', () => {
  const { app, renderer } = setupAppWithCapture();
  assert.equal(app.store.getState().subject.type, 'ball');
  assert.equal(app.store.getState().subject.direction, 'right-to-left');
  const first = renderer.calls[0];
  assert.equal(first.subject, 'ball');
  assert.equal(first.direction, 'right-to-left', 'direction を渡さないと renderer は旧既定（左→右）へ落ちる');
  assert.equal(first.framesPerStep, 12);
});

test('初期起動: 被写体ボタンは「球」が、向きボタンは「右→左」が aria-pressed="true" であること', () => {
  const { dom } = setupApp();
  assert.equal(dom.subjectButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.subjectButtons[1].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.subjectButtons[2].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.directionButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.directionButtons[1].getAttribute('aria-pressed'), 'false');
});

test('初期起動: 球のとき 1歩のコマ数入力は disabled・サブグループは hidden、目安も hidden、ヘッダーラベルは「球」であること', () => {
  const { dom } = setupApp();
  assert.equal(dom.framesInput.disabled, true);
  assert.equal(dom.subgroupFrames.hidden, true);
  assert.equal(dom.subgroupStride.hidden, true);
  assert.equal(dom.readoutModelLabel.textContent, '球');
});

// ============================================================
// 2. 被写体の切り替え（球／歩き／走り）
// ============================================================

test('被写体ボタン「歩き」: store.subject.type=walk となり renderer へ subject="walk"・framesPerStep=12 が渡ること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.subjectButtons[1].dispatch('click');
  assert.equal(app.store.getState().subject.type, 'walk');
  const last = renderer.calls.at(-1);
  assert.equal(last.subject, 'walk');
  assert.equal(last.framesPerStep, 12);
  assert.equal(last.direction, 'right-to-left');
});

test('被写体ボタン「歩き」: 入力が有効化（min=4 max=24 value=12）し、目安が 1.76 mm/コマ・13.33 px/コマ と表示されること', () => {
  const { dom } = setupApp();
  dom.subjectButtons[1].dispatch('click');
  assert.equal(dom.framesInput.disabled, false);
  assert.equal(dom.subgroupFrames.hidden, false);
  assert.equal(dom.subgroupStride.hidden, false);
  assert.equal(dom.framesInput.min, String(MIN_WALK_FRAMES_PER_STEP));
  assert.equal(dom.framesInput.max, String(MAX_WALK_FRAMES_PER_STEP));
  assert.equal(dom.framesInput.value, '12');
  assert.equal(dom.strideGuideOut.textContent, '1.76 mm/コマ・13.33 px/コマ');
  assert.equal(dom.readoutModelLabel.textContent, '人形');
});

test('被写体ボタン「走り」: min=2 max=12 value=6 になり、目安が 6.17 mm/コマ・46.67 px/コマ になること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.subjectButtons[2].dispatch('click');
  assert.equal(app.store.getState().subject.type, 'run');
  assert.equal(dom.framesInput.min, String(MIN_RUN_FRAMES_PER_STEP));
  assert.equal(dom.framesInput.max, String(MAX_RUN_FRAMES_PER_STEP));
  assert.equal(dom.framesInput.value, '6');
  assert.equal(dom.strideGuideOut.textContent, '6.17 mm/コマ・46.67 px/コマ');
  assert.equal(renderer.calls.at(-1).framesPerStep, 6);
});

test('被写体ボタン「球」へ戻す: 入力が disabled・hidden に戻り、目安も hidden、ラベルが「球」に戻ること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.subjectButtons[1].dispatch('click');
  dom.subjectButtons[0].dispatch('click');
  assert.equal(app.store.getState().subject.type, 'ball');
  assert.equal(dom.framesInput.disabled, true);
  assert.equal(dom.subgroupFrames.hidden, true);
  assert.equal(dom.subgroupStride.hidden, true);
  assert.equal(dom.readoutModelLabel.textContent, '球');
  assert.equal(renderer.calls.at(-1).subject, 'ball');
});

test('歩きと走りの1歩のコマ数は別々に保持されること（歩き 8 → 走り → 歩き で 8 に戻る）', () => {
  const { app, dom } = setupApp();
  dom.subjectButtons[1].dispatch('click');
  dom.framesInput.value = '8';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, 8);

  dom.subjectButtons[2].dispatch('click');
  assert.equal(app.store.getState().subject.runFramesPerStep, 6);
  assert.equal(dom.framesInput.value, '6');

  dom.subjectButtons[1].dispatch('click');
  assert.equal(dom.framesInput.value, '8');
  assert.equal(app.store.getState().subject.walkFramesPerStep, 8);
  assert.equal(app.store.getState().subject.runFramesPerStep, 6);
});

test('無効な data-subject 値では状態も描画も変わらないこと（ストアが拒否する）', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  const rogue = createMockElement({
    tag: 'button', id: 'btn-subject-rogue',
    attrs: { type: 'button', 'data-subject': 'invalid' },
  });
  rogue.parentElement = dom.groupSubject;
  dom.groupSubject.children.push(rogue);

  const callsBefore = renderer.calls.length;
  rogue.dispatch('click');
  assert.equal(app.store.getState().subject.type, 'ball');
  assert.equal(renderer.calls.length, callsBefore);
});

test('外部から store を変えても被写体UIが同期すること（購読経由）', () => {
  const { app, dom } = setupApp();
  app.store.setSubjectType('run');
  assert.equal(dom.subjectButtons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.framesInput.value, '6');
  assert.equal(dom.strideGuideOut.textContent, '6.17 mm/コマ・46.67 px/コマ');
  app.store.setDirection('left-to-right');
  assert.equal(dom.directionButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.directionButtons[0].getAttribute('aria-pressed'), 'false');
});

// ============================================================
// 3. 進む向きの切り替え（右→左／左→右）
// ============================================================

test('向きボタン「左→右」: store.subject.direction=left-to-right が renderer へ渡り、aria-pressed が同期すること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.directionButtons[1].dispatch('click');
  assert.equal(app.store.getState().subject.direction, 'left-to-right');
  assert.equal(renderer.calls.at(-1).direction, 'left-to-right');
  assert.equal(dom.directionButtons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(dom.directionButtons[1].getAttribute('aria-pressed'), 'true');
});

test('向きを切り替えても引き量の表示（mm・px・画面/秒）は変わらないこと', () => {
  const { dom } = setupApp();
  dom.directionButtons[1].dispatch('click');
  assert.equal(dom.mmInput.value, '5.00');
  assert.equal(dom.pxInput.value, '37.80');
  assert.equal(dom.screensOut.textContent, '0.47 画面/秒');
});

// ============================================================
// 4. 1歩のコマ数（丸め・クランプは state に従う）
// ============================================================

test('1歩のコマ数入力（歩き 8）: walkFramesPerStep=8・renderer framesPerStep=8・目安 2.65 mm/コマ・20.00 px/コマ になること', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.subjectButtons[1].dispatch('click');
  dom.framesInput.value = '8';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, 8);
  assert.equal(dom.framesInput.value, '8', '編集中の自身の欄は上書きしない');
  assert.equal(renderer.calls.at(-1).framesPerStep, 8);
  assert.equal(dom.strideGuideOut.textContent, '2.65 mm/コマ・20.00 px/コマ');
});

test('クランプ（歩き）: 3 は 4 へ、30 は 24 へ丸められ、blur で正規化表示になること', () => {
  const { app, dom } = setupApp();
  dom.subjectButtons[1].dispatch('click');

  dom.framesInput.value = '3';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, MIN_WALK_FRAMES_PER_STEP);
  assert.equal(dom.framesInput.value, '3', '編集中の欄は上書きしない');
  dom.framesInput.dispatch('blur');
  assert.equal(dom.framesInput.value, '4');

  dom.framesInput.value = '30';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, MAX_WALK_FRAMES_PER_STEP);
  dom.framesInput.dispatch('blur');
  assert.equal(dom.framesInput.value, '24');
});

test('クランプ（走り）: 1 は 2 へ、15 は 12 へ丸められること', () => {
  const { app, dom } = setupApp();
  dom.subjectButtons[2].dispatch('click');

  dom.framesInput.value = '1';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.runFramesPerStep, MIN_RUN_FRAMES_PER_STEP);
  dom.framesInput.dispatch('blur');
  assert.equal(dom.framesInput.value, '2');

  dom.framesInput.value = '15';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.runFramesPerStep, MAX_RUN_FRAMES_PER_STEP);
  dom.framesInput.dispatch('blur');
  assert.equal(dom.framesInput.value, '12');
});

test('小数入力は切り捨てられること（歩き 8.7 → 8）', () => {
  const { app, dom } = setupApp();
  dom.subjectButtons[1].dispatch('click');
  dom.framesInput.value = '8.7';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, 8);
  assert.equal(dom.framesInput.value, '8.7', '編集中の欄は上書きしない');
  dom.framesInput.dispatch('blur');
  assert.equal(dom.framesInput.value, '8');
});

test('空文字・非数値の途中入力では状態を壊さず、blur で復旧すること', () => {
  const { app, dom } = setupApp();
  dom.subjectButtons[1].dispatch('click');

  for (const raw of ['', '-', 'abc']) {
    dom.framesInput.value = raw;
    dom.framesInput.dispatch('input');
    assert.equal(app.store.getState().subject.walkFramesPerStep, 12, `入力 "${raw}" で状態が壊れています`);
  }
  dom.framesInput.dispatch('blur');
  assert.equal(dom.framesInput.value, '12');
});

test('球のとき（disabled）に input イベントが来ても状態を壊さないこと', () => {
  const { app, dom } = setupApp();
  assert.equal(dom.framesInput.disabled, true);
  dom.framesInput.value = '99';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, 12);
  assert.equal(app.store.getState().subject.runFramesPerStep, 6);
});

// ============================================================
// 5. 足が滑らない引き量の目安（チケットA の式・歩幅は figure.js の値）
// ============================================================

test('目安の両端: 歩き4コマ 5.29 mm・40.00 px、走り2コマ 18.52 mm・140.00 px になること', () => {
  const { dom } = setupApp();
  dom.subjectButtons[1].dispatch('click');
  dom.framesInput.value = '4';
  dom.framesInput.dispatch('input');
  assert.equal(dom.strideGuideOut.textContent, '5.29 mm/コマ・40.00 px/コマ');

  dom.subjectButtons[2].dispatch('click');
  dom.framesInput.value = '2';
  dom.framesInput.dispatch('input');
  assert.equal(dom.strideGuideOut.textContent, '18.52 mm/コマ・140.00 px/コマ');
});

test('目安の基準歩幅は figure.js の FIGURE_STRIDE_PX（歩き160・走り280）と一致すること', () => {
  assert.equal(FIGURE_STRIDE_PX.walk, 160);
  assert.equal(FIGURE_STRIDE_PX.run, 280);
  // 歩き12コマ: 160÷12 = 13.33px、13.33px×254÷1920 = 1.76mm
  assert.equal((160 / 12).toFixed(2), '13.33');
  assert.equal(((160 / 12) * (254 / 1920)).toFixed(2), '1.76');
});

// ============================================================
// 6. 人形でも コマ打ち・開始のずれが効く（modelFrame の式どおり）
// ============================================================

test('人形でもコマ打ち・開始ずれが効くこと: 歩き・kmodel=2・offset=1・frame=1 → renderer modelFrame=2', () => {
  const { app, dom, renderer } = setupAppWithCapture();
  dom.subjectButtons[1].dispatch('click');
  app.clock.step(1);
  app.renderOnce();
  assert.equal(renderer.calls.at(-1).subject, 'walk');
  assert.equal(renderer.calls.at(-1).modelFrame, 1, 'kmodel=1 では modelFrame=1');

  dom.kmodelButtons[1].dispatch('click'); // 2コマ打ち
  assert.equal(app.store.getState().timing.kmodel, 2);
  assert.equal(renderer.calls.at(-1).modelFrame, 0, 'floor(1/2)*2 = 0');
  assert.equal(renderer.calls.at(-1).subject, 'walk');

  dom.offsetInput.value = '1';
  dom.offsetInput.dispatch('input');
  assert.equal(renderer.calls.at(-1).modelFrame, 2, 'floor((1+1)/2)*2 = 2');
  assert.equal(renderer.calls.at(-1).subject, 'walk');
  assert.equal(dom.readoutModelFrame.textContent, '2');
});

// ============================================================
// 7. destroy（被写体まわりの解放も含む）
// ============================================================

test('destroy 後は 被写体・向き・1歩のコマ数入力 がすべて無反応になること', () => {
  const { app, dom } = setupApp();
  app.destroy();

  dom.subjectButtons[1].dispatch('click');
  assert.equal(app.store.getState().subject.type, 'ball');

  dom.directionButtons[1].dispatch('click');
  assert.equal(app.store.getState().subject.direction, 'right-to-left');

  dom.framesInput.value = '8';
  dom.framesInput.dispatch('input');
  assert.equal(app.store.getState().subject.walkFramesPerStep, 12);
});

// ============================================================
// 8. index.html / main.js の静的契約
// ============================================================

function findElementOpenTagById(source, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<([a-zA-Z0-9-]+)\\b[^>]*\\bid\\s*=\\s*"${escaped}"[^>]*>`, 'i');
  const m = source.match(re);
  if (!m) return null;
  return { tagName: m[1].toLowerCase(), raw: m[0] };
}

function extractElementBlockById(source, id) {
  const open = findElementOpenTagById(source, id);
  if (!open) return null;
  const startIdx = source.indexOf(open.raw);
  const tag = open.tagName;
  const tokenRe = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
  tokenRe.lastIndex = startIdx;
  let depth = 0;
  let m;
  while ((m = tokenRe.exec(source)) !== null) {
    if (m[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, tokenRe.lastIndex);
      }
    } else if (!m[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
}

test('index.html: 被写体まわりの新規DOM ID がすべて存在し重複しないこと', () => {
  const newIds = [
    'heading-subject',
    'group-subject',
    'group-direction',
    'subgroup-frames-per-step',
    'input-frames-per-step',
    'subgroup-stride-guide',
    'output-stride-guide',
    'readout-model-label',
  ];
  const allIds = [...htmlSource.matchAll(/\bid\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
  const seen = new Set();
  const duplicates = [];
  for (const id of allIds) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  assert.deepEqual(duplicates, [], `重複 ID が検出されました: ${duplicates.join(', ')}`);
  for (const id of newIds) {
    assert.ok(seen.has(id), `新規 DOM ID #${id} が index.html に存在しません`);
  }
});

test('index.html: 被写体ボタンは data-subject=ball/walk/run を持ち type="button"・初期押下は「球」であること', () => {
  const block = extractElementBlockById(htmlSource, 'group-subject');
  assert.ok(block, '#group-subject ブロックが抽出できません');
  assert.deepEqual(
    [...block.matchAll(/\bdata-subject\s*=\s*"([^"]+)"/g)].map((m) => m[1]),
    ['ball', 'walk', 'run'],
  );
  const buttons = [...block.matchAll(/<button\b[^>]*>/gi)].map((m) => m[0]);
  assert.equal(buttons.length, 3);
  for (const raw of buttons) {
    assert.match(raw, /type="button"/);
  }
  assert.match(buttons[0], /aria-pressed="true"/);
  assert.match(buttons[1], /aria-pressed="false"/);
  assert.match(buttons[2], /aria-pressed="false"/);
});

test('index.html: 向きボタンは data-direction=right-to-left/left-to-right を持ち、初期押下は「右→左」であること', () => {
  const block = extractElementBlockById(htmlSource, 'group-direction');
  assert.ok(block, '#group-direction ブロックが抽出できません');
  assert.deepEqual(
    [...block.matchAll(/\bdata-direction\s*=\s*"([^"]+)"/g)].map((m) => m[1]),
    ['right-to-left', 'left-to-right'],
  );
  const buttons = [...block.matchAll(/<button\b[^>]*>/gi)].map((m) => m[0]);
  assert.match(buttons[0], /aria-pressed="true"/, '開いた直後は右→左であること');
  assert.match(buttons[1], /aria-pressed="false"/);
});

test('index.html: 1歩のコマ数 input は 歩きの範囲 4〜24・初期値12・disabled で label が紐づくこと', () => {
  const el = findElementOpenTagById(htmlSource, 'input-frames-per-step');
  assert.ok(el, '#input-frames-per-step が見つかりません');
  assert.equal(el.tagName, 'input');
  assert.match(el.raw, /type="number"/);
  assert.equal((el.raw.match(/\bmin="([^"]+)"/) || [])[1], String(MIN_WALK_FRAMES_PER_STEP));
  assert.equal((el.raw.match(/\bmax="([^"]+)"/) || [])[1], String(MAX_WALK_FRAMES_PER_STEP));
  assert.equal((el.raw.match(/\bstep="([^"]+)"/) || [])[1], '1');
  assert.equal((el.raw.match(/\bvalue="([^"]+)"/) || [])[1], '12');
  assert.match(el.raw, /\bdisabled\b/);
  assert.match(htmlSource, /<label\b[^>]*for="input-frames-per-step"/);

  const framesSubgroup = extractElementBlockById(htmlSource, 'subgroup-frames-per-step');
  assert.ok(framesSubgroup, '#subgroup-frames-per-step が見つかりません');
  assert.match(framesSubgroup, /\bhidden\b/, '球が初期状態なので1歩のコマ数は隠して始めること');
});

test('index.html: 目安の出力（#output-stride-guide）が stat-output で存在すること', () => {
  const el = findElementOpenTagById(htmlSource, 'output-stride-guide');
  assert.ok(el, '#output-stride-guide が見つかりません');
  assert.match(el.raw, /class="[^"]*stat-output[^"]*"/);
  assert.match(el.raw, /for="input-frames-per-step"/);

  const strideSubgroup = extractElementBlockById(htmlSource, 'subgroup-stride-guide');
  assert.ok(strideSubgroup, '#subgroup-stride-guide が見つかりません');
  assert.match(strideSubgroup, /足が滑らない引き量の目安/);
  assert.match(strideSubgroup, /\bhidden\b/);
});

test('main.js ソース契約: figure.js を ?v=1.0 で import し、render へ subject・direction・framesPerStep を渡すこと', () => {
  assert.match(mainSource, /from\s+'\.\/js\/figure\.js\?v=1\.0'/);
  assert.ok(mainSource.includes('FIGURE_STRIDE_PX'), 'FIGURE_STRIDE_PX の import が見つかりません');
  assert.ok(
    mainSource.includes('direction: state.subject.direction'),
    'renderFrame へ state.subject.direction を渡す結線が見つかりません（向きを渡さないと旧既定の左→右になる）',
  );
  assert.ok(mainSource.includes('subject: state.subject.type'));
  assert.ok(mainSource.includes('store.setSubjectType'));
  assert.ok(mainSource.includes('store.setDirection'));
  assert.ok(mainSource.includes('store.setWalkFramesPerStep'));
  assert.ok(mainSource.includes('store.setRunFramesPerStep'));
  assert.ok(mainSource.includes('clampPxPerFrame'), '目安の px 側を clampPxPerFrame に通す結線が見つかりません');
});
