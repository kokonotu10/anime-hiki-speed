/**
 * アニメ引き速度検証ツール — Canvas 2D 描画エンジン
 *
 * - 背景：右→左へ流れるシームレスループのグリッド（距離 = bgFrame * pxPerFrame のみから算出）
 * - 球体：地面に接地し、滑りなく転がる模様付きの球（角度 = modelFrame * pxPerFrame / 半径）
 * - HUD：fps・コマ打ち・フレーム番号・引き量を表示
 *
 * 計算部分は純粋関数。描画は渡された 2D コンテキストにのみ行い、save/restore を必ず釣り合わせる。
 */

import {
  FPS,
  CANVAS_WIDTH_PX,
  CANVAS_HEIGHT_PX,
  SPHERE_RADIUS_PX,
  GROUND_Y_PX,
} from './constants.js?v=1.0';
import { formatMetric } from './units.js?v=1.0';

/** 細縦グリッドの間隔（px・1920px を 16 等分） */
export const GRID_MINOR_STEP_PX = 120;

/** 主縦グリッドの間隔（px・1920px を 4 等分） */
export const GRID_MAJOR_STEP_PX = 480;

/** 水平ガイド線の間隔（px） */
const GRID_HORIZONTAL_STEP_PX = 120;

/** 地面の接地ハッチ間隔（px・細グリッドの 1/2） */
const GROUND_HATCH_STEP_PX = 60;

/** 地面のマイルストーン間隔（px・球の円周 = 1 回転分の移動量） */
const GROUND_MILESTONE_STEP_PX = 2 * Math.PI * SPHERE_RADIUS_PX;

/** 球体模様のセクター数（偶数・交互塗り） */
const SPHERE_SECTOR_COUNT = 8;

const COLORS = Object.freeze({
  bgTop: '#1b1f27',
  bgBottom: '#12151b',
  bandAlt: 'rgba(255, 255, 255, 0.035)',
  gridMinor: 'rgba(170, 190, 220, 0.20)',
  gridMajor: 'rgba(120, 200, 255, 0.55)',
  gridHorizontal: 'rgba(170, 190, 220, 0.14)',
  groundFill: '#0c0e12',
  groundLine: '#e8eef8',
  groundHatch: 'rgba(232, 238, 248, 0.55)',
  milestone: '#ffb020',
  sphereLight: '#f4f1ea',
  sphereDark: '#2a6df4',
  sphereBand: '#d8262f',
  sphereAccent: '#ffd400',
  sphereOutline: '#05070a',
  shadow: 'rgba(0, 0, 0, 0.6)',
  hudBg: 'rgba(8, 10, 14, 0.72)',
  hudBorder: 'rgba(255, 255, 255, 0.18)',
  hudLabel: '#9fb0c8',
  hudValue: '#ffffff',
  hudPlay: '#3ddc84',
  hudPause: '#ffb020',
});

/**
 * 有限数値かどうか。
 * @param {unknown} value
 * @returns {boolean}
 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 有限数値ならそのまま、それ以外は fallback。
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function finiteOr(value, fallback) {
  return isFiniteNumber(value) ? value : fallback;
}

/**
 * 正の有限数値ならそのまま、それ以外は fallback。
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function positiveOr(value, fallback) {
  return isFiniteNumber(value) && value > 0 ? value : fallback;
}

/**
 * 距離を周期でラップし、常に [0, periodPx) に収める。
 * 異常値（非有限・period <= 0）は 0。-0 は 0。
 * @param {unknown} distancePx
 * @param {unknown} periodPx
 * @returns {number}
 */
export function computeLoopOffset(distancePx, periodPx) {
  if (!isFiniteNumber(distancePx) || !isFiniteNumber(periodPx) || periodPx <= 0) return 0;
  const wrapped = ((distancePx % periodPx) + periodPx) % periodPx;
  // 負の微小値の加算で結果が period ちょうどに丸まる端ケースは 0 とみなす
  if (!(wrapped >= 0) || wrapped >= periodPx) return 0;
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * 地面との滑りのない転がり角（rad・正が時計回り）。
 * 異常値（負・非有限・半径 <= 0）は 0。
 * @param {unknown} modelFrame
 * @param {unknown} pxPerFrame
 * @param {unknown} [radiusPx=SPHERE_RADIUS_PX]
 * @returns {number}
 */
export function computeSphereRotationRad(modelFrame, pxPerFrame, radiusPx = SPHERE_RADIUS_PX) {
  if (!isFiniteNumber(modelFrame) || modelFrame < 0) return 0;
  if (!isFiniteNumber(pxPerFrame) || pxPerFrame < 0) return 0;
  if (!isFiniteNumber(radiusPx) || radiusPx <= 0) return 0;
  const angle = (modelFrame * pxPerFrame) / radiusPx;
  return isFiniteNumber(angle) && angle !== 0 ? angle : 0;
}

/**
 * HUD 用の整数表示。非有限は "0"。
 * @param {unknown} value
 * @returns {string}
 */
function formatInt(value) {
  if (!isFiniteNumber(value)) return '0';
  const rounded = Math.round(value);
  return rounded === 0 ? '0' : String(rounded);
}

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
 * 背景（グラデーション・交互帯・縦横グリッド）を描く。
 */
function drawBackground(ctx, width, height, bgDistancePx, showGrid) {
  withSaved(ctx, () => {
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, COLORS.bgTop);
    gradient.addColorStop(1, COLORS.bgBottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    if (showGrid) {
      // 主グリッド 2 本分を周期とした交互帯（ストロボ感を面でも見せる）
      const bandPeriod = GRID_MAJOR_STEP_PX * 2;
      const bandOffset = computeLoopOffset(bgDistancePx, bandPeriod);
      ctx.fillStyle = COLORS.bandAlt;
      for (let x = -bandOffset; x < width; x += bandPeriod) {
        ctx.fillRect(x, 0, GRID_MAJOR_STEP_PX, GROUND_Y_PX);
      }

      // 水平ガイド線（固定）
      ctx.strokeStyle = COLORS.gridHorizontal;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = GRID_HORIZONTAL_STEP_PX; y < GROUND_Y_PX; y += GRID_HORIZONTAL_STEP_PX) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
      }
      ctx.stroke();

      // 細縦グリッド
      const minorOffset = computeLoopOffset(bgDistancePx, GRID_MINOR_STEP_PX);
      ctx.strokeStyle = COLORS.gridMinor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let x = -minorOffset; x <= width; x += GRID_MINOR_STEP_PX) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, GROUND_Y_PX);
      }
      ctx.stroke();

      // 主縦グリッド
      const majorOffset = computeLoopOffset(bgDistancePx, GRID_MAJOR_STEP_PX);
      ctx.strokeStyle = COLORS.gridMajor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (let x = -majorOffset; x <= width; x += GRID_MAJOR_STEP_PX) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, GROUND_Y_PX);
      }
      ctx.stroke();
    }
  });
}

/**
 * 地面（塗り・地面ライン・接地ハッチ・マイルストーン線）を描く。
 */
function drawGround(ctx, width, height, bgDistancePx, anchorX) {
  withSaved(ctx, () => {
    ctx.fillStyle = COLORS.groundFill;
    ctx.fillRect(0, GROUND_Y_PX, width, Math.max(0, height - GROUND_Y_PX));

    // 接地ハッチ（地面直下の斜線・背景と同じ距離で流れる）
    const hatchOffset = computeLoopOffset(bgDistancePx, GROUND_HATCH_STEP_PX);
    const hatchDepth = 36;
    ctx.strokeStyle = COLORS.groundHatch;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = -hatchOffset - hatchDepth; x <= width + hatchDepth; x += GROUND_HATCH_STEP_PX) {
      ctx.moveTo(x, GROUND_Y_PX);
      ctx.lineTo(x - hatchDepth, GROUND_Y_PX + hatchDepth);
    }
    ctx.stroke();

    // マイルストーン線（球 1 回転分ごと・距離 0 で球の接地点に来るよう anchorX 基準）
    const milestoneOffset = computeLoopOffset(bgDistancePx, GROUND_MILESTONE_STEP_PX);
    const milestoneX0 = anchorX - milestoneOffset;
    const milestoneStart =
      milestoneX0 - Math.ceil(milestoneX0 / GROUND_MILESTONE_STEP_PX) * GROUND_MILESTONE_STEP_PX;
    ctx.strokeStyle = COLORS.milestone;
    ctx.lineWidth = 6;
    ctx.beginPath();
    for (let x = milestoneStart; x <= width; x += GROUND_MILESTONE_STEP_PX) {
      ctx.moveTo(x, GROUND_Y_PX - 28);
      ctx.lineTo(x, GROUND_Y_PX + 72);
    }
    ctx.stroke();

    // 地面ライン
    ctx.strokeStyle = COLORS.groundLine;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y_PX);
    ctx.lineTo(width, GROUND_Y_PX);
    ctx.stroke();
  });
}

/**
 * 球体（接地影・回転模様・シェーディング・輪郭）を描く。
 */
function drawSphere(ctx, cx, cy, radius, angleRad) {
  // 接地影（固定）
  withSaved(ctx, () => {
    ctx.fillStyle = COLORS.shadow;
    ctx.beginPath();
    ctx.ellipse(cx, GROUND_Y_PX - 4, radius * 0.95, radius * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
  });

  // 回転する模様（円クリップ内）
  withSaved(ctx, () => {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(angleRad);

    ctx.fillStyle = COLORS.sphereLight;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);

    // 交互セクター（ビーチボール調）
    const sectorAngle = (Math.PI * 2) / SPHERE_SECTOR_COUNT;
    ctx.fillStyle = COLORS.sphereDark;
    for (let i = 0; i < SPHERE_SECTOR_COUNT; i += 2) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius + 2, i * sectorAngle, (i + 1) * sectorAngle);
      ctx.closePath();
      ctx.fill();
    }

    // 赤道帯・子午線帯
    const bandWidth = radius * 0.16;
    ctx.fillStyle = COLORS.sphereBand;
    ctx.fillRect(-radius - 2, -bandWidth / 2, radius * 2 + 4, bandWidth);
    ctx.fillRect(-bandWidth / 2, -radius - 2, bandWidth, radius * 2 + 4);

    // アクセントマーカー（1 か所だけ・角度 0 で真下＝接地点側。マイルストーン通過と同期する）
    ctx.fillStyle = COLORS.sphereAccent;
    ctx.strokeStyle = COLORS.sphereOutline;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, radius * 0.66, radius * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });

  // 立体シェーディング（左上光源・回転しない）
  withSaved(ctx, () => {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    const shade = ctx.createRadialGradient(
      cx - radius * 0.35,
      cy - radius * 0.4,
      radius * 0.1,
      cx,
      cy,
      radius * 1.05,
    );
    shade.addColorStop(0, 'rgba(255, 255, 255, 0.0)');
    shade.addColorStop(0.6, 'rgba(0, 0, 0, 0.08)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
    ctx.fillStyle = shade;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

    const highlight = ctx.createRadialGradient(
      cx - radius * 0.4,
      cy - radius * 0.45,
      0,
      cx - radius * 0.4,
      cy - radius * 0.45,
      radius * 0.45,
    );
    highlight.addColorStop(0, 'rgba(255, 255, 255, 0.65)');
    highlight.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = highlight;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  });

  // 輪郭線
  withSaved(ctx, () => {
    ctx.strokeStyle = COLORS.sphereOutline;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
  });
}

/**
 * 角丸矩形のパス（roundRect 非対応環境向けに arcTo で描く）。
 */
function roundedRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * HUD（左上の半透明バッジ）を描く。
 */
function drawHud(ctx, p) {
  const rows = [
    ['FPS', `${FPS}fps`],
    ['背景', `${formatInt(p.kbg)}コマ打ち  bg#${formatInt(p.bgFrame)}`],
    [
      '球',
      `${formatInt(p.kmodel)}コマ打ち  offset ${formatInt(p.modelOffset)}  model#${formatInt(p.modelFrame)}`,
    ],
    [
      '引き',
      `${formatMetric(p.mmPerFrame, 2)}mm/コマ  ${formatMetric(p.pxPerFrame, 2)}px/コマ  ${formatMetric(p.screensPerSec, 3)}画面/秒`,
    ],
  ];

  const x = 24;
  const y = 24;
  const padding = 18;
  const lineHeight = 34;
  const labelWidth = 80;
  const font = '600 24px system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif';

  withSaved(ctx, () => {
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    let valueWidth = 0;
    for (const [, value] of rows) {
      const metrics = ctx.measureText(value);
      const w = metrics && isFiniteNumber(metrics.width) ? metrics.width : value.length * 14;
      valueWidth = Math.max(valueWidth, w);
    }
    const statusText = p.isPlaying ? '▶ 再生中' : '❚❚ 停止中';
    const boxWidth = padding * 2 + labelWidth + valueWidth;
    const boxHeight = padding * 2 + lineHeight * (rows.length + 1);

    ctx.fillStyle = COLORS.hudBg;
    roundedRectPath(ctx, x, y, boxWidth, boxHeight, 12);
    ctx.fill();
    ctx.strokeStyle = COLORS.hudBorder;
    ctx.lineWidth = 2;
    ctx.stroke();

    let rowY = y + padding + lineHeight / 2;
    ctx.fillStyle = p.isPlaying ? COLORS.hudPlay : COLORS.hudPause;
    ctx.fillText(`${statusText}  frame#${formatInt(p.frame)}`, x + padding, rowY);
    for (const [label, value] of rows) {
      rowY += lineHeight;
      ctx.fillStyle = COLORS.hudLabel;
      ctx.fillText(label, x + padding, rowY);
      ctx.fillStyle = COLORS.hudValue;
      ctx.fillText(value, x + padding + labelWidth, rowY);
    }
  });
}

/**
 * 1 フレームを描画し、描画計算サマリを返す。ctx が無ければ何もせず null。
 * @param {CanvasRenderingContext2D | null | undefined} ctx
 * @param {object} [params]
 * @returns {{ bgOffsetMinorPx: number, bgOffsetMajorPx: number, sphereAngleRad: number,
 *   sphereCenterX: number, sphereCenterY: number } | null}
 */
export function renderFrame(ctx, params = {}) {
  if (!ctx) return null;
  const p = params && typeof params === 'object' ? params : {};

  const width = positiveOr(p.width, CANVAS_WIDTH_PX);
  const height = positiveOr(p.height, CANVAS_HEIGHT_PX);
  const bgFrame = finiteOr(p.bgFrame, 0);
  const modelFrame = finiteOr(p.modelFrame, 0);
  const pxPerFrame = finiteOr(p.pxPerFrame, 0);
  const showGrid = p.showGrid !== false;
  const showHud = p.showHud !== false;

  // 移動量は bgFrame * pxPerFrame のみから算出し、周期でラップする
  const bgDistancePx = bgFrame * pxPerFrame;
  const bgOffsetMinorPx = computeLoopOffset(bgDistancePx, GRID_MINOR_STEP_PX);
  const bgOffsetMajorPx = computeLoopOffset(bgDistancePx, GRID_MAJOR_STEP_PX);
  const sphereAngleRad = computeSphereRotationRad(modelFrame, pxPerFrame, SPHERE_RADIUS_PX);
  const sphereCenterX = width * 0.5;
  const sphereCenterY = GROUND_Y_PX - SPHERE_RADIUS_PX;

  ctx.save();
  try {
    ctx.setTransform?.(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    drawBackground(ctx, width, height, bgDistancePx, showGrid);
    drawGround(ctx, width, height, bgDistancePx, sphereCenterX);
    drawSphere(ctx, sphereCenterX, sphereCenterY, SPHERE_RADIUS_PX, sphereAngleRad);
    if (showHud) {
      drawHud(ctx, {
        frame: p.frame,
        bgFrame: p.bgFrame,
        modelFrame: p.modelFrame,
        mmPerFrame: p.mmPerFrame,
        pxPerFrame: p.pxPerFrame,
        screensPerSec: p.screensPerSec,
        kbg: p.kbg ?? 1,
        kmodel: p.kmodel ?? 1,
        modelOffset: p.modelOffset,
        isPlaying: p.isPlaying === true,
      });
    }
  } finally {
    ctx.restore();
  }

  return { bgOffsetMinorPx, bgOffsetMajorPx, sphereAngleRad, sphereCenterX, sphereCenterY };
}

/**
 * canvas からレンダラを作る。内部解像度を CANVAS_WIDTH_PX × CANVAS_HEIGHT_PX に揃える。
 * @param {HTMLCanvasElement} canvas
 * @returns {{ render: (params?: object) => ReturnType<typeof renderFrame>,
 *   getContext: () => CanvasRenderingContext2D | null }}
 */
export function createRenderer(canvas) {
  if (canvas) {
    if (canvas.width !== CANVAS_WIDTH_PX) canvas.width = CANVAS_WIDTH_PX;
    if (canvas.height !== CANVAS_HEIGHT_PX) canvas.height = CANVAS_HEIGHT_PX;
  }
  const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  return {
    render(params) {
      return renderFrame(ctx, params);
    },
    getContext() {
      return ctx;
    },
  };
}
