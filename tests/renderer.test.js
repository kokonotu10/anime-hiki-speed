import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  SPHERE_RADIUS_PX,
  GROUND_Y_PX,
} from '../js/constants.js?v=1.0';

import {
  GRID_MINOR_STEP_PX,
  GRID_MAJOR_STEP_PX,
  computeLoopOffset,
  computeSphereRotationRad,
  renderFrame,
  createRenderer,
} from '../js/renderer.js?v=1.0';

/**
 * Canvas 2D コンテキストのモック。呼ばれたメソッドとプロパティ代入をすべて記録する。
 */
function createMockContext({ failOn = null, failAt = 0 } = {}) {
  const calls = [];
  const seen = {};
  // failOn の failAt 回目の呼び出しで例外を投げる（例外安全テスト用）
  const track = (name, args) => {
    calls.push({ name, args });
    seen[name] = (seen[name] ?? 0) + 1;
    if (name === failOn && seen[name] === failAt) {
      throw new Error(`injected failure: ${name} #${failAt}`);
    }
  };
  const record = (name) => (...args) => {
    track(name, args);
  };
  const gradient = () => {
    const g = { stops: [] };
    g.addColorStop = (offset, color) => g.stops.push([offset, color]);
    return g;
  };
  const methods = [
    'save', 'restore', 'setTransform', 'translate', 'rotate', 'scale',
    'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'ellipse', 'rect',
    'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText',
  ];
  const ctx = { calls };
  for (const m of methods) ctx[m] = record(m);
  ctx.createLinearGradient = (...args) => {
    track('createLinearGradient', args);
    return gradient();
  };
  ctx.createRadialGradient = (...args) => {
    track('createRadialGradient', args);
    return gradient();
  };
  ctx.measureText = (text) => {
    track('measureText', [text]);
    return { width: String(text).length * 12 };
  };
  return ctx;
}

const count = (ctx, name) => ctx.calls.filter((c) => c.name === name).length;
const callsOf = (ctx, name) => ctx.calls.filter((c) => c.name === name);

// ---------------------------------------------------------------------------
// 定数
// ---------------------------------------------------------------------------

test('グリッド間隔の定数', () => {
  assert.equal(GRID_MINOR_STEP_PX, 120);
  assert.equal(GRID_MAJOR_STEP_PX, 480);
  assert.equal(CANVAS_WIDTH_PX / GRID_MINOR_STEP_PX, 16);
  assert.equal(CANVAS_WIDTH_PX / GRID_MAJOR_STEP_PX, 4);
});

// ---------------------------------------------------------------------------
// computeLoopOffset
// ---------------------------------------------------------------------------

test('computeLoopOffset: 0 と通常値', () => {
  assert.equal(computeLoopOffset(0, 120), 0);
  assert.ok(Object.is(computeLoopOffset(0, 120), 0));
  assert.ok(Object.is(computeLoopOffset(-0, 120), 0));
  assert.equal(computeLoopOffset(50, 120), 50);
  assert.equal(computeLoopOffset(130, 120), 10);
  assert.equal(computeLoopOffset(500, 480), 20);
});

test('computeLoopOffset: 周期ちょうどと整数倍は 0', () => {
  assert.ok(Object.is(computeLoopOffset(120, 120), 0));
  assert.ok(Object.is(computeLoopOffset(480 * 7, 480), 0));
  assert.ok(Object.is(computeLoopOffset(-120, 120), 0));
});

test('computeLoopOffset: 負値は正の範囲に折り返す', () => {
  assert.equal(computeLoopOffset(-10, 120), 110);
  assert.equal(computeLoopOffset(-130, 120), 110);
  assert.equal(computeLoopOffset(-1, 480), 479);
});

test('computeLoopOffset: 浮動小数点で period に丸まる端ケースは 0', () => {
  const v = computeLoopOffset(-1e-20, 120);
  assert.ok(v >= 0 && v < 120);
  assert.ok(Object.is(v, 0));
});

test('computeLoopOffset: 巨大距離（100万px超）でもズレない', () => {
  assert.equal(computeLoopOffset(1_000_000, 120), 1_000_000 - 120 * 8333);
  assert.equal(computeLoopOffset(1_000_000 * 480 + 37, 480), 37);
  // 100万フレーム超 × 小数 px/コマ でも範囲内・有限
  const px = 37.795275590551185;
  for (const frame of [1_000_000, 1_234_567, 9_999_999]) {
    for (const period of [GRID_MINOR_STEP_PX, GRID_MAJOR_STEP_PX]) {
      const v = computeLoopOffset(frame * px, period);
      assert.ok(Number.isFinite(v));
      assert.ok(v >= 0 && v < period, `${frame} ${period} -> ${v}`);
    }
  }
  // 1フレーム進めたときの差分が pxPerFrame と一致（継ぎ目なし）
  const a = computeLoopOffset(2_000_000 * 10, 120);
  const b = computeLoopOffset(2_000_001 * 10, 120);
  assert.equal(computeLoopOffset(b - a, 120), 10);
});

test('computeLoopOffset: 異常値は 0', () => {
  for (const [d, p] of [
    [NaN, 120], [Infinity, 120], [-Infinity, 120], [10, NaN], [10, Infinity],
    [10, 0], [10, -120], ['10', 120], [10, '120'], [null, 120], [undefined, 120], [10, undefined],
  ]) {
    assert.ok(Object.is(computeLoopOffset(d, p), 0), `${String(d)}, ${String(p)}`);
  }
});

test('computeLoopOffset: 常に [0, periodPx) に収まる', () => {
  for (let i = -2000; i <= 2000; i += 7) {
    for (const period of [1, 0.1, 120, 480, 603.1857894892403]) {
      const v = computeLoopOffset(i * 0.37 + 0.001, period);
      assert.ok(v >= 0 && v < period, `${i} ${period} -> ${v}`);
    }
  }
});

// ---------------------------------------------------------------------------
// computeSphereRotationRad
// ---------------------------------------------------------------------------

test('computeSphereRotationRad: 円周ぶん転がるとちょうど 1 回転', () => {
  const r = SPHERE_RADIUS_PX;
  const circumference = 2 * Math.PI * r;
  assert.equal(computeSphereRotationRad(1, circumference, r), 2 * Math.PI);
  assert.equal(computeSphereRotationRad(1, circumference), 2 * Math.PI);
  // 4 フレーム × 円周/4
  assert.ok(Math.abs(computeSphereRotationRad(4, circumference / 4, r) - 2 * Math.PI) < 1e-12);
});

test('computeSphereRotationRad: 通常値と既定半径', () => {
  assert.equal(computeSphereRotationRad(10, 9.6), (10 * 9.6) / SPHERE_RADIUS_PX);
  assert.equal(computeSphereRotationRad(3, 50, 25), 6);
  assert.ok(Object.is(computeSphereRotationRad(0, 50), 0));
  assert.ok(Object.is(computeSphereRotationRad(10, 0), 0));
});

test('computeSphereRotationRad: 異常値は 0', () => {
  for (const args of [
    [NaN, 10], [Infinity, 10], [-1, 10], [10, NaN], [10, -1], [10, Infinity],
    [10, 10, 0], [10, 10, -5], [10, 10, NaN], [10, 10, Infinity], ['1', 10], [1, '10'], [null, 10],
  ]) {
    assert.ok(Object.is(computeSphereRotationRad(...args), 0), args.map(String).join(','));
  }
});

// ---------------------------------------------------------------------------
// renderFrame
// ---------------------------------------------------------------------------

test('renderFrame: ctx が null / undefined なら安全に終了', () => {
  assert.doesNotThrow(() => renderFrame(null, { bgFrame: 1 }));
  assert.doesNotThrow(() => renderFrame(undefined));
  assert.equal(renderFrame(null), null);
});

test('renderFrame: 既定値でサマリを返す', () => {
  const ctx = createMockContext();
  const summary = renderFrame(ctx);
  assert.deepEqual(summary, {
    bgOffsetMinorPx: 0,
    bgOffsetMajorPx: 0,
    sphereAngleRad: 0,
    sphereCenterX: CANVAS_WIDTH_PX * 0.5,
    sphereCenterY: GROUND_Y_PX - SPHERE_RADIUS_PX,
  });
});

test('renderFrame: bgFrame の変化で背景オフセットだけが変わる', () => {
  const base = { modelFrame: 5, pxPerFrame: 50 };
  const a = renderFrame(createMockContext(), { ...base, bgFrame: 1 });
  const b = renderFrame(createMockContext(), { ...base, bgFrame: 2 });
  assert.equal(a.bgOffsetMinorPx, 50);
  assert.equal(b.bgOffsetMinorPx, 100);
  assert.equal(a.bgOffsetMajorPx, 50);
  assert.equal(b.bgOffsetMajorPx, 100);
  assert.notEqual(a.bgOffsetMinorPx, b.bgOffsetMinorPx);
  assert.equal(a.sphereAngleRad, b.sphereAngleRad);
});

test('renderFrame: 背景距離は bgFrame * pxPerFrame からモジュララップ', () => {
  const s = renderFrame(createMockContext(), { bgFrame: 1_000_003, pxPerFrame: 7 });
  assert.equal(s.bgOffsetMinorPx, computeLoopOffset(1_000_003 * 7, GRID_MINOR_STEP_PX));
  assert.equal(s.bgOffsetMajorPx, computeLoopOffset(1_000_003 * 7, GRID_MAJOR_STEP_PX));
  assert.ok(s.bgOffsetMinorPx >= 0 && s.bgOffsetMinorPx < GRID_MINOR_STEP_PX);
  assert.ok(s.bgOffsetMajorPx >= 0 && s.bgOffsetMajorPx < GRID_MAJOR_STEP_PX);
});

test('renderFrame: modelFrame の変化で球の角度だけが変わり rotate が呼ばれる', () => {
  const base = { bgFrame: 3, pxPerFrame: 40 };
  const ctxA = createMockContext();
  const ctxB = createMockContext();
  const a = renderFrame(ctxA, { ...base, modelFrame: 1 });
  const b = renderFrame(ctxB, { ...base, modelFrame: 2 });
  assert.equal(a.sphereAngleRad, computeSphereRotationRad(1, 40));
  assert.equal(b.sphereAngleRad, computeSphereRotationRad(2, 40));
  assert.notEqual(a.sphereAngleRad, b.sphereAngleRad);
  assert.equal(a.bgOffsetMinorPx, b.bgOffsetMinorPx);
  assert.equal(a.bgOffsetMajorPx, b.bgOffsetMajorPx);
  assert.ok(callsOf(ctxA, 'rotate').some((c) => c.args[0] === a.sphereAngleRad));
  assert.ok(callsOf(ctxB, 'rotate').some((c) => c.args[0] === b.sphereAngleRad));
});

test('renderFrame: 球の中心は地面に接地する位置', () => {
  const s = renderFrame(createMockContext(), { width: 1000 });
  assert.equal(s.sphereCenterX, 500);
  assert.equal(s.sphereCenterY + SPHERE_RADIUS_PX, GROUND_Y_PX);
});

test('renderFrame: save と restore の回数が完全に一致', () => {
  for (const params of [
    {},
    { showGrid: false },
    { showHud: false },
    { showGrid: false, showHud: false },
    { bgFrame: 12345, modelFrame: 999, pxPerFrame: 33.3, isPlaying: true, kbg: 2, kmodel: 3, modelOffset: 1 },
  ]) {
    const ctx = createMockContext();
    renderFrame(ctx, params);
    assert.ok(count(ctx, 'save') > 0);
    assert.equal(count(ctx, 'save'), count(ctx, 'restore'), JSON.stringify(params));
    // 途中で restore が save を上回らない
    let depth = 0;
    for (const c of ctx.calls) {
      if (c.name === 'save') depth += 1;
      if (c.name === 'restore') depth -= 1;
      assert.ok(depth >= 0);
    }
    assert.equal(depth, 0);
  }
});

test('renderFrame: 球体内部が円クリップされ、その中で rotate される', () => {
  const ctx = createMockContext();
  const s = renderFrame(ctx, { modelFrame: 4, pxPerFrame: 20 });
  const clipIndex = ctx.calls.findIndex((c) => c.name === 'clip');
  const rotateIndex = ctx.calls.findIndex((c) => c.name === 'rotate' && c.args[0] === s.sphereAngleRad);
  assert.ok(clipIndex >= 0, 'clip が呼ばれていない');
  assert.ok(rotateIndex > clipIndex, 'clip の後に rotate される');
  const clipArc = ctx.calls
    .slice(0, clipIndex)
    .reverse()
    .find((c) => c.name === 'arc');
  assert.deepEqual(clipArc.args.slice(0, 3), [s.sphereCenterX, s.sphereCenterY, SPHERE_RADIUS_PX]);
  // 接地影（楕円）とシェーディングのグラデーション
  assert.ok(count(ctx, 'ellipse') >= 1);
  assert.ok(count(ctx, 'createRadialGradient') >= 1);
});

test('renderFrame: showGrid: false でグリッド線が減る', () => {
  const on = createMockContext();
  const off = createMockContext();
  renderFrame(on, { showHud: false });
  renderFrame(off, { showHud: false, showGrid: false });
  assert.ok(count(on, 'lineTo') > count(off, 'lineTo'));
  // 地面ラインは showGrid に関係なく描かれる
  assert.ok(
    callsOf(off, 'lineTo').some((c) => c.args[1] === GROUND_Y_PX),
    '地面ラインが描かれていない',
  );
});

test('renderFrame: showHud の切替で HUD テキストが出る / 出ない', () => {
  const on = createMockContext();
  const off = createMockContext();
  renderFrame(on, { mmPerFrame: 5, pxPerFrame: 37.8, screensPerSec: 0.47, bgFrame: 12, modelFrame: 10 });
  renderFrame(off, { showHud: false });
  assert.ok(count(on, 'fillText') > 0);
  assert.equal(count(off, 'fillText'), 0);
  const text = callsOf(on, 'fillText').map((c) => c.args[0]).join('\n');
  assert.match(text, /24fps/);
  assert.match(text, /5\.00mm\/コマ/);
  assert.match(text, /37\.80px\/コマ/);
  assert.match(text, /画面\/秒/);
  assert.match(text, /bg#12/);
  assert.match(text, /model#10/);
});

test('renderFrame: NaN などの異常値でも HUD が崩れない', () => {
  const ctx = createMockContext();
  const s = renderFrame(ctx, {
    frame: NaN, bgFrame: NaN, modelFrame: Infinity, mmPerFrame: NaN, pxPerFrame: NaN,
    screensPerSec: -Infinity, kbg: undefined, kmodel: null, modelOffset: 'x', width: NaN, height: -1,
  });
  const text = callsOf(ctx, 'fillText').map((c) => c.args[0]).join('\n');
  assert.doesNotMatch(text, /NaN|Infinity|undefined|null/);
  assert.equal(s.bgOffsetMinorPx, 0);
  assert.equal(s.sphereAngleRad, 0);
  assert.equal(s.sphereCenterX, CANVAS_WIDTH_PX * 0.5);
  for (const c of ctx.calls) {
    for (const a of c.args) {
      if (typeof a === 'number') assert.ok(Number.isFinite(a), `${c.name} に非有限値`);
    }
  }
});

// ---------------------------------------------------------------------------
// createRenderer
// ---------------------------------------------------------------------------

test('createRenderer: canvas の解像度を保証し render がサマリを返す', () => {
  const ctx = createMockContext();
  const requested = [];
  const canvas = {
    width: 300,
    height: 150,
    getContext(type) {
      requested.push(type);
      return ctx;
    },
  };
  const renderer = createRenderer(canvas);
  assert.equal(canvas.width, CANVAS_WIDTH_PX);
  assert.equal(canvas.height, CANVAS_HEIGHT_PX);
  assert.deepEqual(requested, ['2d']);
  assert.equal(renderer.getContext(), ctx);
  const s = renderer.render({ bgFrame: 2, modelFrame: 2, pxPerFrame: 30 });
  assert.equal(s.bgOffsetMinorPx, 60);
  assert.equal(s.sphereAngleRad, 60 / SPHERE_RADIUS_PX);
  assert.equal(count(ctx, 'save'), count(ctx, 'restore'));
});

test('createRenderer: getContext が null でも render は安全', () => {
  const renderer = createRenderer({ width: 1920, height: 1080, getContext: () => null });
  assert.equal(renderer.getContext(), null);
  assert.equal(renderer.render({}), null);
});

// ---------------------------------------------------------------------------
// 例外安全（描画途中で例外が出ても save/restore が釣り合う）
// ---------------------------------------------------------------------------

const FULL_PARAMS = Object.freeze({
  frame: 12, bgFrame: 12, modelFrame: 9, mmPerFrame: 5, pxPerFrame: 37.8, screensPerSec: 0.47,
  kbg: 2, kmodel: 3, modelOffset: 1, isPlaying: true,
});

/** 描画中の save/restore の深度を検証する（負にならず、最後に 0） */
function assertBalanced(ctx, label) {
  assert.equal(count(ctx, 'save'), count(ctx, 'restore'), `${label}: save/restore 不一致`);
  let depth = 0;
  for (const c of ctx.calls) {
    if (c.name === 'save') depth += 1;
    if (c.name === 'restore') depth -= 1;
    assert.ok(depth >= 0, `${label}: restore が save を上回った`);
  }
  assert.equal(depth, 0, `${label}: 深度が 0 に戻らない`);
}

/** failOn の failAt 回目で例外を注入して描画する。例外は renderFrame の外へ伝わる */
function renderWithFailure(failOn, failAt) {
  const ctx = createMockContext({ failOn, failAt });
  assert.throws(
    () => renderFrame(ctx, FULL_PARAMS),
    { message: `injected failure: ${failOn} #${failAt}` },
    `${failOn} #${failAt} の例外が伝わらない`,
  );
  return ctx;
}

/** 正常描画での各メソッドの呼び出し回数 */
function baselineCallCounts() {
  const ctx = createMockContext();
  renderFrame(ctx, FULL_PARAMS);
  const counts = {};
  for (const c of ctx.calls) counts[c.name] = (counts[c.name] ?? 0) + 1;
  return counts;
}

test('例外安全: 品質リード指摘の各箇所で例外が出ても save/restore が釣り合う', () => {
  const counts = baselineCallCounts();
  const cases = [
    ['createLinearGradient', 1], // drawBackground
    ['fillRect', 1], // drawBackground
    ['stroke', 4], // drawGround（ハッチ）
    ['stroke', 6], // drawGround（地面ライン）
    ['ellipse', 1], // drawSphere 接地影
    ['rotate', 1], // drawSphere 回転模様
    ['createRadialGradient', 1], // drawSphere シェーディング
    ['stroke', counts.stroke - 1], // drawSphere 輪郭
    ['measureText', 1], // drawHud
    ['fillText', 1], // drawHud
    ['fillText', counts.fillText], // drawHud 最後の行
  ];
  for (const [name, n] of cases) {
    assert.ok(n >= 1 && n <= counts[name], `${name} #${n} は正常描画で呼ばれる範囲`);
    assertBalanced(renderWithFailure(name, n), `${name} #${n}`);
  }
});

test('例外安全: 全メソッド・全呼び出し回数の総当たりで save/restore が釣り合う', () => {
  const counts = baselineCallCounts();
  let injected = 0;
  for (const [name, total] of Object.entries(counts)) {
    // save / restore 自体の失敗はスタック操作が起きないので対象外
    if (name === 'save' || name === 'restore') continue;
    for (let n = 1; n <= total; n += 1) {
      assertBalanced(renderWithFailure(name, n), `${name} #${n}`);
      injected += 1;
    }
  }
  assert.ok(injected > 100, `注入回数が少なすぎる: ${injected}`);
});

test('例外安全: 例外の後も同じ ctx で正常に描画できる（状態リークなし）', () => {
  const ctx = createMockContext({ failOn: 'rotate', failAt: 1 });
  assert.throws(() => renderFrame(ctx, FULL_PARAMS));
  const summary = renderFrame(ctx, FULL_PARAMS);
  assert.equal(summary.sphereAngleRad, computeSphereRotationRad(9, 37.8));
  assertBalanced(ctx, '2 回目の描画後');
});
