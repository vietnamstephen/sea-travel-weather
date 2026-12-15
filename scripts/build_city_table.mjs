/* =============================================================================
 * YETU-LINK-01 · offline city security / theft mark-down table builder
 * -----------------------------------------------------------------------------
 * Manual run only (no network, no scheduling):
 *   node scripts/build_city_table.mjs
 *   OUT=/path/to/table.md node scripts/build_city_table.mjs
 *
 * Reads the two committed snapshots and emits one mark-down table: every
 * country gets a section (overall + three subscores + country-level "look
 * after your belongings" sentences) and each of its cities gets one row
 * (three scores, theft tier, and the official naming evidence verbatim).
 * All pure helpers are exported so tests/city-table.test.mjs can use them
 * without touching the filesystem.
 * =========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(os.homedir(), 'WorkBuddy', 'reports', 'YETU-LINK-01', 'city-table.md');
const SOURCE_NAMES = { fcdo: '英国 FCDO', canada: '加拿大政府', usState: '美国国务院' };
const TIER = { high: '高发', typical: '一般', low: '较少' };
const NOT_NAMED = '未被官方原文点名';
/* Canada advisory-state -> score, shown for the audit section only. Scoring is
 * never recomputed here: these come from data/security.json as generated. */
const CANADA_SCORE = { '0': 1, '1': 2, '2': 4, '3': 5 };

function score(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(5, Math.round(n))) : 1;
}

/** Three-tier theft band using only committed fields. Named cities are high;
 * otherwise the city's theft.nationalScore decides typical (>=2) or low (1). */
function theftTier(cityKey, city, mentions) {
  if (mentions && mentions.cities && mentions.cities[cityKey] && mentions.cities[cityKey].length) {
    return 'high';
  }
  const ns = Number(city && city.theft && city.theft.nationalScore);
  return ns >= 2 ? 'typical' : 'low';
}

function cell(text) {
  return String(text == null ? '' : text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Overall floor marker shared by the country line and each city column. */
function floorCell(overall) {
  const o = overall || {};
  return o.floorApplied ? `是（原 ${score(o.preFloorScore)} → 现 ${score(o.score)}）` : '否';
}

/** Naming evidence for one city: source name + human-facing link + verbatim
 * English sentence, or NOT_NAMED when the city was not officially named. */
function evidenceCell(mentions, cityKey) {
  const rows = (mentions && mentions.cities && mentions.cities[cityKey]) || [];
  if (!rows.length) return NOT_NAMED;
  return rows.map((m) => {
    const name = SOURCE_NAMES[m.source] || m.source;
    const link = m.sourceUrl ? `[${name}](${m.sourceUrl})` : name;
    return `${link}：「${m.sentence}」`;
  }).join('<br>');
}

function countrySection(security, mentions, iso) {
  const country = security.countries[iso];
  if (!country) return '';
  const ind = country.indicators || {};
  const overall = score(country.overall && country.overall.score);
  const lines = [
    `## ${country.name || iso}（${iso}）`,
    '',
    `- 国家综合分：${overall}`,
    `- 是否因此规则上调：${floorCell(country.overall)}`,
    `- 恐怖主义：${score(ind.terrorism && ind.terrorism.score)}`,
    `- 游行：${score(ind.unrest && ind.unrest.score)}`,
    `- 盗抢：${score(ind.theft && ind.theft.score)}`,
    ''
  ];
  const tips = (mentions && mentions.countries && mentions.countries[iso]) || [];
  lines.push('国家级「注意财物」提示（官方原文）：');
  lines.push('');
  if (!tips.length) {
    lines.push('- 无国家级点名句。');
  } else {
    tips.forEach((m) => {
      const name = SOURCE_NAMES[m.source] || m.source;
      const link = m.sourceUrl ? `[${name}](${m.sourceUrl})` : name;
      lines.push(`- ${link}：「${m.sentence}」`);
    });
  }
  lines.push('');

  const cities = Object.keys(security.cities || {}).filter((key) => security.cities[key].country === iso);
  lines.push('| 城市 | 恐怖主义 | 游行 | 盗抢 | 盗抢档位 | 点名依据 | 是否因此规则上调 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  cities.forEach((key) => {
    const c = security.cities[key];
    const tier = TIER[theftTier(key, c, mentions)];
    lines.push(`| ${cell(c.name || key)} | ${score(c.terrorism && c.terrorism.score)} | ` +
      `${score(c.unrest && c.unrest.score)} | ${score(c.theft && c.theft.score)} | ${tier} | ` +
      `${cell(evidenceCell(mentions, key))} | ${floorCell(c.overall)} |`);
  });
  lines.push('');
  return lines.join('\n') + '\n';
}

function sourceStatusSection(mentions) {
  const status = (mentions && mentions.sourceStatus) || {};
  const lines = [
    '## 数据来源状态',
    '',
    '| 国家 | FCDO | 加拿大 | 美国国务院 |',
    '| --- | --- | --- | --- |'
  ];
  Object.keys(status).forEach((iso) => {
    const s = status[iso] || {};
    const code = (x) => (x && x.status != null ? String(x.status) : '—');
    lines.push(`| ${iso} | ${code(s.fcdo)} | ${code(s.canada)} | ${code(s.usState)} |`);
  });
  lines.push('');
  lines.push('美国国务院页面对自动化访问返回 403，没有使用其正文；国家级与城市级点名均来自 FCDO 与加拿大官方网页（给人看的页面）。');
  lines.push('');
  return lines.join('\n') + '\n';
}

function canadaExpectedCode(riskLevel) {
  const s = String(riskLevel || '');
  if (/^Take normal security precautions\b/.test(s)) return '0';
  if (/^Exercise a high degree of caution\b/.test(s)) return '1';
  return '';
}

/* Return the excerpt key whose text contains the sentence; false when live
 * data exists but the sentence is absent, or null when there is no live data
 * to compare against. liveHasSentence keeps its original boolean contract. */
function liveExcerptKey(canadaLive, iso, sentence) {
  const c = canadaLive && canadaLive.countries && canadaLive.countries[iso];
  if (!c || !c.excerpts) return null; // no live page data: cannot compare offline
  for (const [key, v] of Object.entries(c.excerpts)) {
    if (typeof v === 'string' && v.indexOf(String(sentence)) !== -1) return key;
  }
  return false;
}

function liveHasSentence(canadaLive, iso, sentence) {
  const key = liveExcerptKey(canadaLive, iso, sentence);
  return key === null ? null : key !== false;
}

/* Human-facing citation when a sentence was confirmed on the live page: page
 * URL, optional section name from excerptSections, and the page Last updated. */
function liveExcerptCitation(canadaLive, iso, key) {
  const c = (canadaLive && canadaLive.countries && canadaLive.countries[iso]) || {};
  const parts = ['现行页面摘录中可见：' + (c.url || '')];
  const section = c.excerptSections && c.excerptSections[key];
  if (section) parts.push(section + ' 一节');
  if (c.lastUpdated) parts.push('页面 Last updated: ' + c.lastUpdated);
  return parts.join('，');
}

/** Canada live-source audit section. Pure: reads only the three snapshots and
 * never touches the network. Mismatches are reported, never used to rescored. */
function canadaCheckSection(security, mentions, canadaLive) {
  const countries = (security && security.countries) || {};
  const lines = [
    '## 加拿大来源核对',
    '',
    '等级来自 data/security.json 生成时保存的加拿大数据，页面文字来自 2026-12-15 抓取的 travel.gc.ca 现行页面。',
    '',
    '| 国家 | 等级代码 (raw) | 映射分数 | 现行页面风险等级 | 页面 Last updated | 是否一致 |',
    '| --- | --- | --- | --- | --- | --- |'
  ];
  for (const [iso, country] of Object.entries(countries)) {
    const src = ((country.overall && country.overall.sources) || []).find((s) => s.id === 'canada') || {};
    const raw = src.raw == null ? '' : String(src.raw);
    const mapped = CANADA_SCORE[raw];
    const live = (canadaLive && canadaLive.countries && canadaLive.countries[iso]) || {};
    const expected = canadaExpectedCode(live.riskLevel);
    const consistent = !expected ? '无法判定'
      : (expected === raw ? '一致' : '不一致（应为 ' + expected + '）');
    lines.push(`| ${cell(country.name || iso)}（${iso}） | ${cell(raw || '—')} | ` +
      `${mapped == null ? '—' : mapped} | ${cell(live.riskLevel || '—')} | ` +
      `${cell(live.lastUpdated || '—')} | ${consistent} |`);
  }
  lines.push('');
  lines.push('### 恐袭加分依据核对（只报告，不改算法）');
  lines.push('');
  const mismatches = [];
  for (const [iso, country] of Object.entries(countries)) {
    const ind = (country.indicators || {}).terrorism || {};
    const ca = ((ind.sources || []).find((s) => s.id === 'canada') || {});
    const inData = !!ca.mentionsTerrorism;
    const live = (canadaLive && canadaLive.countries && canadaLive.countries[iso]) || {};
    const ex = live.excerpts && live.excerpts.terrorism;
    const inPage = typeof ex === 'string' && !!ex.trim();
    if (inData !== inPage) {
      mismatches.push(`- ${iso}：security.json mentionsTerrorism=${inData}，` +
        `现行页面 excerpts.terrorism=${inPage ? '存在' : 'null'}`);
    }
  }
  mismatches.length ? lines.push(...mismatches) : lines.push('- 无不一致国家。');
  lines.push('');
  lines.push('### 城市点名句（加拿大，人工/会话外核对）');
  lines.push('');
  for (const key of ['PH:manila', 'PH:cebu', 'ID:bali']) {
    const rows = ((mentions && mentions.cities && mentions.cities[key]) || [])
      .filter((m) => m.source === 'canada');
    const iso = key.split(':')[0];
    for (const m of rows) {
      const match = liveExcerptKey(canadaLive, iso, m.sentence);
      const note = match !== null && match !== false ? liveExcerptCitation(canadaLive, iso, match)
        : match === false ? '现行页面摘录中未见，需人工/会话外核对（本脚本不联网）'
          : '与 canada-live 页面无法直接比对，由人工/会话外核对结果（本脚本不联网）';
      lines.push(`- ${key}：${cell(m.sentence)} —— ${note}`);
    }
  }
  lines.push('');
  return lines.join('\n') + '\n';
}

/** Pure: build the whole mark-down table from the snapshots. */
function buildTable(security, mentions, canadaLive) {
  const parts = [
    '# 东南亚城市安全与盗抢点名总表',
    '',
    '> 数据来自 data/security.json 与 data/theft-mentions.json。盗抢档位：高发（被官方原文点名）、一般（国家底分 ≥2 的国家级估计）、较少（国家底分 1 的国家级估计）。',
    ''
  ];
  Object.keys(security.countries || {}).forEach((iso) => {
    parts.push(countrySection(security, mentions, iso));
  });
  parts.push(sourceStatusSection(mentions));
  parts.push(canadaCheckSection(security, mentions, canadaLive));
  return parts.join('\n');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(ROOT, file), 'utf8'));
}

function main() {
  const security = readJson('data/security.json');
  let mentions = null;
  try {
    mentions = readJson('data/theft-mentions.json');
  } catch (e) {
    mentions = null;
  }
  let canadaLive = null;
  try {
    canadaLive = readJson('data/canada-live.json');
  } catch (e) {
    canadaLive = null; // audit degrades to "cannot compare offline"
  }
  const out = process.env.OUT || DEFAULT_OUT;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buildTable(security, mentions, canadaLive), 'utf8');
  process.stdout.write(`wrote ${out}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export {
  score, theftTier, cell, floorCell, evidenceCell, countrySection,
  sourceStatusSection, canadaCheckSection, canadaExpectedCode, liveHasSentence,
  liveExcerptKey, liveExcerptCitation, buildTable
};
export { ROOT, DEFAULT_OUT, SOURCE_NAMES, TIER, NOT_NAMED, CANADA_SCORE };
