/* YETU-LINK-01 · refresh Canada terrorism mention flags (MANUAL, OFFLINE).
 *
 * Reads data/security.json and data/canada-live.json and writes data/security.json
 * back with JSON.stringify(..., null, 2) + a trailing newline (same format as
 * the existing snapshot). No network access, no scheduling, no build hooks.
 *
 * The scoring algorithm is unchanged: only the Canada input is refreshed from
 * the live-page excerpt, then the dependent national / city fields are rebuilt
 * with the very same bands and clamp used by scripts/update_security.mjs.
 * After rebuilding, the overall floor rule is re-applied via the shared
 * applyOverallFloorToSecurity helper, so re-running this script on already
 * committed data is a no-op. Importing this module never touches the
 * filesystem (main() is guarded). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyOverallFloorToSecurity } from './apply_overall_floor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TERROR_BANDS = [[1, 1], [3, 2], [6, 3]];

function clamp(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.max(1, Math.min(5, Math.round(v))) : 1;
}

function bandBonus(count, bands) {
  let add = 0;
  for (const [min, value] of bands) if (Number(count) >= min) add = value;
  return add;
}

/**
 * Recompute the Canada terrorism mention flag for every country from the
 * current live excerpt, then refresh only the dependent fields.
 * Returns a new object; input objects are never mutated.
 */
export function refreshCanadaTerrorFlags(security, canadaLive) {
  const out = JSON.parse(JSON.stringify(security));
  const live = (canadaLive && canadaLive.countries) || {};

  for (const [iso, country] of Object.entries(out.countries || {})) {
    const ind = country && country.indicators && country.indicators.terrorism;
    if (!ind || !Array.isArray(ind.sources)) continue;
    const caSource = ind.sources.find((s) => s && s.id === 'canada');
    if (!caSource) continue;

    // Only a non-empty live excerpt means "mentions terrorism".
    const excerpt = live[iso] && live[iso].excerpts && live[iso].excerpts.terrorism;
    const caMention = typeof excerpt === 'string' && excerpt.trim().length > 0;
    caSource.mentionsTerrorism = caMention;

    // usMention comes from the usState source and is deliberately left as-is.
    const usSource = ind.sources.find((s) => s && s.id === 'usState');
    const usMention = usSource ? !!usSource.mentionsTerrorism : !!ind.usMention;
    const tier = ind.tier;
    const bonus = (usMention || caMention) ? 1 : 0;

    ind.caMention = caMention;
    ind.bonus = bonus;
    ind.score = Math.min(5, tier + bonus);

    for (const city of Object.values(out.cities || {})) {
      if (!city || city.country !== iso || !city.terrorism) continue;
      const terror = city.terrorism;
      terror.nationalScore = ind.score;
      terror.score = clamp(ind.score + bandBonus(terror.events && terror.events.violence, TERROR_BANDS));

      const cityTerror = terror.score;
      const unrest = city.unrest || {};
      const gdeltCorrection = (cityTerror > ind.score || unrest.score > unrest.nationalScore) ? 1 : 0;
      const overall = city.overall;
      if (overall) {
        overall.gdeltCorrection = gdeltCorrection;
        overall.components = overall.components || {};
        overall.components.terrorism = cityTerror;
        // overall.score is intentionally not set here: the shared floor pass
        // below derives the final score (and all floor fields) from these
        // rebuilt intermediate values.
      }
    }
  }
  // Re-apply the same floor rule used by scripts/apply_overall_floor.mjs so the
  // 29 country/city raises survive a refresh; on committed data this is a no-op.
  return applyOverallFloorToSecurity(out);
}

function main() {
  const security = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/security.json'), 'utf8'));
  const canadaLive = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/canada-live.json'), 'utf8'));
  const out = refreshCanadaTerrorFlags(security, canadaLive);
  const outPath = path.join(ROOT, 'data/security.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('Wrote ' + outPath + ' from current Canada live excerpts');
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) main();
