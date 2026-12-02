import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadI18n(rel) {
  const sandbox = {};
  sandbox.window = sandbox;
  vm.runInNewContext(read(rel), sandbox, { filename: rel });
  assert.ok(sandbox.I18N && typeof sandbox.I18N.t === 'function', rel + ' 未导出 I18N.t');
  return sandbox.I18N;
}
const FULL = loadI18n('js/i18n.js');
const ZH = loadI18n('js/i18n-zh.js');

function mainHtml() {
  const html = read('index.html');
  const match = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/);
  assert.ok(match, 'index.html 中找不到 #main');
  assert.match(match[0], /data-prerendered="1"/, '#main 未预渲染');
  return match[1];
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function scanTags(html) {
  const out = [];
  let i = 0;
  while (i < html.length) {
    const start = html.indexOf('<', i);
    if (start < 0) break;
    let j = start + 1, quote = '';
    while (j < html.length) {
      const c = html.charAt(j);
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    if (j >= html.length) break;
    const raw = html.slice(start, j + 1);
    const inner = raw.slice(1, -1);
    const m = inner.match(/^\/?\s*([^\s/>]+)/);
    const name = m ? m[1].toLowerCase() : '';
    out.push({ start, end: j + 1, raw, name,
      closing: /^\//.test(inner), selfClose: /\/\s*$/.test(inner) || VOID.has(name) });
    i = j + 1;
  }
  return out;
}
function decode(s) {
  return s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, n) => ({
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'"
  })[n]).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function i18nElements(html) {
  const tags = scanTags(html);
  const out = [];
  tags.forEach((tag, idx) => {
    if (tag.closing || tag.selfClose || tag.name === 'script' || tag.name === 'style') return;
    const km = tag.raw.match(/\bdata-i18n\s*=\s*["']([^"']*)["']/);
    if (!km) return;
    let depth = 0, close = -1;
    for (let k = idx + 1; k < tags.length; k++) {
      const t = tags[k];
      if (t.selfClose) continue;
      if (t.closing) { if (depth === 0) { close = t.start; break; } depth--; }
      else depth++;
    }
    assert.ok(close >= 0, 'data-i18n="' + km[1] + '" 没有闭合标签');
    const text = decode(html.slice(tag.end, close).replace(/<[^>]*>/g, ''));
    out.push({ tag: tag.name, key: km[1], text, attrs: tag.raw });
  });
  return out;
}

function diffList(keys, label) {
  return label + ' 文案不一致的 key（' + keys.length + '）：' + keys.join(', ');
}

test('#main 中每个 data-i18n 元素的文本都等于 i18n.js 的 zh 文案', () => {
  const elements = i18nElements(mainHtml());
  assert.ok(elements.length > 0, '#main 中没有 data-i18n 元素');
  const bad = elements
    .filter((e) => FULL.dict[e.key] === undefined || e.text !== FULL.t(e.key, 'zh'))
    .map((e) => e.key + '（页面=' + JSON.stringify(e.text) + '，字典=' +
      JSON.stringify(FULL.dict[e.key] ? FULL.t(e.key, 'zh') : null) + '）');
  assert.equal(bad.length, 0, diffList(bad, '#main data-i18n'));
});

test('首屏 hero / 风险 / 趋势 / 地图的标题与提示都带 data-i18n', () => {
  const main = mainHtml();
  const elements = i18nElements(main);
  assert.ok(elements.some((e) => e.tag === 'h1' && e.key === 'home.heroTitle'), 'hero h1 缺少 home.heroTitle');
  assert.ok(elements.some((e) => e.tag === 'p' && e.key === 'home.heroSub'), 'home.heroSub 的 p 缺少 data-i18n');
  const heads = [...main.matchAll(/<div class="section-head">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
  assert.ok(heads.length >= 3, '首屏 section-head 不足 3 个');
  const headKeys = heads.map((head) => {
    const h2 = head.match(/<h2\b([^>]*)>/);
    const hint = head.match(/<span class="hint"([^>]*)>/);
    return {
      h2: h2 ? (h2[1].match(/data-i18n="([^"]+)"/) || [])[1] : null,
      hint: hint ? (hint[1].match(/data-i18n="([^"]+)"/) || [])[1] : null
    };
  });
  for (const key of ['home.riskTitle', 'home.trendTitle', 'map.title']) {
    assert.ok(headKeys.some((h) => h.h2 === key), key + ' 的 section-head h2 缺少 data-i18n');
  }
  for (const key of ['home.riskHint', 'home.trendHint', 'map.hint']) {
    assert.ok(headKeys.some((h) => h.hint === key), key + ' 的 section-head span.hint 缺少 data-i18n');
  }
});

test('js/i18n-zh.js 中每个 key 的 zh 文案都与 js/i18n.js 一致', () => {
  const fullKeys = Object.keys(FULL.dict);
  const zhKeys = Object.keys(ZH.dict);
  assert.equal(ZH.zhOnly, true, 'i18n-zh.js 应标记 zhOnly');
  const missing = fullKeys.filter((k) => zhKeys.indexOf(k) === -1);
  const extra = zhKeys.filter((k) => fullKeys.indexOf(k) === -1);
  assert.equal(missing.length, 0, diffList(missing, 'i18n-zh.js 缺少 key'));
  assert.equal(extra.length, 0, diffList(extra, 'i18n-zh.js 多余 key'));
  const bad = fullKeys.filter((k) =>
    ZH.dict[k][0] !== FULL.dict[k][0] || ZH.t(k, 'zh') !== FULL.t(k, 'zh'));
  assert.equal(bad.length, 0, diffList(bad, 'i18n-zh.js zh 文案'));
});
