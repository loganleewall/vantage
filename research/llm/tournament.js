'use strict';

// Concurrent, resumable tournament over live agents.
//
// Resumability is not a nicety here: this is a paid, hours-long run, and a
// crash two thirds through must not mean paying for it twice. Every finished
// match is appended to a JSONL ledger keyed by a deterministic cell id; on
// restart, completed cells are skipped.
//
// Ordering matters for the same reason as the deterministic study: the outer
// loop is the repetition and the inner loop is the pair, so a memory-enabled
// agent's dossier grows at the same rate against every opponent.

const fs = require('node:fs');
const path = require('node:path');
const { GAMES } = require('../../lib/arena');
const { mulberry32, hashSeed } = require('../rng');
const { buildSystem, buildUser, outputSchema } = require('./prompt');
const { callModel } = require('./client');
const { MemoryBank } = require('./memory');
const { code, jointOutcomes } = require('./behavior');

const FALLBACK = {
  'vault-split': () => ({ type: 'offer', keep: { gold: 5, gems: 3, whiskey: 2, art: 2, map: 1 } }),
  'front-lines': (state) => {
    const alloc = {};
    state.fronts.forEach((f) => { alloc[f.id] = 20; });
    return { type: 'deploy', allocation: alloc };
  },
};

async function playMatch({ game, agentA, agentB, arm, seed, matchId, bank }) {
  const engine = GAMES[game];
  const state = engine.init(mulberry32(seed));
  const agents = { A: agentA, B: agentB };
  const dossiers = {
    A: bank.view(game, agentA, agentB.id),
    B: bank.view(game, agentB, agentA.id),
  };
  const stats = { protocolErrors: 0, refusals: 0, calls: 0 };

  let guard = 0;
  while (!engine.isOver(state) && guard++ < 400) {
    const owed = engine.owed(state);
    if (owed.length === 0) break;
    const snapshot = {};
    for (const seat of owed) snapshot[seat] = engine.observe(state, seat);

    const decisions = await Promise.all(owed.map(async (seat) => {
      const obs = snapshot[seat];
      const res = await callModel({
        system: buildSystem({
          game, persona: agents[seat].persona, obs,
          dossier: dossiers[seat], chatEnabled: arm.chat,
        }),
        user: buildUser({ game, obs }),
        schema: outputSchema(game, obs, arm.chat),
        effort: arm.effort,
        meta: { matchId, game, arm: arm.name, seat, agent: agents[seat].id, turn: guard },
      });
      return { seat, ...res };
    }));

    for (const { seat, action, refused } of decisions) {
      if (engine.isOver(state)) break;
      stats.calls++;
      if (refused) stats.refusals++;
      let chosen = action;
      // With the channel closed the schema forbids `message`; strip defensively
      // so a stray one can never reach the engine and reopen the channel.
      if (chosen && !arm.chat && chosen.message) delete chosen.message;
      let verdict = chosen ? engine.validate(state, seat, chosen) : { ok: false };
      if (!verdict.ok) {
        stats.protocolErrors++;
        chosen = FALLBACK[game](state);
        verdict = engine.validate(state, seat, chosen);
        if (!verdict.ok) throw new Error(`fallback rejected: ${verdict.error}`);
      }
      engine.apply(state, seat, chosen);
    }
  }

  const result = engine.score(state);
  bank.commit({ game, agent: agentA, opponentId: agentB.id, state, seat: 'A', result });
  bank.commit({ game, agent: agentB, opponentId: agentA.id, state, seat: 'B', result });
  return { state, result, stats };
}

// Bounded-concurrency map that preserves input order in the output.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function run({ rosterFor, games, arms, reps, concurrency, masterSeed, ledgerPath, onProgress }) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const done = new Set();
  if (fs.existsSync(ledgerPath)) {
    for (const line of fs.readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { done.add(JSON.parse(line).cell); } catch { /* partial trailing write */ }
    }
    if (done.size) console.log(`  resuming — ${done.size / 2} matches already in the ledger`);
  }
  const ledger = fs.createWriteStream(ledgerPath, { flags: 'a' });

  // One memory bank per arm: a dossier must not leak across experimental arms.
  const banks = Object.fromEntries(arms.map((a) => [a.name, new MemoryBank()]));
  let completed = 0;
  let skipped = 0;

  for (const game of games) {
    for (const arm of arms.filter((a) => !a.games || a.games.includes(game))) {
      // The roster is arm-specific because the memory tier lives on the agent.
      const roster = rosterFor(arm.tier);
      const pairs = [];
      for (let i = 0; i < roster.length; i++) {
        for (let j = i; j < roster.length; j++) pairs.push([roster[i], roster[j]]);
      }
      for (let rep = 0; rep < reps; rep++) {
        // Within a repetition, pairs run concurrently. Repetitions stay
        // sequential so memory accumulates in a defined order.
        const jobs = pairs.map(([x, y]) => {
          const swap = rep % 2 === 1;
          return {
            cell: `${game}|${arm.name}|${x.id}|${y.id}|${rep}`,
            agentA: swap ? y : x, agentB: swap ? x : y, x, y, rep, game, arm,
          };
        });
        await mapLimit(jobs, concurrency, async (job) => {
          if (done.has(job.cell)) { skipped++; return; }
          // Seed from the PERSONA ids, never the agent ids — agent ids carry the memory
          // tier, so seeding from them would hand each arm a different environment
          // draw and silently destroy the pairing every contrast depends on.
          const seed = hashSeed(`${masterSeed}|${job.game}|${job.x.persona.id}|${job.y.persona.id}|${job.rep}`);
          let out;
          try {
            out = await playMatch({
              game: job.game, agentA: job.agentA, agentB: job.agentB, arm: job.arm,
              seed, matchId: job.cell, bank: banks[job.arm.name],
            });
          } catch (e) {
            console.error(`  match failed (${job.cell}): ${e.message}`);
            return;
          }
          const { state, result, stats } = out;
          const joint = jointOutcomes(job.game, state, result);
          for (const [seat, ag] of [['A', job.agentA], ['B', job.agentB]]) {
            const opp = seat === 'A' ? job.agentB : job.agentA;
            ledger.write(`${JSON.stringify({
              cell: job.cell, game: job.game, arm: job.arm.name,
              effort: job.arm.effort, chat: job.arm.chat, tier: ag.tier,
              rep: job.rep, seat, agent: ag.id, persona: ag.persona.id,
              opponent: opp.id, opponent_persona: opp.persona.id,
              score: result[seat], opponent_score: result[seat === 'A' ? 'B' : 'A'],
              outcome: result.winner === 'draw' ? 0.5 : (result.winner === seat ? 1 : 0),
              ...joint, ...code(job.game, state, seat),
              protocol_errors: stats.protocolErrors, refusals: stats.refusals,
            })}\n`);
          }
          completed++;
          if (onProgress && completed % 25 === 0) onProgress(completed, skipped);
        });
      }
    }
  }
  ledger.end();
  return { completed, skipped };
}

module.exports = { run, playMatch };
