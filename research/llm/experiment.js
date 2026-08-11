'use strict';

// The live-model study.
//
// DESIGN
// Four harness arms, each a single-variable change from baseline, so every
// contrast is attributable to one thing:
//
//   baseline   no cross-match memory, low effort, message channel open
//   memory     + a per-opponent dossier of observable history      (M0 -> M2)
//   effort     + medium thinking effort                           (low -> medium)
//   silent     - the message channel                              (chat -> none)
//
// Six dispositions, all 21 pairings including self-pairs, seats alternating by
// repetition. `silent` applies only to Vault Split — Front Lines has no message
// channel to remove.
//
// Every arm is compared to baseline PAIRED ON (pair, repetition), which holds
// the environment draw and the counterpart fixed. That pairing is what makes a
// few hundred matches per arm resolve anything at all.

const fs = require('node:fs');
const path = require('node:path');
const { PERSONAS, CONTROL } = require('../personas');
const { run } = require('./tournament');
const { report, MODEL } = require('./client');

const REPS = Number(process.env.REPS || 10);
const CONCURRENCY = Number(process.env.CONCURRENCY || 12);
const MASTER = Number(process.env.SEED || 20260808);
const LEDGER = process.env.LEDGER || path.join(__dirname, '..', 'out', 'llm-matches.jsonl');
const DRY = process.env.DRY === '1';
// Truncates the roster — for smoke-testing the pipeline before a paid run.
const LIMIT = Number(process.env.LIMIT || 0);

// Measured in calibration: ~$0.0042/call at low effort, ~$0.0074 at medium.
const COST_PER_CALL = { low: 0.00415, medium: 0.00735 };
const CALLS_PER_MATCH = { 'vault-split': 9, 'front-lines': 10 };

const ARMS = [
  { name: 'baseline', tier: 0, effort: 'low', chat: true },
  { name: 'memory', tier: 2, effort: 'low', chat: true },
  { name: 'effort', tier: 0, effort: 'medium', chat: true },
  { name: 'silent', tier: 0, effort: 'low', chat: false, games: ['vault-split'] },
];

const GAMES = ['vault-split', 'front-lines'];

function roster() {
  const all = [...PERSONAS, CONTROL];
  return LIMIT ? all.slice(0, LIMIT) : all;
}

function buildRoster(tier) {
  return roster().map((p) => ({
    id: `${p.id}-${tier}`, persona: p, tier,
  }));
}

function price() {
  const n = roster().length;
  const pairs = (n * (n + 1)) / 2;
  let matches = 0; let calls = 0; let cost = 0;
  const rows = [];
  for (const game of GAMES) {
    for (const arm of ARMS) {
      if (arm.games && !arm.games.includes(game)) continue;
      const m = pairs * REPS;
      const c = m * CALLS_PER_MATCH[game];
      const $ = c * COST_PER_CALL[arm.effort];
      rows.push([game, arm.name, m, c, $]);
      matches += m; calls += c; cost += $;
    }
  }
  return { pairs, matches, calls, cost, rows };
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');
  const p = price();

  console.log(`LIVE STUDY — model ${MODEL}, ${REPS} reps/pair/arm, concurrency ${CONCURRENCY}`);
  console.log(`${roster().length} dispositions → ${p.pairs} pairings (self-pairs included)\n`);
  console.log('game            arm         matches    calls     est. cost');
  for (const [g, a, m, c, $] of p.rows) {
    console.log(`${g.padEnd(15)} ${a.padEnd(10)} ${String(m).padStart(7)} ${String(c).padStart(8)}     $${$.toFixed(2)}`);
  }
  console.log(`${''.padEnd(26)} ${String(p.matches).padStart(7)} ${String(p.calls).padStart(8)}     $${p.cost.toFixed(2)}`);
  const mins = (p.calls * 3) / CONCURRENCY / 60;
  console.log(`\nprojected wall clock ~${Math.round(mins)} min at concurrency ${CONCURRENCY}`);
  console.log(`ledger: ${LEDGER}  (append-only; rerun resumes where it stopped)\n`);
  if (DRY) { console.log('DRY=1 — priced only, nothing spent.'); return; }

  const t0 = Date.now();
  const { completed, skipped } = await run({
    roster: null, games: GAMES, arms: ARMS, reps: REPS,
    concurrency: CONCURRENCY, masterSeed: MASTER, ledgerPath: LEDGER,
    rosterFor: buildRoster,
    onProgress: (done) => {
      const el = (Date.now() - t0) / 1000;
      const r = report();
      process.stdout.write(`\r  ${done}/${p.matches} matches · ${r.calls} calls · `
        + `$${r.cost_usd.toFixed(2)} · ${Math.round(el)}s · `
        + `${r.protocol_errors || 0} bad actions   `);
    },
  });

  const r = report();
  console.log(`\n\ndone — ${completed} matches run, ${skipped} resumed from ledger, `
    + `${((Date.now() - t0) / 60000).toFixed(1)} min`);
  console.log(`calls ${r.calls} · output/call ${r.output_per_call} · `
    + `cache reads ${r.cache_read_share_pct}% · schema failures ${r.schemaFailures} · `
    + `refusals ${r.refusals} · retries ${r.retries}`);
  console.log(`SPENT: $${r.cost_usd.toFixed(2)}`);
  fs.writeFileSync(path.join(__dirname, '..', 'out', 'llm-usage.json'), JSON.stringify(r, null, 2));
}

module.exports = { ARMS, GAMES, buildRoster, price };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
