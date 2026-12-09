/**
 * アニメ引き速度検証ツール — 歩き・走りの汎用人形（シルエット・マネキン程度）
 *
 * - 姿勢計算は純粋関数 computeFigurePose(kind, framesPerStep, modelFrame)。
 *   種類・1歩のコマ数・モデル上のコマ番号だけから各関節の位置を決める
 *   （描画側でコマを数えない。コマ打ち・開始のずれは既存の modelFrame の式が担う）。
 * - 座標系は figure 空間：原点 = 体の中心の真下の地面、+x = 進む向き、+y = 上。
 *   向き（右→左）は姿勢に含めず、描画側の左右反転で対応する。
 * - 1歩 ＝ 片足が着地してから反対の足が着地するまで。1サイクル（2歩）で同じ姿勢に戻る。
 *   接地足は1歩のあいだ「歩幅」ぶん後ろへ等速で動く（1コマあたり 後退量 = 歩幅 ÷ 1歩のコマ数）。
 *   これで、1コマあたりの引き量を「歩幅 ÷ 1歩のコマ数」にしたとき、
 *   足が地面に対して滑らずに見える（設計書 確認リスト5）。
 *   走りは両足が浮くコマがある（接地するコマ数は RUN_SUPPORT_RATIO の割合）。
 * - 描画は差し替え可能な入口（registerFigurePainter）で、種類ごとに描画関数を登録する。
 *   第3段階の 3D 書き出しスプライトは同じ入口で差し替えられる。
 *   既定の描画 drawMannequinFigure は画像素材を使わないコード描画（作品固有のデザインは不可）。
 * - 依存ゼロ。このモジュールは外部を import しない。
 */

// ---------------------------------------------------------------------------
// 定数（内部解像度 1920×1080 基準の px）
// ---------------------------------------------------------------------------

/** 人形の身長（px・頭頂の高さ。各部の比率はすべてこの値を基準に作る） */
export const FIGURE_HEIGHT_PX = 480;

/** 画面上の1歩の歩幅（px・内部解像度基準。接地足の動きと一致させる唯一の基準） */
export const FIGURE_STRIDE_PX = Object.freeze({
  walk: 160,
  run: 280,
});

/** 1歩にかかるコマ数の既定値（歩き12・走り6） */
export const DEFAULT_FRAMES_PER_STEP = Object.freeze({
  walk: 12,
  run: 6,
});

/** 姿勢計算・描画登録の対象になる人形の種類 */
export const VALID_FIGURE_KINDS = Object.freeze(['walk', 'run']);

/** 走りの1歩のうち接地に使うコマ数の割合（残りが両足浮遊のコマ） */
export const RUN_SUPPORT_RATIO = 0.35;

/** 遊脚の前後方向のイージング（0 = 等速。0.25 で蹴り出し直後と着地直前がやや減速） */
const SWING_EASE = 0.25;

/** 身長に対する各部の比率（寸法はすべて FIGURE_HEIGHT_PX から作る） */
const P = Object.freeze({
  pelvisRestY: 0.5, // 立位の腰高
  thigh: 0.27, // 大腿長
  shin: 0.25, // 下腿長（脚長 = 0.52H）
  ankleY: 0.035, // 接地時の足首高
  footLen: 0.075, // 足首からつま先まで
  torso: 0.33, // 腰→首
  neckToHead: 0.095, // 首→頭中心
  headRadius: 0.076, // 頭の半径
  shoulderHalf: 0.055, // 肩幅の半分
  shoulderDrop: 0.02, // 首から肩中心までの下がり
  hipHalf: 0.024, // 腰（股関節）間隔の半分
  upperArm: 0.21, // 上腕長
  foreArm: 0.19, // 前腕長
});

/** 歩きの姿勢パラメータ（比率は FIGURE_HEIGHT_PX 基準） */
const WALK_POSE = Object.freeze({
  pelvisLow: -0.021, // 両足接地時の腰の下がり
  pelvisHigh: 0.017, // 片足支持時の腰の上がり
  swingLift: 0.075, // 遊脚の持ち上げ
  armSwingRad: 0.42, // 腕の振り角
  elbowBendRad: 0.15, // 肘の曲げ（歩きはほぼ伸ばす）
  torsoLeanRad: 0.035, // 上体の前傾
});

/** 走りの姿勢パラメータ */
const RUN_POSE = Object.freeze({
  pelvisContact: -0.008, // 着地・蹴り出し時の腰高
  pelvisStanceDip: -0.03, // 支持の中間でさらに沈む
  pelvisFlightRise: 0.05, // 浮遊の中間で上がる
  swingLift: 0.17, // 遊脚の持ち上げ（走りは高く膝を上げる）
  armSwingRad: 0.85,
  elbowBendRad: 1.15, // 肘を強く曲げる
  torsoLeanRad: 0.16,
});

/** マネキン描画の色（背景が暗いので明るい単色＋輪郭。作品固有のデザインは入れない） */
const FIGURE_COLORS = Object.freeze({
  body: '#f4f1ea',
  outline: '#05070a',
  shadow: 'rgba(0, 0, 0, 0.6)',
});

// ---------------------------------------------------------------------------
// 入力検証
// ---------------------------------------------------------------------------

/**
 * 有限数値かどうか。
 * @param {unknown} value
 * @returns {boolean}
 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 正の整数かどうか（1歩のコマ数・モデル上のコマ番号の検証用）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

// ---------------------------------------------------------------------------
// 姿勢計算（純粋関数）
// ---------------------------------------------------------------------------

/**
 * 走りの1歩のうち接地するコマ数（1以上・framesPerStep 未満）。
 * 歩きは1歩の全コマ接地（両足支持のコマを含む）。
 * @param {'walk' | 'run'} kind
 * @param {number} framesPerStep
 * @returns {number}
 */
function groundedFrames(kind, framesPerStep) {
  if (kind === 'walk') return framesPerStep;
  const rounded = Math.round(framesPerStep * RUN_SUPPORT_RATIO);
  return Math.min(framesPerStep - 1, Math.max(1, rounded));
}

/**
 * 走りの腰高さ（1歩内の進行度 u と接地割合 g から）。
 * 支持中は着地高→中間で沈む→着地高。浮遊中は蹴り出し高→中間で上がる→着地高。
 * @param {number} h FIGURE_HEIGHT_PX
 * @param {number} u 1歩内の進行度 [0, 1)
 * @param {number} g 接地割合 G / F
 * @returns {number}
 */
function pelvisRunY(h, u, g) {
  const base = h * (0.5 + RUN_POSE.pelvisContact);
  if (u < g) {
    return base + h * RUN_POSE.pelvisStanceDip * Math.sin(Math.PI * (u / g));
  }
  return base + h * RUN_POSE.pelvisFlightRise * Math.sin(Math.PI * ((u - g) / (1 - g)));
}

/**
 * 片足の状態（接地 or 遊脚）を、その足の周期内位置から求める。
 * right は周期の先頭（modelFrame % (2F) === 0）で着地、left は F コマ後で着地。
 * 接地足は着地位置 +contactX から 1コマあたり -v（= 歩幅 ÷ 1歩のコマ数）で等速後退し、
 * 蹴り出し位置 -contactX で浮く。遊脚は -contactX から +contactX へ（y は sin 弧）。
 * @param {number} t 足ごとの周期内位置 [0, 2F)
 * @param {number} f framesPerStep
 * @param {number} gFrames 接地コマ数 G
 * @param {number} contactX 着地位置 A = 後退量×G÷2
 * @param {number} v 1コマあたりの後退量（= 歩幅 ÷ 1歩のコマ数）
 * @param {number} h FIGURE_HEIGHT_PX
 * @param {number} swingLiftPx 遊脚の持ち上げ（px）
 * @returns {{ grounded: boolean, x: number, y: number }}
 */
function footStateAt(t, f, gFrames, contactX, v, h, swingLiftPx) {
  const ankleY = h * P.ankleY;
  if (t < gFrames) {
    return { grounded: true, x: contactX - v * t, y: ankleY };
  }
  const swingFrames = 2 * f - gFrames;
  const s = (t - gFrames) / swingFrames;
  const eased = s - (SWING_EASE * Math.sin(2 * Math.PI * s)) / (2 * Math.PI);
  return {
    grounded: false,
    x: -contactX + 2 * contactX * eased,
    y: ankleY + swingLiftPx * Math.sin(Math.PI * s),
  };
}

/**
 * 2骨の逆運動学。hip → foot を結ぶ位置に膝（or 肘）を置く。
 * bendForward が true なら進行方向 (+x) 側、false なら後方 (-x) 側に曲げる。
 * 距離が骨長を超えるときは骨長いっぱいに引き寄せた位置に置く（脚はピン留めを優先しない）。
 * @param {{ x: number, y: number }} hip
 * @param {{ x: number, y: number }} foot
 * @param {number} upperLen 大腿（or 上腕）
 * @param {number} lowerLen 下腿（or 前腕）
 * @param {boolean} bendForward
 * @returns {{ x: number, y: number }}
 */
function solveJoint(hip, foot, upperLen, lowerLen, bendForward) {
  const dx = foot.x - hip.x;
  const dy = foot.y - hip.y;
  const distance = Math.hypot(dx, dy) || 1e-9;
  const maxD = (upperLen + lowerLen) * (1 - 1e-9);
  const minD = Math.abs(upperLen - lowerLen) * (1 + 1e-9);
  const d = Math.min(maxD, Math.max(minD, distance));
  const ux = dx / distance;
  const uy = dy / distance;
  const a = (upperLen * upperLen - lowerLen * lowerLen + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, upperLen * upperLen - a * a));
  const midX = hip.x + a * ux;
  const midY = hip.y + a * uy;
  const px = -uy;
  const py = ux;
  const sign = bendForward ? 1 : -1;
  return { x: midX + sign * h * px, y: midY + sign * h * py };
}

/**
 * 腕の関節位置。肩から垂直下向きを 0 として angleRad だけ前方へ振り、
 * 肘は前方へ elbowBendRad だけ曲げる。
 * @param {{ x: number, y: number }} shoulder
 * @param {number} angleRad
 * @param {number} upperLen
 * @param {number} foreLen
 * @param {number} elbowBendRad
 * @returns {{ shoulder: { x: number, y: number }, elbow: { x: number, y: number }, hand: { x: number, y: number } }}
 */
function armPoseAt(shoulder, angleRad, upperLen, foreLen, elbowBendRad) {
  const elbow = {
    x: shoulder.x + upperLen * Math.sin(angleRad),
    y: shoulder.y - upperLen * Math.cos(angleRad),
  };
  const foreAngle = angleRad + elbowBendRad;
  const hand = {
    x: elbow.x + foreLen * Math.sin(foreAngle),
    y: elbow.y - foreLen * Math.cos(foreAngle),
  };
  return { shoulder: { x: shoulder.x, y: shoulder.y }, elbow, hand };
}

/**
 * 姿勢を計算する（純粋関数）。
 *
 * @param {unknown} kind 'walk' | 'run'
 * @param {unknown} framesPerStep 1歩にかかるコマ数（正の整数）
 * @param {unknown} modelFrame モデル上のコマ番号（0 以上の整数。既存の modelFrame の式の出力）
 * @returns {{
 *   kind: 'walk' | 'run', framesPerStep: number, stepIndex: number, t: number,
 *   stridePx: number, contactX: number, groundedFrames: number, groundedFoot: 'right' | 'left' | 'none',
 *   pelvis: { x: number, y: number }, neck: { x: number, y: number },
 *   shoulderCenter: { x: number, y: number }, head: { center: { x: number, y: number }, radius: number },
 *   arms: { right: object, left: object },
 *   legs: { right: { hip: object, knee: object, foot: object, grounded: boolean },
 *           left: { hip: object, knee: object, foot: object, grounded: boolean } },
 * } | null} 不正入力は null
 */
export function computeFigurePose(kind, framesPerStep, modelFrame) {
  if (!VALID_FIGURE_KINDS.includes(kind)) return null;
  if (!isPositiveInteger(framesPerStep)) return null;
  if (!isFiniteNumber(modelFrame) || !Number.isInteger(modelFrame) || modelFrame < 0) return null;
  // -0 は 0 として扱う（表示・比較の一貫性のため）
  const frame0 = modelFrame === 0 ? 0 : modelFrame;

  const h = FIGURE_HEIGHT_PX;
  const stride = FIGURE_STRIDE_PX[kind];
  const f = framesPerStep;
  const cycle = 2 * f;
  const m = frame0 % cycle;
  const stepIndex = Math.floor(m / f); // 0 = 右足の着地から始まる1歩、1 = 左足の着地から始まる1歩
  const t = m - stepIndex * f; // 1歩内のコマ番号 [0, F)
  const u = t / f;
  const g = groundedFrames(kind, f);
  const v = stride / f; // 1コマあたりの後退量 ＝ 足が滑らない引き量
  const contactX = (v * g) / 2; // 着地位置（歩きは歩幅の半分、走りは接地ぶんの半分）
  const params = kind === 'walk' ? WALK_POSE : RUN_POSE;
  const swingLiftPx = h * params.swingLift;

  // --- 骨盤（体の中心は画面中央に固定・bob は y のみ） ---
  const pelvisY =
    kind === 'walk'
      ? h * (0.5 + WALK_POSE.pelvisLow) +
        h * (WALK_POSE.pelvisHigh - WALK_POSE.pelvisLow) * Math.sin(Math.PI * u)
      : pelvisRunY(h, u, g / f);
  const pelvis = { x: 0, y: pelvisY };

  // --- 上体（首・肩・頭。前傾は torsoLeanRad） ---
  const lean = params.torsoLeanRad;
  const neck = {
    x: pelvis.x + h * P.torso * Math.sin(lean),
    y: pelvis.y + h * P.torso * Math.cos(lean),
  };
  const shoulderDrop = h * P.shoulderDrop;
  const torsoLen = Math.max(1e-9, h * P.torso);
  const shoulderRatio = (torsoLen - shoulderDrop) / torsoLen;
  const shoulderCenter = {
    x: pelvis.x + (neck.x - pelvis.x) * shoulderRatio,
    y: pelvis.y + (neck.y - pelvis.y) * shoulderRatio,
  };
  const head = {
    center: {
      x: pelvis.x + h * (P.torso + P.neckToHead) * Math.sin(lean),
      y: pelvis.y + h * (P.torso + P.neckToHead) * Math.cos(lean),
    },
    radius: h * P.headRadius,
  };

  // --- 脚（足位置をピン留めし、膝を逆運動学で置く。膝は進行方向側） ---
  const thigh = h * P.thigh;
  const shin = h * P.shin;
  const hipHalf = h * P.hipHalf;
  const tRight = m; // 右足: 周期の先頭で着地
  const tLeft = (m - f + cycle) % cycle; // 左足: F コマ後で着地
  const footRight = footStateAt(tRight, f, g, contactX, v, h, swingLiftPx);
  const footLeft = footStateAt(tLeft, f, g, contactX, v, h, swingLiftPx);
  const hipRight = { x: pelvis.x - hipHalf, y: pelvis.y };
  const hipLeft = { x: pelvis.x + hipHalf, y: pelvis.y };
  const legs = {
    right: {
      hip: hipRight,
      knee: solveJoint(hipRight, footRight, thigh, shin, true),
      foot: footRight,
      grounded: footRight.grounded,
    },
    left: {
      hip: hipLeft,
      knee: solveJoint(hipLeft, footLeft, thigh, shin, true),
      foot: footLeft,
      grounded: footLeft.grounded,
    },
  };
  const groundedFoot = legs.right.grounded ? 'right' : legs.left.grounded ? 'left' : 'none';

  // --- 腕（脚と逆位相で振る。右腕は右脚が後ろのとき前方） ---
  const upperArm = h * P.upperArm;
  const foreArm = h * P.foreArm;
  const armSwing = params.armSwingRad;
  const elbowBend = params.elbowBendRad;
  const armPhase = -armSwing * Math.cos((Math.PI * m) / f);
  const shoulderHalf = h * P.shoulderHalf;
  const shoulderRight = { x: shoulderCenter.x - shoulderHalf, y: shoulderCenter.y };
  const shoulderLeft = { x: shoulderCenter.x + shoulderHalf, y: shoulderCenter.y };
  const arms = {
    right: armPoseAt(shoulderRight, armPhase, upperArm, foreArm, elbowBend),
    left: armPoseAt(shoulderLeft, -armPhase, upperArm, foreArm, elbowBend),
  };

  return {
    kind,
    framesPerStep: f,
    stepIndex,
    t,
    stridePx: stride,
    contactX,
    groundedFrames: g,
    groundedFoot,
    pelvis,
    neck,
    shoulderCenter,
    head,
    arms,
    legs,
  };
}

// ---------------------------------------------------------------------------
// 描画（差し替え可能な入口）
// ---------------------------------------------------------------------------

/**
 * ctx.save() してから fn を実行し、例外が出ても必ず ctx.restore() する。
 * @param {CanvasRenderingContext2D} ctx
 * @param {() => void} fn
 */
function withSaved(ctx, fn) {
  ctx.save();
  try {
    fn();
  } finally {
    ctx.restore();
  }
}

/**
 * 人形の既定描画（マネキン）。figure 空間の姿勢を、
 * (anchorX, groundY) を原点に facingSign で左右反転・上下反転して描く。
 * 画像素材は使わない。pose が null / undefined なら何もしない。
 *
 * @param {CanvasRenderingContext2D | null | undefined} ctx
 * @param {object} view { pose, anchorX, groundY, facingSign }
 */
export function drawMannequinFigure(ctx, view) {
  if (!ctx) return;
  const v = view && typeof view === 'object' ? view : {};
  const pose = v.pose;
  if (!pose || !pose.legs || !pose.arms || !pose.head) return;
  const anchorX = isFiniteNumber(v.anchorX) ? v.anchorX : 0;
  const groundY = isFiniteNumber(v.groundY) ? v.groundY : 0;
  const sign = v.facingSign === -1 ? -1 : 1;
  const h = FIGURE_HEIGHT_PX;
  const limbWidth = h * 0.045;
  const armWidth = h * 0.036;
  const footWidth = h * 0.038;

  // 接地影（画面座標・反転の外で描く）
  withSaved(ctx, () => {
    ctx.fillStyle = FIGURE_COLORS.shadow;
    ctx.beginPath();
    ctx.ellipse(anchorX, groundY - 4, h * 0.13, h * 0.02, 0, 0, Math.PI * 2);
    ctx.fill();
  });

  withSaved(ctx, () => {
    ctx.translate(anchorX, groundY);
    ctx.scale(sign, -1);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const limb = (from, via, to, width) => {
      ctx.strokeStyle = FIGURE_COLORS.body;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(via.x, via.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    };

    // 脚（遠い側 → 手前側の順で描いて重なりを見せる）
    for (const side of ['left', 'right']) {
      const leg = pose.legs[side];
      limb(leg.hip, leg.knee, leg.foot, limbWidth);
      // つま先（接地時は水平、浮遊時はやや下向き）
      const toe = leg.foot.grounded
        ? { x: leg.foot.x + h * P.footLen, y: leg.foot.y }
        : { x: leg.foot.x + h * P.footLen * 0.85, y: leg.foot.y - h * P.footLen * 0.35 };
      ctx.strokeStyle = FIGURE_COLORS.body;
      ctx.lineWidth = footWidth;
      ctx.beginPath();
      ctx.moveTo(leg.foot.x, leg.foot.y);
      ctx.lineTo(toe.x, toe.y);
      ctx.stroke();
    }

    // 胴（腰→首のカプセル）
    ctx.strokeStyle = FIGURE_COLORS.body;
    ctx.lineWidth = h * 0.11;
    ctx.beginPath();
    ctx.moveTo(pose.pelvis.x, pose.pelvis.y);
    ctx.lineTo(pose.neck.x, pose.neck.y);
    ctx.stroke();

    // 腕
    for (const side of ['left', 'right']) {
      const arm = pose.arms[side];
      limb(arm.shoulder, arm.elbow, arm.hand, armWidth);
    }

    // 頭（輪郭つきの円）
    ctx.fillStyle = FIGURE_COLORS.body;
    ctx.strokeStyle = FIGURE_COLORS.outline;
    ctx.lineWidth = h * 0.012;
    ctx.beginPath();
    ctx.arc(pose.head.center.x, pose.head.center.y, pose.head.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
}

/** 種類ごとの描画関数の登録（第3段階のスプライト差し替え用の入口） */
const figurePainters = new Map([
  ['walk', drawMannequinFigure],
  ['run', drawMannequinFigure],
]);

/**
 * 人形の描画関数を種類ごとに登録する（第3段階で 3D 書き出しスプライトに差し替える）。
 * @param {unknown} kind 'walk' | 'run'
 * @param {unknown} painter (ctx, view) => void の描画関数
 * @returns {boolean} 受理できたかどうか
 */
export function registerFigurePainter(kind, painter) {
  if (!VALID_FIGURE_KINDS.includes(kind)) return false;
  if (typeof painter !== 'function') return false;
  figurePainters.set(kind, painter);
  return true;
}

/**
 * 登録済みの描画関数を返す。未登録・未知の種類は null。
 * @param {unknown} kind
 * @returns {((ctx: object, view: object) => void) | null}
 */
export function getFigurePainter(kind) {
  if (!VALID_FIGURE_KINDS.includes(kind)) return null;
  const painter = figurePainters.get(kind);
  return typeof painter === 'function' ? painter : null;
}

/**
 * 描画関数の登録を既定（マネキン）へ戻す。差し替え後の復元用。
 */
export function resetFigurePainters() {
  figurePainters.set('walk', drawMannequinFigure);
  figurePainters.set('run', drawMannequinFigure);
}
