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

import { computeModelFrame } from '../js/clock.js?v=1.0';
import {
  FIGURE_STRIDE_PX,
  computeFigurePose,
  registerFigurePainter,
  resetFigurePainters,
} from '../js/figure.js?v=1.0';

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

// ---------------------------------------------------------------------------
// 進む向き（修正1 チケットC: 右→左 ／ 左→右。大きさは同じで符号だけ変わる）
// ---------------------------------------------------------------------------

test('向き: 省略・不正値は左→右進行（第1段階と同じ挙動）', () => {
  const params = { bgFrame: 3, modelFrame: 5, pxPerFrame: 25 };
  const omitted = renderFrame(createMockContext(), params);
  const l2r = renderFrame(createMockContext(), { ...params, direction: 'left-to-right' });
  const invalid = renderFrame(createMockContext(), { ...params, direction: 'no-such-direction' });
  assert.deepEqual(omitted, l2r);
  assert.deepEqual(omitted, invalid);
  assert.equal(l2r.bgOffsetMinorPx, computeLoopOffset(3 * 25, GRID_MINOR_STEP_PX));
});

test('向き: 右→左へ進むと背景は左→右へ流れる（オフセットが周期の補数に反転）', () => {
  const px = 25;
  const l2r = renderFrame(createMockContext(), { bgFrame: 3, modelFrame: 1, pxPerFrame: px });
  const r2l = renderFrame(createMockContext(), {
    bgFrame: 3,
    modelFrame: 1,
    pxPerFrame: px,
    direction: 'right-to-left',
  });
  const distance = 3 * px; // 75
  assert.equal(l2r.bgOffsetMinorPx, computeLoopOffset(distance, GRID_MINOR_STEP_PX));
  assert.equal(r2l.bgOffsetMinorPx, computeLoopOffset(-distance, GRID_MINOR_STEP_PX));
  assert.equal(l2r.bgOffsetMajorPx, computeLoopOffset(distance, GRID_MAJOR_STEP_PX));
  assert.equal(r2l.bgOffsetMajorPx, computeLoopOffset(-distance, GRID_MAJOR_STEP_PX));
  // 引き量の大きさは同じで符号だけ変わる → 補数の和が周期になる
  assert.equal(r2l.bgOffsetMinorPx + l2r.bgOffsetMinorPx, GRID_MINOR_STEP_PX);
  assert.equal(r2l.bgOffsetMajorPx + l2r.bgOffsetMajorPx, GRID_MAJOR_STEP_PX);

  // 距離が周期の整数倍のときはどちらの向きも 0（符号だけの差が出ない）
  const mulL2r = renderFrame(createMockContext(), { bgFrame: 3, modelFrame: 0, pxPerFrame: 40 });
  const mulR2l = renderFrame(createMockContext(), {
    bgFrame: 3,
    modelFrame: 0,
    pxPerFrame: 40,
    direction: 'right-to-left',
  });
  assert.ok(Object.is(mulL2r.bgOffsetMinorPx, 0));
  assert.ok(Object.is(mulR2l.bgOffsetMinorPx, 0));
});

test('向き: 右→左へ進むと球は左へ転がる（回転角が反転する）', () => {
  const base = { bgFrame: 1, modelFrame: 2, pxPerFrame: 30 };
  const l2r = renderFrame(createMockContext(), base);
  const r2l = renderFrame(createMockContext(), { ...base, direction: 'right-to-left' });
  const expected = computeSphereRotationRad(2, 30);
  assert.equal(l2r.sphereAngleRad, expected);
  assert.equal(r2l.sphereAngleRad, -expected);
  assert.equal(r2l.sphereAngleRad + l2r.sphereAngleRad, 0);
  // ctx の rotate にも符号が反映される
  const ctxR2l = createMockContext();
  const summaryR2l = renderFrame(ctxR2l, { ...base, direction: 'right-to-left' });
  assert.ok(callsOf(ctxR2l, 'rotate').some((c) => c.args[0] === summaryR2l.sphereAngleRad));
  assert.ok(summaryR2l.sphereAngleRad < 0, '左へ転がる回転は負（反時計回り）');
  const ctxL2r = createMockContext();
  const summaryL2r = renderFrame(ctxL2r, base);
  assert.ok(summaryL2r.sphereAngleRad > 0, '右へ転がる回転は正（時計回り）');
});

// ---------------------------------------------------------------------------
// 被写体の切り替え（球／歩き／走り）と人形の姿勢
// ---------------------------------------------------------------------------

test('被写体: 球／歩き／走りを切り替えられる。球のサマリ契約は変わらない', () => {
  const base = { bgFrame: 2, modelFrame: 7, pxPerFrame: 20, showHud: false };
  const ball = renderFrame(createMockContext(), base);
  const walk = renderFrame(createMockContext(), { ...base, subject: 'walk' });
  const run = renderFrame(createMockContext(), { ...base, subject: 'run' });

  // 球（既定）は第1段階と同じ 5 フィールドのみ
  assert.deepEqual(
    Object.keys(ball).sort(),
    ['bgOffsetMajorPx', 'bgOffsetMinorPx', 'sphereAngleRad', 'sphereCenterX', 'sphereCenterY'],
  );
  assert.ok(ball.sphereAngleRad !== 0);

  // 歩き・走りは姿勢を持ち、球は描かない
  assert.equal(walk.subject, 'walk');
  assert.equal(walk.sphereAngleRad, 0);
  assert.equal(walk.figureFramesPerStep, 12);
  assert.deepEqual(walk.figurePose, computeFigurePose('walk', 12, 7));
  assert.equal(run.subject, 'run');
  assert.equal(run.figureFramesPerStep, 6);
  assert.deepEqual(run.figurePose, computeFigurePose('run', 6, 7));

  // 被写体を切り替えても背景は同じ（背景は subject と独立）
  assert.equal(walk.bgOffsetMinorPx, ball.bgOffsetMinorPx);
  assert.equal(run.bgOffsetMinorPx, ball.bgOffsetMinorPx);

  // 人形の描画は translate+scale で左右反転し、球の回転（rotate）はない
  const ctxWalk = createMockContext();
  renderFrame(ctxWalk, { ...base, subject: 'walk', direction: 'right-to-left' });
  assert.ok(callsOf(ctxWalk, 'scale').some((c) => c.args[0] === -1 && c.args[1] === -1));
  assert.equal(count(ctxWalk, 'rotate'), 0);
  const ctxBall = createMockContext();
  renderFrame(ctxBall, base);
  assert.ok(count(ctxBall, 'rotate') >= 1);
  assert.equal(count(ctxBall, 'scale'), 0);
});

test('被写体: 不正な subject は球へフォールバックする', () => {
  for (const bad of ['Walk', 'ball ', 'sphere', 1, 0, null, undefined, NaN, {}, [], true]) {
    const s = renderFrame(createMockContext(), { subject: bad, bgFrame: 1, modelFrame: 1, pxPerFrame: 10 });
    assert.deepEqual(
      Object.keys(s).sort(),
      ['bgOffsetMajorPx', 'bgOffsetMinorPx', 'sphereAngleRad', 'sphereCenterX', 'sphereCenterY'],
      `subject=${String(bad)}`,
    );
  }
});

test('人形: 1歩のコマ数を受け取り、不正値は既定（歩き12・走り6）', () => {
  const base = { subject: 'walk', modelFrame: 5, bgFrame: 1, pxPerFrame: 15, showHud: false };
  const withEight = renderFrame(createMockContext(), { ...base, framesPerStep: 8 });
  assert.equal(withEight.figureFramesPerStep, 8);
  assert.deepEqual(withEight.figurePose, computeFigurePose('walk', 8, 5));

  for (const bad of [0, -3, 2.5, NaN, Infinity, '8', null, undefined, {}, []]) {
    const s = renderFrame(createMockContext(), { ...base, framesPerStep: bad });
    assert.equal(s.figureFramesPerStep, 12, `framesPerStep=${String(bad)}`);
    assert.deepEqual(s.figurePose, computeFigurePose('walk', 12, 5));
  }
  const runBase = { ...base, subject: 'run' };
  for (const bad of [NaN, null, 3.5, 'x']) {
    assert.equal(
      renderFrame(createMockContext(), { ...runBase, framesPerStep: bad }).figureFramesPerStep,
      6,
    );
  }
});

test('人形: 姿勢は既存の modelFrame の式どおり（コマ打ちで段になる）', () => {
  // kmodel=2 のとき display frame n → modelFrame = floor((n + offset) / 2) * 2（既存の式）
  for (const [frame, offset] of [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [3, 1]]) {
    const modelFrame = computeModelFrame(frame, 2, offset);
    const s = renderFrame(createMockContext(), {
      subject: 'walk',
      framesPerStep: 4,
      modelFrame,
      frame,
      modelOffset: offset,
      showHud: false,
    });
    assert.deepEqual(s.figurePose, computeFigurePose('walk', 4, modelFrame),
      `frame=${frame} offset=${offset}`);
  }

  // modelFrame が 1 進むと接地足は「歩幅 ÷ 1歩のコマ数」ぶん後退する（4コマ歩き）
  const a = renderFrame(createMockContext(), {
    subject: 'walk', framesPerStep: 4, modelFrame: 0, showHud: false,
  });
  const b = renderFrame(createMockContext(), {
    subject: 'walk', framesPerStep: 4, modelFrame: 1, showHud: false,
  });
  const retreat = FIGURE_STRIDE_PX.walk / 4;
  assert.ok(
    Math.abs(b.figurePose.legs.right.foot.x - a.figurePose.legs.right.foot.x + retreat) < 1e-9,
  );

  // コマ打ち3（kmodel=3）でも modelFrame が同じなら姿勢は同じ
  const k3 = computeModelFrame(4, 3, 0);
  assert.deepEqual(
    renderFrame(createMockContext(), { subject: 'run', framesPerStep: 6, modelFrame: k3, showHud: false }).figurePose,
    computeFigurePose('run', 6, k3),
  );
});

test('人形: bgFrame を動かしても姿勢は変わらない（bg/model は独立）', () => {
  const base = { subject: 'walk', framesPerStep: 12, modelFrame: 3, pxPerFrame: 33.5, showHud: false };
  const a = renderFrame(createMockContext(), base);
  const b = renderFrame(createMockContext(), { ...base, bgFrame: 999 });
  assert.deepEqual(a.figurePose, b.figurePose);
  assert.notEqual(a.bgOffsetMinorPx, b.bgOffsetMinorPx);
});

test('人形: 向きで figurePose は変わらず、反転は facingSign だけ', () => {
  const base = { subject: 'run', modelFrame: 3, bgFrame: 1, pxPerFrame: 10, showHud: false };
  const r2l = renderFrame(createMockContext(), { ...base, direction: 'right-to-left' });
  const l2r = renderFrame(createMockContext(), { ...base, direction: 'left-to-right' });
  assert.equal(r2l.direction, 'right-to-left');
  assert.equal(r2l.facingSign, -1);
  assert.equal(l2r.direction, 'left-to-right');
  assert.equal(l2r.facingSign, 1);
  assert.deepEqual(r2l.figurePose, l2r.figurePose);
  // 背景は向きで反転（大きさは同じ）
  assert.equal(r2l.bgOffsetMinorPx + l2r.bgOffsetMinorPx, GRID_MINOR_STEP_PX);
});

test('人形: 負の modelFrame では姿勢を作らない（球の回転と同じ扱い）', () => {
  const ctx = createMockContext();
  const s = renderFrame(ctx, { subject: 'walk', modelFrame: -3, showHud: false });
  assert.equal(s.figurePose, null);
  assert.equal(s.sphereAngleRad, 0);
  assert.equal(count(ctx, 'scale'), 0); // 人形は描かれない
  assert.doesNotThrow(() =>
    renderFrame(createMockContext(), { subject: 'run', modelFrame: -Infinity, showHud: false }),
  );
});

test('人形: 異常値でも崩れず、ctx に非有限値を渡さない', () => {
  const ctx = createMockContext();
  const s = renderFrame(ctx, {
    subject: 'walk',
    direction: NaN,
    framesPerStep: NaN,
    frame: NaN,
    bgFrame: NaN,
    modelFrame: Infinity,
    mmPerFrame: NaN,
    pxPerFrame: NaN,
    screensPerSec: -Infinity,
    kbg: undefined,
    kmodel: null,
    modelOffset: 'x',
    width: NaN,
    height: -1,
  });
  assert.equal(s.subject, 'walk');
  assert.equal(s.direction, 'left-to-right');
  assert.equal(s.figureFramesPerStep, 12);
  assert.deepEqual(s.figurePose, computeFigurePose('walk', 12, 0)); // Infinity は 0 扱い
  const text = callsOf(ctx, 'fillText').map((c) => c.args[0]).join('\n');
  assert.doesNotMatch(text, /NaN|Infinity|undefined|null/);
  for (const c of ctx.calls) {
    for (const a of c.args) {
      if (typeof a === 'number') assert.ok(Number.isFinite(a), `${c.name} に非有限値`);
    }
  }
});

test('人形: 描画でも save/restore が釣り合う（向き・種類・HUD あり/なし）', () => {
  for (const params of [
    { subject: 'walk', modelFrame: 3, bgFrame: 2, pxPerFrame: 12.5 },
    { subject: 'walk', modelFrame: 30, bgFrame: 2, pxPerFrame: 12.5, direction: 'right-to-left' },
    { subject: 'run', modelFrame: 9, bgFrame: 2, pxPerFrame: 12.5, framesPerStep: 8, showHud: false },
    { subject: 'run', modelFrame: NaN, bgFrame: NaN, pxPerFrame: NaN, showHud: false, direction: 'right-to-left' },
    { subject: 'walk', modelFrame: -5, showHud: false },
  ]) {
    const ctx = createMockContext();
    renderFrame(ctx, params);
    assert.equal(count(ctx, 'save'), count(ctx, 'restore'), JSON.stringify(params));
    let depth = 0;
    for (const c of ctx.calls) {
      if (c.name === 'save') depth += 1;
      if (c.name === 'restore') depth -= 1;
      assert.ok(depth >= 0);
    }
    assert.equal(depth, 0);
  }
});

test('人形: 描画途中の例外でも save/restore が釣り合い、例外は伝わる', () => {
  const params = { subject: 'walk', modelFrame: 4, bgFrame: 1, pxPerFrame: 10, showHud: false };
  const base = createMockContext();
  renderFrame(base, params);
  const counts = {};
  for (const c of base.calls) counts[c.name] = (counts[c.name] ?? 0) + 1;
  for (const [name, total] of Object.entries(counts)) {
    if (name === 'save' || name === 'restore') continue;
    for (const n of [1, Math.max(1, total)]) {
      const ctx = createMockContext({ failOn: name, failAt: n });
      assert.throws(
        () => renderFrame(ctx, params),
        { message: `injected failure: ${name} #${n}` },
        `${name} #${n} の例外が伝わらない`,
      );
      assert.equal(count(ctx, 'save'), count(ctx, 'restore'), `${name} #${n}`);
    }
  }
});

test('人形: 登録した描画関数（第3段階のスプライト差し替え入口）が使われる', () => {
  try {
    const seen = [];
    assert.equal(registerFigurePainter('run', (ctx, view) => { seen.push(view); }), true);
    const ctx = createMockContext();
    const s = renderFrame(ctx, {
      subject: 'run', modelFrame: 4, bgFrame: 0, pxPerFrame: 0, showHud: false,
    });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].pose, s.figurePose);
    assert.equal(seen[0].groundY, GROUND_Y_PX);
    assert.equal(seen[0].anchorX, s.sphereCenterX);
    assert.equal(seen[0].facingSign, 1); // direction 省略 → 左→右

    // 登録した描画関数が例外を出しても save/restore は釣り合い、例外は伝播する
    registerFigurePainter('run', () => { throw new Error('sprite fail'); });
    const ctxFail = createMockContext();
    assert.throws(
      () => renderFrame(ctxFail, { subject: 'run', modelFrame: 4, showHud: false }),
      /sprite fail/,
    );
    assert.equal(count(ctxFail, 'save'), count(ctxFail, 'restore'));
  } finally {
    resetFigurePainters();
  }
});
