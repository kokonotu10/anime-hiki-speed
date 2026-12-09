# anime-hiki-speed

アニメ引き速度検証ツール（24fps固定・HTML5 Canvas 2D・ビルド不要・依存ゼロ）

撮影用の「引き」（1コマあたりの背景移動量）と「コマ打ち」「開始オフセット」が
実際の画面でどう見えるかを、手元のブラウザで即確認するためのローカル検証ツールです。
第1段階（チケット1〜6）として、模様付き球体とグリッド背景のプレビュー・再生制御・
双方向単位換算・1/2/3コマ打ち・開始オフセットずれまでを実装済みです。

## 特徴

- 24fps 固定の仮想クロック（`js/clock.js`）。実機のリフレッシュレート（60/120/144Hz）に影響されません。
- 1コマあたりの引き量を mm と px の双方向で入力でき、「画面/秒」で瞬時に換算します（`js/units.js`）。
- 背景と球それぞれに 1/2/3 コマ打ち、球には 0〜23 コマの開始オフセットを設定できます。
- 単一状態ストア（`js/state.js`）＋ Canvas 2D レンダラ（`js/renderer.js`）＋ 結合エントリポイント（`main.js`）。
- 依存ライブラリゼロ・ビルド手順ゼロ。静的ファイルをブラウザで開くだけで動きます。

## 使い方

1. リポジトリをクローンします。
2. ローカルHTTPサーバーで `index.html` を開きます。
   （例: `python -m http.server 8000` → `http://localhost:8000/`）
   - ES Modules を使うため `file://` では動作しません。必ず HTTP 経由で開いてください。
3. 「再生」ボタンでプレビューが始まります。Space キーでも再生／一時停止できます
   （入力欄・ボタンにフォーカスしている間は無効）。「0コマに戻す」でフレーム0へ即座に戻ります。

### 確認ポイント

- 引き速度（mm/コマ・px/コマ・スライダー）を変えると、背景の流れと球の転がりが変わります。
  mm・px・「画面/秒」は常に双方向で一致します。
- 背景 1/2/3 コマ打ちで、背景だけがコマ刻みに止まる様子を確認できます。
- 球 1/2/3 コマ打ち＋開始オフセットで、背景と球の動き出しのタイミングずれを確認できます。
- ヘッダーの「現在／背景／球」の各フレーム番号が、設定に応じて刻み変わります。

## テスト

```sh
node --test tests/*.test.js
```

node:test ＋ node:assert/strict による自動テストです（Node.js 18+ 推奨）。
2026年12月時点で全268件（既存227件＋`tests/app.test.js` の結合テスト41件）が全件通過しています。
`tests/app.test.js` はモックDOM＋モックCanvas 2Dコンテキスト＋モックRAFで `createApp` を起動し、
初期表示・再生／一時停止／リセット・双方向換算・コマ打ち・オフセット・destroy までを検証します。

## 構成

```
index.html       UI（DOM ID 契約）
style.css        レスポンシブスタイル（375/768/1280px ブレークポイント）
main.js          アプリ結合エントリポイント（createApp）
js/constants.js  共有定数（fps・画面寸法・上限値など）
js/units.js      単位換算（mm⇔px・画面/秒・フォーマット）
js/clock.js      24fps 仮想クロック＆コマ打ち計算エンジン
js/state.js      単一状態管理ストア（正規化・購読・JSON入出力）
js/renderer.js   Canvas 2D 描画エンジン（背景ループ・転がる球・HUD）
tests/           自動テスト（node:test）
```

### createApp API（main.js）

ブラウザでは `index.html` が `./main.js?v=1.0` を読み込み、
`#stage-canvas` が存在するときだけ自動起動します。
テストや組み込みでは `createApp(options)` を直接呼べます。

```js
import { createApp } from './main.js?v=1.0';

const app = createApp();
// {
//   store,      // 単一状態ストア
//   clock,      // 24fps 仮想クロック
//   renderer,   // Canvas レンダラ
//   renderOnce, // 現在状態で1フレーム描画＋フレーム表示更新
//   startLoop,  // RAF ループ開始（再生中のみ・多重起動禁止）
//   stopLoop,   // RAF ループ停止（cancelAnimationFrame）
//   destroy,    // 全リスナー解除・store購読解除・RAFキャンセル
// }
```

`options` は `{ documentRef, windowRef, store, clock, renderer }` を差し替え可能で、
省略時はブラウザの `document` / `window` と各モジュールの既定実装を使います。
import はすべて相対パス＋キャッシュバスター `?v=1.0` で行います。

## 開発上の決めごと

- 外部依存ライブラリ禁止（`package.json` への依存追加不可）。ビルドツール不要。
- `main` ブランチ直接変更禁止。作業ブランチ → PR → マージのフローで進めます。
- テストを消して合格させることは禁止。落ちたら実装を直します。
