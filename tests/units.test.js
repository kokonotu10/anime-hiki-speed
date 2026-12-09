import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ASSET_VERSION,
  FPS,
  FRAME_DURATION_MS,
  FRAME_WIDTH_MM,
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  PX_PER_MM,
  MM_PER_PX,
  VALID_KOMA,
  MIN_MM_PER_FRAME,
  MAX_MM_PER_FRAME,
  MAX_PX_PER_FRAME,
  DEFAULT_MM_PER_FRAME,
  MIN_MODEL_OFFSET,
  MAX_MODEL_OFFSET,
  SPHERE_RADIUS_PX,
  GROUND_Y_PX,
  MAX_DELTA_MS,
} from '../js/constants.js?v=1.1';

import {
  clampMmPerFrame,
  clampPxPerFrame,
  mmToPx,
  pxToMm,
  mmToScreensPerSec,
  pxToScreensPerSec,
  computeSpeedMetricsFromMm,
  computeSpeedMetricsFromPx,
  computeStridePxPerFrame,
  computeStrideMmPerFrame,
  computeStrideMetrics,
  formatMetric,
} from '../js/units.js?v=1.1';

const EPS = 1e-10;

function closeTo(actual, expected, eps = EPS) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

/** 有限数値以外はすべて 0 になることを確かめるための標本。 */
const NON_NUMBERS = [
  NaN,
  Infinity,
  -Infinity,
  '5',
  '254mm',
  '',
  null,
  undefined,
  true,
  false,
  {},
  [],
  [5],
  () => 5,
  5n,
];

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

test('constants: 基本値', () => {
  assert.equal(ASSET_VERSION, '1.1');
  assert.equal(FPS, 24);
  assert.equal(FRAME_DURATION_MS, 1000 / 24);
  assert.equal(FRAME_WIDTH_MM, 254);
  assert.equal(CANVAS_WIDTH_PX, 1920);
  assert.equal(CANVAS_HEIGHT_PX, 1080);
  assert.equal(CANVAS_WIDTH_PX / CANVAS_HEIGHT_PX, 16 / 9);
  closeTo(PX_PER_MM, 1920 / 254);
  closeTo(MM_PER_PX, 254 / 1920);
  closeTo(PX_PER_MM * MM_PER_PX, 1);
});

test('constants: 範囲・既定値', () => {
  assert.deepEqual(VALID_KOMA, [1, 2, 3]);
  assert.ok(Object.isFrozen(VALID_KOMA));
  assert.equal(MIN_MM_PER_FRAME, 0);
  assert.equal(MAX_MM_PER_FRAME, 500);
  closeTo(MAX_PX_PER_FRAME, (500 * 1920) / 254);
  assert.equal(DEFAULT_MM_PER_FRAME, 5);
  assert.equal(MIN_MODEL_OFFSET, 0);
  assert.equal(MAX_MODEL_OFFSET, 23);
  assert.equal(SPHERE_RADIUS_PX, 96);
  assert.equal(GROUND_Y_PX, 760);
  assert.equal(MAX_DELTA_MS, 250);
});

// ---------------------------------------------------------------------------
// 代表値：254mm/コマ = 1920px/コマ = 24画面/秒
// ---------------------------------------------------------------------------

test('254mm/コマ は 1920px/コマ・24画面/秒', () => {
  closeTo(mmToPx(254), 1920);
  closeTo(pxToMm(1920), 254);
  closeTo(mmToScreensPerSec(254), 24);
  closeTo(pxToScreensPerSec(1920), 24);

  const fromMm = computeSpeedMetricsFromMm(254);
  closeTo(fromMm.mmPerFrame, 254);
  closeTo(fromMm.pxPerFrame, 1920);
  closeTo(fromMm.screensPerSec, 24);

  const fromPx = computeSpeedMetricsFromPx(1920);
  closeTo(fromPx.mmPerFrame, 254);
  closeTo(fromPx.pxPerFrame, 1920);
  closeTo(fromPx.screensPerSec, 24);
});

// ---------------------------------------------------------------------------
// 代表値と往復換算
// ---------------------------------------------------------------------------

test('mm → px → mm の往復が一貫する', () => {
  for (const mm of [0, 1, 5, 12.5, 24, 100, 254, 500]) {
    closeTo(pxToMm(mmToPx(mm)), mm);
  }
});

test('px → mm → px の往復が一貫する', () => {
  for (const px of [0, 8, 37.79527559055118, 96, 480, 960, 1920, MAX_PX_PER_FRAME]) {
    closeTo(mmToPx(pxToMm(px)), px);
  }
});

test('5mm/コマ の換算', () => {
  closeTo(mmToPx(5), (5 * 1920) / 254);
  closeTo(pxToMm(mmToPx(5)), 5);
  closeTo(mmToScreensPerSec(5), (5 * 24) / 254);
  closeTo(pxToScreensPerSec(mmToPx(5)), mmToScreensPerSec(5));

  const metrics = computeSpeedMetricsFromMm(5);
  assert.equal(metrics.mmPerFrame, 5);
  closeTo(metrics.pxPerFrame, (5 * 1920) / 254);
  closeTo(metrics.screensPerSec, (5 * 24) / 254);
});

test('mmToScreensPerSec(mm) と pxToScreensPerSec(mmToPx(mm)) が一致する', () => {
  for (const mm of [0, 0.5, 1, 5, 24, 100, 254, 499.9, 500]) {
    closeTo(mmToScreensPerSec(mm), pxToScreensPerSec(mmToPx(mm)));
  }
  for (const mm of [0, 5, 254, 500]) {
    const a = computeSpeedMetricsFromMm(mm);
    const b = computeSpeedMetricsFromPx(a.pxPerFrame);
    closeTo(a.mmPerFrame, b.mmPerFrame);
    closeTo(a.pxPerFrame, b.pxPerFrame);
    closeTo(a.screensPerSec, b.screensPerSec);
  }
});

test('computeSpeedMetricsFromMm と computeSpeedMetricsFromPx が相互に一貫する', () => {
  for (const px of [0, 1, 96, 480, 1920, MAX_PX_PER_FRAME]) {
    const b = computeSpeedMetricsFromPx(px);
    const a = computeSpeedMetricsFromMm(b.mmPerFrame);
    closeTo(a.mmPerFrame, b.mmPerFrame);
    closeTo(a.pxPerFrame, b.pxPerFrame);
    closeTo(a.screensPerSec, b.screensPerSec);
  }
});

test('指標は 3 キーだけを返す', () => {
  assert.deepEqual(Object.keys(computeSpeedMetricsFromMm(5)), [
    'mmPerFrame',
    'pxPerFrame',
    'screensPerSec',
  ]);
  assert.deepEqual(Object.keys(computeSpeedMetricsFromPx(96)), [
    'mmPerFrame',
    'pxPerFrame',
    'screensPerSec',
  ]);
});

// ---------------------------------------------------------------------------
// クランプ境界
// ---------------------------------------------------------------------------

test('clampMmPerFrame: 0〜500 にクランプする', () => {
  assert.equal(clampMmPerFrame(0), 0);
  assert.equal(clampMmPerFrame(5), 5);
  assert.equal(clampMmPerFrame(500), 500);
  assert.equal(clampMmPerFrame(500.1), 500);
  assert.equal(clampMmPerFrame(1e9), 500);
  assert.equal(clampMmPerFrame(-0.1), 0);
  assert.equal(clampMmPerFrame(-500), 0);
  assert.equal(clampMmPerFrame(-1e9), 0);
  assert.ok(!Object.is(clampMmPerFrame(-0), -0));
});

test('clampPxPerFrame: 0〜MAX_PX_PER_FRAME にクランプする', () => {
  assert.equal(clampPxPerFrame(0), 0);
  assert.equal(clampPxPerFrame(1920), 1920);
  assert.equal(clampPxPerFrame(MAX_PX_PER_FRAME), MAX_PX_PER_FRAME);
  closeTo(clampPxPerFrame(MAX_PX_PER_FRAME + 1), MAX_PX_PER_FRAME);
  assert.equal(clampPxPerFrame(1e9), MAX_PX_PER_FRAME);
  assert.equal(clampPxPerFrame(-1), 0);
  assert.equal(clampPxPerFrame(-1e9), 0);
});

test('上限を超える入力は上限値に張り付く', () => {
  assert.equal(mmToPx(500), MAX_PX_PER_FRAME);
  assert.equal(mmToPx(501), MAX_PX_PER_FRAME);
  assert.equal(mmToPx(Number.MAX_VALUE), MAX_PX_PER_FRAME);
  assert.equal(pxToMm(MAX_PX_PER_FRAME), 500);
  assert.equal(pxToMm(MAX_PX_PER_FRAME * 2), 500);
  assert.equal(clampMmPerFrame(Number.MAX_VALUE), 500);
});

test('負数は 0 になる（負の移動量は扱わない）', () => {
  assert.equal(clampMmPerFrame(-1), 0);
  assert.equal(clampPxPerFrame(-1), 0);
  assert.equal(mmToPx(-1), 0);
  assert.equal(pxToMm(-1), 0);
  assert.equal(mmToScreensPerSec(-1), 0);
  assert.equal(pxToScreensPerSec(-1), 0);
  assert.equal(mmToScreensPerSec(-1000), 0);
  assert.deepEqual(computeSpeedMetricsFromMm(-10), {
    mmPerFrame: 0,
    pxPerFrame: 0,
    screensPerSec: 0,
  });
  assert.deepEqual(computeSpeedMetricsFromPx(-960), {
    mmPerFrame: 0,
    pxPerFrame: 0,
    screensPerSec: 0,
  });
});

test('0 はそのまま 0 を返す（-0 にしない）', () => {
  for (const value of [0, -0]) {
    assert.ok(Object.is(clampMmPerFrame(value), 0));
    assert.ok(Object.is(clampPxPerFrame(value), 0));
    assert.ok(Object.is(mmToPx(value), 0));
    assert.ok(Object.is(pxToMm(value), 0));
    assert.ok(Object.is(mmToScreensPerSec(value), 0));
    assert.ok(Object.is(pxToScreensPerSec(value), 0));
    assert.ok(Object.is(computeSpeedMetricsFromMm(value).pxPerFrame, 0));
    assert.ok(Object.is(computeSpeedMetricsFromPx(value).mmPerFrame, 0));
  }
});

test('有限数値以外はすべて 0 になる', () => {
  for (const value of NON_NUMBERS) {
    assert.equal(clampMmPerFrame(value), 0);
    assert.equal(clampPxPerFrame(value), 0);
    assert.equal(mmToPx(value), 0);
    assert.equal(pxToMm(value), 0);
    assert.equal(mmToScreensPerSec(value), 0);
    assert.equal(pxToScreensPerSec(value), 0);
    assert.deepEqual(computeSpeedMetricsFromMm(value), {
      mmPerFrame: 0,
      pxPerFrame: 0,
      screensPerSec: 0,
    });
    assert.deepEqual(computeSpeedMetricsFromPx(value), {
      mmPerFrame: 0,
      pxPerFrame: 0,
      screensPerSec: 0,
    });
    assert.equal(formatMetric(value), '0.00');
  }
});

test('NaN と Infinity は 0（暗黙の NaN 伝播をしない）', () => {
  assert.equal(mmToPx(NaN), 0);
  assert.equal(mmToPx(Infinity), 0);
  assert.equal(mmToPx(-Infinity), 0);
  assert.equal(pxToScreensPerSec(NaN), 0);
  const metrics = computeSpeedMetricsFromMm(NaN);
  assert.equal(metrics.mmPerFrame, 0);
  assert.equal(metrics.screensPerSec, 0);
});

// ---------------------------------------------------------------------------
// formatMetric
// ---------------------------------------------------------------------------

test('formatMetric: 既定は小数 2 桁固定', () => {
  assert.equal(formatMetric(0), '0.00');
  assert.equal(formatMetric(5), '5.00');
  assert.equal(formatMetric(24), '24.00');
  assert.equal(formatMetric(1.234), '1.23');
  assert.equal(formatMetric(1.235), '1.24');
  assert.equal(formatMetric(1.999), '2.00');
  assert.equal(formatMetric(0.005), '0.01');
  assert.equal(formatMetric(0.004), '0.00');
  assert.equal(formatMetric(12.344, 2), '12.34');
  assert.equal(formatMetric(12.346, 2), '12.35');
});

test('formatMetric: -0 を "-0.00" にしない', () => {
  assert.equal(formatMetric(-0), '0.00');
  assert.equal(formatMetric(-0.001), '0.00');
  assert.equal(formatMetric(-0.004), '0.00');
  assert.equal(formatMetric(-0.000001, 3), '0.000');
});

test('formatMetric: 負数は符号を保つ', () => {
  assert.equal(formatMetric(-1.234), '-1.23');
  assert.equal(formatMetric(-24), '-24.00');
});

test('formatMetric: 桁数を指定できる', () => {
  assert.equal(formatMetric(5, 0), '5');
  assert.equal(formatMetric(5, 1), '5.0');
  assert.equal(formatMetric(5, 3), '5.000');
  assert.equal(formatMetric(1.23456, 4), '1.2346');
  assert.equal(formatMetric(24, 6), '24.000000');
});

test('formatMetric: 異常な値・異常な桁数は安全側に倒す', () => {
  assert.equal(formatMetric(NaN), '0.00');
  assert.equal(formatMetric(Infinity), '0.00');
  assert.equal(formatMetric(-Infinity), '0.00');
  assert.equal(formatMetric('5'), '0.00');
  assert.equal(formatMetric(null), '0.00');
  assert.equal(formatMetric(undefined), '0.00');
  assert.equal(formatMetric({}), '0.00');

  // 桁数が不正なら既定の 2 桁
  assert.equal(formatMetric(5, -1), '5.00');
  assert.equal(formatMetric(5, 1.5), '5.00');
  assert.equal(formatMetric(5, 21), '5.00');
  assert.equal(formatMetric(5, NaN), '5.00');
  assert.equal(formatMetric(5, '3'), '5.00');
  assert.equal(formatMetric(5, null), '5.00');
});

test('formatMetric: 換算結果を表示できる', () => {
  assert.equal(formatMetric(mmToScreensPerSec(5)), '0.47');
  assert.equal(formatMetric(mmToPx(254)), '1920.00');
  assert.equal(formatMetric(mmToScreensPerSec(254)), '24.00');
});

// ---------------------------------------------------------------------------
// 足が滑らない引き量（歩幅 ÷ 1歩のコマ数）
// ---------------------------------------------------------------------------

test('足が滑らない引き量: 代表値 160px・12コマ', () => {
  closeTo(computeStridePxPerFrame(160, 12), 160 / 12);
  closeTo(computeStrideMmPerFrame(160, 12), ((160 / 12) * 254) / 1920);
  // 13.333…px/コマ
  closeTo(computeStridePxPerFrame(160, 12), 13.333333333333334, 1e-9);
});

test('足が滑らない引き量: 走りの代表値 120px・6コマ は 20px/コマ', () => {
  assert.equal(computeStridePxPerFrame(120, 6), 20);
  closeTo(computeStrideMmPerFrame(120, 6), (20 * 254) / 1920);
});

test('足が滑らない引き量: 1コマあたりは歩幅 ÷ コマ数', () => {
  for (const [stride, frames] of [
    [96, 12],
    [192, 12],
    [160, 6],
    [240, 8],
    [254, 1],
  ]) {
    closeTo(computeStridePxPerFrame(stride, frames), stride / frames);
  }
});

test('足が滑らない引き量: mm/コマ は既存の px→mm 換算と一致する', () => {
  for (const [stride, frames] of [
    [160, 12],
    [120, 6],
    [96, 12],
    [254, 2],
  ]) {
    const px = computeStridePxPerFrame(stride, frames);
    closeTo(computeStrideMmPerFrame(stride, frames), pxToMm(px));
  }
});

test('足が滑らない引き量: 向きに関係なく正の大きさ', () => {
  // 符号は呼び出し側が付ける前提なので、常に正（0 以上）を返す。
  for (const frames of [1, 2, 6, 12]) {
    assert.ok(computeStridePxPerFrame(160, frames) > 0);
    assert.ok(computeStrideMmPerFrame(160, frames) > 0);
  }
  // 歩幅 0 は 0（負の大きさにはしない）
  assert.ok(Object.is(computeStridePxPerFrame(0, 12), 0));
});

test('足が滑らない引き量: 歩幅が負・有限数値でない場合は 0', () => {
  for (const stride of [-1, -160, NaN, Infinity, -Infinity, '160', null, undefined, {}, []]) {
    assert.equal(computeStridePxPerFrame(stride, 12), 0);
    assert.equal(computeStrideMmPerFrame(stride, 12), 0);
  }
});

test('足が滑らない引き量: 1歩のコマ数が正の整数でない場合は 0', () => {
  for (const frames of [0, -1, -12, 1.5, 12.5, NaN, Infinity, '12', null, undefined, {}, []]) {
    assert.equal(computeStridePxPerFrame(160, frames), 0);
    assert.equal(computeStrideMmPerFrame(160, frames), 0);
    assert.deepEqual(computeStrideMetrics(160, frames), { pxPerFrame: 0, mmPerFrame: 0 });
  }
});

test('足が滑らない引き量: computeStrideMetrics は px と mm の両方を返す', () => {
  const metrics = computeStrideMetrics(160, 12);
  assert.deepEqual(Object.keys(metrics), ['pxPerFrame', 'mmPerFrame']);
  closeTo(metrics.pxPerFrame, 160 / 12);
  closeTo(metrics.mmPerFrame, pxToMm(160 / 12));
  // 不正入力は両方 0
  assert.deepEqual(computeStrideMetrics(-160, 12), { pxPerFrame: 0, mmPerFrame: 0 });
  assert.deepEqual(computeStrideMetrics(160, 0), { pxPerFrame: 0, mmPerFrame: 0 });
});
