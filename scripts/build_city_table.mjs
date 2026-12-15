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
  lines.push('| 城市 | 恐怖主义 | 游行 | 盗抢 | 盗抢档位 | 点名依据 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  cities.forEach((key) => {
    const c = security.cities[key];
    const tier = TIER[theftTier(key, c, mentions)];
    lines.push(`| ${cell(c.name || key)} | ${score(c.terrorism && c.terrorism.score)} | ` +
      `${score(c.unrest && c.unrest.score)} | ${score(c.theft && c.theft.score)} | ${tier} | ` +
      `${cell(evidenceCell(mentions, key))} |`);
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

/** Pure: build the whole mark-down table from the two snapshots. */
function buildTable(security, mentions) {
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
  const out = process.env.OUT || DEFAULT_OUT;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buildTable(security, mentions), 'utf8');
  process.stdout.write(`wrote ${out}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export {
  score, theftTier, cell, evidenceCell, countrySection,
  sourceStatusSection, buildTable
};
export { ROOT, DEFAULT_OUT, SOURCE_NAMES, TIER, NOT_NAMED };
