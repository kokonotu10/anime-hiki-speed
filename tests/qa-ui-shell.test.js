import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const htmlPath = path.join(ROOT_DIR, 'index.html');
const cssPath = path.join(ROOT_DIR, 'style.css');
const constantsPath = path.join(ROOT_DIR, 'js', 'constants.js');

const html = fs.readFileSync(htmlPath, 'utf8');
const css = fs.readFileSync(cssPath, 'utf8');

const FALLBACK_CONSTANTS = Object.freeze({
  ASSET_VERSION: '1.1',
  FPS: 24,
  FRAME_WIDTH_MM: 254,
  CANVAS_WIDTH_PX: 1920,
  CANVAS_HEIGHT_PX: 1080,
  PX_PER_MM: 1920 / 254,
  VALID_KOMA: Object.freeze([1, 2, 3]),
  MIN_MM_PER_FRAME: 0,
  MAX_MM_PER_FRAME: 500,
  MAX_PX_PER_FRAME: 500 * (1920 / 254),
  DEFAULT_MM_PER_FRAME: 5,
  MIN_MODEL_OFFSET: 0,
  MAX_MODEL_OFFSET: 23,
});

const hasConstantsModule = fs.existsSync(constantsPath);
const CONSTANTS = hasConstantsModule
  ? await import(pathToFileURL(constantsPath).href)
  : FALLBACK_CONSTANTS;

function parseAttributes(tagText) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const openBody = tagText.replace(/^<[a-zA-Z0-9-]+/, '').replace(/\/?>$/, '');
  for (const m of openBody.matchAll(attrRe)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = value;
  }
  return attrs;
}

function findElementOpenTagById(source, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<([a-zA-Z0-9-]+)\\b[^>]*\\bid\\s*=\\s*"${escaped}"[^>]*>`, 'i');
  const m = source.match(re);
  if (!m) return null;
  return { tagName: m[1].toLowerCase(), raw: m[0], attrs: parseAttributes(m[0]) };
}

function extractElementBlockById(source, id) {
  const open = findElementOpenTagById(source, id);
  if (!open) return null;
  const startIdx = source.indexOf(open.raw);
  const tag = open.tagName;
  const tokenRe = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
  tokenRe.lastIndex = startIdx;
  let depth = 0;
  let m;
  while ((m = tokenRe.exec(source)) !== null) {
    if (m[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, tokenRe.lastIndex);
      }
    } else if (!m[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
}

const REQUIRED_IDS = [
  'stage-canvas',
  'btn-play-pause',
  'btn-reset',
  'input-mm-per-frame',
  'input-px-per-frame',
  'slider-mm-per-frame',
  'output-screens-per-sec',
  'output-frame-spec',
  'group-kbg',
  'group-kmodel',
  'input-model-offset',
  'group-model-offset',
  'readout-frame',
  'readout-bg-frame',
  'readout-model-frame',
];

test('必須 DOM ID 15件がすべて存在し、重複 ID がゼロであること', () => {
  const allIds = [...html.matchAll(/\bid\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
  const seen = new Set();
  const duplicates = [];
  for (const id of allIds) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  assert.deepEqual(duplicates, [], `重複 ID が検出されました: ${duplicates.join(', ')}`);

  for (const reqId of REQUIRED_IDS) {
    assert.ok(seen.has(reqId), `必須 DOM ID #${reqId} が index.html に存在しません`);
  }
});

test('#stage-canvas が 1920x1080 のキャンバス属性契約を満たすこと', () => {
  const el = findElementOpenTagById(html, 'stage-canvas');
  assert.ok(el, '#stage-canvas が見つかりません');
  assert.equal(el.tagName, 'canvas');
  assert.equal(Number(el.attrs.width), CONSTANTS.CANVAS_WIDTH_PX);
  assert.equal(Number(el.attrs.height), CONSTANTS.CANVAS_HEIGHT_PX);
});

test('#btn-play-pause が type="button" と aria-pressed="false" を持ち、全ボタンに type="button" があること', () => {
  const playBtn = findElementOpenTagById(html, 'btn-play-pause');
  assert.ok(playBtn, '#btn-play-pause が見つかりません');
  assert.equal(playBtn.tagName, 'button');
  assert.equal(playBtn.attrs.type, 'button');
  assert.equal(playBtn.attrs['aria-pressed'], 'false');

  const allButtons = [...html.matchAll(/<button\b[^>]*>/gi)].map((m) => parseAttributes(m[0]));
  assert.ok(allButtons.length >= 11, `想定よりボタン数が少ない: ${allButtons.length}`);
  for (const attrs of allButtons) {
    assert.equal(attrs.type, 'button', `type="button" が欠落した button があります: ${JSON.stringify(attrs)}`);
  }
});

test('コマ打ち・開始オフセットのボタングループ契約（kbg=1/2/3, kmodel=1/2/3, offset=0/1/2）を満たすこと', () => {
  const expectedKoma = CONSTANTS.VALID_KOMA.map(String);

  const kbgBlock = extractElementBlockById(html, 'group-kbg');
  assert.ok(kbgBlock, '#group-kbg ブロックが抽出できません');
  const kbgVals = [...kbgBlock.matchAll(/\bdata-kbg\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(kbgVals, expectedKoma);

  const kmodelBlock = extractElementBlockById(html, 'group-kmodel');
  assert.ok(kmodelBlock, '#group-kmodel ブロックが抽出できません');
  const kmodelVals = [...kmodelBlock.matchAll(/\bdata-kmodel\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(kmodelVals, expectedKoma);

  const offsetBlock = extractElementBlockById(html, 'group-model-offset');
  assert.ok(offsetBlock, '#group-model-offset ブロックが抽出できません');
  const offsetVals = [...offsetBlock.matchAll(/\bdata-offset\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(offsetVals, ['0', '1', '2'], 'data-offset は 0/1/2 である必要があります（1/2/3 取り違え禁止）');
});

test('すべての <input> に <label for="..."> が正しく紐づいていること', () => {
  const inputs = [...html.matchAll(/<input\b[^>]*>/gi)].map((m) => parseAttributes(m[0]));
  assert.ok(inputs.length >= 4, `想定より input 数が少ない: ${inputs.length}`);

  const labelFors = new Set([...html.matchAll(/<label\b[^>]*\bfor\s*=\s*"([^"]+)"[^>]*>/gi)].map((m) => m[1]));
  for (const attrs of inputs) {
    assert.ok(attrs.id, `id 属性のない input があります: ${JSON.stringify(attrs)}`);
    assert.ok(labelFors.has(attrs.id), `<input id="${attrs.id}"> に対応する <label for="${attrs.id}"> がありません`);
  }
});

test('アセット参照が相対パス＋キャッシュバスター（ASSET_VERSION）であり、外部参照がゼロであること', () => {
  const expectedCssHref = `./style.css?v=${CONSTANTS.ASSET_VERSION}`;
  const expectedMainSrc = `./main.js?v=${CONSTANTS.ASSET_VERSION}`;

  assert.match(
    html,
    new RegExp(`<link\\b[^>]*rel="stylesheet"[^>]*href="${expectedCssHref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`),
    `${expectedCssHref} の stylesheet 読み込みが見つかりません`
  );
  assert.match(
    html,
    new RegExp(`<script\\b[^>]*type="module"[^>]*src="${expectedMainSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`),
    `${expectedMainSrc} の module script 読み込みが見つかりません`
  );

  const forbiddenPatterns = [
    /https?:\/\//i,
    /(?:href|src)\s*=\s*["']\/\//i,
    /@import\b/i,
    /\burl\s*\(/i,
  ];
  for (const re of forbiddenPatterns) {
    assert.doesNotMatch(html, re, `index.html に禁止された外部参照パターンが含まれています: ${re}`);
    assert.doesNotMatch(css, re, `style.css に禁止された外部参照パターンが含まれています: ${re}`);
  }
});

test('入力欄の min/max/step/value および仕様表記が定数と整合していること', () => {
  const mmInput = findElementOpenTagById(html, 'input-mm-per-frame');
  assert.equal(Number(mmInput.attrs.min), CONSTANTS.MIN_MM_PER_FRAME);
  assert.equal(Number(mmInput.attrs.max), CONSTANTS.MAX_MM_PER_FRAME);
  assert.equal(Number(mmInput.attrs.value), CONSTANTS.DEFAULT_MM_PER_FRAME);

  const pxInput = findElementOpenTagById(html, 'input-px-per-frame');
  assert.equal(Number(pxInput.attrs.min), 0);
  assert.ok(
    Math.abs(Number(pxInput.attrs.max) - CONSTANTS.MAX_PX_PER_FRAME) <= 0.01,
    `input-px-per-frame max (${pxInput.attrs.max}) が MAX_PX_PER_FRAME (${CONSTANTS.MAX_PX_PER_FRAME}) と乖離しています`
  );
  const expectedDefaultPx = CONSTANTS.DEFAULT_MM_PER_FRAME * CONSTANTS.PX_PER_MM;
  assert.ok(
    Math.abs(Number(pxInput.attrs.value) - expectedDefaultPx) <= 0.01,
    `input-px-per-frame 初期値 (${pxInput.attrs.value}) が換算値 (${expectedDefaultPx}) と乖離しています`
  );

  const slider = findElementOpenTagById(html, 'slider-mm-per-frame');
  assert.ok(Number(slider.attrs.min) >= CONSTANTS.MIN_MM_PER_FRAME);
  assert.ok(Number(slider.attrs.max) <= CONSTANTS.MAX_MM_PER_FRAME);
  assert.equal(Number(slider.attrs.value), CONSTANTS.DEFAULT_MM_PER_FRAME);

  const offsetInput = findElementOpenTagById(html, 'input-model-offset');
  assert.equal(Number(offsetInput.attrs.min), CONSTANTS.MIN_MODEL_OFFSET);
  assert.equal(Number(offsetInput.attrs.max), CONSTANTS.MAX_MODEL_OFFSET);
  assert.equal(Number(offsetInput.attrs.step), 1);
  const offsetVal = Number(offsetInput.attrs.value);
  assert.ok(offsetVal >= CONSTANTS.MIN_MODEL_OFFSET && offsetVal <= CONSTANTS.MAX_MODEL_OFFSET);

  const specBlock = extractElementBlockById(html, 'output-frame-spec');
  assert.ok(specBlock, '#output-frame-spec が見つかりません');
  assert.ok(specBlock.includes(`${CONSTANTS.FPS}fps`), '基準表示に FPS が含まれていません');
  assert.ok(specBlock.includes(`${CONSTANTS.FRAME_WIDTH_MM}mm`), '基準表示に FRAME_WIDTH_MM が含まれていません');
  assert.ok(specBlock.includes(`${CONSTANTS.CANVAS_WIDTH_PX}px`), '基準表示に CANVAS_WIDTH_PX が含まれていません');

  if (hasConstantsModule) {
    assert.strictEqual(CONSTANTS.ASSET_VERSION, FALLBACK_CONSTANTS.ASSET_VERSION);
  }
});

test('CSS の必須仕様（:focus-visible / aria-pressed / 768px & 1280px / prefers-reduced-motion / 構文・変数整合）を満たすこと', () => {
  assert.match(css, /:focus-visible\s*\{/, ':focus-visible スタイルが未定義です');
  assert.match(css, /\[aria-pressed="true"\]/, '[aria-pressed="true"] スタイルが未定義です');
  assert.match(css, /@media\s*\(\s*min-width\s*:\s*768px\s*\)/, '768px ブレークポイントが未定義です');
  assert.match(css, /@media\s*\(\s*min-width\s*:\s*1280px\s*\)/, '1280px ブレークポイントが未定義です');
  assert.match(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/, 'prefers-reduced-motion が未定義です');

  const openBraces = (css.match(/\{/g) || []).length;
  const closeBraces = (css.match(/\}/g) || []).length;
  assert.equal(openBraces, closeBraces, `CSS 波括弧の数が一致しません ({=${openBraces}, }=${closeBraces})`);

  const definedVars = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const usedVars = [...css.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((m) => m[1]);
  const undefinedVars = [...new Set(usedVars.filter((v) => !definedVars.has(v)))];
  assert.deepEqual(undefinedVars, [], `未定義の CSS 変数参照があります: ${undefinedVars.join(', ')}`);
});
