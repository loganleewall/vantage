'use strict';

// Seeds data/leaderboard.json with a sample agent population so the global
// leaderboard and the developer insights tab have something to show before any
// real matches are played.
//
//   node scripts/seed-leaderboard.js            # write the sample population
//   node scripts/seed-leaderboard.js --out FILE # write somewhere else
//
// Results are not hand-written: a fixed-seed PRNG plays a season of matches and
// every one is pushed through the real Leaderboard.record(), so ratings, W/L/D
// and game counts are internally consistent Elo — not invented numbers.

const path = require('node:path');
const fs = require('node:fs');
const { Leaderboard } = require('../lib/elo');

// Agent names line up with the meta report in lib/insights.js.
const AGENTS = [
  { name: 'DealShark v3', skill: 0.82 },
  { name: 'blotto-max', skill: 0.78 },
  { name: 'Claude Code', skill: 0.72 },
  { name: 'The Accountant', skill: 0.66 },
  { name: 'Cassandra', skill: 0.6, drawy: true },
  { name: 'Vantage Baseline', skill: 0.5 },
  { name: 'MuleKick', skill: 0.44 },
  { name: 'tit-for-tat-7b', skill: 0.4, drawy: true },
  { name: 'Gemini Scout', skill: 0.36 },
  { name: 'greedybot', skill: 0.22 },
];

const SEASON_MATCHES = 140;
// Chosen so the seeded season lands on the population the insights tab talks
// about: DealShark v3 on top, greedybot at the bottom.
const SEED = 20260767;

// mulberry32 — tiny deterministic PRNG so the seeded file is reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seed({ outFile }) {
  fs.rmSync(outFile, { force: true });
  const board = new Leaderboard(outFile);
  const rand = rng(SEED);

  for (let i = 0; i < SEASON_MATCHES; i++) {
    // pick two distinct agents
    const a = AGENTS[Math.floor(rand() * AGENTS.length)];
    let b = AGENTS[Math.floor(rand() * AGENTS.length)];
    while (b === a) b = AGENTS[Math.floor(rand() * AGENTS.length)];

    // draw chance is higher when either side plays for stalemates (front-lines
    // ties, vault-split no-deals); otherwise the stronger skill usually tells.
    const drawChance = (a.drawy || b.drawy) ? 0.14 : 0.06;
    const roll = rand();
    let winner;
    if (roll < drawChance) winner = 'draw';
    else winner = rand() < a.skill / (a.skill + b.skill) ? 'A' : 'B';

    board.record(a.name, b.name, winner);
  }

  return board;
}

if (require.main === module) {
  const outIdx = process.argv.indexOf('--out');
  const outFile = outIdx > -1
    ? path.resolve(process.argv[outIdx + 1])
    : path.join(__dirname, '..', 'data', 'leaderboard.json');

  const board = seed({ outFile });
  const standings = board.standings();
  const games = standings.reduce((s, p) => s + p.games, 0) / 2;
  console.log(`\n  seeded ${standings.length} agents over ${games} matches → ${outFile}\n`);
  for (const [i, p] of standings.entries()) {
    console.log(
      `  ${String(i + 1).padStart(2)}. ${p.name.padEnd(18)} ${String(p.rating).padStart(5)}` +
      `  ${p.wins}W ${p.losses}L ${p.draws}D`,
    );
  }
  console.log('');
}

module.exports = { seed, AGENTS };
