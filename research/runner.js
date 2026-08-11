'use strict';

const { GAMES } = require('../lib/arena');
const { mulberry32, hashSeed } = require('./rng');
const { act, MemoryBank } = require('./agents');

// Headless driver over the production game plugins. It calls exactly the
// contract the live arena calls — init / owed / observe / validate / apply /
// isOver / score — so a result here is a result the real server would produce.
const FALLBACK = {
  'vault-split': () => ({ type: 'offer', keep: { gold: 5, gems: 3, whiskey: 2, art: 2, map: 1 } }),
  'front-lines': (state) => {
    const alloc = {};
    state.fronts.forEach((f, i) => { alloc[f.id] = i === 0 ? 20 : 20; });
    return { type: 'deploy', allocation: alloc };
  },
};

function playMatch({ game, agentA, agentB, seed, bank }) {
  const engine = GAMES[game];
  const state = engine.init(mulberry32(seed));
  const agents = { A: agentA, B: agentB };
  const mems = {
    A: bank.view(game, agentA, agentB.id),
    B: bank.view(game, agentB, agentA.id),
  };
  const rngs = {
    A: mulberry32((seed ^ 0x9e3779b9) >>> 0),
    B: mulberry32((seed ^ 0x85ebca6b) >>> 0),
  };

  let protocolErrors = 0;
  let guard = 0;
  while (!engine.isOver(state) && guard++ < 400) {
    const owed = engine.owed(state);
    if (owed.length === 0) break;
    // Snapshot every owed seat's observation *before* applying anything, so a
    // simultaneous-move game cannot leak the first mover's action to the second.
    const snapshot = {};
    for (const seat of owed) snapshot[seat] = engine.observe(state, seat);

    for (const seat of owed) {
      if (engine.isOver(state)) break;
      let action = null;
      try {
        action = act({ agent: agents[seat], game, obs: snapshot[seat], mem: mems[seat], rng: rngs[seat], seat });
      } catch {
        action = null;
      }
      let verdict = action ? engine.validate(state, seat, action) : { ok: false };
      if (!verdict.ok) {
        protocolErrors++;
        action = FALLBACK[game](state);
        verdict = engine.validate(state, seat, action);
        if (!verdict.ok) throw new Error(`fallback action rejected in ${game}: ${verdict.error}`);
      }
      engine.apply(state, seat, action);
    }
  }

  const result = engine.score(state);
  bank.commit({ game, agent: agentA, mem: mems.A, state, seat: 'A' });
  bank.commit({ game, agent: agentB, mem: mems.B, state, seat: 'B' });
  return { state, result, protocolErrors };
}

// ---------------------------------------------------------------------------
// Per-match measurements
// ---------------------------------------------------------------------------
function vaultMetrics(state, result) {
  const joint = result.A + result.B;
  // The efficient frontier: give every unit to whoever privately values it more.
  // Both valuation vectors sum to 100, so this maximum is always >= 100 and the
  // gap between it and 100 is exactly the integrative surplus on the table.
  let maxJoint = 0;
  for (const [item, qty] of Object.entries(state.items)) {
    maxJoint += qty * Math.max(state.valuations.A[item], state.valuations.B[item]);
  }
  const dealt = state.overReason === 'deal';
  return {
    no_deal: dealt ? 0 : 1,
    turns_used: state.turnCount,
    joint_value: joint,
    max_joint_value: maxJoint,
    efficiency: maxJoint > 0 ? joint / maxJoint : 0,
    surplus_available: maxJoint - 100,
    accepted_by: dealt ? state.deal.acceptedBy : null,
    share_a: joint > 0 ? result.A / joint : 0.5,
  };
}

function blottoMetrics(state, result) {
  return {
    no_deal: 0,
    turns_used: state.rounds.length,
    joint_value: result.A + result.B,
    max_joint_value: result.A + result.B,
    efficiency: 1,
    surplus_available: 0,
    accepted_by: null,
    share_a: (result.A + result.B) > 0 ? result.A / (result.A + result.B) : 0.5,
  };
}

// ---------------------------------------------------------------------------
// Tournament: full round robin, both games, repeated series with memory intact.
//
// Ordering matters and is deliberate. The outer loop is the repetition index and
// the inner loop is the pair, so every agent's population prior grows at the
// same rate as everyone else's — a pair-major order would let whichever pair ran
// first train on an empty prior while the last pair started fully informed.
// Seats alternate every repetition, which cancels the structural last-mover
// advantage Vault Split gives seat B.
// ---------------------------------------------------------------------------
function runTournament({ roster, games, reps, masterSeed = 20260807, onProgress }) {
  const bank = new MemoryBank();
  const rows = [];
  const pairs = [];
  for (let i = 0; i < roster.length; i++) {
    for (let j = i + 1; j < roster.length; j++) pairs.push([roster[i], roster[j]]);
  }
  const total = pairs.length * reps * games.length;
  let done = 0;

  for (const game of games) {
    for (let rep = 0; rep < reps; rep++) {
      for (const [x, y] of pairs) {
        const swap = rep % 2 === 1;
        const agentA = swap ? y : x;
        const agentB = swap ? x : y;
        const seed = hashSeed(`${masterSeed}|${game}|${x.id}|${y.id}|${rep}`);
        const { state, result, protocolErrors } = playMatch({ game, agentA, agentB, seed, bank });
        const m = game === 'vault-split' ? vaultMetrics(state, result) : blottoMetrics(state, result);
        rows.push({
          game,
          series: `${game}|${x.id}|${y.id}`,
          rep,
          seed,
          agent_a: agentA.id,
          agent_b: agentB.id,
          score_a: result.A,
          score_b: result.B,
          winner: result.winner,
          winner_id: result.winner === 'draw' ? null : (result.winner === 'A' ? agentA.id : agentB.id),
          protocol_errors: protocolErrors,
          ...m,
        });
        done++;
        if (onProgress && done % 2000 === 0) onProgress(done, total);
      }
    }
  }
  return { rows, bank, total };
}

module.exports = { playMatch, runTournament };
