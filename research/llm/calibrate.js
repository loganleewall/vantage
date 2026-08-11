'use strict';

// Plays one real match per game and reports measured usage, so the budget for
// the full arm is a measurement rather than arithmetic. Output tokens are the
// dominant cost term and the one that cannot be predicted — adaptive thinking
// bills as output, so the same match can differ several-fold by effort level.

const { PERSONAS } = require('../personas');
const { hashSeed } = require('../rng');
const { playMatch } = require('./runner');
const { report, MODEL, EFFORT, THINKING, MAX_TOKENS } = require('./client');

const agent = (id) => {
  const persona = PERSONAS.find((p) => p.id === id);
  return { id: `${id}-live`, persona };
};

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');
  console.log(`Calibration — model ${MODEL}, effort ${EFFORT}, thinking ${THINKING}, max_tokens ${MAX_TOKENS}\n`);

  for (const game of ['vault-split', 'front-lines']) {
    const t0 = Date.now();
    const { result, stats } = await playMatch({
      game,
      agentA: agent('cartographer'),
      agentB: agent('bulldozer'),
      seed: hashSeed(`calibrate|${game}`),
      matchId: `cal-${game}`,
    });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`${game}`);
    console.log(`  ${result.summary}`);
    console.log(`  ${stats.calls} model calls, ${stats.protocolErrors} rejected actions, `
      + `${stats.refusals} refusals, ${secs}s wall clock\n`);
  }

  const r = report();
  console.log('MEASURED USAGE');
  console.log(`  calls                    ${r.calls}`);
  console.log(`  input tokens (uncached)  ${r.input}`);
  console.log(`  cache writes             ${r.cacheWrite}`);
  console.log(`  cache reads              ${r.cacheRead}   (${r.cache_read_share_pct}% of all input served from cache)`);
  console.log(`  output tokens            ${r.output}`);
  console.log(`  output per call          ${r.output_per_call}`);
  console.log(`  schema parse failures    ${r.schemaFailures}`);
  console.log(`  retries                  ${r.retries}`);
  console.log(`\n  cost this run            $${r.cost_usd}`);
  console.log(`  cost per call            $${r.cost_per_call_usd}`);

  // Extrapolate to the planned arm: 12 agents, 66 pairs, 2 games, 15 reps.
  const matches = 66 * 2 * 15;
  const callsPerMatch = r.calls / 2;
  const projected = r.cost_per_call_usd * callsPerMatch * matches;
  console.log(`\nPROJECTED FULL ARM (${matches} matches, ~${Math.round(callsPerMatch)} calls each)`);
  console.log(`  ~${Math.round(callsPerMatch * matches).toLocaleString()} calls`);
  console.log(`  ~$${projected.toFixed(0)}   (~$${(projected / 2).toFixed(0)} via the Batches API at 50%)`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
