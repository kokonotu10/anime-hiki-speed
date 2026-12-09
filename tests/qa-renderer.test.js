import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ASSET_VERSION,
  FPS,
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  SPHERE_RADIUS_PX,
  GROUND_Y_PX,
} from '../js/constants.js?v=1.1';

import {
  GRID_MINOR_STEP_PX,
  GRID_MAJOR_STEP_PX,
  computeLoopOffset,
  computeSphereRotationRad,
  renderFrame,
  createRenderer,
} from '../js/renderer.js?v=1.1';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CIRCUMFERENCE_PX = 2 * Math.PI * SPHERE_RADIUS_PX;

function assertPositiveZero(value, label = '') {
  assert.ok(
    Object.is(value, 0),
    `${label ? `${label}: ` : ''}expected +0, got ${Object.is(value, -0) ? '-0' : String(value)}`,
  );
}

/**
 * 状態スタック（save/restore/clip/rotate/style）と全描画コールを追跡するモック 2D コンテキスト。
 * failPredicate(callName, callIndex, args) が true を返すとその呼び出しで例外を投げる。
 */
function createTrackingContext(failPredicate = null) {
  const calls = [];
  let depth = 0;
  let minDepth = 0;
  const stateStack = [];
  const state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textBaseline: 'alphabetic',
    textAlign: 'start',
    clipped: false,
    rotation: 0,
    tx: 0,
    ty: 0,
  };

  let callSeq = 0;
  const checkFail = (name, args) => {
    const seq = callSeq;
    callSeq += 1;
    if (failPredicate && failPredicate(name, seq, args, { ...state, depth })) {
      throw new Error(`Injected failure at ${name}#${seq}`);
    }
  };

  const record = (name, onCall) => (...args) => {
    checkFail(name, args);
    if (onCall) onCall(...args);
    calls.push({
      name,
      args,
      depth,
      state: { ...state },
    });
  };

  const makeGradient = () => {
    const stops = [];
    return {
      stops,
      addColorStop(offset, color) {
        stops.push([offset, color]);
      },
    };
  };

  const ctx = {
    calls,
    getDepth: () => depth,
    getMinDepth: () => minDepth,
    countOf: (name) => calls.filter((c) => c.name === name).length,
    callsOf: (name) => calls.filter((c) => c.name === name),
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
  };

  ctx.save = record('save', () => {
    stateStack.push({ ...state });
    depth += 1;
  });
  ctx.restore = record('restore', () => {
    depth -= 1;
    if (depth < minDepth) minDepth = depth;
    const prev = stateStack.pop();
    if (prev) Object.assign(state, prev);
  });
  ctx.setTransform = record('setTransform', (a, b, c, d, e, f) => {
    if (a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0) {
      state.rotation = 0;
      state.tx = 0;
      state.ty = 0;
    }
  });
  ctx.translate = record('translate', (x, y) => {
    state.tx += x;
    state.ty += y;
  });
  ctx.rotate = record('rotate', (rad) => {
    state.rotation += rad;
  });
  ctx.clip = record('clip', () => {
    state.clipped = true;
  });

  for (const m of [
    'scale', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo',
    'ellipse', 'rect', 'fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect',
    'fillText', 'strokeText',
  ]) {
    ctx[m] = record(m);
  }

  ctx.createLinearGradient = (...args) => {
    checkFail('createLinearGradient', args);
    calls.push({ name: 'createLinearGradient', args, depth, state: { ...state } });
    return makeGradient();
  };
  ctx.createRadialGradient = (...args) => {
    checkFail('createRadialGradient', args);
    calls.push({ name: 'createRadialGradient', args, depth, state: { ...state } });
    return makeGradient();
  };
  ctx.measureText = (text) => {
    checkFail('measureText', [text]);
    calls.push({ name: 'measureText', args: [text], depth, state: { ...state } });
    return { width: String(text).length * 12 };
  };

  return ctx;
}

const INVALID_NUMBERS = [
  NaN,
  Infinity,
  -Infinity,
  '0',
  '120',
  '',
  null,
  undefined,
  true,
  false,
  {},
  [],
  [10],
  new Number(10),
  { valueOf: () => 10 },
  { [Symbol.toPrimitive]: () => 10 },
  Symbol('10'),
  10n,
  () => 10,
];

// ---------------------------------------------------------------------------
// 1. ESM キャッシュ規約・ブラウザ互換性（Node 固有 API 非依存）
// ---------------------------------------------------------------------------

test('QA: renderer.js は相対パス＋?v=ASSET_VERSION で import し Node 固有 API に依存しない', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'js', 'renderer.js'), 'utf8');
  const escapedVersion = ASSET_VERSION.replace('.', '\\.');

  assert.match(
    src,
    new RegExp(`from\\s+['"]\\.\\/constants\\.js\\?v=${escapedVersion}['"]`),
    'constants.js の import に ?v=<ASSET_VERSION> が必須',
  );
  assert.match(
    src,
    new RegExp(`from\\s+['"]\\.\\/units\\.js\\?v=${escapedVersion}['"]`),
    'units.js の import に ?v=<ASSET_VERSION> が必須',
  );
  assert.doesNotMatch(src, /['"]node:/, 'node: 組み込みモジュールへの依存禁止');
  assert.doesNotMatch(src, /\brequire\s*\(/, 'CommonJS require 禁止');
  assert.doesNotMatch(src, /\bprocess\./, 'process 依存禁止');
  assert.doesNotMatch(src, /\bBuffer\b/, 'Buffer 依存禁止');
  assert.doesNotMatch(src, /https?:\/\//, '外部 URL / CDN 参照禁止');
});

// ---------------------------------------------------------------------------
// 2. computeLoopOffset の境界値・極小負値・巨大距離・異常入力
// ---------------------------------------------------------------------------

test('QA: computeLoopOffset は極小負値（-1e-16 等）でも periodPx に到達せず [0, periodPx) かつ +0', () => {
  const tinyNegatives = [-1e-16, -1e-17, -1e-20, -Number.EPSILON, -Number.MIN_VALUE, -0];
  const periods = [GRID_MINOR_STEP_PX, GRID_MAJOR_STEP_PX, CIRCUMFERENCE_PX, 1, 0.1, 0.001];

  for (const d of tinyNegatives) {
    for (const p of periods) {
      const v = computeLoopOffset(d, p);
      assert.ok(Number.isFinite(v), `non-finite for d=${d}, p=${p}`);
      assert.ok(v >= 0 && v < p, `out of [0, ${p}) for d=${d}: got ${v}`);
      assert.ok(!Object.is(v, -0), `got -0 for d=${d}, p=${p}`);
    }
  }
  assertPositiveZero(computeLoopOffset(-1e-16, 120), '-1e-16 mod 120');
  assertPositiveZero(computeLoopOffset(-1e-16, 480), '-1e-16 mod 480');
  assertPositiveZero(computeLoopOffset(-0, 120), '-0 mod 120');
});

test('QA: computeLoopOffset は巨大距離（1e9 / 1e12 / MAX_SAFE_INTEGER / MAX_VALUE）と負距離で安全', () => {
  const hugeDistances = [
    1e9,
    -1e9,
    1e12,
    -1e12,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
  ];
  for (const d of hugeDistances) {
    for (const p of [GRID_MINOR_STEP_PX, GRID_MAJOR_STEP_PX, CIRCUMFERENCE_PX]) {
      const v = computeLoopOffset(d, p);
      assert.ok(Number.isFinite(v), `non-finite for d=${d}, p=${p}`);
      assert.ok(v >= 0 && v < p, `out of [0, ${p}) for d=${d}: got ${v}`);
      assert.ok(!Object.is(v, -0), `got -0 for d=${d}, p=${p}`);
    }
  }

  // (distance % period) + period が Infinity に溢れる極端ケースも NaN を返さず +0
  assertPositiveZero(computeLoopOffset(Number.MAX_VALUE * 0.75, Number.MAX_VALUE));
});

test('QA: computeLoopOffset は periodPx <= 0・非有限・非数値で例外を出さず +0', () => {
  for (const bad of INVALID_NUMBERS) {
    assertPositiveZero(computeLoopOffset(bad, 120), `d=${String(bad)}`);
    assertPositiveZero(computeLoopOffset(10, bad), `p=${String(bad)}`);
  }
  for (const badPeriod of [0, -0, -1e-16, -1, -120, -Number.MAX_VALUE]) {
    assertPositiveZero(computeLoopOffset(50, badPeriod), `p=${badPeriod}`);
  }
});

// ---------------------------------------------------------------------------
// 3. computeSphereRotationRad の物理式・1回転・異常値・オーバーフロー
// ---------------------------------------------------------------------------

test('QA: computeSphereRotationRad は滑りなし転がり角 (modelFrame * pxPerFrame) / radiusPx に一致', () => {
  assert.equal(computeSphereRotationRad(1, CIRCUMFERENCE_PX), 2 * Math.PI);
  assert.equal(computeSphereRotationRad(1, CIRCUMFERENCE_PX, SPHERE_RADIUS_PX), 2 * Math.PI);
  assert.ok(Math.abs(computeSphereRotationRad(10, CIRCUMFERENCE_PX / 10) - 2 * Math.PI) < 1e-12);
  assert.ok(Math.abs(computeSphereRotationRad(7, CIRCUMFERENCE_PX) - 14 * Math.PI) < 1e-11);

  assertPositiveZero(computeSphereRotationRad(-0, 50));
  assertPositiveZero(computeSphereRotationRad(10, -0));
  assertPositiveZero(computeSphereRotationRad(1e308, 1e308, SPHERE_RADIUS_PX));
  assertPositiveZero(computeSphereRotationRad(1, 1e308, 1e-308));
});

test('QA: computeSphereRotationRad は負値・半径<=0・非有限・非数値で例外を出さず +0（radiusPx 省略/undefined は既定半径）', () => {
  assert.equal(computeSphereRotationRad(10, 10, undefined), (10 * 10) / SPHERE_RADIUS_PX);
  for (const bad of INVALID_NUMBERS) {
    assertPositiveZero(computeSphereRotationRad(bad, 10), `frame=${String(bad)}`);
    assertPositiveZero(computeSphereRotationRad(10, bad), `px=${String(bad)}`);
    if (bad !== undefined) {
      assertPositiveZero(computeSphereRotationRad(10, 10, bad), `r=${String(bad)}`);
    }
  }
  for (const neg of [-Number.MIN_VALUE, -1e-12, -1, -100]) {
    assertPositiveZero(computeSphereRotationRad(neg, 10));
    assertPositiveZero(computeSphereRotationRad(10, neg));
    assertPositiveZero(computeSphereRotationRad(10, 10, neg));
  }
  assertPositiveZero(computeSphereRotationRad(10, 10, 0));
  assertPositiveZero(computeSphereRotationRad(10, 10, -0));
});

// ---------------------------------------------------------------------------
// 4. スクロール方向・時計回り回転・マイルストーン同期・bg/model 独立性
// ---------------------------------------------------------------------------

function extractVerticalLineXs(ctx, predicate) {
  const xs = [];
  for (let i = 0; i < ctx.calls.length - 1; i += 1) {
    const a = ctx.calls[i];
    const b = ctx.calls[i + 1];
    if (a.name === 'moveTo' && b.name === 'lineTo' && a.args[0] === b.args[0]) {
      if (predicate(a, b)) xs.push(a.args[0]);
    }
  }
  return xs;
}

test('QA: 背景グリッド・接地ハッチ・マイルストーン線は bgFrame 増加で左方向（X減少）へスクロールする', () => {
  const ctx0 = createTrackingContext();
  const ctx1 = createTrackingContext();
  renderFrame(ctx0, { bgFrame: 0, modelFrame: 0, pxPerFrame: 25, showHud: false });
  renderFrame(ctx1, { bgFrame: 1, modelFrame: 0, pxPerFrame: 25, showHud: false });

  const minor0 = extractVerticalLineXs(ctx0, (a, b) => a.args[1] === 0 && b.args[1] === GROUND_Y_PX && a.state.lineWidth === 2);
  const minor1 = extractVerticalLineXs(ctx1, (a, b) => a.args[1] === 0 && b.args[1] === GROUND_Y_PX && a.state.lineWidth === 2);
  assert.ok(minor0.length > 0 && minor1.length > 0);
  // 各グリッド線が 25px 左へ移動している
  assert.equal(minor1[0], minor0[0] - 25);

  const major0 = extractVerticalLineXs(ctx0, (a, b) => a.args[1] === 0 && b.args[1] === GROUND_Y_PX && a.state.lineWidth === 4);
  const major1 = extractVerticalLineXs(ctx1, (a, b) => a.args[1] === 0 && b.args[1] === GROUND_Y_PX && a.state.lineWidth === 4);
  assert.ok(major0.length > 0 && major1.length > 0);
  assert.equal(major1[0], major0[0] - 25);

  const mile0 = extractVerticalLineXs(ctx0, (a, b) => a.args[1] === GROUND_Y_PX - 28 && b.args[1] === GROUND_Y_PX + 72);
  const mile1 = extractVerticalLineXs(ctx1, (a, b) => a.args[1] === GROUND_Y_PX - 28 && b.args[1] === GROUND_Y_PX + 72);
  assert.ok(mile0.length > 0 && mile1.length > 0);
  assert.ok(Math.abs((mile1[0] - mile0[0]) - (-25)) < 1e-9);
});

test('QA: 球は時計回り（rotate(+angle)）に転がり、k*2πr ごとにマイルストーン線と接地点マーカーが同期する', () => {
  for (const k of [0, 1, 2, 5, 20]) {
    const ctx = createTrackingContext();
    const pxPerFrame = CIRCUMFERENCE_PX / 4; // 4 フレームでちょうど 1 回転
    const frame = k * 4;
    const summary = renderFrame(ctx, {
      frame,
      bgFrame: frame,
      modelFrame: frame,
      pxPerFrame,
      kbg: 1,
      kmodel: 1,
      modelOffset: 0,
      showHud: false,
    });

    // 回転角は正（時計回り）で 2π の整数倍
    const expectedAngle = k * 2 * Math.PI;
    assert.ok(summary.sphereAngleRad >= 0);
    assert.ok(Math.abs(summary.sphereAngleRad - expectedAngle) < 1e-10);
    const mod2Pi = computeLoopOffset(summary.sphereAngleRad, 2 * Math.PI);
    assert.ok(mod2Pi < 1e-10 || Math.abs(mod2Pi - 2 * Math.PI) < 1e-10, `angle mod 2π=${mod2Pi}`);

    // rotate(+angle) が 1 回だけ呼ばれる
    const rotates = ctx.callsOf('rotate');
    assert.equal(rotates.length, 1);
    assert.equal(rotates[0].args[0], summary.sphereAngleRad);

    // マイルストーン線の 1 本が球の接地点真下（sphereCenterX）に一致
    const mileXs = extractVerticalLineXs(
      ctx,
      (a, b) => a.args[1] === GROUND_Y_PX - 28 && b.args[1] === GROUND_Y_PX + 72,
    );
    assert.ok(
      mileXs.some((x) => Math.abs(x - summary.sphereCenterX) < 1e-9),
      `k=${k}: milestone line not aligned with sphereCenterX=${summary.sphereCenterX}, got ${JSON.stringify(mileXs)}`,
    );

    // アクセントマーカーがローカル座標 (0, +r*0.66)＝角度 0 で真下（接地点側）に描かれる
    const accentArcs = ctx
      .callsOf('arc')
      .filter((c) => c.state.clipped && c.args[0] === 0 && c.args[1] > 0 && Math.abs(c.args[1] - SPHERE_RADIUS_PX * 0.66) < 1e-9);
    assert.equal(accentArcs.length, 1, 'アクセントマーカーが真下(接地点側)に描かれていない');
  }
});

test('QA: bgFrame と modelFrame は互いに完全独立して描画に反映される', () => {
  const ctxA = createTrackingContext();
  const ctxB = createTrackingContext();
  const a = renderFrame(ctxA, { bgFrame: 10, modelFrame: 2, pxPerFrame: 37.5, showHud: false });
  const b = renderFrame(ctxB, { bgFrame: 10, modelFrame: 99, pxPerFrame: 37.5, showHud: false });

  // modelFrame の変更は背景・マイルストーンに一切影響しない
  assert.equal(a.bgOffsetMinorPx, b.bgOffsetMinorPx);
  assert.equal(a.bgOffsetMajorPx, b.bgOffsetMajorPx);
  const gridA = extractVerticalLineXs(ctxA, (x, y) => x.args[1] === 0 && y.args[1] === GROUND_Y_PX);
  const gridB = extractVerticalLineXs(ctxB, (x, y) => x.args[1] === 0 && y.args[1] === GROUND_Y_PX);
  assert.deepEqual(gridA, gridB);
  assert.notEqual(a.sphereAngleRad, b.sphereAngleRad);

  const ctxC = createTrackingContext();
  const c = renderFrame(ctxC, { bgFrame: 55, modelFrame: 2, pxPerFrame: 37.5, showHud: false });
  // bgFrame の変更は球回転に一切影響しない
  assert.equal(a.sphereAngleRad, c.sphereAngleRad);
  assert.equal(ctxA.callsOf('rotate')[0].args[0], ctxC.callsOf('rotate')[0].args[0]);
});

// ---------------------------------------------------------------------------
// 5. 接地・クリップ/回転の隔離・例外発生時の save/restore 釣り合い
// ---------------------------------------------------------------------------

test('QA: 球体は地面ラインに接地し、clip/rotate がシェーディング・輪郭・接地影・HUD へ漏れない', () => {
  const ctx = createTrackingContext();
  const s = renderFrame(ctx, { bgFrame: 3, modelFrame: 7, pxPerFrame: 40, showGrid: true, showHud: true });

  // 接地
  assert.equal(s.sphereCenterY + SPHERE_RADIUS_PX, GROUND_Y_PX);

  // 接地影（ellipse）は clip=false, rotation=0 で描かれる
  const ellipses = ctx.callsOf('ellipse');
  assert.ok(ellipses.length >= 1);
  for (const e of ellipses) {
    assert.equal(e.state.clipped, false, '接地影に clip が漏れている');
    assert.equal(e.state.rotation, 0, '接地影に rotate が漏れている');
  }

  // シェーディング（createRadialGradient）は回転していない（rotation === 0）
  const radials = ctx.callsOf('createRadialGradient');
  assert.ok(radials.length >= 1);
  for (const r of radials) {
    assert.equal(r.state.rotation, 0, 'シェーディングに rotate が漏れている');
  }

  // 球体輪郭線（cx, cy, radius の arc 後の stroke）は clip=false, rotation=0
  const outlineArcs = ctx
    .callsOf('arc')
    .filter(
      (c) =>
        c.args[0] === s.sphereCenterX &&
        c.args[1] === s.sphereCenterY &&
        c.args[2] === SPHERE_RADIUS_PX &&
        c.state.clipped === false &&
        c.state.rotation === 0,
    );
  // clip 用 2 回 + 輪郭用 1 回 = 計 3 回、いずれも外側の未クリップ・未回転状態
  assert.ok(outlineArcs.length >= 3);

  // HUD テキストはすべて clip=false, rotation=0 で描かれる
  const texts = ctx.callsOf('fillText');
  assert.ok(texts.length > 0);
  for (const t of texts) {
    assert.equal(t.state.clipped, false, 'HUD に clip が漏れている');
    assert.equal(t.state.rotation, 0, 'HUD に rotate が漏れている');
  }
});

test('QA: 描画途中で例外が投げられても ctx.save() と ctx.restore() の回数が必ず一致する', () => {
  // 描画各ステージの代表的なメソッドで例外を発生させる
  const injectionPoints = [
    { label: 'drawBackground(createLinearGradient)', match: (name) => name === 'createLinearGradient' },
    { label: 'drawBackground(fillRect)', match: (name) => name === 'fillRect' },
    { label: 'drawGround(stroke)', match: (name, _seq, _args, st) => name === 'stroke' && st.lineWidth === 6 },
    { label: 'drawSphere(ellipse)', match: (name) => name === 'ellipse' },
    { label: 'drawSphere(rotate)', match: (name) => name === 'rotate' },
    { label: 'drawSphere(createRadialGradient)', match: (name) => name === 'createRadialGradient' },
    { label: 'drawSphere(outline stroke)', match: (name, _seq, _args, st) => name === 'stroke' && st.strokeStyle === '#05070a' && !st.clipped },
    { label: 'drawHud(measureText)', match: (name) => name === 'measureText' },
    { label: 'drawHud(fillText)', match: (name) => name === 'fillText' },
  ];

  const failures = [];
  for (const { label, match } of injectionPoints) {
    const ctx = createTrackingContext(match);
    assert.throws(
      () => renderFrame(ctx, { bgFrame: 5, modelFrame: 5, pxPerFrame: 30, showGrid: true, showHud: true }),
      /Injected failure/,
      `${label}: 例外が伝播すること`,
    );
    const saves = ctx.countOf('save');
    const restores = ctx.countOf('restore');
    const depth = ctx.getDepth();
    if (saves !== restores || depth !== 0 || ctx.getMinDepth() < 0) {
      failures.push(`${label}: save=${saves}, restore=${restores}, depth=${depth}`);
    }
  }
  assert.deepEqual(failures, [], `例外発生時に save/restore が不一致:\n${failures.join('\n')}`);
});

// ---------------------------------------------------------------------------
// 6. 不正 params・HUD 非 NaN/Infinity/undefined 保証・戻り値サマリ整合性
// ---------------------------------------------------------------------------

test('QA: params が欠損・プリミティブ・不正型・異常値を含んでも例外を出さず HUD に NaN/Infinity/undefined を出さない', () => {
  for (const badParams of [
    undefined,
    null,
    0,
    'invalid',
    true,
    [],
    {},
    {
      frame: NaN,
      bgFrame: -Infinity,
      modelFrame: Infinity,
      mmPerFrame: 1e308,
      pxPerFrame: -1e308,
      screensPerSec: NaN,
      kbg: Symbol('kbg'),
      kmodel: 2n,
      modelOffset: {},
      isPlaying: 'yes',
      width: -100,
      height: 0,
    },
    {
      frame: -0,
      bgFrame: -0,
      modelFrame: -0,
      mmPerFrame: -0,
      pxPerFrame: -0,
      screensPerSec: -0,
      kbg: -0,
      kmodel: -0,
      modelOffset: -0.4,
    },
  ]) {
    const ctx = createTrackingContext();
    let summary;
    assert.doesNotThrow(() => {
      summary = renderFrame(ctx, badParams);
    });
    assert.ok(summary !== null);
    for (const [k, v] of Object.entries(summary)) {
      assert.ok(Number.isFinite(v), `summary.${k} must be finite, got ${v}`);
    }
    const hudText = ctx.callsOf('fillText').map((c) => c.args[0]).join('\n');
    assert.ok(hudText.includes(`${FPS}fps`));
    assert.doesNotMatch(hudText, /NaN|Infinity|undefined|null/);
    assert.doesNotMatch(hudText, /-0(?:\.0+)?\b/, `HUD に -0 が含まれている:\n${hudText}`);

    for (const call of ctx.calls) {
      for (const arg of call.args) {
        if (typeof arg === 'number') {
          assert.ok(Number.isFinite(arg), `${call.name} received non-finite arg ${arg}`);
        }
      }
    }
  }
});

test('QA: renderFrame の戻り値サマリが実際の描画オフセット・角度・中心座標と一致する', () => {
  const ctx = createTrackingContext();
  const summary = renderFrame(ctx, {
    width: 1600,
    height: 900,
    bgFrame: 17,
    modelFrame: 11,
    pxPerFrame: 31.5,
    showGrid: true,
    showHud: false,
  });

  const expectedDist = 17 * 31.5;
  assert.equal(summary.bgOffsetMinorPx, computeLoopOffset(expectedDist, GRID_MINOR_STEP_PX));
  assert.equal(summary.bgOffsetMajorPx, computeLoopOffset(expectedDist, GRID_MAJOR_STEP_PX));
  assert.equal(summary.sphereAngleRad, computeSphereRotationRad(11, 31.5, SPHERE_RADIUS_PX));
  assert.equal(summary.sphereCenterX, 800);
  assert.equal(summary.sphereCenterY, GROUND_Y_PX - SPHERE_RADIUS_PX);

  const minorXs = extractVerticalLineXs(ctx, (a, b) => a.args[1] === 0 && b.args[1] === GROUND_Y_PX && a.state.lineWidth === 2);
  const majorXs = extractVerticalLineXs(ctx, (a, b) => a.args[1] === 0 && b.args[1] === GROUND_Y_PX && a.state.lineWidth === 4);
  assert.equal(minorXs[0], -summary.bgOffsetMinorPx);
  assert.equal(majorXs[0], -summary.bgOffsetMajorPx);
  assert.equal(ctx.callsOf('rotate')[0].args[0], summary.sphereAngleRad);
});

// ---------------------------------------------------------------------------
// 7. createRenderer 異常系・解像度保証
// ---------------------------------------------------------------------------

test('QA: createRenderer は canvas=null / undefined / getContext 欠損 / null 返却で落ちず、正常時は 1920x1080 を設定', () => {
  for (const badCanvas of [null, undefined, {}, { width: 100, height: 100, getContext: () => null }]) {
    const r = createRenderer(badCanvas);
    assert.equal(typeof r.render, 'function');
    assert.equal(typeof r.getContext, 'function');
    assert.equal(r.getContext(), null);
    assert.equal(r.render({ bgFrame: 1, modelFrame: 1, pxPerFrame: 10 }), null);
  }

  // 既に 1920x1080 の canvas に対して不要な width/height 再代入をしない
  let widthSets = 0;
  let heightSets = 0;
  const ctx = createTrackingContext();
  const alreadySizedCanvas = {
    get width() { return CANVAS_WIDTH_PX; },
    set width(_) { widthSets += 1; },
    get height() { return CANVAS_HEIGHT_PX; },
    set height(_) { heightSets += 1; },
    getContext: (type) => (type === '2d' ? ctx : null),
  };
  const r2 = createRenderer(alreadySizedCanvas);
  assert.equal(widthSets, 0);
  assert.equal(heightSets, 0);
  assert.equal(r2.getContext(), ctx);
  const s = r2.render({ bgFrame: 0, modelFrame: 0, pxPerFrame: 0 });
  assert.equal(s.sphereCenterX, CANVAS_WIDTH_PX * 0.5);
  assert.equal(s.sphereCenterY, GROUND_Y_PX - SPHERE_RADIUS_PX);
});
