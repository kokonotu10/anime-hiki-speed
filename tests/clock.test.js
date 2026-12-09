import test from 'node:test';
import assert from 'node:assert/strict';

import { FPS, FRAME_DURATION_MS, MAX_DELTA_MS, MAX_MODEL_OFFSET } from '../js/constants.js?v=1.0';

import {
  normalizeKoma,
  normalizeOffset,
  computeBgFrame,
  computeModelFrame,
  createVirtualClock,
} from '../js/clock.js?v=1.0';

/** frame = 0..10 の配列を作る */
function frames(count = 11) {
  return Array.from({ length: count }, (_, i) => i);
}

test('computeBgFrame: kbg=1 は背景フレーム＝フレーム', () => {
  const expected = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.deepEqual(frames().map((f) => computeBgFrame(f, 1)), expected);
});

test('computeBgFrame: kbg=2 は 2 コマ打ちで背景を止める', () => {
  const expected = [0, 0, 2, 2, 4, 4, 6, 6, 8, 8, 10];
  assert.deepEqual(frames().map((f) => computeBgFrame(f, 2)), expected);
});

test('computeBgFrame: kbg=3 は 3 コマ打ちで背景を止める', () => {
  const expected = [0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 9];
  assert.deepEqual(frames().map((f) => computeBgFrame(f, 3)), expected);
});

test('computeBgFrame: 式は floor(frame / k) * k', () => {
  for (const k of [1, 2, 3]) {
    for (let f = 0; f <= 60; f += 1) {
      assert.equal(computeBgFrame(f, k), Math.floor(f / k) * k, `frame=${f} k=${k}`);
    }
  }
});

test('computeBgFrame: 不正な k は 1 コマ打ちとして扱う', () => {
  for (const k of [0, 4, 1.5, -1, NaN, Infinity, '2', null, undefined]) {
    assert.equal(computeBgFrame(5, k), 5, `k=${String(k)}`);
  }
});

test('computeBgFrame: 異常な frame は 0 として扱う', () => {
  for (const frame of [NaN, Infinity, -Infinity, -1, -0.5, null, undefined, '3']) {
    assert.equal(computeBgFrame(frame, 2), 0, `frame=${String(frame)}`);
  }
  // -0 も 0（-0 を返さない）
  assert.ok(Object.is(computeBgFrame(-0, 1), 0));
});

test('computeBgFrame: 小数の frame は切り捨てる', () => {
  assert.equal(computeBgFrame(3.9, 1), 3);
  assert.equal(computeBgFrame(3.9, 2), 2);
  assert.equal(computeBgFrame(5.999, 3), 3);
});

test('computeModelFrame: kmodel=2, offset=1 は 1 コマ遅れで打ち始める', () => {
  // floor((frame + 1) / 2) * 2
  const expected = [0, 2, 2, 4, 4, 6, 6, 8, 8, 10, 10];
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 2, 1)), expected);
});

test('computeModelFrame: kmodel=1 は offset 分だけずれる', () => {
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 1, 0)), [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ]);
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 1, 1)), [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  ]);
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 1, 2)), [
    2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
  ]);
});

test('computeModelFrame: kmodel=3 は offset と組み合わせても 3 コマ刻みを保つ', () => {
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 3, 0)), [
    0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 9,
  ]);
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 3, 1)), [
    0, 0, 3, 3, 3, 6, 6, 6, 9, 9, 9,
  ]);
  assert.deepEqual(frames().map((f) => computeModelFrame(f, 3, 2)), [
    0, 3, 3, 3, 6, 6, 6, 9, 9, 9, 12,
  ]);
});

test('computeModelFrame: すべての k × offset で式どおり（打つタイミングが正しくずれる）', () => {
  for (const k of [1, 2, 3]) {
    for (const offset of [0, 1, 2]) {
      for (let f = 0; f <= 72; f += 1) {
        assert.equal(
          computeModelFrame(f, k, offset),
          Math.floor((f + offset) / k) * k,
          `frame=${f} k=${k} offset=${offset}`,
        );
      }
    }
  }
});

test('computeModelFrame: 不正値は既定値（k=1, offset=0）にフォールバックする', () => {
  assert.equal(computeModelFrame(5, 0, 0), 5);
  assert.equal(computeModelFrame(5, NaN, 1), 6);
  assert.equal(computeModelFrame(5, 2, NaN), 4);
  assert.equal(computeModelFrame(5, 2, 'twelve'), 4);
  assert.equal(computeModelFrame(NaN, 2, 1), 0);
});

test('normalizeKoma: 1 / 2 / 3 のみ通す', () => {
  assert.equal(normalizeKoma(1), 1);
  assert.equal(normalizeKoma(2), 2);
  assert.equal(normalizeKoma(3), 3);
});

test('normalizeKoma: 無効値は fallback（既定 1）', () => {
  for (const k of [0, 4, -1, 1.5, 2.0001, NaN, Infinity, '2', null, undefined, true]) {
    assert.equal(normalizeKoma(k), 1, `k=${String(k)}`);
  }
});

test('normalizeKoma: 無効な fallback も 1 に落とす', () => {
  assert.equal(normalizeKoma(0, 2), 2);
  assert.equal(normalizeKoma('x', 3), 3);
  assert.equal(normalizeKoma(0, 9), 1);
  assert.equal(normalizeKoma(0, 1.5), 1);
  assert.equal(normalizeKoma(0, null), 1);
});

test('normalizeOffset: 0〜MAX_MODEL_OFFSET の整数にクランプする', () => {
  assert.equal(normalizeOffset(0), 0);
  assert.equal(normalizeOffset(12), 12);
  assert.equal(normalizeOffset(MAX_MODEL_OFFSET), MAX_MODEL_OFFSET);
  assert.equal(normalizeOffset(MAX_MODEL_OFFSET + 10), MAX_MODEL_OFFSET);
  assert.equal(normalizeOffset(-5), 0);
  assert.equal(normalizeOffset(3.9), 3);
  assert.equal(normalizeOffset(-0.5), 0);
});

test('normalizeOffset: -0 は 0 として返す', () => {
  assert.ok(Object.is(normalizeOffset(-0), 0));
  assert.equal(Object.is(normalizeOffset(-0.4), 0), true);
});

test('normalizeOffset: 有限数値以外は fallback を同様に正規化する', () => {
  assert.equal(normalizeOffset(NaN), 0);
  assert.equal(normalizeOffset(Infinity), 0);
  assert.equal(normalizeOffset(-Infinity), 0);
  assert.equal(normalizeOffset('5'), 0);
  assert.equal(normalizeOffset(null), 0);
  assert.equal(normalizeOffset(undefined), 0);

  assert.equal(normalizeOffset(NaN, 4), 4);
  assert.equal(normalizeOffset(Infinity, 4.9), 4);
  assert.equal(normalizeOffset('x', 100), MAX_MODEL_OFFSET);
  assert.equal(normalizeOffset('x', -3), 0);
  assert.equal(normalizeOffset(NaN, NaN), 0);
  assert.equal(normalizeOffset(NaN, Infinity), 0);
});

test('createVirtualClock: 初期状態は停止中・フレーム 0', () => {
  const clock = createVirtualClock();
  assert.equal(clock.getFrame(), 0);
  assert.equal(clock.getIsPlaying(), false);
});

test('createVirtualClock: play / pause / toggle', () => {
  const clock = createVirtualClock();

  clock.play();
  assert.equal(clock.getIsPlaying(), true);
  assert.equal(clock.getFrame(), 0);

  clock.pause();
  assert.equal(clock.getIsPlaying(), false);

  assert.equal(clock.toggle(), true);
  assert.equal(clock.getIsPlaying(), true);
  assert.equal(clock.toggle(), false);
  assert.equal(clock.getIsPlaying(), false);
});

test('createVirtualClock: 停止中は advanceByMs で進まない', () => {
  const clock = createVirtualClock();
  assert.deepEqual(clock.advanceByMs(1000), { advancedFrames: 0, frame: 0 });
  assert.equal(clock.getFrame(), 0);
});

test('createVirtualClock: 停止中は tick で進まない', () => {
  const clock = createVirtualClock();
  assert.deepEqual(clock.tick(0), { advancedFrames: 0, frame: 0 });
  assert.deepEqual(clock.tick(5000), { advancedFrames: 0, frame: 0 });
  assert.equal(clock.getFrame(), 0);
});

test('createVirtualClock: 60Hz（16.666ms 刻み）60 回でちょうど 24 コマ進む', () => {
  const clock = createVirtualClock();
  clock.play();

  const stepMs = 1000 / 60;
  let advanced = 0;
  for (let i = 0; i < 60; i += 1) {
    advanced += clock.advanceByMs(stepMs).advancedFrames;
  }

  assert.equal(advanced, 24);
  assert.equal(clock.getFrame(), 24);
});

test('createVirtualClock: 120Hz（8.333ms 刻み）120 回でちょうど 24 コマ進む', () => {
  const clock = createVirtualClock();
  clock.play();

  const stepMs = 1000 / 120;
  let advanced = 0;
  for (let i = 0; i < 120; i += 1) {
    advanced += clock.advanceByMs(stepMs).advancedFrames;
  }

  assert.equal(advanced, 24);
  assert.equal(clock.getFrame(), 24);
});

test('createVirtualClock: 144Hz（6.944ms 刻み）でも 24fps 相当で進む', () => {
  const clock = createVirtualClock();
  clock.play();

  const stepMs = 1000 / 144;
  for (let i = 0; i < 144; i += 1) {
    clock.advanceByMs(stepMs);
  }

  assert.equal(clock.getFrame(), 24);
});

test('createVirtualClock: tick のタイムスタンプでも 60Hz 60 回でがっちり 24 コマ', () => {
  const clock = createVirtualClock();
  clock.play();

  const stepMs = 1000 / 60;
  // 初回 tick はタイムスタンプの記録だけなので、先に 1 回叩いておく
  assert.deepEqual(clock.tick(0), { advancedFrames: 0, frame: 0 });

  let advanced = 0;
  for (let i = 1; i <= 60; i += 1) {
    advanced += clock.tick(i * stepMs).advancedFrames;
  }

  assert.equal(advanced, 24);
  assert.equal(clock.getFrame(), 24);
});

test('createVirtualClock: 1 秒分をまとめて進めても 24 コマ（端数は次回に持ち越す）', () => {
  const clock = createVirtualClock();
  clock.play();

  // 250ms ずつ = 6 コマ × 4 回
  for (let i = 0; i < 4; i += 1) {
    assert.equal(clock.advanceByMs(250).advancedFrames, 6);
  }
  assert.equal(clock.getFrame(), 24);

  // 端数（FRAME_DURATION_MS の半分）は積み上がって 1 コマになる
  const half = FRAME_DURATION_MS / 2;
  assert.equal(clock.advanceByMs(half).advancedFrames, 0);
  assert.equal(clock.advanceByMs(half).advancedFrames, 1);
  assert.equal(clock.getFrame(), 25);
});

test('createVirtualClock: pause → play 再開時にタイムスタンプが飛んでいても暴走しない', () => {
  const clock = createVirtualClock();
  clock.play();

  clock.tick(0);
  clock.tick(1000 / 60);

  clock.pause();
  clock.play();

  // 再開直後は記録時刻が無いので進まない
  assert.deepEqual(clock.tick(500000), { advancedFrames: 0, frame: 0 });
  // 2 回目からはその差分で進む
  assert.deepEqual(clock.tick(500000 + FRAME_DURATION_MS), { advancedFrames: 1, frame: 1 });
});

test('createVirtualClock: タブ復帰相当の巨大 deltaMs は MAX_DELTA_MS でクランプされる', () => {
  const clamped = createVirtualClock();
  clamped.play();

  const huge = createVirtualClock();
  huge.play();

  const fromHuge = clamped.advanceByMs(10000);
  const fromMax = huge.advanceByMs(MAX_DELTA_MS);

  assert.deepEqual(fromHuge, fromMax);
  assert.equal(fromMax.advancedFrames, 6); // 250ms = 6 コマ
  assert.equal(fromHuge.frame, 6);
  assert.equal(fromHuge.advancedFrames, 6);
});

test('createVirtualClock: tick でも巨大 delta はクランプされる', () => {
  const clock = createVirtualClock();
  clock.play();
  clock.tick(0);
  const result = clock.tick(10000);
  assert.equal(result.advancedFrames, 6);
  assert.equal(result.frame, 6);
});

test('createVirtualClock: reset はフレームと端数を 0 に戻し、再生状態は維持する', () => {
  const clock = createVirtualClock();
  clock.play();
  clock.advanceByMs(100);
  assert.ok(clock.getFrame() > 0);

  clock.reset();
  assert.equal(clock.getFrame(), 0);
  assert.equal(clock.getIsPlaying(), true);

  // 端数も消えているので、1 コマに満たない時間では進まない
  assert.equal(clock.advanceByMs(FRAME_DURATION_MS / 2).advancedFrames, 0);
});

test('createVirtualClock: reset 後は tick の記録時刻も捨てる', () => {
  const clock = createVirtualClock();
  clock.play();
  clock.tick(0);
  clock.tick(1000);
  clock.reset();

  assert.deepEqual(clock.tick(999999), { advancedFrames: 0, frame: 0 });
});

test('createVirtualClock: step は整数フレームを加算し、0 未満にしない', () => {
  const clock = createVirtualClock();
  assert.equal(clock.step(), 1);
  assert.equal(clock.step(), 2);
  assert.equal(clock.step(3), 5);
  assert.equal(clock.step(-2), 3);
  assert.equal(clock.step(-100), 0);
  assert.equal(clock.step(2.9), 2);
  assert.equal(clock.step(NaN), 2);
  assert.equal(clock.getFrame(), 2);
});

test('createVirtualClock: advanceByMs の異常値は進めない', () => {
  const clock = createVirtualClock();
  clock.play();

  for (const delta of [NaN, Infinity, -Infinity, -1, -0.001, 0, null, undefined, '16']) {
    assert.deepEqual(
      clock.advanceByMs(delta),
      { advancedFrames: 0, frame: 0 },
      `delta=${String(delta)}`,
    );
  }
  assert.equal(clock.getFrame(), 0);
});

test('createVirtualClock: tick の異常値は進めない', () => {
  const clock = createVirtualClock();
  clock.play();
  clock.tick(0);

  for (const ts of [NaN, Infinity, -Infinity, null, undefined, '100']) {
    assert.deepEqual(clock.tick(ts), { advancedFrames: 0, frame: 0 }, `ts=${String(ts)}`);
  }
  assert.equal(clock.getFrame(), 0);
});

test('createVirtualClock: getSnapshot はコマ打ちと位置を反映する', () => {
  const clock = createVirtualClock();

  assert.deepEqual(clock.getSnapshot(), {
    frame: 0,
    bgFrame: 0,
    modelFrame: 0,
    isPlaying: false,
  });

  clock.play();
  clock.advanceByMs(6 * FRAME_DURATION_MS + 1);
  assert.equal(clock.getFrame(), 6);

  assert.deepEqual(clock.getSnapshot(2, 2, 1), {
    frame: 6,
    bgFrame: 6,
    modelFrame: 6,
    isPlaying: true,
  });

  assert.deepEqual(clock.getSnapshot(3, 3, 2), {
    frame: 6,
    bgFrame: 6,
    modelFrame: 6,
    isPlaying: true,
  });

  clock.advanceByMs(FRAME_DURATION_MS);
  assert.equal(clock.getFrame(), 7);
  assert.deepEqual(clock.getSnapshot(2, 2, 1), {
    frame: 7,
    bgFrame: 6,
    modelFrame: 8,
    isPlaying: true,
  });
});

test('createVirtualClock: getSnapshot の不正値は既定値で計算する', () => {
  const clock = createVirtualClock();
  clock.step(4);
  assert.deepEqual(clock.getSnapshot(NaN, 0, NaN), {
    frame: 4,
    bgFrame: 4,
    modelFrame: 4,
    isPlaying: false,
  });
});

test('createVirtualClock: options の不正値は既定値にフォールバックする', () => {
  for (const options of [undefined, null, {}, { fps: 0 }, { fps: NaN }, { fps: -1 }, { maxDeltaMs: 0 }, { maxDeltaMs: NaN }, 'oops', 42]) {
    const clock = createVirtualClock(options);
    clock.play();
    // 1000ms は MAX_DELTA_MS でクランプされるので 6 コマ
    assert.equal(clock.advanceByMs(1000).advancedFrames, 6, `options=${String(options)}`);
    assert.equal(clock.getFrame(), 6);
  }
});

test('createVirtualClock: fps オプションを指定すると 1 秒あたりそのコマ数で進む', () => {
  const clock = createVirtualClock({ fps: 12 });
  clock.play();
  for (let i = 0; i < 12; i += 1) {
    clock.advanceByMs(1000 / 12);
  }
  assert.equal(clock.getFrame(), 12);
});

test('createVirtualClock: maxDeltaMs オプションでクランプ幅を変えられる', () => {
  const clock = createVirtualClock({ maxDeltaMs: 100 });
  clock.play();
  assert.equal(clock.advanceByMs(5000).advancedFrames, 2); // 100ms = 2 コマ
});

test('createVirtualClock: FPS と MAX_DELTA_MS の既定値に一致する', () => {
  const clock = createVirtualClock();
  clock.play();
  // 1 コマぶんのちょうど 1/24 秒で 1 コマ
  assert.equal(clock.advanceByMs(1000 / FPS).advancedFrames, 1);
});

test('createVirtualClock: 30 秒連続再生してもフレーム数が経過時間と一致する', () => {
  const clock = createVirtualClock();
  clock.play();

  const stepMs = 1000 / 60;
  for (let i = 0; i < 60 * 30; i += 1) {
    clock.advanceByMs(stepMs);
  }

  assert.equal(clock.getFrame(), 24 * 30);
});
