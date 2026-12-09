import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ASSET_VERSION,
  FPS,
  FRAME_WIDTH_MM,
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  VALID_KOMA,
  DEFAULT_MM_PER_FRAME,
  MAX_MM_PER_FRAME,
  MAX_PX_PER_FRAME,
  MIN_MODEL_OFFSET,
  MAX_MODEL_OFFSET,
} from '../js/constants.js?v=1.1';

import {
  mmToPx,
  pxToMm,
  computeSpeedMetricsFromMm,
} from '../js/units.js?v=1.1';

import {
  SCHEMA_VERSION,
  createDefaultState,
  normalizeState,
  getDerivedMetrics,
  serializeState,
  deserializeState,
  createStateStore,
} from '../js/state.js?v=1.1';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const EPS = 1e-10;

function assertClose(actual, expected, eps = EPS, label = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `${label ? `${label}: ` : ''}expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function assertPositiveZero(value, label = '') {
  assert.ok(
    Object.is(value, 0),
    `${label ? `${label}: ` : ''}expected +0, got ${Object.is(value, -0) ? '-0' : String(value)}`,
  );
}

function assertNoDangerousOwnKeys(obj, label) {
  if (typeof obj !== 'object' || obj === null) return;
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(obj, key),
      false,
      `${label}: dangerous own key "${key}" leaked`,
    );
  }
  for (const val of Object.values(obj)) {
    assertNoDangerousOwnKeys(val, label);
  }
}

function labelOf(value) {
  return typeof value === 'symbol' ? 'Symbol' : String(value);
}

// ---------------------------------------------------------------------------
// 1. ESM キャッシュバスター規約・Node API 非依存
// ---------------------------------------------------------------------------

test('QA: js/state.js は ASSET_VERSION 付き相対 ESM import かつ Node API 非依存である', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'js', 'state.js'), 'utf8');
  const escapedVersion = ASSET_VERSION.replace('.', '\\.');
  assert.match(src, new RegExp(`from\\s+['"]\\.\\/constants\\.js\\?v=${escapedVersion}['"]`));
  assert.match(src, new RegExp(`from\\s+['"]\\.\\/units\\.js\\?v=${escapedVersion}['"]`));
  assert.doesNotMatch(src, /\b(node:|require\(|process\.|Buffer\.)/);
});

// ---------------------------------------------------------------------------
// 2. スキーマ・定数整合性・第2〜4段階拡張データ保持
// ---------------------------------------------------------------------------

test('QA: SCHEMA_VERSION・既定値整合性・第2〜4段階拡張データの非破壊往復', () => {
  assert.equal(SCHEMA_VERSION, 2);

  const def = createDefaultState();
  assert.equal(def.schemaVersion, SCHEMA_VERSION);
  assert.equal(def.fps, FPS);
  assert.equal(def.frameWidthMm, FRAME_WIDTH_MM);
  assert.equal(def.canvasWidthPx, CANVAS_WIDTH_PX);
  assert.equal(def.canvasHeightPx, CANVAS_HEIGHT_PX);
  assert.equal(def.speed.mmPerFrame, DEFAULT_MM_PER_FRAME);
  assert.equal(def.speed.inputUnit, 'mm');
  assert.equal(def.timing.kbg, 1);
  assert.equal(def.timing.kmodel, 1);
  assert.equal(def.timing.modelOffset, MIN_MODEL_OFFSET);
  assert.equal(def.view.showGrid, true);
  assert.equal(def.view.showHud, true);
  assert.deepEqual(def.extensions, {});

  const richExtensions = {
    camera: { distanceMm: 1200, focalLengthMm: 50, parallax: { enabled: true, layers: [0.5, 1.0, 1.5] } },
    model: { kind: 'sphere', groundMarker: true, onionSkin: { frames: [-2, -1, 1], alpha: 0.35 } },
    io: { urlVersion: 1, tags: ['pan', 'fast'], note: null },
  };
  const serialized = serializeState({
    schemaVersion: 999,
    fps: 60,
    speed: { mmPerFrame: -0, inputUnit: 'px' },
    timing: { kbg: 3, kmodel: 2, modelOffset: MAX_MODEL_OFFSET },
    view: { showGrid: false, showHud: false },
    extensions: richExtensions,
  });

  const restored = deserializeState(serialized);
  assert.equal(restored.ok, true);
  assert.equal(restored.state.schemaVersion, SCHEMA_VERSION);
  assert.equal(restored.state.fps, FPS);
  assertPositiveZero(restored.state.speed.mmPerFrame);
  assert.equal(restored.state.speed.inputUnit, 'px');
  assert.equal(restored.state.timing.kbg, 3);
  assert.equal(restored.state.timing.kmodel, 2);
  assert.equal(restored.state.timing.modelOffset, MAX_MODEL_OFFSET);
  assert.equal(restored.state.view.showGrid, false);
  assert.equal(restored.state.view.showHud, false);
  assert.deepEqual(restored.state.extensions, richExtensions);
  assert.equal(serializeState(restored.state), serialized);
});

// ---------------------------------------------------------------------------
// 3. 修正1回帰＋全エントリポイントのディープ・イミュータブル防御
// ---------------------------------------------------------------------------

test('QA: loadJSON（文字列・プレーンオブジェクト）で返却値と入力の後改変が内部状態を汚染しない', () => {
  const store = createStateStore();

  // JSON 文字列からの読み込み
  const fromJson = store.loadJSON(
    JSON.stringify({
      speed: { mmPerFrame: 20, inputUnit: 'px' },
      timing: { kbg: 2, kmodel: 3, modelOffset: 7 },
      view: { showGrid: false, showHud: true },
      extensions: { nested: { a: 1 }, arr: [{ b: 2 }] },
    }),
  );
  assert.equal(fromJson.ok, true);

  fromJson.state.speed.mmPerFrame = 99;
  fromJson.state.timing.kbg = 3;
  fromJson.state.view.showGrid = true;
  fromJson.state.extensions.nested.a = 999;
  fromJson.state.extensions.arr[0].b = 999;
  fromJson.state.extensions.injected = 'mutated';

  const snap1 = store.getState();
  assert.equal(snap1.speed.mmPerFrame, 20);
  assert.equal(snap1.timing.kbg, 2);
  assert.equal(snap1.view.showGrid, false);
  assert.equal(snap1.extensions.nested.a, 1);
  assert.equal(snap1.extensions.arr[0].b, 2);
  assert.equal('injected' in snap1.extensions, false);

  // プレーンオブジェクト入力の読み込み＋入力/返却値双方の後改変
  const plainInput = {
    speed: { mmPerFrame: 44 },
    extensions: { nested: { c: 3 }, arr: [{ d: 4 }] },
  };
  const fromObj = store.loadJSON(plainInput);
  assert.equal(fromObj.ok, true);

  plainInput.speed.mmPerFrame = 500;
  plainInput.extensions.nested.c = 500;
  plainInput.extensions.arr[0].d = 500;
  fromObj.state.speed.mmPerFrame = 1;
  fromObj.state.extensions.nested.c = 1;
  fromObj.state.extensions.arr[0].d = 1;

  const snap2 = store.getState();
  assert.equal(snap2.speed.mmPerFrame, 44);
  assert.equal(snap2.extensions.nested.c, 3);
  assert.equal(snap2.extensions.arr[0].d, 4);

  // 同値再読み込みでも返却値と内部状態の参照は分離されている
  const same = store.loadJSON(store.toJSON());
  assert.equal(same.ok, true);
  same.state.extensions.nested.c = 777;
  assert.equal(store.getState().extensions.nested.c, 3);
});

test('QA: createStateStore / updateState / subscribe / getState の全経路でディープ・イミュータブルを保つ', () => {
  const initInput = {
    speed: { mmPerFrame: 30 },
    extensions: { nested: { v: 1 }, arr: [{ x: 2 }] },
  };
  const store = createStateStore(initInput);
  initInput.speed.mmPerFrame = 999;
  initInput.extensions.nested.v = 999;
  initInput.extensions.arr[0].x = 999;

  assert.equal(store.getState().speed.mmPerFrame, 30);
  assert.equal(store.getState().extensions.nested.v, 1);
  assert.equal(store.getState().extensions.arr[0].x, 2);

  // リスナーA が受け取った state / metrics を改変しても、リスナーB とストア内部は無傷
  const seenByB = [];
  store.subscribe((state, metrics) => {
    state.speed.mmPerFrame = 499;
    state.extensions.nested.v = 499;
    state.extensions.arr[0].x = 499;
    metrics.pxPerFrame = -1;
  });
  store.subscribe((state, metrics) => {
    seenByB.push({ state, metrics });
  });

  const patch = {
    speed: { mmPerFrame: 60 },
    extensions: { nested: { v: 10 }, arr: [{ x: 20 }] },
  };
  const updated = store.updateState(patch);
  patch.extensions.nested.v = 888;
  patch.extensions.arr[0].x = 888;
  updated.extensions.nested.v = 777;
  updated.extensions.arr[0].x = 777;

  assert.equal(seenByB.length, 1);
  assert.equal(seenByB[0].state.speed.mmPerFrame, 60);
  assert.equal(seenByB[0].state.extensions.nested.v, 10);
  assert.equal(seenByB[0].state.extensions.arr[0].x, 20);
  assertClose(seenByB[0].metrics.pxPerFrame, mmToPx(60));

  const finalState = store.getState();
  assert.equal(finalState.speed.mmPerFrame, 60);
  assert.equal(finalState.extensions.nested.v, 10);
  assert.equal(finalState.extensions.arr[0].x, 20);
});

// ---------------------------------------------------------------------------
// 4. 修正2回帰: 循環配列・相互循環・非循環共有参照（DAG）
// ---------------------------------------------------------------------------

test('QA: 自己循環配列・相互循環（配列↔オブジェクト）で循環枝のみ打ち切り既存フィールドを保持する', () => {
  const selfArr = [1];
  selfArr.push(selfArr);

  const arrToObj = [10];
  const objBack = { loop: arrToObj, ok: true };
  arrToObj.push(objBack);

  const normalized = normalizeState({
    speed: { mmPerFrame: 123 },
    timing: { kbg: 3, kmodel: 2, modelOffset: 9 },
    extensions: { keep: 'ok', selfArr, arrToObj },
  });
  assert.equal(normalized.speed.mmPerFrame, 123);
  assert.equal(normalized.timing.kbg, 3);
  assert.equal(normalized.timing.kmodel, 2);
  assert.equal(normalized.timing.modelOffset, 9);
  assert.deepEqual(normalized.extensions, {
    keep: 'ok',
    selfArr: [1],
    arrToObj: [10, { ok: true }],
  });

  const store = createStateStore({
    speed: { mmPerFrame: 123 },
    timing: { kbg: 3, kmodel: 2, modelOffset: 9 },
  });
  const res = store.updateState({ extensions: { keep: 'ok', selfArr, arrToObj } });
  assert.notEqual(res, false);
  assert.equal(store.getState().speed.mmPerFrame, 123);
  assert.equal(store.getState().timing.kbg, 3);
  assert.equal(store.getState().timing.kmodel, 2);
  assert.equal(store.getState().timing.modelOffset, 9);
  assert.deepEqual(store.getState().extensions, {
    keep: 'ok',
    selfArr: [1],
    arrToObj: [10, { ok: true }],
  });
});

test('QA: 非循環の兄弟共有参照（DAG）は seen.delete により欠落せず独立クローンとして複製される', () => {
  const sharedArr = [1, 2];
  const sharedObj = { k: 'v' };
  const state = normalizeState({
    extensions: {
      a1: sharedArr,
      a2: sharedArr,
      o1: sharedObj,
      o2: sharedObj,
      nested: [sharedObj, sharedArr],
    },
  });

  assert.deepEqual(state.extensions, {
    a1: [1, 2],
    a2: [1, 2],
    o1: { k: 'v' },
    o2: { k: 'v' },
    nested: [{ k: 'v' }, [1, 2]],
  });
  // 各コピーは互いに別参照（独立クローン）
  assert.notEqual(state.extensions.a1, state.extensions.a2);
  assert.notEqual(state.extensions.o1, state.extensions.o2);
  assert.notEqual(state.extensions.o1, state.extensions.nested[0]);
  assert.notEqual(state.extensions.a1, state.extensions.nested[1]);

  state.extensions.a1.push(3);
  state.extensions.o1.k = 'changed';
  assert.deepEqual(state.extensions.a2, [1, 2]);
  assert.equal(state.extensions.o2.k, 'v');
});

// ---------------------------------------------------------------------------
// 5. 修正3・4回帰: subscribe 冪等解除・updateState ゲッター例外防御
// ---------------------------------------------------------------------------

test('QA: subscribe の同一関数二重登録で 1 つ目の unsubscribe を複数回呼んでも 2 つ目が維持される', () => {
  const store = createStateStore();
  let calls = 0;
  const listener = () => {
    calls += 1;
  };

  const unsub1 = store.subscribe(listener);
  const unsub2 = store.subscribe(listener);

  store.setKbg(2);
  assert.equal(calls, 2);

  unsub1();
  unsub1();
  store.setKbg(3);
  assert.equal(calls, 3);

  unsub2();
  unsub2();
  store.setKmodel(2);
  assert.equal(calls, 3);
});

test('QA: updateState に例外を投げるゲッター（トップレベル・ネスト・配列内）を渡しても例外ゼロ・既存状態維持・false 返却', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 88, inputUnit: 'px' },
    timing: { kbg: 2, kmodel: 3, modelOffset: 11 },
    view: { showGrid: false, showHud: true },
    extensions: { keep: { n: 1 } },
  });
  const before = store.getState();
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });

  const topHostile = {};
  Object.defineProperty(topHostile, 'timing', {
    get() {
      throw new Error('top boom');
    },
    enumerable: true,
  });

  const nestedViewHostile = {};
  Object.defineProperty(nestedViewHostile, 'showGrid', {
    get() {
      throw new Error('view boom');
    },
    enumerable: true,
  });

  const deepExtHostile = { ok: 1, deep: {} };
  Object.defineProperty(deepExtHostile.deep, 'trap', {
    get() {
      throw new Error('deep ext boom');
    },
    enumerable: true,
  });

  const arrayHostile = [];
  Object.defineProperty(arrayHostile, 0, {
    get() {
      throw new Error('array elem boom');
    },
    enumerable: true,
  });

  const protoTrapProxy = new Proxy(
    {},
    {
      getPrototypeOf() {
        throw new Error('proto boom');
      },
    },
  );

  for (const badPatch of [
    topHostile,
    { view: nestedViewHostile },
    { extensions: deepExtHostile },
    { extensions: { list: arrayHostile } },
    protoTrapProxy,
  ]) {
    assert.doesNotThrow(() => {
      assert.equal(store.updateState(badPatch), false);
    });
    assert.deepEqual(store.getState(), before);
  }
  assert.equal(calls, 0);

  // ストアが引き続き正常に更新可能であること
  const ok = store.updateState({ timing: { modelOffset: 15 } });
  assert.notEqual(ok, false);
  assert.equal(store.getState().timing.modelOffset, 15);
  assert.equal(calls, 1);
});

// ---------------------------------------------------------------------------
// 6. プロトタイプ汚染防御（全エントリポイント）
// ---------------------------------------------------------------------------

test('QA: プロトタイプ汚染ペイロードを全エントリポイントへ投入しても汚染・危険キー残留ゼロ', () => {
  const payload =
    '{"__proto__":{"pollutedRoot":1},"constructor":{"prototype":{"pollutedCtor":1}},' +
    '"extensions":{"__proto__":{"pollutedExt":1},"constructor":{"prototype":{"pollutedExtCtor":1}},' +
    '"nested":{"__proto__":{"pollutedNested":1},"prototype":{"pollutedProto":1},"ok":1},' +
    '"arr":[{"__proto__":{"pollutedArr":1},"constructor":{"prototype":{"pollutedArrCtor":1}},"prototype":{"pollutedArrProto":1},"item":2}]}}';

  const parsed = JSON.parse(payload);
  const nullProtoWithDanger = Object.create(null);
  nullProtoWithDanger.__proto__ = { pollutedNullProto: 1 };
  nullProtoWithDanger.constructor = { prototype: { pollutedNullCtor: 1 } };
  nullProtoWithDanger.prototype = { pollutedNullP: 1 };
  nullProtoWithDanger.safe = 'yes';

  const sNorm = normalizeState(parsed);
  const sDeserStr = deserializeState(payload);
  const sDeserObj = deserializeState(parsed);
  const storeInit = createStateStore(parsed);
  const storeUpd = createStateStore();
  const updRes = storeUpd.updateState({ extensions: parsed.extensions });
  const storeLoadStr = createStateStore();
  const loadStrRes = storeLoadStr.loadJSON(payload);
  const storeLoadObj = createStateStore();
  const loadObjRes = storeLoadObj.loadJSON(parsed);
  const sNullProto = normalizeState({ extensions: nullProtoWithDanger });

  assert.equal(sDeserStr.ok, true);
  assert.equal(sDeserObj.ok, true);
  assert.equal(loadStrRes.ok, true);
  assert.equal(loadObjRes.ok, true);

  for (const key of [
    'pollutedRoot',
    'pollutedCtor',
    'pollutedExt',
    'pollutedExtCtor',
    'pollutedNested',
    'pollutedProto',
    'pollutedArr',
    'pollutedArrCtor',
    'pollutedArrProto',
    'pollutedNullProto',
    'pollutedNullCtor',
    'pollutedNullP',
  ]) {
    assert.equal(({})[key], undefined, `Object.prototype.${key} polluted`);
    assert.equal(Object.prototype[key], undefined, `Object.prototype.${key} polluted`);
  }

  for (const [label, st] of [
    ['normalizeState', sNorm],
    ['deserializeState(string)', sDeserStr.state],
    ['deserializeState(object)', sDeserObj.state],
    ['createStateStore(parsed)', storeInit.getState()],
    ['updateState result', updRes],
    ['updateState store', storeUpd.getState()],
    ['loadJSON(string) result', loadStrRes.state],
    ['loadJSON(string) store', storeLoadStr.getState()],
    ['loadJSON(object) result', loadObjRes.state],
    ['loadJSON(object) store', storeLoadObj.getState()],
  ]) {
    assertNoDangerousOwnKeys(st, label);
    assert.deepEqual(st.extensions, { nested: { ok: 1 }, arr: [{ item: 2 }] }, label);
  }

  assertNoDangerousOwnKeys(sNullProto, 'null-prototype extensions');
  assert.deepEqual(sNullProto.extensions, { safe: 'yes' });
});

// ---------------------------------------------------------------------------
// 7. 不正 JSON 耐性・設計裁定どおりのプレーンオブジェクト受理
// ---------------------------------------------------------------------------

test('QA: 不正 JSON・非オブジェクト入力で例外ゼロ・ok:false・既存ストア状態維持、プレーンオブジェクトは設計どおり受理', () => {
  const store = createStateStore({
    speed: { mmPerFrame: 77, inputUnit: 'px' },
    timing: { kbg: 2, kmodel: 3, modelOffset: 11 },
    view: { showGrid: false, showHud: false },
    extensions: { nested: { keep: true } },
  });
  const before = store.getState();
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });

  const invalidInputs = [
    '{broken',
    '',
    '   ',
    'null',
    '[]',
    '123',
    '"str"',
    'true',
    null,
    undefined,
    [],
    [{}],
    123,
    true,
    Symbol('json'),
    1n,
    () => {},
    new Date(0),
  ];
  for (const bad of invalidInputs) {
    let res;
    assert.doesNotThrow(() => {
      res = store.loadJSON(bad);
    }, `loadJSON(${labelOf(bad)}) threw`);
    assert.equal(res.ok, false, `loadJSON(${labelOf(bad)}) should fail`);
    assert.equal(typeof res.error, 'string');
    assert.deepEqual(store.getState(), before, `loadJSON(${labelOf(bad)}) mutated store`);
  }
  assert.equal(calls, 0);

  // 技術リード裁定: プレーンオブジェクト {} の受理
  const emptyObjRes = deserializeState({});
  assert.equal(emptyObjRes.ok, true);
  assert.deepEqual(emptyObjRes.state, createDefaultState());

  const loadEmptyRes = store.loadJSON({});
  assert.equal(loadEmptyRes.ok, true);
  assert.deepEqual(store.getState(), createDefaultState());
  assert.equal(calls, 1);
});

// ---------------------------------------------------------------------------
// 8. セッター厳密検証・単位相互一貫性・設計裁定クランプ整合
// ---------------------------------------------------------------------------

test('QA: setKbg / setKmodel は 1/2/3 のみ許可し、境界外・小数・非数値をすべて拒否する', () => {
  const store = createStateStore({ timing: { kbg: 2, kmodel: 3 } });
  const before = store.getState();
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });

  const invalidKoma = [
    0,
    -0,
    4,
    -1,
    1.5,
    2.0001,
    '1',
    '2',
    '3',
    '',
    NaN,
    Infinity,
    -Infinity,
    true,
    false,
    null,
    undefined,
    {},
    [],
    Symbol('2'),
    2n,
    new Number(2),
  ];
  for (const bad of invalidKoma) {
    assert.equal(store.setKbg(bad), false, `setKbg(${labelOf(bad)})`);
    assert.equal(store.setKmodel(bad), false, `setKmodel(${labelOf(bad)})`);
    assert.deepEqual(store.getState(), before);
  }
  assert.equal(calls, 0);

  for (const k of VALID_KOMA) {
    assert.equal(store.setKbg(k), true);
    assert.equal(store.getState().timing.kbg, k);
    assert.equal(store.setKmodel(k), true);
    assert.equal(store.getState().timing.kmodel, k);
  }
});

test('QA: setMmPerFrame / setPxPerFrame / setModelOffset の単位整合・0/-0・異常値拒否・設計裁定クランプ', () => {
  const store = createStateStore({ speed: { mmPerFrame: 42 }, timing: { modelOffset: 10 } });

  // 0 と -0 は falsy 誤無視せず +0 反映
  assert.equal(store.setMmPerFrame(0), true);
  assertPositiveZero(store.getState().speed.mmPerFrame);
  assert.equal(store.getState().speed.inputUnit, 'mm');
  assert.equal(store.setMmPerFrame(-0), true);
  assertPositiveZero(store.getState().speed.mmPerFrame);

  assert.equal(store.setPxPerFrame(0), true);
  assertPositiveZero(store.getState().speed.mmPerFrame);
  assert.equal(store.getState().speed.inputUnit, 'px');
  assert.equal(store.setPxPerFrame(-0), true);
  assertPositiveZero(store.getState().speed.mmPerFrame);

  // mm ↔ px 相互一貫性 & 上限クランプ & 設計裁定どおりの負値→0 クランプ
  assert.equal(store.setMmPerFrame(254), true);
  assert.deepEqual(store.getMetrics(), computeSpeedMetricsFromMm(254));
  assert.deepEqual(getDerivedMetrics(store.getState()), store.getMetrics());

  assert.equal(store.setPxPerFrame(960), true);
  assertClose(store.getState().speed.mmPerFrame, pxToMm(960));
  assertClose(store.getMetrics().pxPerFrame, 960);
  assert.equal(store.getState().speed.inputUnit, 'px');

  assert.equal(store.setMmPerFrame(MAX_MM_PER_FRAME + 100), true);
  assert.equal(store.getState().speed.mmPerFrame, MAX_MM_PER_FRAME);
  assert.equal(store.setMmPerFrame(-5), true);
  assertPositiveZero(store.getState().speed.mmPerFrame);

  assert.equal(store.setPxPerFrame(MAX_PX_PER_FRAME + 1000), true);
  assertClose(store.getState().speed.mmPerFrame, MAX_MM_PER_FRAME);
  assert.equal(store.setPxPerFrame(-10), true);
  assertPositiveZero(store.getState().speed.mmPerFrame);
  assert.equal(store.getState().speed.inputUnit, 'px');

  // setModelOffset: 設計裁定どおり Math.trunc + 0..23 クランプ
  assert.equal(store.setModelOffset(3.9), true);
  assert.equal(store.getState().timing.modelOffset, 3);
  assert.equal(store.setModelOffset(-5), true);
  assertPositiveZero(store.getState().timing.modelOffset);
  assert.equal(store.setModelOffset(-0), true);
  assertPositiveZero(store.getState().timing.modelOffset);
  assert.equal(store.setModelOffset(24.9), true);
  assert.equal(store.getState().timing.modelOffset, MAX_MODEL_OFFSET);

  // 非有限・非数値は 3 セッターすべて false で既存状態維持・未通知
  store.setMmPerFrame(42);
  store.setModelOffset(12);
  const before = store.getState();
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });

  const nonFiniteInputs = [
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
    '',
    '5',
    true,
    false,
    {},
    [],
    Symbol('1'),
    5n,
    new Number(5),
    () => 5,
  ];
  for (const bad of nonFiniteInputs) {
    assert.equal(store.setMmPerFrame(bad), false, `setMmPerFrame(${labelOf(bad)})`);
    assert.equal(store.setPxPerFrame(bad), false, `setPxPerFrame(${labelOf(bad)})`);
    assert.equal(store.setModelOffset(bad), false, `setModelOffset(${labelOf(bad)})`);
    assert.deepEqual(store.getState(), before);
  }
  assert.equal(calls, 0);
});
