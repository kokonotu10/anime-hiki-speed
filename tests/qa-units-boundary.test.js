import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  formatMetric,
} from '../js/units.js?v=1.1';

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

const INVALID_INPUTS = [
  NaN,
  Infinity,
  -Infinity,
  '0',
  '5',
  '254',
  '',
  '   ',
  null,
  undefined,
  true,
  false,
  {},
  [],
  [5],
  new Number(5),
  { valueOf: () => 5 },
  { [Symbol.toPrimitive]: () => 5 },
  new Date(5),
  Symbol('5'),
  5n,
  0n,
  () => 5,
];

// ---------------------------------------------------------------------------
// 1. 最小土台・モジュール構成の検証
// ---------------------------------------------------------------------------

test('QA: package.json が ESM・依存ゼロ・node --test 指定を満たす', () => {
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  assert.equal(pkg.type, 'module');
  assert.equal(pkg.scripts?.test, 'node --test tests/*.test.js');
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
  assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0);
});

test('QA: assets/.gitkeep が存在する', () => {
  const gitkeepPath = path.join(ROOT_DIR, 'assets', '.gitkeep');
  assert.ok(fs.existsSync(gitkeepPath), 'assets/.gitkeep must exist');
  assert.ok(fs.statSync(gitkeepPath).isFile(), 'assets/.gitkeep must be a file');
});

test('QA: ES モジュール import が相対パス＋バージョン付きクエリで整合している', () => {
  const constantsSrc = fs.readFileSync(path.join(ROOT_DIR, 'js', 'constants.js'), 'utf8');
  const unitsSrc = fs.readFileSync(path.join(ROOT_DIR, 'js', 'units.js'), 'utf8');

  assert.doesNotMatch(constantsSrc, /\bimport\s+.*from\b/, 'constants.js must have zero imports');
  assert.match(
    unitsSrc,
    new RegExp(`from\\s+['"]\\.\\/constants\\.js\\?v=${ASSET_VERSION.replace('.', '\\.')}['"]`),
    'units.js must import ./constants.js with ?v=<ASSET_VERSION>',
  );
});

// ---------------------------------------------------------------------------
// 2. 定数の仕様・不変条件・凍結
// ---------------------------------------------------------------------------

test('QA: constants の仕様値と不変条件・VALID_KOMA の凍結', () => {
  assert.equal(typeof ASSET_VERSION, 'string');
  assert.ok(ASSET_VERSION.length > 0);

  assert.equal(FPS, 24);
  assertClose(FRAME_DURATION_MS, 1000 / 24);
  assert.equal(FRAME_WIDTH_MM, 254);
  assert.equal(CANVAS_WIDTH_PX, 1920);
  assert.equal(CANVAS_HEIGHT_PX, 1080);
  assertClose(PX_PER_MM, 1920 / 254);
  assertClose(MM_PER_PX, 254 / 1920);
  assertClose(PX_PER_MM * MM_PER_PX, 1);

  assert.deepEqual(VALID_KOMA, [1, 2, 3]);
  assert.ok(Object.isFrozen(VALID_KOMA));
  assert.throws(() => {
    VALID_KOMA.push(4);
  }, TypeError);
  assert.throws(() => {
    VALID_KOMA[0] = 99;
  }, TypeError);
  assert.deepEqual(VALID_KOMA, [1, 2, 3]);

  assert.equal(MIN_MM_PER_FRAME, 0);
  assert.ok(MIN_MM_PER_FRAME < DEFAULT_MM_PER_FRAME);
  assert.ok(DEFAULT_MM_PER_FRAME < MAX_MM_PER_FRAME);
  assertClose(MAX_PX_PER_FRAME, MAX_MM_PER_FRAME * PX_PER_MM);

  assert.equal(MIN_MODEL_OFFSET, 0);
  assert.equal(MAX_MODEL_OFFSET, FPS - 1);
  assert.ok(SPHERE_RADIUS_PX > 0);
  assert.ok(GROUND_Y_PX > 0 && GROUND_Y_PX < CANVAS_HEIGHT_PX);
  assert.ok(MAX_DELTA_MS > FRAME_DURATION_MS);
});

// ---------------------------------------------------------------------------
// 3. 単位換算の基準点・往復精度・単調性・線形性
// ---------------------------------------------------------------------------

test('QA: アニメ引き速度の代表的な基準点が一貫して換算される', () => {
  const anchors = [
    { mm: 0, px: 0, screensPerSec: 0 },
    { mm: 254 / 24, px: 80, screensPerSec: 1 },
    { mm: 31.75, px: 240, screensPerSec: 3 },
    { mm: 63.5, px: 480, screensPerSec: 6 },
    { mm: 127, px: 960, screensPerSec: 12 },
    { mm: 254, px: 1920, screensPerSec: 24 },
  ];

  for (const { mm, px, screensPerSec } of anchors) {
    assertClose(mmToPx(mm), px, EPS, `mmToPx(${mm})`);
    assertClose(pxToMm(px), mm, EPS, `pxToMm(${px})`);
    assertClose(mmToScreensPerSec(mm), screensPerSec, EPS, `mmToScreensPerSec(${mm})`);
    assertClose(pxToScreensPerSec(px), screensPerSec, EPS, `pxToScreensPerSec(${px})`);

    const fromMm = computeSpeedMetricsFromMm(mm);
    const fromPx = computeSpeedMetricsFromPx(px);
    assertClose(fromMm.mmPerFrame, mm);
    assertClose(fromMm.pxPerFrame, px);
    assertClose(fromMm.screensPerSec, screensPerSec);
    assertClose(fromPx.mmPerFrame, mm);
    assertClose(fromPx.pxPerFrame, px);
    assertClose(fromPx.screensPerSec, screensPerSec);
  }
});

test('QA: 0〜MAX 全域の密な往復換算で誤差が 1e-10 以内に収まる', () => {
  for (let mm = 0; mm <= MAX_MM_PER_FRAME; mm += 0.5) {
    const px = mmToPx(mm);
    const backMm = pxToMm(px);
    assertClose(backMm, mm, EPS, `mm roundtrip (${mm})`);
    assertClose(mmToScreensPerSec(mm), pxToScreensPerSec(px), EPS, `screensPerSec consistency (${mm})`);
  }

  for (let px = 0; px <= MAX_PX_PER_FRAME; px += 10) {
    const mm = pxToMm(px);
    const backPx = mmToPx(mm);
    assertClose(backPx, px, EPS, `px roundtrip (${px})`);
    assertClose(pxToScreensPerSec(px), mmToScreensPerSec(mm), EPS, `screensPerSec consistency (${px})`);
  }
});

test('QA: クランプ範囲内で単調増加性と線形性を満たす', () => {
  const mmSamples = [0, 0.01, 1, 5, 10, 50, 127, 254, 499.99, 500];
  for (let i = 1; i < mmSamples.length; i += 1) {
    assert.ok(mmToPx(mmSamples[i - 1]) < mmToPx(mmSamples[i]));
    assert.ok(mmToScreensPerSec(mmSamples[i - 1]) < mmToScreensPerSec(mmSamples[i]));
  }

  assertClose(mmToPx(10) * 2, mmToPx(20));
  assertClose(mmToScreensPerSec(10) * 2, mmToScreensPerSec(20));
  assertClose(pxToMm(100) * 3, pxToMm(300));
  assertClose(pxToScreensPerSec(100) * 3, pxToScreensPerSec(300));
});

// ---------------------------------------------------------------------------
// 4. 境界値・上限超過・微小値・-0・異常値
// ---------------------------------------------------------------------------

test('QA: 0 および上限前後の微小境界値が正しくクランプされる', () => {
  assertPositiveZero(clampMmPerFrame(-Number.MIN_VALUE));
  assertPositiveZero(clampMmPerFrame(-Number.EPSILON));
  assertPositiveZero(clampMmPerFrame(-1e-12));
  assertPositiveZero(clampPxPerFrame(-Number.MIN_VALUE));
  assertPositiveZero(clampPxPerFrame(-Number.EPSILON));
  assertPositiveZero(clampPxPerFrame(-1e-12));

  assert.equal(clampMmPerFrame(Number.MIN_VALUE), Number.MIN_VALUE);
  assert.equal(clampPxPerFrame(Number.MIN_VALUE), Number.MIN_VALUE);
  assert.ok(mmToPx(Number.MIN_VALUE) >= 0 && Number.isFinite(mmToPx(Number.MIN_VALUE)));
  assert.ok(pxToMm(Number.MIN_VALUE) >= 0 && Number.isFinite(pxToMm(Number.MIN_VALUE)));

  assert.equal(clampMmPerFrame(MAX_MM_PER_FRAME - 1e-9), MAX_MM_PER_FRAME - 1e-9);
  assert.equal(clampMmPerFrame(MAX_MM_PER_FRAME), MAX_MM_PER_FRAME);
  assert.equal(clampMmPerFrame(MAX_MM_PER_FRAME + 1e-9), MAX_MM_PER_FRAME);
  assert.equal(clampMmPerFrame(Number.MAX_VALUE), MAX_MM_PER_FRAME);

  assert.equal(clampPxPerFrame(MAX_PX_PER_FRAME - 1e-9), MAX_PX_PER_FRAME - 1e-9);
  assert.equal(clampPxPerFrame(MAX_PX_PER_FRAME), MAX_PX_PER_FRAME);
  assert.equal(clampPxPerFrame(MAX_PX_PER_FRAME + 1e-9), MAX_PX_PER_FRAME);
  assert.equal(clampPxPerFrame(Number.MAX_VALUE), MAX_PX_PER_FRAME);

  assertClose(mmToScreensPerSec(MAX_MM_PER_FRAME + 100), mmToScreensPerSec(MAX_MM_PER_FRAME));
  assertClose(pxToScreensPerSec(MAX_PX_PER_FRAME + 100), pxToScreensPerSec(MAX_PX_PER_FRAME));
});

test('QA: -0 および負数入力では全関数・全フィールドが +0 を返す', () => {
  for (const input of [-0, -Number.MIN_VALUE, -0.0001, -1, -Number.MAX_VALUE]) {
    assertPositiveZero(clampMmPerFrame(input), `clampMmPerFrame(${input})`);
    assertPositiveZero(clampPxPerFrame(input), `clampPxPerFrame(${input})`);
    assertPositiveZero(mmToPx(input), `mmToPx(${input})`);
    assertPositiveZero(pxToMm(input), `pxToMm(${input})`);
    assertPositiveZero(mmToScreensPerSec(input), `mmToScreensPerSec(${input})`);
    assertPositiveZero(pxToScreensPerSec(input), `pxToScreensPerSec(${input})`);

    const mMm = computeSpeedMetricsFromMm(input);
    assertPositiveZero(mMm.mmPerFrame, `fromMm(${input}).mmPerFrame`);
    assertPositiveZero(mMm.pxPerFrame, `fromMm(${input}).pxPerFrame`);
    assertPositiveZero(mMm.screensPerSec, `fromMm(${input}).screensPerSec`);

    const mPx = computeSpeedMetricsFromPx(input);
    assertPositiveZero(mPx.mmPerFrame, `fromPx(${input}).mmPerFrame`);
    assertPositiveZero(mPx.pxPerFrame, `fromPx(${input}).pxPerFrame`);
    assertPositiveZero(mPx.screensPerSec, `fromPx(${input}).screensPerSec`);
  }
});

test('QA: 非数値・暗黙変換トラップ（Symbol / BigInt / boxed Number / valueOf 等）で例外を出さず +0 になる', () => {
  for (const input of INVALID_INPUTS) {
    assertPositiveZero(clampMmPerFrame(input));
    assertPositiveZero(clampPxPerFrame(input));
    assertPositiveZero(mmToPx(input));
    assertPositiveZero(pxToMm(input));
    assertPositiveZero(mmToScreensPerSec(input));
    assertPositiveZero(pxToScreensPerSec(input));

    const mMm = computeSpeedMetricsFromMm(input);
    assertPositiveZero(mMm.mmPerFrame);
    assertPositiveZero(mMm.pxPerFrame);
    assertPositiveZero(mMm.screensPerSec);

    const mPx = computeSpeedMetricsFromPx(input);
    assertPositiveZero(mPx.mmPerFrame);
    assertPositiveZero(mPx.pxPerFrame);
    assertPositiveZero(mPx.screensPerSec);

    assert.equal(formatMetric(input), '0.00');
  }
});

test('QA: computeSpeedMetrics 系は純粋関数であり返り値オブジェクトを共有しない', () => {
  const a = computeSpeedMetricsFromMm(5);
  a.mmPerFrame = 999;
  a.pxPerFrame = 999;
  a.screensPerSec = 999;

  const b = computeSpeedMetricsFromMm(5);
  assert.equal(b.mmPerFrame, clampMmPerFrame(5));
  assert.equal(b.pxPerFrame, mmToPx(5));
  assert.equal(b.screensPerSec, mmToScreensPerSec(5));

  const c = computeSpeedMetricsFromPx(1920);
  c.mmPerFrame = -1;
  const d = computeSpeedMetricsFromPx(1920);
  assert.equal(d.mmPerFrame, pxToMm(1920));
  assert.equal(d.pxPerFrame, clampPxPerFrame(1920));
  assert.equal(d.screensPerSec, pxToScreensPerSec(1920));
});

// ---------------------------------------------------------------------------
// 5. formatMetric の境界・異常桁数・オーバーフロー安全処理
// ---------------------------------------------------------------------------

test('QA: formatMetric の境界値（0桁・20桁・-0丸め・極大値・不正decimals型）', () => {
  assert.equal(formatMetric(0, 0), '0');
  assert.equal(formatMetric(-0, 0), '0');
  assert.equal(formatMetric(-0.4, 0), '0');
  assert.equal(formatMetric(-0.0049, 2), '0.00');
  assert.equal(formatMetric(-0.005, 2), '0.00');
  assert.equal(formatMetric(-0.0051, 2), '-0.01');
  assert.equal(formatMetric(5, -0), '5');
  assert.equal(formatMetric(5, 20), '5.00000000000000000000');

  // 掛け算で Infinity に溢れる極大有限値でも 'Infinity' にせず安全に '0.00' へフォールバック
  assert.equal(formatMetric(1e308, 2), '0.00');
  assert.equal(formatMetric(-1e308, 2), '0.00');

  // decimals に異常な型を渡しても例外を出さず既定 2 桁にフォールバック
  for (const badDecimals of [-1, 21, 1.5, NaN, Infinity, -Infinity, '2', null, true, false, {}, [], Symbol('2'), 2n]) {
    assert.equal(formatMetric(5, badDecimals), '5.00');
    assert.equal(formatMetric(NaN, badDecimals), '0.00');
  }
});
