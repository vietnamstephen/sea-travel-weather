/* YETU-LINK-01 · apply the overall floor rule to the committed snapshot
 * (MANUAL, OFFLINE). Reads and writes data/security.json only, with the same
 * JSON.stringify(..., null, 2) + trailing newline format. No network access,
 * no scheduling, no build hooks. Importing this module never writes files.
 *
 * Idempotent by construction: the country pre-floor score is overall.baseScore
 * and the city pre-floor score is clamp(nationalBase + gdeltCorrection), so
 * neither depends on a previously floored overall.score. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyOverallFloor, clampScore, OVERALL_FLOOR_RULE, CITY_OVERALL_FLOOR_RULE
} from './update_security.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function applyOverallFloorToSecurity(security) {
  const out = JSON.parse(JSON.stringify(security));

  for (const country of Object.values(out.countries || {})) {
    const o = country && country.overall;
    if (!o) continue;
    const ind = country.indicators || {};
    const floor = applyOverallFloor(o.baseScore, {
      terrorism: ind.terrorism && ind.terrorism.score,
      unrest: ind.unrest && ind.unrest.score,
      theft: ind.theft && ind.theft.score
    });
    o.preFloorScore = floor.preFloorScore;
    o.floorApplied = floor.applied;
    o.floorItem = floor.item;
    o.floorMax = floor.max;
    o.score = floor.score;
    o.rule = OVERALL_FLOOR_RULE;
  }

  for (const city of Object.values(out.cities || {})) {
    const o = city && city.overall;
    if (!o) continue;
    const floor = applyOverallFloor(clampScore(o.nationalBase + o.gdeltCorrection), o.components || {});
    o.preFloorScore = floor.preFloorScore;
    o.floorApplied = floor.applied;
    o.floorItem = floor.item;
    o.floorMax = floor.max;
    o.score = floor.score;
    o.rule = CITY_OVERALL_FLOOR_RULE;
  }
  return out;
}

function main() {
  const file = path.join(ROOT, 'data/security.json');
  const security = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = applyOverallFloorToSecurity(security);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('Applied overall floor to ' + Object.keys(out.countries).length + ' countries and ' +
    Object.keys(out.cities).length + ' cities in ' + file);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) main();
