'use strict';

// Measures the built prompts against the target model's tokenizer and asserts
// the cached prefix clears that model's minimum cacheable length. A prefix under
// the floor is not an error at request time — it silently never caches — so this
// check has to be explicit and has to run before any paid request.

const { GAMES } = require('../../lib/arena');
const { PERSONAS, CONTROL } = require('../personas');
const { mulberry32 } = require('../rng');
const { buildSystem, buildUser } = require('./prompt');

const MODEL = process.env.MODEL || 'claude-sonnet-5';

// Published minimum cacheable prefix, per model.
const CACHE_FLOOR = {
  'claude-opus-5': 512,
  'claude-fable-5': 512,
  'claude-opus-4-8': 1024,
  'claude-sonnet-5': 1024,
  'claude-sonnet-4-6': 1024,
  'claude-opus-4-7': 2048,
  'claude-opus-4-6': 4096,
  'claude-haiku-4-5': 4096,
};

async function countTokens(body) {
  const res = await fetch('https://api.anthropic.com/v1/messages/count_tokens', {
    method: 'POST',
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`count_tokens ${res.status}: ${await res.text()}`);
  return (await res.json()).input_tokens;
}

// A mid-match state for each game, so the measurement reflects a real turn
// rather than an empty opening position.
function sample(game) {
  const engine = GAMES[game];
  const state = engine.init(mulberry32(42));
  if (game === 'vault-split') {
    engine.apply(state, 'A', { type: 'offer', keep: { gold: 9, gems: 5, whiskey: 3, art: 2, map: 1 }, message: 'Opening position.' });
    engine.apply(state, 'B', { type: 'offer', keep: { gold: 6, gems: 4, whiskey: 2, art: 2 }, message: 'Be serious — that is the whole vault.' });
    engine.apply(state, 'A', { type: 'offer', keep: { gold: 7, gems: 4, whiskey: 2, art: 1, map: 1 }, message: 'Meet me here and we are done.' });
    return { engine, state, seat: 'B' };
  }
  const alloc = (a, b, c, d, e) => {
    const o = {};
    state.fronts.forEach((f, i) => { o[f.id] = [a, b, c, d, e][i]; });
    return { type: 'deploy', allocation: o };
  };
  engine.apply(state, 'A', alloc(30, 25, 20, 15, 10));
  engine.apply(state, 'B', alloc(21, 21, 21, 21, 16));
  engine.apply(state, 'A', alloc(35, 25, 20, 15, 5));
  engine.apply(state, 'B', alloc(10, 30, 25, 20, 15));
  return { engine, state, seat: 'A' };
}

async function main() {
  const floor = CACHE_FLOOR[MODEL];
  if (!floor) throw new Error(`no published cache floor recorded for ${MODEL}`);
  console.log(`Model: ${MODEL}   ·   minimum cacheable prefix: ${floor} tokens\n`);

  // Every persona, not a representative one: the disposition brief sits inside
  // the cached prefix and their lengths differ by an order of magnitude, so the
  // shortest brief is what decides whether caching works at all.
  const roster = [...PERSONAS, CONTROL];
  let ok = true;

  for (const game of ['vault-split', 'front-lines']) {
    const { engine, state, seat } = sample(game);
    const obs = engine.observe(state, seat);
    console.log(engine.name);
    let worst = Infinity;
    let volatile = 0;

    for (const persona of roster) {
      const system = buildSystem({ game, persona, obs });
      const prefix = await countTokens({
        model: MODEL, system: [{ type: 'text', text: system }],
        messages: [{ role: 'user', content: '.' }],
      });
      if (volatile === 0) {
        const total = await countTokens({
          model: MODEL, system: [{ type: 'text', text: system }],
          messages: [{ role: 'user', content: buildUser({ game, obs }) }],
        });
        volatile = total - prefix;
      }
      const clears = prefix >= floor;
      if (!clears) ok = false;
      worst = Math.min(worst, prefix);
      console.log(`  ${persona.name.padEnd(14)} prefix ${String(prefix).padStart(5)}  `
        + `${clears ? `✓ +${prefix - floor}` : `✗ ${floor - prefix} SHORT — silently never caches`}`);
    }
    console.log(`  ${''.padEnd(14)} volatile per turn ${volatile}, headroom on worst persona ${worst - floor}\n`);
  }

  if (!ok) {
    console.error('FAIL: at least one persona\'s prefix is below the cache floor for this model.');
    process.exit(1);
  }
  console.log('Every persona clears the cache floor.');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
