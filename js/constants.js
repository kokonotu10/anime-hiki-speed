/**
 * アニメ引き速度検証ツール — 共有定数
 *
 * 第2〜4段階で拡張する前提の値も、ここ1か所に集約する。
 * 依存ゼロ。外部モジュールを import しないこと。
 */

/** アセットのキャッシュバスター（URL の ?v= と揃える） */
export const ASSET_VERSION = '1.1';

/** 作画・再生のフレームレート（fps 固定） */
export const FPS = 24;

/** 1コマの表示時間（ミリ秒） */
export const FRAME_DURATION_MS = 1000 / FPS;

/** 標準作画フレームの横幅（10インチ = 254mm） */
export const FRAME_WIDTH_MM = 254;

/** 内部キャンバスの基準横幅（px） */
export const CANVAS_WIDTH_PX = 1920;

/** 内部キャンバスの基準高さ（px・16:9） */
export const CANVAS_HEIGHT_PX = 1080;

/** mm → px の換算係数（1mm あたりの px） */
export const PX_PER_MM = CANVAS_WIDTH_PX / FRAME_WIDTH_MM;

/** px → mm の換算係数（1px あたりの mm） */
export const MM_PER_PX = FRAME_WIDTH_MM / CANVAS_WIDTH_PX;

/** 有効なコマ打ち（1コマ打ち・2コマ打ち・3コマ打ち） */
export const VALID_KOMA = Object.freeze([1, 2, 3]);

/** 1コマあたりの移動量の下限（mm） */
export const MIN_MM_PER_FRAME = 0;

/** 1コマあたりの移動量の上限（mm） */
export const MAX_MM_PER_FRAME = 500;

/** 1コマあたりの移動量の上限（px） */
export const MAX_PX_PER_FRAME = MAX_MM_PER_FRAME * PX_PER_MM;

/** 1コマあたりの移動量の初期値（mm） */
export const DEFAULT_MM_PER_FRAME = 5;

/** 背景モデルの位置（引き）の下限 */
export const MIN_MODEL_OFFSET = 0;

/** 背景モデルの位置（引き）の上限 */
export const MAX_MODEL_OFFSET = 23;

/** 目印球の半径（px） */
export const SPHERE_RADIUS_PX = 96;

/** 地面の基準線の Y 座標（px） */
export const GROUND_Y_PX = 760;

/** 1フレームとして扱う経過時間の上限（ms・タブ復帰時の暴走防止） */
export const MAX_DELTA_MS = 250;
