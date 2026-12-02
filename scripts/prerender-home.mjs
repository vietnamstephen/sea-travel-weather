#!/usr/bin/env node
/* =============================================================================
 * E9 · 首页首屏预渲染（仅用 Node 内置模块）
 * -----------------------------------------------------------------------------
 * 构建时把默认 zh 首页写进 index.html 的 #main，并从 i18n.js 生成 js/i18n-zh.js：
 *   1. 用 vm + 伪造的最小浏览器环境求值本副本的 data.js / i18n.js / risk.js /
 *      outfit.js / app.js；app.js 末尾的 boot() 被替换成只暴露内部纯函数的钩子，
 *      不触发 fetch，也不操作真实 DOM。
 *   2. 直接调用 app.js 自己的 renderOverview() 与 overviewFinalHtml()，得到
 *      与基线 62ec684 的 initOverviewDetails() 相同的最终结构：hero + 风险 +
 *      趋势 + 地图 + .home-details（灾害/管制卡片和 #trip 都在面板里）。
 *   3. #main 打 data-prerendered="1" / data-prerendered-lang="zh" /
 *      data-weather-generated-at；#main 内放一个同步内联脚本（位于首屏 HTML
 *      之后、首次绘制之前），完成 36 小时过期判定：把 notice 插到 #main 开头，
 *      并把 summary 换成 app.stale。
 *   4. defSection(true) 预渲染进 footer-method，与基线最终 DOM 一致。
 *
 * 用法：node scripts/prerender-home.mjs   （可重复运行，结果幂等）
 * 不联网、不安装依赖、不改任何其它路径。
 * =========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;');

// hourKey / 行程默认时间依赖 Date.now()。构建时钟取「当天 12:00 UTC」：
// 与运行时同一自然日（风险等级按当天数据算），又不带分钟，重复运行逐字节一致。
const weather = readJson('data/weather.json');
const generatedAt = String((weather.meta && weather.meta.generatedAt) || '');
const today = new Date();
const buildNow = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 12, 0, 0);
class BuildDate extends Date {
  static now() { return buildNow; }
}

/* ---------------- 伪造最小浏览器环境 ---------------- */
function fakeElement() {
  return {
    style: {}, dataset: {}, children: [], _attrs: {},
    setAttribute(k, v) { this._attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
    removeAttribute(k) { delete this._attrs[k]; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    insertAdjacentHTML() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    set innerHTML(v) { this._html = String(v); },
    get innerHTML() { return this._html || ''; },
    set textContent(v) { this._text = String(v); },
    get textContent() { return this._text || ''; }
  };
}

const sandbox = {
  console, URLSearchParams, Date: BuildDate, Math, JSON, Intl,
  setTimeout, clearTimeout,
  requestAnimationFrame(fn) { fn(); },
  location: { hostname: '', pathname: '/', search: '', hash: '', replace() {} },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  addEventListener() {}, removeEventListener() {},
  matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
  fetch() { return Promise.reject(new Error('prerender: network disabled')); },
  document: {
    title: '',
    documentElement: { setAttribute() {}, lang: 'zh-CN' },
    body: {
      getAttribute(k) { return k === 'data-page' ? 'overview' : ''; },
      setAttribute() {}, insertAdjacentHTML() {}
    },
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return fakeElement(); },
    addEventListener() {}, removeEventListener() {},
    head: { appendChild() {} }
  }
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

function evalScript(rel) {
  vm.runInContext(read(rel), sandbox, { filename: rel });
}

// 基础字典 / 风险规则 / 图标包（app.js 的生成函数依赖它们）。
for (const file of ['js/data.js', 'js/i18n.js', 'js/risk.js', 'js/outfit.js']) evalScript(file);
if (!sandbox.I18N || !sandbox.I18N.dict) throw new Error('js/i18n.js 未提供 I18N.dict');
const I18N_DICT = sandbox.I18N.dict;

/* ---------------- 求值 app.js，但不跑 boot() ---------------- */
let appSrc = read('js/app.js');
const bootMarker = /\n\s*boot\(\);\s*\n\}\)\(\);\s*$/;
if (!bootMarker.test(appSrc)) {
  throw new Error('app.js 末尾的 boot() 标记不匹配，无法安全注入预渲染钩子');
}
appSrc = appSrc.replace(bootMarker, `
  // --- E9 prerender hook（由 scripts/prerender-home.mjs 注入）---
  window.__E9_PRERENDER__ = {
    setData: function (w, f, a) { WEATHER = w; FLIGHTS = f; ADV = a; },
    setLang: function (l) { LANG = l; },
    t: function (k) { return t(k); },
    renderOverview: renderOverview,
    overviewFinalHtml: overviewFinalHtml,
    overviewSummary: overviewSummary,
    defSection: defSection
  };
  // ---------------------------------------------------------
})();
`);
vm.runInContext(appSrc, sandbox, { filename: 'js/app.js' });

const PR = sandbox.__E9_PRERENDER__;
if (!PR) throw new Error('app.js 预渲染钩子未生成');

/* ---------------- 用构建时数据生成最终首屏 HTML ---------------- */
PR.setData(weather, readJson('data/flights.json'), readJson('data/advisories.json'));
PR.setLang('zh');

const dataHtml = PR.overviewFinalHtml(PR.renderOverview());
const defHtml = PR.defSection(true);

// 同步过期脚本文案直接取自字典，避免与运行时文案漂移。
const staleText = PR.t('app.stale');
const inlineScript = '<script>(function(){var m=document.getElementById("main");' +
  'if(!m||m.getAttribute("data-prerendered")!=="1")return;' +
  'var a=m.getAttribute("data-weather-generated-at")||"";var g=Date.parse(a);' +
  'if(!isNaN(g)&&Date.now()-g>36*3600000){var txt=' + JSON.stringify(staleText).replace(/</g, '\\u003c') + ';' +
  'var s=m.querySelector(".overview-summary");if(s&&s.textContent!==txt)s.textContent=txt;' +
  'var n=document.createElement("div");n.className="notice warn";n.style.marginBottom="12px";' +
  'n.textContent=txt;m.insertBefore(n,m.firstChild);}})();</script>';

// 内联脚本必须放在首屏 HTML 之后、#main 之内：这样脚本执行时 hero 已解析，
// 既能同步改 summary，也能把 notice 插到 #main 开头，且发生在首次绘制之前。
const mainHtml = dataHtml + inlineScript;

// 首屏关键内容自检：缺一项就报错，避免写出「只有 loading」的 HTML。
const required = [
  'data-i18n="home.heroTitle"', 'class="overview-summary"',
  'data-i18n="home.heroSub"', 'data-i18n="home.riskTitle"',
  'data-i18n="home.riskHint"', 'data-i18n="home.trendTitle"',
  'data-i18n="home.trendHint"', 'data-i18n="map.title"',
  'data-i18n="map.hint"', 'class="section home-details"',
  'data-i18n="home.details"', 'id="trip"', 'id="defs"'
];
const missing = required.filter((needle) =>
  needle === 'id="defs"' ? defHtml.indexOf(needle) === -1 : mainHtml.indexOf(needle) === -1);
if (missing.length) throw new Error('预渲染首屏缺少关键节点: ' + missing.join(', '));
if (mainHtml.indexOf('正在载入天气数据') !== -1) {
  throw new Error('预渲染首屏仍含 loading 占位文案');
}
if (!/^<div class="hero">/.test(dataHtml)) throw new Error('预渲染首屏首块不是 hero');
if (/adv-grid/.test(dataHtml)) throw new Error('预渲染仍保留独立的 advisory .adv-grid');
if (dataHtml.indexOf('id="detail-panel-3"') < 0 ||
    dataHtml.indexOf('id="trip"') < dataHtml.indexOf('id="detail-panel-3"')) {
  throw new Error('预渲染的 #trip 未放进 home-details 面板');
}

/* ---------------- 写回 js/i18n-zh.js ----------------
 * 从同一份 i18n.js 求值结果生成 zh 精简包；key 顺序与完整包一致，
 * 重复运行逐字节相同。 */
function zhPackSource(dict) {
  var keys = Object.keys(dict);
  var lines = [
    '/* E9/E6: 由 js/i18n.js 生成的 zh 精简包（只保留每个 key 的第 0 项文案）。',
    ' * 保持 I18N.t / I18N.order 接口不变；非 zh 语言在未加载完整包时由 t() 回退到 zh。',
    ' * 完整五语包 js/i18n.js 在切换语言时按需加载。请勿手工编辑本文件。 */',
    '(function (root) {',
    '  "use strict";',
    '  var DICT = {'
  ];
  keys.forEach(function (key, i) {
    var zh = dict[key][0];
    lines.push('    ' + JSON.stringify(key) + ': [' +
      JSON.stringify(zh === undefined ? '' : zh) + ']' + (i === keys.length - 1 ? '' : ','));
  });
  lines.push(
    '  };',
    '  var ORDER = { zh: 0, en: 1, vi: 2, th: 3, id: 4 };',
    '  function t(key, lang) {',
    '    var row = DICT[key];',
    '    if (!row) return key;',
    '    var i = ORDER[lang];',
    '    return row[i === undefined ? 1 : i] || row[1] || row[0];',
    '  }',
    '  root.I18N = { dict: DICT, t: t, order: ORDER, zhOnly: true };',
    '})(window);'
  );
  return lines.join('\n') + '\n';
}
const zhPath = path.join(ROOT, 'js/i18n-zh.js');
const zhSource = zhPackSource(I18N_DICT);
if (!fs.existsSync(zhPath) || fs.readFileSync(zhPath, 'utf8') !== zhSource) {
  fs.writeFileSync(zhPath, zhSource);
}

/* ---------------- 写回 index.html ---------------- */
const indexPath = path.join(ROOT, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');

// #main：去掉旧标记后重建，保证重复运行输出一致。
const mainRe = /<main\b([^>]*)>([\s\S]*?)<\/main>/;
const match = html.match(mainRe);
if (!match) throw new Error('index.html 中找不到 #main');
const cleanAttrs = match[1]
  .replace(/\s*aria-busy\s*=\s*"[^"]*"/g, '')
  .replace(/\s*data-prerendered\s*=\s*"[^"]*"/g, '')
  .replace(/\s*data-prerendered-lang\s*=\s*"[^"]*"/g, '')
  .replace(/\s*data-weather-generated-at\s*=\s*"[^"]*"/g, '')
  .trimEnd();
const mainTag = `<main${cleanAttrs} aria-busy="false" data-prerendered="1" ` +
  `data-prerendered-lang="zh" data-weather-generated-at="${escAttr(generatedAt)}">`;
let out = html.replace(mainRe, () => mainTag + mainHtml + '</main>');

// footer-method：先移除上次生成的 defSection，再插入当前版本（幂等）。
const defRe = /\s*<div class="section"><details class="def-details"[^>]*\bid="defs"[^>]*>[\s\S]*?<\/details><\/div>/g;
out = out.replace(defRe, '');
const methodAnchor = '<p data-i18n="footer.method"></p></details>';
if (out.indexOf(methodAnchor) === -1) throw new Error('index.html 中找不到 footer-method 锚点');
out = out.replace(methodAnchor, '<p data-i18n="footer.method"></p>' + defHtml + '</details>');

if (out !== html) fs.writeFileSync(indexPath, out);

console.log('[E9] 已生成 js/i18n-zh.js（' + Object.keys(I18N_DICT).length + ' 个 key）');
console.log('[E9] 已预渲染 index.html #main');
console.log('      weather generatedAt = ' + generatedAt);
console.log('      #main HTML bytes    = ' + Buffer.byteLength(mainHtml));
console.log('      overview-summary    = ' + (PR.overviewSummary() || '').slice(0, 80));
