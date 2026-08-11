'use strict';

// Async match driver for live-model agents. Mirrors research/runner.js exactly
// — same engines, same owed/observe/validate/apply contract, same simultaneous-
// move snapshot — but each seat's action comes from a model call instead of a
// policy function. Kept separate rather than merged so the deterministic study
// stays synchronous and fast.

const { GAMES } = require('../../lib/arena');
const { mulberry32 } = require('../rng');
const { buildSystem, buildUser, outputSchema } = require('./prompt');
const { callModel } = require('./client');

// Same fallback the deterministic runner uses: a rejected action costs the seat
// its turn but never derails the match, and every occurrence is counted.
const FALLBACK = {
  'vault-split': () => ({ type: 'offer', keep: { gold: 5, gems: 3, whiskey: 2, art: 2, map: 1 } }),
  'front-lines': (state) => {
    const alloc = {};
    state.fronts.forEach((f) => { alloc[f.id] = 20; });
    return { type: 'deploy', allocation: alloc };
  },
};

async function playMatch({ game, agentA, agentB, seed, matchId }) {
  const engine = GAMES[game];
  const state = engine.init(mulberry32(seed));
  const agents = { A: agentA, B: agentB };
  const stats = { protocolErrors: 0, refusals: 0, calls: 0 };

  let guard = 0;
  while (!engine.isOver(state) && guard++ < 400) {
    const owed = engine.owed(state);
    if (owed.length === 0) break;

    // Snapshot before applying anything, so a simultaneous-move game cannot
    // leak the first mover's action to the second.
    const snapshot = {};
    for (const seat of owed) snapshot[seat] = engine.observe(state, seat);

    // Seats that owe a move this round decide concurrently — that is both
    // faithful to the game and roughly halves wall-clock on Front Lines.
    const decisions = await Promise.all(owed.map(async (seat) => {
      const obs = snapshot[seat];
      const persona = agents[seat].persona;
      const res = await callModel({
        system: buildSystem({ game, persona, obs }),
        user: buildUser({ game, obs }),
        schema: outputSchema(game, obs),
        meta: { matchId, game, seat, agent: agents[seat].id, turn: guard },
      });
      return { seat, ...res };
    }));

    for (const { seat, action, refused } of decisions) {
      if (engine.isOver(state)) break;
      stats.calls++;
      if (refused) stats.refusals++;
      let chosen = action;
      let verdict = chosen ? engine.validate(state, seat, chosen) : { ok: false };
      if (!verdict.ok) {
        stats.protocolErrors++;
        chosen = FALLBACK[game](state);
        verdict = engine.validate(state, seat, chosen);
        if (!verdict.ok) throw new Error(`fallback rejected in ${game}: ${verdict.error}`);
      }
      engine.apply(state, seat, chosen);
    }
  }

  return { state, result: engine.score(state), stats };
}

module.exports = { playMatch };
