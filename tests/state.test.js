import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCHEMA_VERSION,
  createDefaultState,
  normalizeState,
  getDerivedMetrics,
  serializeState,
  deserializeState,
  createStateStore,
  VALID_SUBJECT_TYPES,
  DEFAULT_SUBJECT_TYPE,
  VALID_DIRECTIONS,
  DEFAULT_DIRECTION,
  MIN_WALK_FRAMES_PER_STEP,
  MAX_WALK_FRAMES_PER_STEP,
  DEFAULT_WALK_FRAMES_PER_STEP,
  MIN_RUN_FRAMES_PER_STEP,
  MAX_RUN_FRAMES_PER_STEP,
  DEFAULT_RUN_FRAMES_PER_STEP,
} from '../js/state.js?v=1.1';

import {
  DEFAULT_MM_PER_FRAME,
  VALID_KOMA,
  MIN_MODEL_OFFSET,
  MAX_MODEL_OFFSET,
} from '../js/constants.js?v=1.1';

import {
  pxToMm,
  computeSpeedMetricsFromMm,
} from '../js/units.js?v=1.1';

const EPS = 1e-10;

function closeTo(actual, expected, eps = EPS) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

/** 呼ばれた回数と受け取った (state, metrics) を記録するリスナー。 */
function createRecordingListener() {
  const record = { calls: 0, states: [], metrics: [] };
  const listener = (state, metrics) => {
    record.calls += 1;
    record.states.push(state);
    record.metrics.push(metrics);
  };
  return { record, listener };
}

/** 末尾に 'polluted' が生えていないことを確かめる（プロトタイプ汚染のカナリア）。 */
function assertNotPolluted(label) {
  assert.equal(({}).polluted, undefined, `${label}: ({}).polluted が汚染されています`);
  assert.equal(Object.prototype.polluted, undefined, `${label}: Object.prototype が汚染されています`);
}

// ---------------------------------------------------------------------------
// 1. エクスポート・スキーマ・既定値
// ---------------------------------------------------------------------------

test('SCHEMA_VERSION は 2 で、状態にも schemaVersion: 2 が入る', () => {
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(createDefaultState().schemaVersion, 2);
  assert.equal(normalizeState({ schemaVersion: 99 }).schemaVersion, 2);
  assert.equal(normalizeState({ schemaVersion: 1 }).schemaVersion, 2);
});

test('createDefaultState: 既定値の全体像', () => {
  assert.deepEqual(createDefaultState(), {
    schemaVersion: 2,
    fps: 24,
    frameWidthMm: 254,
    canvasWidthPx: 1920,
    canvasHeightPx: 1080,
    speed: {
      mmPerFrame: 5,
      inputUnit: 'mm',
    },
    timing: {
      kbg: 1,
      kmodel: 1,
      modelOffset: 0,
    },
    subject: {
      type: 'ball',
      direction: 'right-to-left',
      walkFramesPerStep: 12,
      runFramesPerStep: 6,
    },
    view: {
      showGrid: true,
      showHud: true,
    },
    extensions: {},
  });
  assert.equal(DEFAULT_MM_PER_FRAME, 5);
  assert.deepEqual(VALID_KOMA, [1, 2, 3]);
  assert.equal(MIN_MODEL_OFFSET, 0);
  assert.equal(MAX_MODEL_OFFSET, 23);
  assert.deepEqual(VALID_SUBJECT_TYPES, ['ball', 'walk', 'run']);
  assert.equal(DEFAULT_SUBJECT_TYPE, 'ball');
  assert.deepEqual(VALID_DIRECTIONS, ['right-to-left', 'left-to-right']);
  assert.equal(DEFAULT_DIRECTION, 'right-to-left');
  assert.equal(MIN_WALK_FRAMES_PER_STEP, 4);
  assert.equal(MAX_WALK_FRAMES_PER_STEP, 24);
  assert.equal(DEFAULT_WALK_FRAMES_PER_STEP, 12);
  assert.equal(MIN_RUN_FRAMES_PER_STEP, 2);
  assert.equal(MAX_RUN_FRAMES_PER_STEP, 12);
  assert.equal(DEFAULT_RUN_FRAMES_PER_STEP, 6);
});

test('createDefaultState: 呼ぶたびに別オブジェクトで、片方の変更が他方に影響しない', () => {
  const a = createDefaultState();
  const b = createDefaultState();
  assert.notEqual(a, b);
  assert.notEqual(a.speed, b.speed);
  assert.notEqual(a.timing, b.timing);
  assert.notEqual(a.subject, b.subject);
  assert.notEqual(a.view, b.view);
  assert.notEqual(a.extensions, b.extensions);
  assert.deepEqual(a, b);

  a.schemaVersion = 99;
  a.speed.mmPerFrame = 999;
  a.speed.inputUnit = 'px';
  a.timing.kbg = 3;
  a.timing.modelOffset = 23;
  a.subject.type = 'walk';
  a.subject.direction = 'left-to-right';
  a.subject.walkFramesPerStep = 24;
  a.subject.runFramesPerStep = 12;
  a.view.showGrid = false;
  a.extensions.hack = { nested: true };

  assert.equal(b.schemaVersion, 2);
  assert.equal(b.speed.mmPerFrame, 5);
  assert.equal(b.speed.inputUnit, 'mm');
  assert.equal(b.timing.kbg, 1);
  assert.equal(b.timing.modelOffset, 0);
  assert.equal(b.subject.type, 'ball');
  assert.equal(b.subject.direction, 'right-to-left');
  assert.equal(b.subject.walkFramesPerStep, 12);
  assert.equal(b.subject.runFramesPerStep, 6);
  assert.equal(b.view.showGrid, true);
  assert.deepEqual(b.extensions, {});
});

test('createDefaultState: キー順が安定している（serializeState の安定性の前提）', () => {
  assert.deepEqual(Object.keys(createDefaultState()), [
    'schemaVersion',
    'fps',
    'frameWidthMm',
    'canvasWidthPx',
    'canvasHeightPx',
    'speed',
    'timing',
    'subject',
    'view',
    'extensions',
  ]);
  assert.deepEqual(Object.keys(createDefaultState().speed), ['mmPerFrame', 'inputUnit']);
  assert.deepEqual(Object.keys(createDefaultState().timing), ['kbg', 'kmodel', 'modelOffset']);
  assert.deepEqual(Object.keys(createDefaultState().subject), [
    'type',
    'direction',
    'walkFramesPerStep',
    'runFramesPerStep',
  ]);
  assert.deepEqual(Object.keys(createDefaultState().view), ['showGrid', 'showHud']);
});

// ---------------------------------------------------------------------------
// 2. getDerivedMetrics
// ---------------------------------------------------------------------------

test('getDerivedMetrics: 既定状態の指標（mmPerFrame と整合）', () => {
  const state = createDefaultState();
  const metrics = getDerivedMetrics(state);
  assert.equal(metrics.mmPerFrame, state.speed.mmPerFrame);
  assert.equal(metrics.mmPerFrame, 5);
  closeTo(metrics.pxPerFrame, (5 * 1920) / 254);
  closeTo(metrics.screensPerSec, (5 * 24) / 254);
  assert.deepEqual(Object.keys(metrics), ['mmPerFrame', 'pxPerFrame', 'screensPerSec']);
});

test('getDerivedMetrics: undefined / null / 部分オブジェクトでも落ちず全ゼロになる', () => {
  const zeros = { mmPerFrame: 0, pxPerFrame: 0, screensPerSec: 0 };
  assert.deepEqual(getDerivedMetrics(undefined), zeros);
  assert.deepEqual(getDerivedMetrics(null), zeros);
  assert.deepEqual(getDerivedMetrics({}), zeros);
  assert.deepEqual(getDerivedMetrics({ speed: {} }), zeros);
  assert.deepEqual(getDerivedMetrics(42), zeros);
});

test('getDerivedMetrics: 254mm/コマ は 1920px/コマ・24画面/秒', () => {
  const state = normalizeState({ speed: { mmPerFrame: 254 } });
  const metrics = getDerivedMetrics(state);
  assert.equal(metrics.mmPerFrame, 254);
  assert.equal(metrics.pxPerFrame, 1920);
  assert.equal(metrics.screensPerSec, 24);
  assert.deepEqual(metrics, computeSpeedMetricsFromMm(254));
});

// ---------------------------------------------------------------------------
// 3. normalizeState: 補完・固定項
// ---------------------------------------------------------------------------

test('normalizeState: undefined / null / 配列 / プリミティブは既定状態', () => {
  for (const raw of [undefined, null, [], [createDefaultState()], 42, 'state', true, () => {}]) {
    assert.deepEqual(normalizeState(raw), createDefaultState(), `raw: ${String(raw)}`);
  }
});

test('normalizeState: 部分オブジェクトを既定値で補完する', () => {
  assert.deepEqual(normalizeState({}), createDefaultState());

  const speedOnly = normalizeState({ speed: { mmPerFrame: 42, inputUnit: 'px' } });
  assert.equal(speedOnly.speed.mmPerFrame, 42);
  assert.equal(speedOnly.speed.inputUnit, 'px');
  assert.equal(speedOnly.timing.kbg, 1);
  assert.equal(speedOnly.timing.kmodel, 1);
  assert.equal(speedOnly.timing.modelOffset, 0);
  assert.equal(speedOnly.subject.type, 'ball');
  assert.equal(speedOnly.subject.direction, 'right-to-left');
  assert.equal(speedOnly.subject.walkFramesPerStep, 12);
  assert.equal(speedOnly.subject.runFramesPerStep, 6);
  assert.equal(speedOnly.view.showGrid, true);
  assert.equal(speedOnly.view.showHud, true);
  assert.deepEqual(speedOnly.extensions, {});

  const timingOnly = normalizeState({ timing: { kbg: 3 } });
  assert.equal(timingOnly.timing.kbg, 3);
  assert.equal(timingOnly.timing.kmodel, 1);
  assert.equal(timingOnly.speed.mmPerFrame, 5);

  const subjectOnly = normalizeState({ subject: { type: 'run', direction: 'left-to-right' } });
  assert.equal(subjectOnly.subject.type, 'run');
  assert.equal(subjectOnly.subject.direction, 'left-to-right');
  assert.equal(subjectOnly.subject.walkFramesPerStep, 12);
  assert.equal(subjectOnly.subject.runFramesPerStep, 6);
  assert.equal(subjectOnly.speed.mmPerFrame, 5);
  assert.equal(subjectOnly.timing.kbg, 1);

  const viewOnly = normalizeState({ view: { showHud: false } });
  assert.equal(viewOnly.view.showGrid, true);
  assert.equal(viewOnly.view.showHud, false);
});

test('normalizeState: 明示的な 0 は 0 を保持する（falsy 落ちしない）', () => {
  const state = normalizeState({ speed: { mmPerFrame: 0 } });
  assert.equal(state.speed.mmPerFrame, 0);
  assert.ok(Object.is(state.speed.mmPerFrame, 0));
});

test('normalizeState: 未指定・非数値・NaN・Infinity は既定値（5）に落とす', () => {
  for (const bad of [undefined, null, '5', '', NaN, Infinity, -Infinity, true, {}, [], () => 5, 5n]) {
    const state = normalizeState({ speed: { mmPerFrame: bad } });
    assert.equal(state.speed.mmPerFrame, DEFAULT_MM_PER_FRAME, `mmPerFrame: ${String(bad)}`);
  }
});

test('normalizeState: mmPerFrame のクランプ（過大値・負値・-0）', () => {
  assert.equal(normalizeState({ speed: { mmPerFrame: 600 } }).speed.mmPerFrame, 500);
  assert.equal(normalizeState({ speed: { mmPerFrame: 1e9 } }).speed.mmPerFrame, 500);
  assert.equal(normalizeState({ speed: { mmPerFrame: 500 } }).speed.mmPerFrame, 500);
  assert.equal(normalizeState({ speed: { mmPerFrame: -5 } }).speed.mmPerFrame, 0);
  assert.equal(normalizeState({ speed: { mmPerFrame: -0.1 } }).speed.mmPerFrame, 0);
  assert.ok(Object.is(normalizeState({ speed: { mmPerFrame: -0 } }).speed.mmPerFrame, 0));
});

test('normalizeState: fps / frameWidthMm / canvas 系は固定定数に揃える（入力値を使わない）', () => {
  const state = normalizeState({
    fps: 999,
    frameWidthMm: 1,
    canvasWidthPx: 100,
    canvasHeightPx: 50,
  });
  assert.equal(state.fps, 24);
  assert.equal(state.frameWidthMm, 254);
  assert.equal(state.canvasWidthPx, 1920);
  assert.equal(state.canvasHeightPx, 1080);
});

test('normalizeState: inputUnit は mm / px のみ許可', () => {
  assert.equal(normalizeState({ speed: { inputUnit: 'px' } }).speed.inputUnit, 'px');
  assert.equal(normalizeState({ speed: { inputUnit: 'mm' } }).speed.inputUnit, 'mm');
  for (const bad of ['PX', 'MM', 'm', 5, true, null, undefined, {}, []]) {
    assert.equal(
      normalizeState({ speed: { inputUnit: bad } }).speed.inputUnit,
      'mm',
      `inputUnit: ${String(bad)}`,
    );
  }
});

test('normalizeState: kbg / kmodel は VALID_KOMA（1〜3）のみ許可、それ以外は 1', () => {
  for (const valid of VALID_KOMA) {
    assert.equal(normalizeState({ timing: { kbg: valid } }).timing.kbg, valid);
    assert.equal(normalizeState({ timing: { kmodel: valid } }).timing.kmodel, valid);
  }
  for (const bad of [0, 4, -1, 1.5, '1', '2', NaN, Infinity, true, null, undefined, [], {}]) {
    assert.equal(normalizeState({ timing: { kbg: bad } }).timing.kbg, 1, `kbg: ${String(bad)}`);
    assert.equal(
      normalizeState({ timing: { kmodel: bad } }).timing.kmodel,
      1,
      `kmodel: ${String(bad)}`,
    );
  }
});

test('normalizeState: modelOffset の trunc・クランプ・-0 正規化', () => {
  assert.equal(normalizeState({ timing: { modelOffset: -5 } }).timing.modelOffset, 0);
  assert.equal(normalizeState({ timing: { modelOffset: 24 } }).timing.modelOffset, 23);
  assert.equal(normalizeState({ timing: { modelOffset: 23 } }).timing.modelOffset, 23);
  assert.equal(normalizeState({ timing: { modelOffset: 3.9 } }).timing.modelOffset, 3);
  assert.equal(normalizeState({ timing: { modelOffset: -3.9 } }).timing.modelOffset, 0);
  assert.ok(Object.is(normalizeState({ timing: { modelOffset: -0 } }).timing.modelOffset, 0));
  for (const bad of ['5', NaN, Infinity, -Infinity, true, null, undefined, [], {}]) {
    assert.equal(
      normalizeState({ timing: { modelOffset: bad } }).timing.modelOffset,
      0,
      `modelOffset: ${String(bad)}`,
    );
  }
});

test('normalizeState: view は boolean のみ受け付け、それ以外は true', () => {
  assert.equal(normalizeState({ view: { showGrid: false } }).view.showGrid, false);
  assert.equal(normalizeState({ view: { showHud: false } }).view.showHud, false);
  for (const bad of [0, 1, 'false', 'true', null, undefined, {}, []]) {
    assert.equal(normalizeState({ view: { showGrid: bad } }).view.showGrid, true);
    assert.equal(normalizeState({ view: { showHud: bad } }).view.showHud, true);
  }
});

test('normalizeState: 出力は入力と参照を共有しない', () => {
  const input = {
    speed: { mmPerFrame: 100, inputUnit: 'px' },
    timing: { kbg: 2, kmodel: 3, modelOffset: 12 },
    view: { showGrid: false, showHud: false },
    extensions: { camera: { distance: 500 }, list: [1, 2, { deep: true }] },
  };
  const normalized = normalizeState(input);
  assert.notEqual(normalized, input);
  assert.notEqual(normalized.speed, input.speed);
  assert.notEqual(normalized.timing, input.timing);
  assert.notEqual(normalized.view, input.view);
  assert.notEqual(normalized.extensions, input.extensions);
  assert.notEqual(normalized.extensions.camera, input.extensions.camera);

  input.speed.mmPerFrame = 999;
  input.extensions.camera.distance = 0;
  input.extensions.list[2].deep = false;

  assert.equal(normalized.speed.mmPerFrame, 100);
  assert.equal(normalized.extensions.camera.distance, 500);
  assert.equal(normalized.extensions.list[2].deep, true);
});

// ---------------------------------------------------------------------------
// 4. normalizeState: extensions の安全性
// ---------------------------------------------------------------------------

test('normalizeState: extensions はプレーンオブジェクトのみ受理（配列・null・プリミティブ・関数は {}）', () => {
  for (const bad of [[1, 2], null, 'x', 5, true, () => {}, new Date(0)]) {
    assert.deepEqual(normalizeState({ extensions: bad }).extensions, {}, `extensions: ${String(bad)}`);
  }

  class Foo {
    constructor() {
      this.a = 1;
    }
  }
  assert.deepEqual(normalizeState({ extensions: new Foo() }).extensions, {});

  const nullProto = Object.create(null);
  nullProto.a = 1;
  assert.deepEqual(normalizeState({ extensions: nullProto }).extensions, { a: 1 });
});

test('normalizeState: extensions は JSON 安全な値を保持し、関数・BigInt・Symbol・非有限数は除外する', () => {
  const normalized = normalizeState({
    extensions: {
      a: 1,
      b: 'text',
      c: false,
      d: null,
      e: [1, 'two', false, null, { f: 2 }],
      g: { h: { i: { j: 0 } } },
    },
  });
  assert.deepEqual(normalized.extensions, {
    a: 1,
    b: 'text',
    c: false,
    d: null,
    e: [1, 'two', false, null, { f: 2 }],
    g: { h: { i: { j: 0 } } },
  });

  const cleaned = normalizeState({
    extensions: {
      keep: 1,
      fn: () => {},
      big: 1n,
      undef: undefined,
      inf: Infinity,
      nan: NaN,
    },
  });
  assert.deepEqual(cleaned.extensions, { keep: 1 });
});

test('normalizeState: 循環参照を含む extensions でも例外を投げない', () => {
  const circular = {};
  circular.self = circular;
  circular.safe = { keep: true };
  const normalized = normalizeState({ extensions: circular });
  assert.deepEqual(normalized.extensions, { safe: { keep: true } });
});

test('normalizeState: 循環参照を含む配列でも例外を投げず、循環枝だけを打ち切る', () => {
  const arr = [1];
  arr.push(arr);
  assert.deepEqual(normalizeState({ extensions: { arr } }).extensions, { arr: [1] });

  const selfArr = [];
  selfArr.push(selfArr);
  assert.deepEqual(normalizeState({ extensions: { selfArr } }).extensions, { selfArr: [] });

  const mutualA = [1];
  const mutualB = [mutualA];
  mutualA.push(mutualB);
  assert.deepEqual(normalizeState({ extensions: { a: mutualA } }).extensions, { a: [1, []] });

  const objCycle = { list: [] };
  objCycle.list.push(objCycle);
  assert.deepEqual(normalizeState({ extensions: objCycle }).extensions, { list: [] });

  // 循環そのものを extensions 値にした場合も安全（プレーンでないので {}）
  const topArr = [1];
  topArr.push(topArr);
  assert.deepEqual(normalizeState({ extensions: topArr }).extensions, {});
});

test('normalizeState: 読み取り時に例外を投げるゲッターでも既定状態に倒す', () => {
  const hostile = {};
  Object.defineProperty(hostile, 'speed', {
    get() {
      throw new Error('boom');
    },
    enumerable: true,
  });
  assert.deepEqual(normalizeState(hostile), createDefaultState());

  const hostileExtension = {};
  Object.defineProperty(hostileExtension, 'extensions', {
    get() {
      throw new Error('boom');
    },
    enumerable: true,
  });
  assert.deepEqual(normalizeState(hostileExtension), createDefaultState());
});

// ---------------------------------------------------------------------------
// 5. プロトタイプ汚染防止
// ---------------------------------------------------------------------------

test('プロトタイプ汚染: __proto__ ペイロードで Object.prototype が汚れない', () => {
  const payload = '{"extensions":{"__proto__":{"polluted":true}}}';

  const viaString = deserializeState(payload);
  assert.equal(viaString.ok, true);
  assert.deepEqual(viaString.state.extensions, {});

  const parsed = JSON.parse(payload);
  const viaNormalize = normalizeState(parsed);
  assert.deepEqual(viaNormalize.extensions, {});

  const store = createStateStore();
  const viaLoad = store.loadJSON(payload);
  assert.equal(viaLoad.ok, true);
  assert.deepEqual(store.getState().extensions, {});

  assertNotPolluted('__proto__ ペイロード');
});

test('プロトタイプ汚染: constructor.prototype ペイロードで Object.prototype が汚れない', () => {
  const payload = '{"extensions":{"constructor":{"prototype":{"polluted":true}}}}';

  const viaString = deserializeState(payload);
  assert.equal(viaString.ok, true);
  assert.deepEqual(viaString.state.extensions, {});

  const viaNormalize = normalizeState(JSON.parse(payload));
  assert.deepEqual(viaNormalize.extensions, {});

  const store = createStateStore();
  const viaLoad = store.loadJSON(payload);
  assert.equal(viaLoad.ok, true);
  assert.deepEqual(store.getState().extensions, {});

  assertNotPolluted('constructor.prototype ペイロード');
});

test('プロトタイプ汚染: ネストの深い位置にあっても再帰的に除外する', () => {
  const payload =
    '{"extensions":{"safe":{"keep":1,"constructor":{"prototype":{"polluted":true}}},"deep":{"__proto__":{"polluted":true}}}}';
  const state = normalizeState(JSON.parse(payload));
  assert.deepEqual(state.extensions, { safe: { keep: 1 }, deep: {} });
  assertNotPolluted('ネストされたペイロード');
});

test('プロトタイプ汚染: Object.defineProperty で作った own __proto__ も除外する', () => {
  const evil = {};
  Object.defineProperty(evil, '__proto__', {
    value: { polluted: true },
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const state = normalizeState({ extensions: evil });
  assert.deepEqual(state.extensions, {});
  assertNotPolluted('own __proto__ プロパティ');

  const result = deserializeState({ extensions: evil });
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.extensions, {});
  assertNotPolluted('own __proto__ を deserializeState に通した場合');
});

test('プロトタイプ汚染: 危険キー以外のデータは保持する', () => {
  const parsed = JSON.parse(
    '{"keep":{"a":1,"list":[1,"two",false,null]},"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
  );
  const state = normalizeState({ extensions: parsed });
  assert.deepEqual(state.extensions, { keep: { a: 1, list: [1, 'two', false, null] } });
  assertNotPolluted('危険キー混入データ');
});

// ---------------------------------------------------------------------------
// 6. serializeState / deserializeState
// ---------------------------------------------------------------------------

test('serializeState: 既定状態を安定したキー順で文字列化する', () => {
  const expected =
    '{"schemaVersion":2,"fps":24,"frameWidthMm":254,"canvasWidthPx":1920,"canvasHeightPx":1080,' +
    '"speed":{"mmPerFrame":5,"inputUnit":"mm"},"timing":{"kbg":1,"kmodel":1,"modelOffset":0},' +
    '"subject":{"type":"ball","direction":"right-to-left","walkFramesPerStep":12,"runFramesPerStep":6},' +
    '"view":{"showGrid":true,"showHud":true},"extensions":{}}';
  assert.equal(serializeState(createDefaultState()), expected);
  assert.equal(serializeState(createDefaultState()), serializeState(normalizeState({})));
});

test('serializeState: 不正入力でも例外を投げず既定状態の文字列を返す', () => {
  const defaultJson = serializeState(createDefaultState());
  for (const raw of [undefined, null, 42, 'state', [], true]) {
    assert.equal(serializeState(raw), defaultJson, `raw: ${String(raw)}`);
  }
});

test('serializeState / deserializeState: 往復一致（serialize(deserialize(s).state) === s）', () => {
  const state = normalizeState({
    speed: { mmPerFrame: 100, inputUnit: 'px' },
    timing: { kbg: 2, kmodel: 3, modelOffset: 12 },
    subject: { type: 'run', direction: 'left-to-right', walkFramesPerStep: 18, runFramesPerStep: 4 },
    view: { showGrid: false, showHud: true },
    extensions: { camera: { distance: 500 }, list: [0, 1, 'two', null, { deep: true }] },
  });
  const s = serializeState(state);

  const restored = deserializeState(s);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.state, state);
  assert.equal(restored.state.subject.type, 'run');
  assert.equal(restored.state.subject.direction, 'left-to-right');
  assert.equal(restored.state.subject.walkFramesPerStep, 18);
  assert.equal(restored.state.subject.runFramesPerStep, 4);
  assert.equal(serializeState(restored.state), s);
  assert.equal(serializeState(deserializeState(s).state), s);
});

test('deserializeState: プレーンオブジェクト入力をそのまま検証する', () => {
  const fromObject = deserializeState({ speed: { mmPerFrame: 42 } });
  assert.equal(fromObject.ok, true);
  assert.equal(fromObject.state.speed.mmPerFrame, 42);

  const nullProtoInput = Object.create(null);
  nullProtoInput.speed = { mmPerFrame: 9 };
  const fromNullProto = deserializeState(nullProtoInput);
  assert.equal(fromNullProto.ok, true);
  assert.equal(fromNullProto.state.speed.mmPerFrame, 9);

  const emptyObject = deserializeState('{}');
  assert.equal(emptyObject.ok, true);
  assert.deepEqual(emptyObject.state, createDefaultState());
});

test('deserializeState: 不正入力で ok:false・例外なし・state は既定状態', () => {
  const INVALID = [
    '{',
    'null',
    '[]',
    '123',
    '""',
    '   ',
    undefined,
    null,
    [],
    [{}],
    42,
    true,
    () => {},
    new Date(0),
  ];
  for (const input of INVALID) {
    const result = deserializeState(input);
    assert.equal(result.ok, false, `input: ${String(input)}`);
    assert.equal(typeof result.error, 'string', `error 型: ${String(input)}`);
    assert.ok(result.error.length > 0, `error が空: ${String(input)}`);
    assert.deepEqual(result.state, createDefaultState(), `state: ${String(input)}`);
  }
});

// ---------------------------------------------------------------------------
// 7. ストア: 初期化とイミュータブル防御
// ---------------------------------------------------------------------------

test('store: 引数なし・不正 initialState は既定状態で初期化する', () => {
  assert.deepEqual(createStateStore().getState(), createDefaultState());
  assert.deepEqual(createStateStore(undefined).getState(), createDefaultState());
  assert.deepEqual(createStateStore(null).getState(), createDefaultState());
  assert.deepEqual(createStateStore('bogus').getState(), createDefaultState());
  assert.deepEqual(createStateStore([1, 2]).getState(), createDefaultState());
});

test('store: initialState を正規化して持つ', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 100, inputUnit: 'px' },
    timing: { kbg: 2 },
    view: { showHud: false },
    fps: 999,
  });
  const state = store.getState();
  assert.equal(state.speed.mmPerFrame, 100);
  assert.equal(state.speed.inputUnit, 'px');
  assert.equal(state.timing.kbg, 2);
  assert.equal(state.timing.kmodel, 1);
  assert.equal(state.view.showHud, false);
  assert.equal(state.fps, 24);
});

test('store: getMetrics は getState().speed.mmPerFrame と一貫する', () => {
  const store = createStateStore();
  const state = store.getState();
  const metrics = store.getMetrics();
  assert.equal(metrics.mmPerFrame, state.speed.mmPerFrame);
  assert.equal(metrics.mmPerFrame, 5);
  closeTo(metrics.pxPerFrame, (5 * 1920) / 254);
  closeTo(metrics.screensPerSec, (5 * 24) / 254);
});

test('store: getState() の結果を書き換えても内部状態が汚染されない', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 100 },
    extensions: { nested: { value: 1 }, list: [{ deep: true }] },
  });
  const snapshot = store.getState();

  snapshot.schemaVersion = 99;
  snapshot.speed.mmPerFrame = 999;
  snapshot.speed.inputUnit = 'px';
  snapshot.timing.kbg = 3;
  snapshot.timing.modelOffset = 23;
  snapshot.subject.type = 'run';
  snapshot.subject.direction = 'left-to-right';
  snapshot.subject.walkFramesPerStep = 2;
  snapshot.subject.runFramesPerStep = 24;
  snapshot.view.showGrid = false;
  snapshot.extensions.nested.value = 999;
  snapshot.extensions.nested.extra = 'x';
  snapshot.extensions.list[0].deep = false;
  snapshot.extensions.newKey = {};

  const again = store.getState();
  assert.equal(again.schemaVersion, 2);
  assert.equal(again.speed.mmPerFrame, 100);
  assert.equal(again.speed.inputUnit, 'mm');
  assert.equal(again.timing.kbg, 1);
  assert.equal(again.timing.modelOffset, 0);
  assert.equal(again.subject.type, 'ball');
  assert.equal(again.subject.direction, 'right-to-left');
  assert.equal(again.subject.walkFramesPerStep, 12);
  assert.equal(again.subject.runFramesPerStep, 6);
  assert.equal(again.view.showGrid, true);
  assert.equal(again.extensions.nested.value, 1);
  assert.equal('extra' in again.extensions.nested, false);
  assert.equal(again.extensions.list[0].deep, true);
  assert.equal('newKey' in again.extensions, false);
});

test('store: getState() は呼び出しごとに別オブジェクトを返す', () => {
  const store = createStateStore();
  const a = store.getState();
  const b = store.getState();
  assert.notEqual(a, b);
  assert.notEqual(a.speed, b.speed);
  assert.notEqual(a.extensions, b.extensions);
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------------------
// 8. setters: speed 系
// ---------------------------------------------------------------------------

test('setMmPerFrame: 正常値を反映して inputUnit=mm にする', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.equal(store.setMmPerFrame(12.5), true);
  const state = store.getState();
  assert.equal(state.speed.mmPerFrame, 12.5);
  assert.equal(state.speed.inputUnit, 'mm');
  assert.equal(store.getMetrics().mmPerFrame, 12.5);
  assert.equal(record.calls, 1);
});

test('setMmPerFrame: 0 を既定値に落とさず 0 として反映する', () => {
  const store = createStateStore();
  assert.equal(store.setMmPerFrame(0), true);
  const state = store.getState();
  assert.equal(state.speed.mmPerFrame, 0);
  assert.ok(Object.is(state.speed.mmPerFrame, 0));
  assert.deepEqual(store.getMetrics(), { mmPerFrame: 0, pxPerFrame: 0, screensPerSec: 0 });
});

test('setMmPerFrame: 過大値・負値をクランプする', () => {
  const store = createStateStore();
  store.setMmPerFrame(600);
  assert.equal(store.getState().speed.mmPerFrame, 500);
  store.setMmPerFrame(1e9);
  assert.equal(store.getState().speed.mmPerFrame, 500);
  store.setMmPerFrame(500);
  assert.equal(store.getState().speed.mmPerFrame, 500);
  store.setMmPerFrame(-5);
  assert.equal(store.getState().speed.mmPerFrame, 0);
  store.setMmPerFrame(-0);
  assert.ok(Object.is(store.getState().speed.mmPerFrame, 0));
});

test('setMmPerFrame: 非数値・NaN・Infinity は変更せず false（通知もなし）', () => {
  const store = createStateStore();
  store.setMmPerFrame(50);
  const before = store.getState();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  for (const bad of ['5', NaN, Infinity, -Infinity, null, undefined, true, {}, [], () => 5, 5n]) {
    assert.equal(store.setMmPerFrame(bad), false, `bad: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
  assert.equal(record.calls, 0);
});

test('setPxPerFrame: px 入力を mm 換算して inputUnit=px にする（1920px → 254mm・24画面/秒）', () => {
  const store = createStateStore();
  assert.equal(store.setPxPerFrame(1920), true);
  const state = store.getState();
  assert.equal(state.speed.mmPerFrame, 254);
  assert.equal(state.speed.inputUnit, 'px');

  const metrics = store.getMetrics();
  assert.equal(metrics.mmPerFrame, 254);
  assert.equal(metrics.pxPerFrame, 1920);
  assert.equal(metrics.screensPerSec, 24);
  assert.deepEqual(metrics, computeSpeedMetricsFromMm(254));
});

test('setPxPerFrame: 通常の px 値も pxToMm と一貫する', () => {
  const store = createStateStore();
  store.setPxPerFrame(80);
  closeTo(store.getState().speed.mmPerFrame, pxToMm(80));
  closeTo(store.getState().speed.mmPerFrame, (80 * 254) / 1920);
  assert.equal(store.getState().speed.inputUnit, 'px');
});

test('setPxPerFrame: 過大値は mm 上限にクランプする', () => {
  const store = createStateStore();
  store.setPxPerFrame(1e9);
  closeTo(store.getState().speed.mmPerFrame, 500);
  store.setPxPerFrame(-100);
  assert.equal(store.getState().speed.mmPerFrame, 0);
});

test('setPxPerFrame: 非数値は変更せず false', () => {
  const store = createStateStore();
  store.setPxPerFrame(1920);
  const before = store.getState();
  for (const bad of ['1920', NaN, Infinity, null, undefined, {}, [], true]) {
    assert.equal(store.setPxPerFrame(bad), false, `bad: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
});

test('setMmPerFrame と setPxPerFrame は相互一貫する', () => {
  const store = createStateStore();

  store.setPxPerFrame(1920);
  assert.equal(store.getMetrics().mmPerFrame, 254);

  store.setMmPerFrame(254);
  assert.equal(store.getState().speed.inputUnit, 'mm');
  assert.deepEqual(store.getMetrics(), computeSpeedMetricsFromMm(254));

  store.setMmPerFrame(0);
  assert.equal(store.getMetrics().pxPerFrame, 0);
  assert.equal(store.getMetrics().screensPerSec, 0);

  store.setPxPerFrame(0);
  assert.equal(store.getState().speed.mmPerFrame, 0);
  assert.equal(store.getState().speed.inputUnit, 'px');
});

// ---------------------------------------------------------------------------
// 9. setters: timing 系
// ---------------------------------------------------------------------------

test('setKbg / setKmodel: VALID_KOMA 内の値は受理して反映する', () => {
  const store = createStateStore();
  assert.equal(store.setKbg(2), true);
  assert.equal(store.getState().timing.kbg, 2);
  assert.equal(store.setKbg(3), true);
  assert.equal(store.getState().timing.kbg, 3);
  assert.equal(store.getState().timing.kmodel, 1);

  assert.equal(store.setKmodel(2), true);
  assert.equal(store.getState().timing.kmodel, 2);
  assert.equal(store.getState().timing.kbg, 3);
  assert.equal(store.getState().timing.modelOffset, 0);
});

test('setKbg / setKmodel: 無効値は変更せず false を返し状態不変', () => {
  const store = createStateStore();
  store.setKbg(2);
  store.setKmodel(3);
  const before = store.getState();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  const INVALID = [0, 4, -1, 1.5, NaN, Infinity, -Infinity, '1', '3', true, false, null, undefined, {}, []];
  for (const bad of INVALID) {
    assert.equal(store.setKbg(bad), false, `setKbg: ${String(bad)}`);
    assert.equal(store.setKmodel(bad), false, `setKmodel: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
  assert.equal(record.calls, 0);
});

test('setModelOffset: 正常値を trunc → クランプして反映する', () => {
  const store = createStateStore();

  assert.equal(store.setModelOffset(7), true);
  assert.equal(store.getState().timing.modelOffset, 7);

  assert.equal(store.setModelOffset(3.9), true);
  assert.equal(store.getState().timing.modelOffset, 3);

  assert.equal(store.setModelOffset(-5), true);
  assert.equal(store.getState().timing.modelOffset, 0);

  assert.equal(store.setModelOffset(24), true);
  assert.equal(store.getState().timing.modelOffset, 23);

  assert.equal(store.setModelOffset(23.9), true);
  assert.equal(store.getState().timing.modelOffset, 23);

  assert.equal(store.setModelOffset(-0), true);
  assert.ok(Object.is(store.getState().timing.modelOffset, 0));

  assert.equal(store.setModelOffset(-3.9), true);
  assert.equal(store.getState().timing.modelOffset, 0);
});

test('setModelOffset: 非数値は変更せず false', () => {
  const store = createStateStore();
  store.setModelOffset(9);
  const before = store.getState();
  for (const bad of ['5', NaN, Infinity, -Infinity, null, undefined, true, {}, []]) {
    assert.equal(store.setModelOffset(bad), false, `bad: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// 10. 通知: subscribe / unsubscribe
// ---------------------------------------------------------------------------

test('subscribe: 状態（クローン）とメトリクスが渡る', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  store.setMmPerFrame(254);
  assert.equal(record.calls, 1);

  const passedState = record.states[0];
  const passedMetrics = record.metrics[0];
  assert.equal(passedState.speed.mmPerFrame, 254);
  assert.deepEqual(passedMetrics, computeSpeedMetricsFromMm(254));
  assert.equal(passedMetrics.screensPerSec, 24);

  passedState.speed.mmPerFrame = 1;
  passedMetrics.screensPerSec = 1;
  assert.equal(store.getState().speed.mmPerFrame, 254);
  assert.equal(store.getMetrics().screensPerSec, 24);
});

test('subscribe: 解除後は発火しない（二重解除も安全）', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  const unsubscribe = store.subscribe(listener);

  store.setKbg(2);
  assert.equal(record.calls, 1);

  unsubscribe();
  unsubscribe();

  store.setKbg(3);
  assert.equal(record.calls, 1);
});

test('subscribe: 複数リスナーがすべて発火し、個別に解除できる', () => {
  const store = createStateStore();
  const first = createRecordingListener();
  const second = createRecordingListener();
  const unsubscribeFirst = store.subscribe(first.listener);
  store.subscribe(second.listener);

  store.setMmPerFrame(10);
  assert.equal(first.record.calls, 1);
  assert.equal(second.record.calls, 1);

  unsubscribeFirst();
  store.setMmPerFrame(20);
  assert.equal(first.record.calls, 1);
  assert.equal(second.record.calls, 2);
  assert.equal(second.record.states[1].speed.mmPerFrame, 20);
});

test('subscribe: 同じ関数を二重登録すると通知が2回来る（解除は1件ずつ）', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  const unsubscribe1 = store.subscribe(listener);
  const unsubscribe2 = store.subscribe(listener);

  store.setKbg(2);
  assert.equal(record.calls, 2);

  unsubscribe1();
  store.setKbg(3);
  assert.equal(record.calls, 3);

  unsubscribe2();
  store.setKmodel(3);
  assert.equal(record.calls, 3);
});

test('subscribe: 1つ目の unsubscribe を2回呼んでも2つ目の登録は解除されない', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  const unsubscribe1 = store.subscribe(listener);
  const unsubscribe2 = store.subscribe(listener);

  store.setKbg(2);
  assert.equal(record.calls, 2);

  unsubscribe1();
  unsubscribe1();
  unsubscribe1();
  store.setKbg(3);
  assert.equal(record.calls, 3);

  unsubscribe2();
  store.setKmodel(3);
  assert.equal(record.calls, 3);
});

test('subscribe: 通知中の解除・追加で壊れない（コピーして反復する）', () => {
  const store = createStateStore();
  const order = [];
  let unsubscribeA = () => {};
  const listenerC = (state) => order.push(`c:${state.speed.mmPerFrame}`);
  const listenerA = () => {
    order.push('a');
    unsubscribeA();
    store.subscribe(listenerC);
  };
  const listenerB = (state) => order.push(`b:${state.speed.mmPerFrame}`);
  unsubscribeA = store.subscribe(listenerA);
  store.subscribe(listenerB);

  store.setMmPerFrame(50);
  assert.deepEqual(order, ['a', 'b:50']);

  store.setMmPerFrame(60);
  assert.deepEqual(order, ['a', 'b:50', 'b:60', 'c:60']);
});

test('subscribe: リスナーが例外を投げても他のリスナーとストアは壊れない', () => {
  const store = createStateStore();
  store.subscribe(() => {
    throw new Error('listener boom');
  });
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.doesNotThrow(() => store.setKbg(2));
  assert.equal(record.calls, 1);
  assert.equal(store.getState().timing.kbg, 2);
});

test('subscribe: 非関数は登録せず例外も投げない', () => {
  const store = createStateStore();
  for (const bad of [null, undefined, 42, 'listener', true, {}]) {
    const unsubscribe = store.subscribe(bad);
    assert.equal(typeof unsubscribe, 'function', `unsubscribe 型: ${String(bad)}`);
    assert.doesNotThrow(() => unsubscribe(), `unsubscribe 実行: ${String(bad)}`);
  }
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);
  store.setKbg(2);
  assert.equal(record.calls, 1);
});

test('通知: 同値設定では発火せず、0 や false への変更は発火する', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.equal(store.setMmPerFrame(5), true);
  assert.equal(store.setKbg(1), true);
  assert.equal(store.setKmodel(1), true);
  assert.equal(store.setModelOffset(0), true);
  store.updateState({ view: { showGrid: true } });
  store.updateState(undefined);
  store.updateState(null);
  store.reset();
  assert.equal(record.calls, 0);

  store.setMmPerFrame(0);
  assert.equal(record.calls, 1);
  assert.equal(record.states[0].speed.mmPerFrame, 0);

  store.updateState({ view: { showHud: false } });
  assert.equal(record.calls, 2);
  assert.equal(record.states[1].view.showHud, false);

  store.setPxPerFrame(0);
  assert.equal(record.calls, 3);
  assert.equal(record.states[2].speed.inputUnit, 'px');
});

// ---------------------------------------------------------------------------
// 11. updateState / reset
// ---------------------------------------------------------------------------

test('updateState: speed / timing / subject / view を安全にマージし、未知キーは無視する', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 20 },
    subject: { type: 'walk', walkFramesPerStep: 20 },
    extensions: { a: 1 },
  });
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  const updated = store.updateState({
    speed: { mmPerFrame: 30 },
    timing: { kmodel: 2 },
    subject: { direction: 'left-to-right', runFramesPerStep: 3 },
    view: { showGrid: false },
    fps: 999,
    schemaVersion: 99,
    unknown: 'x',
  });

  assert.equal(record.calls, 1);
  assert.equal(updated.speed.mmPerFrame, 30);
  assert.equal(updated.speed.inputUnit, 'mm');
  assert.equal(updated.timing.kbg, 1);
  assert.equal(updated.timing.kmodel, 2);
  assert.equal(updated.subject.type, 'walk');
  assert.equal(updated.subject.direction, 'left-to-right');
  assert.equal(updated.subject.walkFramesPerStep, 20);
  assert.equal(updated.subject.runFramesPerStep, 3);
  assert.equal(updated.view.showGrid, false);
  assert.equal(updated.view.showHud, true);
  assert.equal(updated.fps, 24);
  assert.equal(updated.schemaVersion, 2);
  assert.deepEqual(updated.extensions, { a: 1 });
  assert.equal('unknown' in updated, false);
  assert.deepEqual(store.getState(), updated);
});

test('updateState: 返り値はクローンで、書き換えても内部状態が汚染されない', () => {
  const store = createStateStore();
  const updated = store.updateState({
    speed: { mmPerFrame: 10 },
    extensions: { nested: { value: 1 } },
  });
  updated.speed.mmPerFrame = 999;
  updated.extensions.nested.value = 999;

  assert.equal(store.getState().speed.mmPerFrame, 10);
  assert.equal(store.getState().extensions.nested.value, 1);
});

test('updateState: extensions は置換し、汚染防止を通す', () => {
  const store = createStateStore({ extensions: { a: 1 } });

  store.updateState({ extensions: { b: 2 } });
  assert.deepEqual(store.getState().extensions, { b: 2 });

  store.updateState({ extensions: JSON.parse('{"__proto__":{"polluted":true},"safe":3}') });
  assert.deepEqual(store.getState().extensions, { safe: 3 });
  assertNotPolluted('updateState 経由のペイロード');

  store.updateState({ extensions: [1, 2] });
  assert.deepEqual(store.getState().extensions, {});
});

test('updateState: 循環配列を含む extensions でも既存状態（mmPerFrame・kbg 等）を壊さない', () => {
  const store = createStateStore({ speed: { mmPerFrame: 100 }, timing: { kbg: 2, kmodel: 3 } });
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  const arr = [1];
  arr.push(arr);
  const updated = store.updateState({ extensions: { arr } });

  const state = store.getState();
  assert.equal(state.speed.mmPerFrame, 100);
  assert.equal(state.speed.inputUnit, 'mm');
  assert.equal(state.timing.kbg, 2);
  assert.equal(state.timing.kmodel, 3);
  assert.equal(state.timing.modelOffset, 0);
  assert.deepEqual(state.extensions, { arr: [1] });
  assert.deepEqual(updated, state);
  assert.equal(record.calls, 1);
});

test('updateState: 読み取り時に例外を投げるゲッターで既存状態を壊さず false を返す', () => {
  const store = createStateStore({ speed: { mmPerFrame: 100 }, timing: { kbg: 2 }, extensions: { a: 1 } });
  const before = store.getState();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  // パッチ自体の speed 読み取りが例外を投げる
  const patch1 = {};
  Object.defineProperty(patch1, 'speed', {
    get() {
      throw new Error('boom');
    },
    enumerable: true,
  });
  assert.equal(store.updateState(patch1), false);

  // パッチの speed 値の中のプロパティ読み取りが例外を投げる
  const hostileSpeed = {};
  Object.defineProperty(hostileSpeed, 'mmPerFrame', {
    get() {
      throw new Error('boom');
    },
    enumerable: true,
  });
  assert.equal(store.updateState({ speed: hostileSpeed }), false);

  // パッチの extensions 値の中のプロパティ読み取りが例外を投げる
  const hostileExtension = { keep: 1 };
  Object.defineProperty(hostileExtension, 'boom', {
    get() {
      throw new Error('boom');
    },
    enumerable: true,
  });
  assert.equal(store.updateState({ extensions: hostileExtension }), false);

  // どの場合も状態は一切変わらず、通知も飛ばない
  assert.deepEqual(store.getState(), before);
  assert.equal(record.calls, 0);

  // その後の正常な更新は引き続き機能する
  assert.equal(store.updateState({ speed: { mmPerFrame: 30 } }).speed.mmPerFrame, 30);
  assert.equal(record.calls, 1);
});

test('updateState: 不正入力で壊れず変化なし（通知もなし）', () => {
  const store = createStateStore({ speed: { mmPerFrame: 40 } });
  const before = store.getState();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  for (const partial of [undefined, null, 42, 'patch', [], true]) {
    const updated = store.updateState(partial);
    assert.deepEqual(updated, before, `partial: ${String(partial)}`);
  }
  store.updateState({ speed: 'bogus', timing: 42, view: null });
  assert.deepEqual(store.getState(), before);
  assert.equal(record.calls, 0);
});

test('reset: 既定状態に戻して通知する', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 100, inputUnit: 'px' },
    timing: { kbg: 3, kmodel: 2, modelOffset: 12 },
    view: { showGrid: false, showHud: false },
    extensions: { a: 1 },
  });
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  store.reset();
  assert.deepEqual(store.getState(), createDefaultState());
  assert.equal(record.calls, 1);
  assert.deepEqual(store.getMetrics(), computeSpeedMetricsFromMm(5));
});

// ---------------------------------------------------------------------------
// 12. toJSON / loadJSON
// ---------------------------------------------------------------------------

test('toJSON: serializeState と同一の文字列を返す', () => {
  const store = createStateStore({ speed: { mmPerFrame: 9 }, view: { showHud: false } });
  assert.equal(store.toJSON(), serializeState(store.getState()));
  assert.equal(
    store.toJSON(),
    serializeState(normalizeState({ speed: { mmPerFrame: 9 }, view: { showHud: false } })),
  );
});

test('loadJSON: toJSON の往復で状態が一致する（同一状態なので通知なし）', () => {
  const store = createStateStore({ speed: { mmPerFrame: 9 }, timing: { kbg: 2 } });
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  const result = store.loadJSON(store.toJSON());
  assert.equal(result.ok, true);
  assert.deepEqual(result.state, store.getState());
  assert.equal(record.calls, 0);
});

test('loadJSON: 成功時にリスナーが発火し、状態が差し替わる', () => {
  const store = createStateStore();
  store.setMmPerFrame(42);
  store.setKbg(2);
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  const result = store.loadJSON(
    serializeState({ speed: { mmPerFrame: 7 }, timing: { kbg: 3, modelOffset: 5 } }),
  );
  assert.equal(result.ok, true);
  assert.equal(record.calls, 1);

  const state = store.getState();
  assert.equal(state.speed.mmPerFrame, 7);
  assert.equal(state.timing.kbg, 3);
  assert.equal(state.timing.modelOffset, 5);
  assert.equal(state.timing.kmodel, 1);
  assert.deepEqual(state, result.state);
  assert.deepEqual(store.getMetrics(), computeSpeedMetricsFromMm(7));
});

test('loadJSON: 返却値 result.state を書き換えてもストア内部状態が汚染されない', () => {
  const store = createStateStore();
  const loaded = store.loadJSON(
    serializeState({
      speed: { mmPerFrame: 33 },
      extensions: { nested: { value: 1 }, list: [{ deep: true }] },
    }),
  );
  assert.equal(loaded.ok, true);

  loaded.state.schemaVersion = 99;
  loaded.state.fps = 999;
  loaded.state.speed.mmPerFrame = 999;
  loaded.state.speed.inputUnit = 'px';
  loaded.state.timing.kbg = 3;
  loaded.state.subject.type = 'walk';
  loaded.state.subject.direction = 'left-to-right';
  loaded.state.subject.walkFramesPerStep = 24;
  loaded.state.subject.runFramesPerStep = 12;
  loaded.state.view.showGrid = false;
  loaded.state.extensions.nested.value = 999;
  loaded.state.extensions.nested.extra = 'x';
  loaded.state.extensions.list[0].deep = false;
  loaded.state.extensions.newKey = 'x';

  const state = store.getState();
  assert.equal(state.schemaVersion, 2);
  assert.equal(state.fps, 24);
  assert.equal(state.speed.mmPerFrame, 33);
  assert.equal(state.speed.inputUnit, 'mm');
  assert.equal(state.timing.kbg, 1);
  assert.equal(state.subject.type, 'ball');
  assert.equal(state.subject.direction, 'right-to-left');
  assert.equal(state.subject.walkFramesPerStep, 12);
  assert.equal(state.subject.runFramesPerStep, 6);
  assert.equal(state.view.showGrid, true);
  assert.equal(state.extensions.nested.value, 1);
  assert.equal('extra' in state.extensions.nested, false);
  assert.equal(state.extensions.list[0].deep, true);
  assert.equal('newKey' in state.extensions, false);

  // 返却値を汚染していない場合、result.state は読み取り専用の参照として一致する
  const reloaded = store.loadJSON(store.toJSON());
  assert.equal(reloaded.ok, true);
  assert.deepEqual(reloaded.state, store.getState());
});

test('loadJSON: 失敗時に ok:false を返し、既存状態を一切壊さない', () => {
  const store = createStateStore({ speed: { mmPerFrame: 100 }, timing: { kbg: 3 } });
  const before = store.getState();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  for (const bad of ['{', 'null', '[]', '123', undefined, null, []]) {
    const result = store.loadJSON(bad);
    assert.equal(result.ok, false, `bad: ${String(bad)}`);
    assert.equal(typeof result.error, 'string');
    assert.deepEqual(result.state, createDefaultState());
    assert.deepEqual(store.getState(), before, `状態が壊れた: ${String(bad)}`);
  }
  assert.equal(record.calls, 0);
});

test('loadJSON: プレーンオブジェクト入力も受理する', () => {
  const store = createStateStore();
  const result = store.loadJSON({ speed: { mmPerFrame: 33 }, extensions: { a: { b: 1 } } });
  assert.equal(result.ok, true);
  assert.equal(store.getState().speed.mmPerFrame, 33);
  assert.deepEqual(store.getState().extensions, { a: { b: 1 } });
});

// ---------------------------------------------------------------------------
// 14. subject: 被写体の種類・進む向き・1歩のコマ数の正規化（修正1 チケットB）
// ---------------------------------------------------------------------------

test('subject: 未指定・部分指定は初期値（ball・右から左・歩き12・走り6）で補完する', () => {
  const def = normalizeState({});
  assert.equal(def.subject.type, 'ball');
  assert.equal(def.subject.direction, 'right-to-left');
  assert.equal(def.subject.walkFramesPerStep, 12);
  assert.equal(def.subject.runFramesPerStep, 6);
  assert.deepEqual(def.subject, createDefaultState().subject);

  const walkOnly = normalizeState({ subject: { type: 'walk' } });
  assert.equal(walkOnly.subject.type, 'walk');
  assert.equal(walkOnly.subject.direction, 'right-to-left');
  assert.equal(walkOnly.subject.walkFramesPerStep, 12);
  assert.equal(walkOnly.subject.runFramesPerStep, 6);

  // subject がプレーンオブジェクトでない場合は全部初期値
  for (const bad of [null, [], 42, 'ball', true, () => {}]) {
    const state = normalizeState({ subject: bad });
    assert.deepEqual(state.subject, createDefaultState().subject, `subject: ${String(bad)}`);
  }
});

test('subject.type: ball / walk / run のみ許可、それ以外は ball', () => {
  for (const valid of VALID_SUBJECT_TYPES) {
    assert.equal(normalizeState({ subject: { type: valid } }).subject.type, valid);
  }
  for (const bad of ['BALL', 'Walk', 'ball ', 'sphere', '', 5, true, null, undefined, {}, [], NaN]) {
    assert.equal(
      normalizeState({ subject: { type: bad } }).subject.type,
      'ball',
      `type: ${String(bad)}`,
    );
  }
});

test('subject.direction: right-to-left / left-to-right のみ許可、それ以外は右から左', () => {
  for (const valid of VALID_DIRECTIONS) {
    assert.equal(normalizeState({ subject: { direction: valid } }).subject.direction, valid);
  }
  for (const bad of ['LEFT-TO-RIGHT', 'ltr', 'rtl', 'left', 'up', '', 5, true, null, undefined, {}, []]) {
    assert.equal(
      normalizeState({ subject: { direction: bad } }).subject.direction,
      'right-to-left',
      `direction: ${String(bad)}`,
    );
  }
});

test('subject.walkFramesPerStep: 4〜24 に trunc + クランプ、非数値は 12', () => {
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 12 } }).subject.walkFramesPerStep, 12);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 4 } }).subject.walkFramesPerStep, 4);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 24 } }).subject.walkFramesPerStep, 24);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 3.9 } }).subject.walkFramesPerStep, 4);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 0 } }).subject.walkFramesPerStep, 4);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: -5 } }).subject.walkFramesPerStep, 4);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 24.9 } }).subject.walkFramesPerStep, 24);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 25 } }).subject.walkFramesPerStep, 24);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 100 } }).subject.walkFramesPerStep, 24);
  assert.equal(normalizeState({ subject: { walkFramesPerStep: 12.9 } }).subject.walkFramesPerStep, 12);
  for (const bad of ['12', NaN, Infinity, -Infinity, true, null, undefined, {}, [], () => 12, 12n]) {
    assert.equal(
      normalizeState({ subject: { walkFramesPerStep: bad } }).subject.walkFramesPerStep,
      DEFAULT_WALK_FRAMES_PER_STEP,
      `walkFramesPerStep: ${String(bad)}`,
    );
  }
});

test('subject.runFramesPerStep: 2〜12 に trunc + クランプ、非数値は 6', () => {
  assert.equal(normalizeState({ subject: { runFramesPerStep: 6 } }).subject.runFramesPerStep, 6);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 2 } }).subject.runFramesPerStep, 2);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 12 } }).subject.runFramesPerStep, 12);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 1.9 } }).subject.runFramesPerStep, 2);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 0 } }).subject.runFramesPerStep, 2);
  assert.equal(normalizeState({ subject: { runFramesPerStep: -3 } }).subject.runFramesPerStep, 2);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 12.9 } }).subject.runFramesPerStep, 12);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 13 } }).subject.runFramesPerStep, 12);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 50 } }).subject.runFramesPerStep, 12);
  assert.equal(normalizeState({ subject: { runFramesPerStep: 6.9 } }).subject.runFramesPerStep, 6);
  for (const bad of ['6', NaN, Infinity, -Infinity, true, null, undefined, {}, [], () => 6, 6n]) {
    assert.equal(
      normalizeState({ subject: { runFramesPerStep: bad } }).subject.runFramesPerStep,
      DEFAULT_RUN_FRAMES_PER_STEP,
      `runFramesPerStep: ${String(bad)}`,
    );
  }
});

test('subject: 歩きと走りのコマ数は独立して保持する', () => {
  const state = normalizeState({ subject: { walkFramesPerStep: 20, runFramesPerStep: 3 } });
  assert.equal(state.subject.walkFramesPerStep, 20);
  assert.equal(state.subject.runFramesPerStep, 3);

  const walkOnly = normalizeState({ subject: { walkFramesPerStep: 20 } });
  assert.equal(walkOnly.subject.walkFramesPerStep, 20);
  assert.equal(walkOnly.subject.runFramesPerStep, 6);

  const runOnly = normalizeState({ subject: { runFramesPerStep: 3 } });
  assert.equal(runOnly.subject.walkFramesPerStep, 12);
  assert.equal(runOnly.subject.runFramesPerStep, 3);
});

// ---------------------------------------------------------------------------
// 15. ストア: subject 系セッター
// ---------------------------------------------------------------------------

test('setSubjectType: 有効値を反映し、無効値は false で状態不変・通知なし', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  for (const valid of VALID_SUBJECT_TYPES) {
    assert.equal(store.setSubjectType(valid), true, `type: ${valid}`);
    assert.equal(store.getState().subject.type, valid);
  }
  // 初期値 'ball' への同値設定は通知しないので、通知は walk と run の 2 回
  assert.equal(record.calls, 2);

  const before = store.getState();
  for (const bad of ['ball2', 'BALL', 'Walk', '', 5, true, null, undefined, {}, [], NaN]) {
    assert.equal(store.setSubjectType(bad), false, `type: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
  assert.equal(record.calls, 2);
});

test('setDirection: 有効値を反映し、無効値は false で状態不変・通知なし', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.equal(store.setDirection('left-to-right'), true);
  assert.equal(store.getState().subject.direction, 'left-to-right');
  assert.equal(record.calls, 1);

  assert.equal(store.setDirection('right-to-left'), true);
  assert.equal(store.getState().subject.direction, 'right-to-left');
  assert.equal(record.calls, 2);

  const before = store.getState();
  for (const bad of ['up', 'down', 'RTL', 'left', '', 5, true, null, undefined, {}, []]) {
    assert.equal(store.setDirection(bad), false, `direction: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
  assert.equal(record.calls, 2);
});

test('setDirection: 向きを変えても引き量（mmPerFrame・inputUnit・指標）は変わらない', () => {
  const store = createStateStore();
  store.setMmPerFrame(42);
  store.setKbg(2);
  const beforeState = store.getState();
  const beforeMetrics = store.getMetrics();

  assert.equal(store.setDirection('left-to-right'), true);
  const after = store.getState();
  assert.equal(after.subject.direction, 'left-to-right');
  assert.equal(after.speed.mmPerFrame, beforeState.speed.mmPerFrame);
  assert.equal(after.speed.inputUnit, beforeState.speed.inputUnit);
  assert.equal(after.timing.kbg, beforeState.timing.kbg);
  assert.deepEqual(store.getMetrics(), beforeMetrics);
  assert.deepEqual(store.getMetrics(), computeSpeedMetricsFromMm(42));
});

test('setWalkFramesPerStep: 有限数値を trunc + 4〜24 クランプ、非数値は false', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.equal(store.setWalkFramesPerStep(16), true);
  assert.equal(store.getState().subject.walkFramesPerStep, 16);
  assert.equal(record.calls, 1);

  assert.equal(store.setWalkFramesPerStep(30), true);
  assert.equal(store.getState().subject.walkFramesPerStep, MAX_WALK_FRAMES_PER_STEP);
  assert.equal(store.setWalkFramesPerStep(-5), true);
  assert.equal(store.getState().subject.walkFramesPerStep, MIN_WALK_FRAMES_PER_STEP);
  assert.equal(store.setWalkFramesPerStep(8.9), true);
  assert.equal(store.getState().subject.walkFramesPerStep, 8);
  assert.equal(store.setWalkFramesPerStep(4.9), true);
  assert.equal(store.getState().subject.walkFramesPerStep, MIN_WALK_FRAMES_PER_STEP);

  const before = store.getState();
  for (const bad of ['12', NaN, Infinity, -Infinity, null, undefined, true, {}, [], () => 12, 12n]) {
    assert.equal(store.setWalkFramesPerStep(bad), false, `bad: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
  // 走り側には影響しない
  assert.equal(store.getState().subject.runFramesPerStep, 6);
});

test('setRunFramesPerStep: 有限数値を trunc + 2〜12 クランプ、非数値は false', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.equal(store.setRunFramesPerStep(4), true);
  assert.equal(store.getState().subject.runFramesPerStep, 4);
  assert.equal(record.calls, 1);

  assert.equal(store.setRunFramesPerStep(99), true);
  assert.equal(store.getState().subject.runFramesPerStep, MAX_RUN_FRAMES_PER_STEP);
  assert.equal(store.setRunFramesPerStep(0), true);
  assert.equal(store.getState().subject.runFramesPerStep, MIN_RUN_FRAMES_PER_STEP);
  assert.equal(store.setRunFramesPerStep(6.9), true);
  assert.equal(store.getState().subject.runFramesPerStep, 6);
  assert.equal(store.setRunFramesPerStep(2.9), true);
  assert.equal(store.getState().subject.runFramesPerStep, MIN_RUN_FRAMES_PER_STEP);

  const before = store.getState();
  for (const bad of ['6', NaN, Infinity, -Infinity, null, undefined, true, {}, [], () => 6, 6n]) {
    assert.equal(store.setRunFramesPerStep(bad), false, `bad: ${String(bad)}`);
    assert.deepEqual(store.getState(), before, `状態が変わった: ${String(bad)}`);
  }
  // 歩き側には影響しない
  assert.equal(store.getState().subject.walkFramesPerStep, 12);
});

test('subject 系セッター: 同値設定は true だが通知しない', () => {
  const store = createStateStore();
  const { record, listener } = createRecordingListener();
  store.subscribe(listener);

  assert.equal(store.setSubjectType('ball'), true);
  assert.equal(store.setDirection('right-to-left'), true);
  assert.equal(store.setWalkFramesPerStep(12), true);
  assert.equal(store.setRunFramesPerStep(6), true);
  assert.equal(record.calls, 0);
});

test('updateState: subject の不正値は正規化で落ちる（ゲッター例外は false）', () => {
  const store = createStateStore({ subject: { type: 'walk', walkFramesPerStep: 20 } });

  const cleaned = store.updateState({
    subject: { type: 'dragon', walkFramesPerStep: 999, direction: 'up' },
  });
  assert.equal(cleaned.subject.type, 'ball');
  assert.equal(cleaned.subject.walkFramesPerStep, MAX_WALK_FRAMES_PER_STEP);
  assert.equal(cleaned.subject.direction, 'right-to-left');
  assert.equal(cleaned.subject.runFramesPerStep, 6);

  const hostileSubject = {};
  Object.defineProperty(hostileSubject, 'type', {
    get() {
      throw new Error('boom');
    },
    enumerable: true,
  });
  const before = store.getState();
  assert.equal(store.updateState({ subject: hostileSubject }), false);
  assert.deepEqual(store.getState(), before);
});

// ---------------------------------------------------------------------------
// 16. スキーマ v1 → v2 移行（subject の追加）
// ---------------------------------------------------------------------------

test('v1→v2 移行: v1 の保存データは subject を初期値で補って 2 に移行し、既存値は保持する', () => {
  const v1Json = JSON.stringify({
    schemaVersion: 1,
    fps: 24,
    frameWidthMm: 254,
    canvasWidthPx: 1920,
    canvasHeightPx: 1080,
    speed: { mmPerFrame: 30, inputUnit: 'px' },
    timing: { kbg: 2, kmodel: 3, modelOffset: 7 },
    view: { showGrid: false, showHud: true },
    extensions: { note: 'v1' },
  });

  const result = deserializeState(v1Json);
  assert.equal(result.ok, true);
  const state = result.state;

  // schemaVersion は 2 に移行し、追加項目は初期値で補完される
  assert.equal(state.schemaVersion, 2);
  assert.deepEqual(state.subject, createDefaultState().subject);
  assert.equal(state.subject.type, 'ball');
  assert.equal(state.subject.direction, 'right-to-left');
  assert.equal(state.subject.walkFramesPerStep, 12);
  assert.equal(state.subject.runFramesPerStep, 6);

  // v1 の既存の値は保持される
  assert.equal(state.speed.mmPerFrame, 30);
  assert.equal(state.speed.inputUnit, 'px');
  assert.equal(state.timing.kbg, 2);
  assert.equal(state.timing.kmodel, 3);
  assert.equal(state.timing.modelOffset, 7);
  assert.equal(state.view.showGrid, false);
  assert.equal(state.view.showHud, true);
  assert.deepEqual(state.extensions, { note: 'v1' });

  // 移行後の状態は v2 として安定して往復する
  assert.equal(serializeState(state), serializeState(deserializeState(serializeState(state)).state));
});

test('v1→v2 移行: normalizeState / createStateStore / loadJSON の全経路で同じ移行になる', () => {
  const v1 = { schemaVersion: 1, speed: { mmPerFrame: 9 }, timing: { kbg: 3 } };

  const viaNormalize = normalizeState(v1);
  assert.equal(viaNormalize.schemaVersion, 2);
  assert.deepEqual(viaNormalize.subject, createDefaultState().subject);
  assert.equal(viaNormalize.speed.mmPerFrame, 9);
  assert.equal(viaNormalize.timing.kbg, 3);

  const store = createStateStore(v1);
  assert.equal(store.getState().schemaVersion, 2);
  assert.deepEqual(store.getState().subject, createDefaultState().subject);
  assert.equal(store.getState().speed.mmPerFrame, 9);

  const loaded = store.loadJSON(JSON.stringify(v1));
  assert.equal(loaded.ok, true);
  assert.equal(loaded.state.schemaVersion, 2);
  assert.deepEqual(loaded.state.subject, createDefaultState().subject);
  assert.equal(store.getState().speed.mmPerFrame, 9);
  assert.equal(store.getState().timing.kbg, 3);
});

// ---------------------------------------------------------------------------
// 17. 最終カナリア
// ---------------------------------------------------------------------------

test('最終確認: このテストファイル全体を通しても Object.prototype は汚染されていない', () => {
  assertNotPolluted('テスト全体の最終カナリア');
});
