import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeStridePxPerFrame } from '../js/units.js?v=1.1';

import {
  FIGURE_HEIGHT_PX,
  FIGURE_STRIDE_PX,
  DEFAULT_FRAMES_PER_STEP,
  VALID_FIGURE_KINDS,
  RUN_SUPPORT_RATIO,
  computeFigurePose,
  drawMannequinFigure,
  registerFigurePainter,
  getFigurePainter,
  resetFigurePainters,
} from '../js/figure.js?v=1.1';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const ANKLE_Y_PX = FIGURE_HEIGHT_PX * 0.035;

/**
 * Canvas 2D コンテキストのモック。呼ばれたメソッドとプロパティ代入をすべて記録する。
 * （tests/renderer.test.js と同じ方式・figure.js が呼ぶ API のみ）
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
  const ctx = { calls, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter' };
  for (const m of [
    'save', 'restore', 'translate', 'scale',
    'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'ellipse',
    'fill', 'stroke',
  ]) {
    ctx[m] = record(m);
  }
  return ctx;
}

const count = (ctx, name) => ctx.calls.filter((c) => c.name === name).length;
const callsOf = (ctx, name) => ctx.calls.filter((c) => c.name === name);

/** 姿勢オブジェクトから数値をすべて集める */
function collectNumbers(value, out = []) {
  if (typeof value === 'number') {
    out.push(value);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) collectNumbers(child, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 定数・ソース規約
// ---------------------------------------------------------------------------

test('人形の定数: 身長・歩幅・既定の1歩のコマ数', () => {
  assert.equal(FIGURE_HEIGHT_PX, 480);
  assert.deepEqual(FIGURE_STRIDE_PX, { walk: 160, run: 280 });
  assert.deepEqual(DEFAULT_FRAMES_PER_STEP, { walk: 12, run: 6 });
  assert.deepEqual(VALID_FIGURE_KINDS, ['walk', 'run']);
  assert.ok(RUN_SUPPORT_RATIO > 0 && RUN_SUPPORT_RATIO < 1);
});

test('figure.js は依存ゼロ（import なし・Node 固有 API 不使用・外部 URL 参照なし）', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'js', 'figure.js'), 'utf8');
  assert.doesNotMatch(src, /\bfrom\s+['"]/, 'import 文を書かない（依存ゼロ）');
  assert.doesNotMatch(src, /['"]node:/, 'node: 組み込みモジュールへの依存禁止');
  assert.doesNotMatch(src, /\brequire\s*\(/, 'CommonJS require 禁止');
  assert.doesNotMatch(src, /\bprocess\./, 'process 依存禁止');
  assert.doesNotMatch(src, /\bBuffer\b/, 'Buffer 依存禁止');
  assert.doesNotMatch(src, /https?:\/\//, '外部 URL / CDN 参照禁止');
  assert.doesNotMatch(src, /\.(png|jpe?g|gif|webp|svg)\b/i, '画像素材の参照禁止');
});

// ---------------------------------------------------------------------------
// computeFigurePose: 入力検証
// ---------------------------------------------------------------------------

test('computeFigurePose: 不正な種類は null', () => {
  for (const kind of ['ball', 'Ball', 'walk ', '', 1, 0, null, undefined, NaN, {}, [], true]) {
    assert.equal(computeFigurePose(kind, 12, 0), null, `kind=${String(kind)}`);
  }
});

test('computeFigurePose: 1歩のコマ数は正の整数のみ', () => {
  for (const f of [0, -1, -12, 1.5, 12.5, NaN, Infinity, -Infinity, '12', null, undefined, {}, []]) {
    assert.equal(computeFigurePose('walk', f, 0), null, `framesPerStep=${String(f)}`);
    assert.equal(computeFigurePose('run', f, 0), null, `framesPerStep=${String(f)}`);
  }
  // 正の整数なら 1 でも有効（極端な短さでも周期計算は破綻しない）
  for (const f of [1, 2, 12, 24]) {
    assert.ok(computeFigurePose('walk', f, 0));
    assert.ok(computeFigurePose('run', f, 0));
  }
});

test('computeFigurePose: モデル上のコマ番号は 0 以上の整数のみ', () => {
  for (const m of [-1, -12, -0.5, 0.5, 1.5, NaN, Infinity, -Infinity, '3', null, undefined, {}, []]) {
    assert.equal(computeFigurePose('walk', 12, m), null, `modelFrame=${String(m)}`);
  }
  // -0 は 0 として扱う
  const pose = computeFigurePose('walk', 12, -0);
  assert.ok(pose);
  assert.equal(pose.stepIndex, 0);
  assert.ok(Object.is(pose.stepIndex, 0));
  assert.deepEqual(pose, computeFigurePose('walk', 12, 0));
});

// ---------------------------------------------------------------------------
// computeFigurePose: 周期性（1サイクル＝2歩で同じ姿勢に戻る）
// ---------------------------------------------------------------------------

test('computeFigurePose: 1サイクル（2歩）で同じ姿勢に戻る', () => {
  const cases = [
    ['walk', 12],
    ['walk', 4],
    ['walk', 1],
    ['run', 6],
    ['run', 2],
    ['run', 12],
  ];
  for (const [kind, f] of cases) {
    const cycle = 2 * f;
    for (let m = 0; m < cycle + 4; m += 1) {
      assert.deepEqual(
        computeFigurePose(kind, f, m),
        computeFigurePose(kind, f, m + cycle),
        `${kind} F=${f} m=${m}: 1サイクルで同一姿勢`,
      );
      assert.deepEqual(
        computeFigurePose(kind, f, m),
        computeFigurePose(kind, f, m + 2 * cycle),
        `${kind} F=${f} m=${m}: 2サイクルでも同一姿勢`,
      );
    }
    // 周期の遠い位置（コマ番号が大きくても同一姿勢）
    const probe = 1000 + f;
    assert.deepEqual(
      computeFigurePose(kind, f, probe),
      computeFigurePose(kind, f, probe + cycle),
      `${kind} F=${f} m=${probe}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 接地のスケジュール（1歩＝片足の着地から反対の足の着地まで）
// ---------------------------------------------------------------------------

test('接地スケジュール: 歩きは常に片足が接地、走りは両足が浮くコマがある', () => {
  const walk = computeFigurePose('walk', 12, 0);
  assert.equal(walk.groundedFrames, 12); // 歩きは1歩の全コマ接地
  for (let m = 0; m < 24; m += 1) {
    const pose = computeFigurePose('walk', 12, m);
    assert.equal(pose.groundedFoot, m < 12 ? 'right' : 'left', `walk m=${m}`);
    assert.notEqual(pose.groundedFoot, 'none');
    assert.equal(pose.legs[m < 12 ? 'right' : 'left'].grounded, true);
    assert.equal(pose.legs[m < 12 ? 'left' : 'right'].grounded, false);
  }

  // 走り: 右足着地 → 両足浮遊 → 左足着地 → 両足浮遊
  const run = computeFigurePose('run', 6, 0);
  assert.equal(run.groundedFrames, Math.round(6 * RUN_SUPPORT_RATIO));
  const g = run.groundedFrames;
  for (let m = 0; m < 12; m += 1) {
    const pose = computeFigurePose('run', 6, m);
    const expected = m < g ? 'right' : m < 6 ? 'none' : m < 6 + g ? 'left' : 'none';
    assert.equal(pose.groundedFoot, expected, `run m=${m}`);
  }
  // 両足が浮くコマではどちらの足も接地していない（浮遊の中間では明確に地面より上）
  for (let m = g; m < 6; m += 1) {
    const pose = computeFigurePose('run', 6, m);
    assert.equal(pose.legs.right.grounded, false, `run m=${m} 右足が接地している`);
    assert.equal(pose.legs.left.grounded, false, `run m=${m} 左足が接地している`);
  }
  for (const m of [g + 1, 4]) {
    const pose = computeFigurePose('run', 6, m);
    assert.ok(pose.legs.right.foot.y > ANKLE_Y_PX + 1, `run m=${m} 右足`);
    assert.ok(pose.legs.left.foot.y > ANKLE_Y_PX + 1, `run m=${m} 左足`);
  }

  // 走りのコマ数範囲（2〜12）ですべて両足浮遊のコマが存在する
  for (let f = 2; f <= 12; f += 1) {
    let flight = 0;
    for (let m = 0; m < 2 * f; m += 1) {
      if (computeFigurePose('run', f, m).groundedFoot === 'none') flight += 1;
    }
    assert.ok(flight > 0, `run F=${f} に両足浮遊のコマがない`);
    assert.equal(flight, 2 * (f - Math.round(f * RUN_SUPPORT_RATIO)), `run F=${f} 浮遊コマ数`);
  }
});

// ---------------------------------------------------------------------------
// 接地足の移動（設計書 確認リスト5: 引き量＝歩幅÷1歩のコマ数で滑らない）
// ---------------------------------------------------------------------------

test('接地足は 1コマあたり「歩幅 ÷ 1歩のコマ数」ぶん等速で後退する', () => {
  const cases = [
    ['walk', 12],
    ['walk', 4],
    ['walk', 24],
    ['run', 6],
    ['run', 2],
    ['run', 12],
  ];
  for (const [kind, f] of cases) {
    const stride = FIGURE_STRIDE_PX[kind];
    // units.js の「足が滑らない引き量」と同一の式
    const retreatPerFrame = computeStridePxPerFrame(stride, f);
    assert.ok(retreatPerFrame > 0);
    const g = computeFigurePose(kind, f, 0).groundedFrames;
    for (let t = 0; t < g - 1; t += 1) {
      const a = computeFigurePose(kind, f, t).legs.right.foot;
      const b = computeFigurePose(kind, f, t + 1).legs.right.foot;
      // 等速（1コマの後退量が常に同じ）
      assert.ok(
        Math.abs(b.x - a.x + retreatPerFrame) < 1e-9,
        `${kind} F=${f} t=${t}: 後退量 ${(a.x - b.x)} ≠ ${retreatPerFrame}`,
      );
      // 接地中は足首高さが固定（地面から浮かない）
      assert.ok(Math.abs(b.y - ANKLE_Y_PX) < 1e-12, `${kind} F=${f} t=${t}: 足首高さ`);
      assert.ok(Math.abs(a.y - ANKLE_Y_PX) < 1e-12, `${kind} F=${f} t=${t}: 足首高さ`);
    }
    // 1歩の接地ぶん全体では後退量×接地コマ数（歩きは歩幅と一致）
    const first = computeFigurePose(kind, f, 0).legs.right.foot.x;
    const last = computeFigurePose(kind, f, g - 1).legs.right.foot.x;
    assert.ok(Math.abs(first - last - retreatPerFrame * (g - 1)) < 1e-9, `${kind} F=${f} 全体後退量`);
    if (kind === 'walk') {
      // 歩き: 着地位置と蹴り出し位置の差がちょうど歩幅
      assert.ok(Math.abs(2 * computeFigurePose(kind, f, 0).contactX - stride) < 1e-9,
        `walk F=${f} 歩幅`);
    }
  }
});

test('着地位置: どちらの足も同じ位置に着地し、歩幅ぶん間隔の足跡になる', () => {
  for (const [kind, f] of [['walk', 12], ['run', 6]]) {
    const pose0 = computeFigurePose(kind, f, 0);
    const contactX = pose0.contactX;
    const g = pose0.groundedFrames;
    // 着地位置は 接地ぶんの後退量の半分（体をはさんで対称）
    const retreat = FIGURE_STRIDE_PX[kind] / f;
    assert.ok(Math.abs(contactX - (retreat * g) / 2) < 1e-9, `${kind} 着地位置`);
    // 右足（m=0）も左足（m=F）も同じ体相対位置で着地する
    // → 背景が1コマ 後退量ぶん引けば、足跡は地面に対して歩幅間隔に並ぶ
    assert.equal(computeFigurePose(kind, f, 0).legs.right.foot.x, contactX);
    assert.ok(
      Math.abs(computeFigurePose(kind, f, f).legs.left.foot.x - contactX) < 1e-9,
      `${kind} 左足の着地位置`,
    );
    assert.ok(
      Math.abs(computeFigurePose(kind, f, 2 * f).legs.right.foot.x - contactX) < 1e-9,
      `${kind} 次の右足の着地位置`,
    );
    // 蹴り出し位置は着地位置の対称位置
    assert.ok(
      Math.abs(computeFigurePose(kind, f, g - 1).legs.right.foot.x + contactX) < retreat + 1e-9,
      `${kind} 蹴り出し位置`,
    );
  }
});

// ---------------------------------------------------------------------------
// 遊脚
// ---------------------------------------------------------------------------

test('遊脚: 蹴り出した足は持ち上がって前に運ばれ、次の着地で地面に戻る', () => {
  for (const [kind, f] of [['walk', 12], ['run', 6]]) {
    const g = computeFigurePose(kind, f, 0).groundedFrames;
    let lifted = false;
    for (let t = g; t < 2 * f; t += 1) {
      const foot = computeFigurePose(kind, f, t).legs.right.foot;
      assert.equal(foot.grounded, false, `${kind} t=${t} は遊脚`);
      if (t > g && t < 2 * f - 1) {
        assert.ok(foot.y > ANKLE_Y_PX + 1, `${kind} t=${t} 遊脚が持ち上がっていない`);
        lifted = true;
      }
      // 前進（後ろには戻らない）
      if (t > g) {
        const prev = computeFigurePose(kind, f, t - 1).legs.right.foot;
        assert.ok(foot.x > prev.x, `${kind} t=${t} 遊脚が後退している`);
      }
    }
    assert.ok(lifted, `${kind} 遊脚の持ち上げがない`);
    // 蹴り出し直後は地面と同じ高さから浮き始める
    const toeOff = computeFigurePose(kind, f, g).legs.right.foot;
    assert.ok(Math.abs(toeOff.y - ANKLE_Y_PX) < 1e-9, `${kind} 蹴り出し直後の高さ`);
  }
});

// ---------------------------------------------------------------------------
// 姿勢の範囲・腕の逆位相
// ---------------------------------------------------------------------------

test('姿勢の範囲: すべての関節が有限で、頭頂は身長の目安どおり', () => {
  for (const [kind, f] of [['walk', 12], ['run', 6]]) {
    const stride = FIGURE_STRIDE_PX[kind];
    for (let m = 0; m < 2 * f; m += 1) {
      const pose = computeFigurePose(kind, f, m);
      for (const value of collectNumbers(pose)) {
        assert.ok(Number.isFinite(value), `${kind} m=${m} 非有限値 ${value}`);
      }
      // 腰高さ・頭頂・足位置の常識範囲
      assert.ok(pose.pelvis.y > FIGURE_HEIGHT_PX * 0.4 && pose.pelvis.y < FIGURE_HEIGHT_PX * 0.6,
        `${kind} m=${m} 腰高さ ${pose.pelvis.y}`);
      const headTop = pose.head.center.y + pose.head.radius;
      assert.ok(Math.abs(headTop - FIGURE_HEIGHT_PX) < FIGURE_HEIGHT_PX * 0.07,
        `${kind} m=${m} 頭頂 ${headTop}`);
      for (const side of ['right', 'left']) {
        assert.ok(Math.abs(pose.legs[side].foot.x) <= stride, `${kind} m=${m} ${side} 足の前後`);
        assert.ok(pose.legs[side].foot.y >= 0, `${kind} m=${m} ${side} 足が地面より下`);
        // 膝は進行方向側に曲がる
        const hip = pose.legs[side].hip;
        const foot = pose.legs[side].foot;
        const knee = pose.legs[side].knee;
        assert.ok(knee.x >= Math.min(hip.x, foot.x) - 1e-9, `${kind} m=${m} ${side} 膝の向き`);
      }
    }
  }
});

test('腕は脚と逆位相で振れる', () => {
  // 歩き m=0: 右足は前方に着地 → 右腕は後ろ、左腕は前
  const a = computeFigurePose('walk', 12, 0);
  assert.ok(a.arms.right.hand.x < a.arms.right.elbow.x, 'm=0 右腕は後ろ向き');
  assert.ok(a.arms.right.elbow.x < a.arms.right.shoulder.x, 'm=0 右肘は後ろ');
  assert.ok(a.arms.left.hand.x > a.arms.left.elbow.x, 'm=0 左腕は前向き');
  // 半歩後（m=F: 右足が蹴り出し位置）は逆
  const b = computeFigurePose('walk', 12, 12);
  assert.ok(b.arms.right.hand.x > b.arms.right.elbow.x, 'm=F 右腕は前向き');
  assert.ok(b.arms.left.hand.x < b.arms.left.elbow.x, 'm=F 左腕は後ろ向き');
  // 走りも同じ逆位相（肘を曲げるので手は肩との前後関係で判定）
  const r = computeFigurePose('run', 6, 0);
  assert.ok(r.arms.right.hand.x < r.arms.right.shoulder.x, '走り m=0 右腕は後ろ向き');
  assert.ok(r.arms.left.hand.x > r.arms.left.shoulder.x, '走り m=0 左腕は前向き');
  const rBack = computeFigurePose('run', 6, 6);
  assert.ok(rBack.arms.right.hand.x > rBack.arms.right.shoulder.x, '走り m=F 右腕は前向き');
});

// ---------------------------------------------------------------------------
// 描画の差し替え入口（registerFigurePainter / getFigurePainter）
// ---------------------------------------------------------------------------

test('描画関数の登録: 種類ごとに差し替え・復元できる', () => {
  assert.equal(getFigurePainter('walk'), drawMannequinFigure);
  assert.equal(getFigurePainter('run'), drawMannequinFigure);
  assert.equal(getFigurePainter('ball'), null);
  assert.equal(getFigurePainter('no-such'), null);
  assert.equal(getFigurePainter(null), null);

  const custom = () => {};
  assert.equal(registerFigurePainter('walk', custom), true);
  assert.equal(getFigurePainter('walk'), custom);
  assert.equal(registerFigurePainter('ball', custom), false);
  assert.equal(registerFigurePainter('walk', null), false);
  assert.equal(registerFigurePainter('walk', 'not-function'), false);
  assert.equal(getFigurePainter('walk'), custom); // 失敗した登録は上書きしない

  resetFigurePainters();
  assert.equal(getFigurePainter('walk'), drawMannequinFigure);
});

// ---------------------------------------------------------------------------
// 既定の描画 drawMannequinFigure
// ---------------------------------------------------------------------------

const SAMPLE_VIEW = { pose: computeFigurePose('walk', 12, 5), anchorX: 960, groundY: 760, facingSign: -1 };

test('drawMannequinFigure: 姿勢を左右反転・上下反転して描く', () => {
  for (const facingSign of [-1, 1, 5]) {
    const ctx = createMockContext();
    drawMannequinFigure(ctx, { ...SAMPLE_VIEW, facingSign });
    assert.equal(count(ctx, 'save'), count(ctx, 'restore'));
    assert.deepEqual(callsOf(ctx, 'translate')[0].args, [960, 760]);
    assert.deepEqual(callsOf(ctx, 'scale')[0].args, [facingSign === -1 ? -1 : 1, -1]);
    // 接地影（楕円）・頭（円）・手足（線）
    assert.ok(count(ctx, 'ellipse') >= 1);
    assert.ok(count(ctx, 'arc') >= 1);
    assert.ok(count(ctx, 'lineTo') >= 8);
    for (const c of ctx.calls) {
      for (const a of c.args) {
        if (typeof a === 'number') assert.ok(Number.isFinite(a), `${c.name} に非有限値`);
      }
    }
  }
});

test('drawMannequinFigure: ctx が無い・姿勢が無いときは何もしない', () => {
  assert.doesNotThrow(() => drawMannequinFigure(null, SAMPLE_VIEW));
  assert.doesNotThrow(() => drawMannequinFigure(undefined, SAMPLE_VIEW));
  for (const badView of [null, undefined, {}, { pose: null }, { pose: undefined }]) {
    const ctx = createMockContext();
    assert.doesNotThrow(() => drawMannequinFigure(ctx, badView));
    assert.equal(ctx.calls.length, 0, JSON.stringify(String(badView)));
  }
});

test('drawMannequinFigure: 異常な view 値でも例外を出さず有限値だけ渡す', () => {
  const ctx = createMockContext();
  assert.doesNotThrow(() =>
    drawMannequinFigure(ctx, {
      pose: computeFigurePose('run', 6, 3),
      anchorX: NaN,
      groundY: Infinity,
      facingSign: NaN,
    }),
  );
  assert.equal(count(ctx, 'save'), count(ctx, 'restore'));
  for (const c of ctx.calls) {
    for (const a of c.args) {
      if (typeof a === 'number') assert.ok(Number.isFinite(a), `${c.name} に非有限値`);
    }
  }
});

test('drawMannequinFigure: 描画途中の例外でも save/restore が釣り合う', () => {
  const base = createMockContext();
  drawMannequinFigure(base, SAMPLE_VIEW);
  const counts = {};
  for (const c of base.calls) counts[c.name] = (counts[c.name] ?? 0) + 1;
  for (const [name, total] of Object.entries(counts)) {
    // save / restore 自体の失敗はスタック操作が起きないので対象外
    if (name === 'save' || name === 'restore') continue;
    for (const n of [1, total]) {
      const ctx = createMockContext({ failOn: name, failAt: n });
      assert.throws(
        () => drawMannequinFigure(ctx, SAMPLE_VIEW),
        { message: `injected failure: ${name} #${n}` },
        `${name} #${n} の例外が伝わらない`,
      );
      assert.equal(count(ctx, 'save'), count(ctx, 'restore'), `${name} #${n}`);
    }
  }
});
