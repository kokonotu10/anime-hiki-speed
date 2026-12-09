import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ASSET_VERSION,
  FPS,
  FRAME_DURATION_MS,
  VALID_KOMA,
  MIN_MODEL_OFFSET,
  MAX_MODEL_OFFSET,
  MAX_DELTA_MS,
} from '../js/constants.js?v=1.1';

import {
  normalizeKoma,
  normalizeOffset,
  computeBgFrame,
  computeModelFrame,
  createVirtualClock,
} from '../js/clock.js?v=1.1';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const NON_FINITE_AND_NON_NUMBER_TRAPS = [
  NaN,
  Infinity,
  -Infinity,
  '0',
  '1',
  '2',
  '5',
  '',
  '   ',
  null,
  undefined,
  true,
  false,
  {},
  [],
  [2],
  new Number(2),
  { valueOf: () => 2 },
  { [Symbol.toPrimitive]: () => 2 },
  new Date(2),
  Symbol('2'),
  2n,
  0n,
  () => 2,
];

function assertPositiveZero(value, label = '') {
  assert.ok(
    Object.is(value, 0),
    `${label ? `${label}: ` : ''}expected +0, got ${Object.is(value, -0) ? '-0' : String(value)}`,
  );
}

// ---------------------------------------------------------------------------
// 1. ESM キャッシュ規約・ブラウザ互換（Node 固有 API 非依存）の検証
// ---------------------------------------------------------------------------

test('QA: js/clock.js は ?v=<ASSET_VERSION> 相対 import を使い Node 固有 API に依存しない', () => {
  const clockSrc = fs.readFileSync(path.join(ROOT_DIR, 'js', 'clock.js'), 'utf8');

  assert.match(
    clockSrc,
    new RegExp(`from\\s+['"]\\.\\/constants\\.js\\?v=${ASSET_VERSION.replace('.', '\\.')}['"]`),
    'js/clock.js must import ./constants.js with ?v=<ASSET_VERSION>',
  );

  assert.doesNotMatch(clockSrc, /\bfrom\s+['"]node:/, 'must not import node:* modules');
  assert.doesNotMatch(clockSrc, /\brequire\s*\(/, 'must not use CommonJS require()');
  assert.doesNotMatch(clockSrc, /\bprocess\./, 'must not depend on Node process global');
  assert.doesNotMatch(clockSrc, /\bBuffer\b/, 'must not depend on Node Buffer global');
});

// ---------------------------------------------------------------------------
// 2. 設計書公式の厳密一致と境界値
// ---------------------------------------------------------------------------

test('QA: normalizeKoma は 1/2/3 のみ許可し異常値・暗黙変換トラップを安全にフォールバックする', () => {
  for (const valid of VALID_KOMA) {
    assert.equal(normalizeKoma(valid), valid);
    assert.equal(normalizeKoma(valid, 3), valid);
  }

  const invalidNumbers = [0, -0, -1, -2, 0.5, 1.5, 2.999, 3.0001, 4, 24, Number.MAX_SAFE_INTEGER];
  for (const invalid of [...invalidNumbers, ...NON_FINITE_AND_NON_NUMBER_TRAPS]) {
    assert.equal(normalizeKoma(invalid), 1, `default fallback for ${String(invalid)}`);
    assert.equal(normalizeKoma(invalid, 2), 2, `fallback=2 for ${String(invalid)}`);
    assert.equal(normalizeKoma(invalid, 3), 3, `fallback=3 for ${String(invalid)}`);
    assert.equal(normalizeKoma(invalid, invalid), 1, `invalid fallback for ${String(invalid)}`);
  }
});

test('QA: normalizeOffset は [MIN_MODEL_OFFSET, MAX_MODEL_OFFSET] クランプ・整数化・-0→+0 を保証する', () => {
  assertPositiveZero(normalizeOffset(0), '0');
  assertPositiveZero(normalizeOffset(-0), '-0');
  assertPositiveZero(normalizeOffset(-0.0001), '-0.0001');
  assertPositiveZero(normalizeOffset(-0.9999), '-0.9999');
  assertPositiveZero(normalizeOffset(-1), '-1');
  assertPositiveZero(normalizeOffset(-1e12), '-1e12');
  assertPositiveZero(normalizeOffset(-Number.MAX_VALUE), '-MAX_VALUE');
  assertPositiveZero(normalizeOffset(0.9999), '0.9999');

  for (let i = MIN_MODEL_OFFSET; i <= MAX_MODEL_OFFSET; i += 1) {
    assert.equal(normalizeOffset(i), i);
    assert.equal(normalizeOffset(i + 0.9), i);
  }

  assert.equal(normalizeOffset(MAX_MODEL_OFFSET + 0.1), MAX_MODEL_OFFSET);
  assert.equal(normalizeOffset(MAX_MODEL_OFFSET + 1), MAX_MODEL_OFFSET);
  assert.equal(normalizeOffset(1e12), MAX_MODEL_OFFSET);
  assert.equal(normalizeOffset(Number.MAX_VALUE), MAX_MODEL_OFFSET);

  for (const trap of NON_FINITE_AND_NON_NUMBER_TRAPS) {
    assertPositiveZero(normalizeOffset(trap), `trap=${String(trap)}`);
    assert.equal(normalizeOffset(trap, 7.8), 7, `trap fallback=7.8 for ${String(trap)}`);
    assert.equal(normalizeOffset(trap, 999), MAX_MODEL_OFFSET, `trap fallback=999 for ${String(trap)}`);
    assertPositiveZero(normalizeOffset(trap, -0), `trap fallback=-0 for ${String(trap)}`);
    assertPositiveZero(normalizeOffset(trap, -0.5), `trap fallback=-0.5 for ${String(trap)}`);
    assertPositiveZero(normalizeOffset(trap, trap), `double trap for ${String(trap)}`);
  }
});

test('QA: computeBgFrame / computeModelFrame は設計書公式と全組み合わせで厳密一致する', () => {
  for (const k of VALID_KOMA) {
    for (let f = 0; f <= 120; f += 1) {
      assert.equal(computeBgFrame(f, k), Math.floor(f / k) * k, `bg f=${f} k=${k}`);
    }
    for (let offset = MIN_MODEL_OFFSET; offset <= MAX_MODEL_OFFSET; offset += 1) {
      for (let f = 0; f <= 72; f += 1) {
        assert.equal(
          computeModelFrame(f, k, offset),
          Math.floor((f + offset) / k) * k,
          `model f=${f} k=${k} offset=${offset}`,
        );
      }
    }
  }
});

test('QA: computeBgFrame / computeModelFrame の負値・小数・-0・異常値・巨大フレーム境界', () => {
  // -0 や負数・非数値で +0 を返し例外を出さない
  for (const badFrame of [-0, -Number.MIN_VALUE, -0.1, -1, -1e9, ...NON_FINITE_AND_NON_NUMBER_TRAPS]) {
    assertPositiveZero(computeBgFrame(badFrame, 1), `bg badFrame=${String(badFrame)}`);
    assertPositiveZero(computeBgFrame(badFrame, 2), `bg(k=2) badFrame=${String(badFrame)}`);
    assertPositiveZero(computeModelFrame(badFrame, 1, 0), `model badFrame=${String(badFrame)}`);
    assert.equal(computeModelFrame(badFrame, 2, 1), 0, `model(k=2,off=1) badFrame=${String(badFrame)}`);
    assert.equal(computeModelFrame(badFrame, 2, 2), 2, `model(k=2,off=2) badFrame=${String(badFrame)}`);
  }

  // 小数フレームは floor 後に公式適用
  assert.equal(computeBgFrame(0.999999, 1), 0);
  assert.equal(computeBgFrame(5.999999, 2), 4);
  assert.equal(computeBgFrame(5.999999, 3), 3);
  assert.equal(computeModelFrame(5.999999, 2, 1), 6);
  assert.equal(computeModelFrame(5.999999, 3, 2.9), 6);

  // 巨大フレーム（1e7 / 1e9 / 1e12 / 1e15）でも安全かつ公式厳密一致
  for (const bigFrame of [1e7, 1e7 + 1, 1e7 + 2, 1e9 + 1, 1e12 + 2, 1e15 + 1]) {
    for (const k of VALID_KOMA) {
      assert.equal(computeBgFrame(bigFrame, k), Math.floor(bigFrame / k) * k);
      for (const offset of [0, 1, 2, MAX_MODEL_OFFSET]) {
        assert.equal(
          computeModelFrame(bigFrame, k, offset),
          Math.floor((bigFrame + offset) / k) * k,
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 3. 60Hz / 120Hz / 144Hz 長時間非ドリフト・不規則刻み・+1e-9 副作用監査
// ---------------------------------------------------------------------------

test('QA: 60Hz / 120Hz / 144Hz の 1s / 10s / 100s / 1000s 連続再生でドリフト 0（advanceByMs & tick）', () => {
  for (const hz of [60, 120, 144]) {
    const stepMs = 1000 / hz;
    for (const sec of [1, 10, 100, 1000]) {
      const steps = hz * sec;
      const expected = FPS * sec;

      const byDelta = createVirtualClock();
      byDelta.play();
      for (let i = 0; i < steps; i += 1) {
        byDelta.advanceByMs(stepMs);
      }
      assert.equal(byDelta.getFrame(), expected, `advanceByMs ${hz}Hz ${sec}s`);

      const byTick = createVirtualClock();
      byTick.play();
      byTick.tick(0);
      for (let i = 1; i <= steps; i += 1) {
        byTick.tick(i * stepMs);
      }
      assert.equal(byTick.getFrame(), expected, `tick(t0=0) ${hz}Hz ${sec}s`);
    }
  }
});

test('QA: 非ゼロ基準タイムスタンプ（performance.now 相当）でも 60/120/144Hz でドリフト 0', () => {
  for (const baseMs of [100.3, 12345.678, 1e7]) {
    for (const hz of [60, 120, 144]) {
      const stepMs = 1000 / hz;
      for (const sec of [10, 100]) {
        const steps = hz * sec;
        const expected = FPS * sec;

        const clock = createVirtualClock();
        clock.play();
        clock.tick(baseMs);
        for (let i = 1; i <= steps; i += 1) {
          clock.tick(baseMs + i * stepMs);
        }
        assert.equal(clock.getFrame(), expected, `base=${baseMs} ${hz}Hz ${sec}s`);
      }
    }
  }
});

test('QA: 不規則刻み・ジッター刻み・微小刻みでも長時間ドリフト 0', () => {
  // 59.94Hz (1001/60 ms) × 60,000 = 1,001,000 ms = 1001s = 24,024 コマ
  {
    const clock = createVirtualClock();
    clock.play();
    const step = 1001 / 60;
    for (let i = 0; i < 60000; i += 1) {
      clock.advanceByMs(step);
    }
    assert.equal(clock.getFrame(), 24024);
  }

  // 75Hz (1000/75 ms) × 75,000 = 1000s = 24,000 コマ
  {
    const clock = createVirtualClock();
    clock.play();
    const step = 1000 / 75;
    for (let i = 0; i < 75000; i += 1) {
      clock.advanceByMs(step);
    }
    assert.equal(clock.getFrame(), 24000);
  }

  // 16ms / 17ms 交互 × 60,000 = 990,000 ms = 990s = 23,760 コマ
  {
    const clock = createVirtualClock();
    clock.play();
    for (let i = 0; i < 60000; i += 1) {
      clock.advanceByMs(i % 2 === 0 ? 16 : 17);
    }
    assert.equal(clock.getFrame(), 23760);
  }

  // 微小刻み 0.1ms × 100,000 = 10s = 240 コマ
  {
    const clock = createVirtualClock();
    clock.play();
    for (let i = 0; i < 100000; i += 1) {
      clock.advanceByMs(0.1);
    }
    assert.equal(clock.getFrame(), 240);
  }

  // 1ms × 100,000 = 100s = 2,400 コマ
  {
    const clock = createVirtualClock();
    clock.play();
    for (let i = 0; i < 100000; i += 1) {
      clock.advanceByMs(1);
    }
    assert.equal(clock.getFrame(), 2400);
  }

  // 割り切れない分数刻み（1/3, 1/7, 1/10 コマ）× 100s = 2,400 コマ
  for (const div of [3, 7, 10]) {
    const clock = createVirtualClock();
    clock.play();
    const step = FRAME_DURATION_MS / div;
    for (let i = 0; i < 2400 * div; i += 1) {
      clock.advanceByMs(step);
    }
    assert.equal(clock.getFrame(), 2400, `FRAME_DURATION_MS/${div} over 100s`);
  }

  // 決定的ジッター（10〜24ms）を合計 1,000,000ms（1000s）投入 = 24,000 コマ
  {
    const clock = createVirtualClock();
    clock.play();
    let seed = 123456789;
    const nextRand = () => {
      seed = (1103515245 * seed + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    let totalMs = 0;
    const targetMs = 1000000;
    while (totalMs + 25 < targetMs) {
      const delta = 10 + nextRand() * 14;
      clock.advanceByMs(delta);
      totalMs += delta;
    }
    clock.advanceByMs(targetMs - totalMs);
    assert.equal(clock.getFrame(), 24000);
  }
});

test('QA: +1e-9 許容値の境界閾値（~4.167e-8 ms）と負蓄積クランプの非破壊性を検証する', () => {
  // 許容値（1e-9 コマ ≒ 4.1667e-8 ms）より手前では早進みしない
  for (const deficit of [1e-6, 1e-7, 5e-8, 4.1667e-8]) {
    const clock = createVirtualClock();
    clock.play();
    assert.equal(
      clock.advanceByMs(FRAME_DURATION_MS - deficit).advancedFrames,
      0,
      `deficit=${deficit} must not advance early`,
    );
    // 残りの不足分を足せば 1 コマちょうど進む
    assert.equal(clock.advanceByMs(deficit).advancedFrames, 1, `remaining deficit=${deficit}`);
    assert.equal(clock.getFrame(), 1);
  }

  // 許容値以内（< 4.1667e-8 ms）は丸め誤差吸収として 1 コマ進み、直後の正常刻みで暴走しない
  for (const delta of [
    FRAME_DURATION_MS - 4.1666e-8,
    FRAME_DURATION_MS - 1e-8,
    FRAME_DURATION_MS * (1 - 1e-10),
    FRAME_DURATION_MS - 1e-11,
  ]) {
    const clock = createVirtualClock();
    clock.play();
    assert.equal(clock.advanceByMs(delta).advancedFrames, 1, `within eps delta=${delta}`);
    // アキュムレータが 0 クランプされた後も 0.5 コマでは進まず、さらに 0.5 コマで 1 コマ進む
    assert.equal(clock.advanceByMs(FRAME_DURATION_MS / 2).advancedFrames, 0);
    assert.equal(clock.advanceByMs(FRAME_DURATION_MS / 2).advancedFrames, 1);
    assert.equal(clock.getFrame(), 2);
  }

  // 許容値外（FRAME_DURATION_MS - 1e-6）を 1000 回連続投入しても体系的正ドリフトなし（期待 999 コマ）
  {
    const clock = createVirtualClock();
    clock.play();
    const delta = FRAME_DURATION_MS - 1e-6;
    for (let i = 0; i < 1000; i += 1) {
      clock.advanceByMs(delta);
    }
    const exactFloor = Math.floor((delta * 1000) / FRAME_DURATION_MS);
    assert.equal(exactFloor, 999);
    assert.equal(clock.getFrame(), 999);
  }

  // 最悪合成ケース（FRAME_DURATION_MS - 1e-11 を 24,000 回 = 1000s）でも理論誤差上限 1e-9 コマ/回 以内
  {
    const clock = createVirtualClock();
    clock.play();
    const delta = FRAME_DURATION_MS - 1e-11;
    const count = 24000;
    for (let i = 0; i < count; i += 1) {
      clock.advanceByMs(delta);
    }
    const exactFrames = (delta * count) / FRAME_DURATION_MS;
    assert.equal(clock.getFrame(), 24000);
    assert.ok(Math.abs(clock.getFrame() - exactFrames) < 1e-5);
  }
});

// ---------------------------------------------------------------------------
// 4. クロック状態遷移・暴走防止・異常系・不変性
// ---------------------------------------------------------------------------

test('QA: 停止中の tick / advanceByMs はフレームを進めず lastTimestampMs も汚染しない', () => {
  const clock = createVirtualClock();
  assert.deepEqual(clock.advanceByMs(FRAME_DURATION_MS * 3), { advancedFrames: 0, frame: 0 });
  assert.deepEqual(clock.tick(0), { advancedFrames: 0, frame: 0 });
  assert.deepEqual(clock.tick(10000), { advancedFrames: 0, frame: 0 });
  assert.equal(clock.getFrame(), 0);

  // 再生開始直後の初回 tick は 0 コマ（停止中に渡した 10000ms の影響を受けない）
  clock.play();
  assert.deepEqual(clock.tick(50000), { advancedFrames: 0, frame: 0 });
  assert.deepEqual(clock.tick(50000 + FRAME_DURATION_MS), { advancedFrames: 1, frame: 1 });
});

test('QA: pause → 長時間経過 → play → 初回 tick は 0 コマ進行（デルタ暴走なし）', () => {
  const clock = createVirtualClock();
  clock.play();
  clock.tick(1000);
  assert.deepEqual(clock.tick(1000 + FRAME_DURATION_MS * 2), { advancedFrames: 2, frame: 2 });

  clock.pause();
  // 停止中に長時間後のタイムスタンプが来ても進まない
  assert.deepEqual(clock.tick(1e8), { advancedFrames: 0, frame: 2 });

  clock.play();
  // 再開初回 tick は 0 コマ進行
  assert.deepEqual(clock.tick(1e8 + 500000), { advancedFrames: 0, frame: 2 });
  // 2 回目から通常進行
  assert.deepEqual(clock.tick(1e8 + 500000 + FRAME_DURATION_MS), { advancedFrames: 1, frame: 3 });

  // 再生中に再度 play() してもタイムスタンプが再基準化され暴走しない
  clock.play();
  assert.deepEqual(clock.tick(2e8), { advancedFrames: 0, frame: 3 });
});

test('QA: MAX_DELTA_MS (250ms = 6 コマ) クランプが advanceByMs / tick 両方で効く', () => {
  for (const hugeMs of [MAX_DELTA_MS, 1000, 1e6, 1e9, Number.MAX_VALUE]) {
    const c1 = createVirtualClock();
    c1.play();
    const r1 = c1.advanceByMs(hugeMs);
    assert.deepEqual(r1, { advancedFrames: 6, frame: 6 }, `advanceByMs(${hugeMs})`);
  }

  for (const jumpMs of [MAX_DELTA_MS, 1000, 1e6, 1e9]) {
    const c2 = createVirtualClock();
    c2.play();
    c2.tick(0);
    const r2 = c2.tick(jumpMs);
    assert.deepEqual(r2, { advancedFrames: 6, frame: 6 }, `tick(${jumpMs})`);
  }

  // 端数持ち越しがある状態で巨大デルタが来ても 250ms 加算分（6 コマ）のみ進み暴走しない
  const c3 = createVirtualClock();
  c3.play();
  assert.equal(c3.advanceByMs(FRAME_DURATION_MS - 0.001).advancedFrames, 0);
  assert.deepEqual(c3.advanceByMs(1e9), { advancedFrames: 6, frame: 6 });
});

test('QA: 逆行タイムスタンプや非有限タイムスタンプでフレーム逆行・アキュムレータ破壊・例外が起きない', () => {
  const clock = createVirtualClock();
  clock.play();
  clock.tick(1000);
  // 0.5 コマ分の端数を溜める
  assert.deepEqual(clock.tick(1000 + FRAME_DURATION_MS / 2), { advancedFrames: 0, frame: 0 });

  // 非有限・非数値タイムスタンプはすべて無視され、lastTimestampMs も端数も維持される
  for (const badTs of NON_FINITE_AND_NON_NUMBER_TRAPS) {
    assert.deepEqual(clock.tick(badTs), { advancedFrames: 0, frame: 0 }, `badTs=${String(badTs)}`);
  }

  // 元のタイムスタンプ基準から残り 0.5 コマ進めば 1 コマに達する
  assert.deepEqual(clock.tick(1000 + FRAME_DURATION_MS), { advancedFrames: 1, frame: 1 });

  // 逆行タイムスタンプ t2 < t1 でもフレーム逆行・例外なし、端数も破壊されない
  const baseTs = 1000 + FRAME_DURATION_MS;
  assert.deepEqual(clock.tick(baseTs + FRAME_DURATION_MS / 2), { advancedFrames: 0, frame: 1 });
  assert.deepEqual(clock.tick(baseTs - 500), { advancedFrames: 0, frame: 1 });
  assert.equal(clock.getFrame(), 1);

  // 逆行先から 0.5 コマ進めば持ち越していた 0.5 コマと合算されて 2 コマ目に進む
  assert.deepEqual(clock.tick(baseTs - 500 + FRAME_DURATION_MS / 2), { advancedFrames: 1, frame: 2 });
});

test('QA: reset() はフレーム・端数・lastTimestampMs を初期化しつつ再生状態を維持する', () => {
  // 再生中に reset()
  const playing = createVirtualClock();
  playing.play();
  playing.tick(1000);
  playing.tick(1000 + FRAME_DURATION_MS * 2.8);
  assert.equal(playing.getFrame(), 2);

  playing.reset();
  assert.equal(playing.getFrame(), 0);
  assert.equal(playing.getIsPlaying(), true);
  // 0.8 コマの端数が消えているため 0.5 コマでは進まない
  assert.equal(playing.advanceByMs(FRAME_DURATION_MS * 0.5).advancedFrames, 0);
  // lastTimestampMs も消えているため大きな timestamp の初回 tick は 0 コマ
  assert.deepEqual(playing.tick(999999), { advancedFrames: 0, frame: 0 });

  // 停止中に reset()
  const paused = createVirtualClock();
  paused.step(5);
  paused.reset();
  assert.equal(paused.getFrame(), 0);
  assert.equal(paused.getIsPlaying(), false);
});

test('QA: toggle() と step() の境界値（正・0・-0・負・小数・非数値・大値）', () => {
  const clock = createVirtualClock();
  assert.equal(clock.toggle(), true);
  assert.equal(clock.getIsPlaying(), true);
  clock.tick(100);
  assert.equal(clock.toggle(), false);
  assert.equal(clock.getIsPlaying(), false);
  assert.equal(clock.toggle(), true);
  // toggle で再開した初回 tick も 0 コマ進行
  assert.deepEqual(clock.tick(100000), { advancedFrames: 0, frame: 0 });

  clock.pause();
  assertPositiveZero(clock.step(0), 'step(0)');
  assertPositiveZero(clock.step(-0), 'step(-0)');
  assertPositiveZero(clock.step(-1), 'step(-1) at 0');
  assert.equal(clock.step(), 1);
  assert.equal(clock.step(2.9), 3);
  assert.equal(clock.step(-1.9), 2);
  assert.equal(clock.step(1e7), 1e7 + 2);
  assert.equal(clock.step(-1e7 - 5), 0);
  assertPositiveZero(clock.getFrame(), 'after underflow');

  for (const trap of NON_FINITE_AND_NON_NUMBER_TRAPS) {
    if (trap === undefined) {
      // JS のデフォルト引数 (deltaFrames = 1) として +1 進む
      assert.equal(clock.step(undefined), 1, 'step(undefined) uses default +1');
      assert.equal(clock.step(-1), 0);
    } else {
      assert.equal(clock.step(trap), 0, `step(${String(trap)})`);
    }
  }
});

test('QA: getSnapshot / advanceByMs / tick の返り値改変が内部状態を汚染せず、複数インスタンスは独立する', () => {
  const a = createVirtualClock();
  const b = createVirtualClock();

  a.play();
  const adv = a.advanceByMs(FRAME_DURATION_MS * 3);
  adv.frame = 999;
  adv.advancedFrames = 999;
  assert.equal(a.getFrame(), 3);

  const snap1 = a.getSnapshot(2, 3, 1);
  assert.deepEqual(snap1, {
    frame: 3,
    bgFrame: 2,
    modelFrame: 3,
    isPlaying: true,
  });

  // 返り値を破壊しても内部状態に影響しない
  snap1.frame = -999;
  snap1.bgFrame = -999;
  snap1.modelFrame = -999;
  snap1.isPlaying = false;

  const snap2 = a.getSnapshot(2, 3, 1);
  assert.notEqual(snap1, snap2);
  assert.deepEqual(snap2, {
    frame: 3,
    bgFrame: 2,
    modelFrame: 3,
    isPlaying: true,
  });
  assert.equal(a.getFrame(), 3);
  assert.equal(a.getIsPlaying(), true);

  // 別インスタンス b には一切影響しない
  assert.deepEqual(b.getSnapshot(2, 3, 1), {
    frame: 0,
    bgFrame: 0,
    modelFrame: 0,
    isPlaying: false,
  });
});
