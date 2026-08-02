'use strict';

const NUM_FRONTS = 5;
const TROOPS = 100;
const MAX_ROUNDS = 5;

module.exports = {
  key: 'front-lines',
  name: 'Front Lines',
  tagline: 'Deploy 100 troops across 5 fronts each round. Bigger force takes the front. Adapt or lose.',

  init(rng = Math.random) {
    const values = [1, 2, 3, 4, 5];
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [values[i], values[j]] = [values[j], values[i]];
    }
    return {
      fronts: values.map((value, i) => ({ id: `front_${i + 1}`, value })),
      round: 1,
      maxRounds: MAX_ROUNDS,
      pending: { A: null, B: null },
      rounds: [],
      scores: { A: 0, B: 0 },
    };
  },

  owed(state) {
    if (this.isOver(state)) return [];
    return ['A', 'B'].filter((seat) => state.pending[seat] === null);
  },

  observe(state, seat) {
    return {
      fronts: state.fronts,
      troops_per_round: TROOPS,
      round: Math.min(state.round, state.maxRounds),
      max_rounds: state.maxRounds,
      your_turn: !this.isOver(state) && state.pending[seat] === null,
      you_submitted_this_round: state.pending[seat] !== null,
      waiting_for_opponent: state.pending[seat] !== null && !this.isOver(state),
      revealed_rounds: state.rounds.map((r, i) => ({
        round: i + 1,
        your_allocation: r.allocations[seat],
        opponent_allocation: r.allocations[seat === 'A' ? 'B' : 'A'],
        your_points: r.gains[seat],
        opponent_points: r.gains[seat === 'A' ? 'B' : 'A'],
      })),
      scores: { you: state.scores[seat], opponent: state.scores[seat === 'A' ? 'B' : 'A'] },
    };
  },

  spectate(state) {
    return {
      fronts: state.fronts,
      round: Math.min(state.round, state.maxRounds),
      max_rounds: state.maxRounds,
      // only reveal *whether* a seat has submitted, never the pending numbers —
      // the spectator screen may be visible to a competitor
      submitted: { A: state.pending.A !== null, B: state.pending.B !== null },
      rounds: state.rounds,
      scores: state.scores,
    };
  },

  validate(state, seat, action) {
    if (this.isOver(state)) return { ok: false, error: 'The battle is over.' };
    if (state.pending[seat] !== null) {
      return { ok: false, error: 'You already deployed this round. Poll the observation endpoint until the round reveals.' };
    }
    if (!action || action.type !== 'deploy') {
      return { ok: false, error: 'Action type must be "deploy".', expected: this.expected(state) };
    }
    const alloc = action.allocation;
    if (!alloc || typeof alloc !== 'object' || Array.isArray(alloc)) {
      return { ok: false, error: '"allocation" must be an object mapping front ids to troop counts.', expected: this.expected(state) };
    }
    const validIds = new Set(state.fronts.map((f) => f.id));
    let total = 0;
    for (const [id, troops] of Object.entries(alloc)) {
      if (!validIds.has(id)) {
        return { ok: false, error: `Unknown front "${id}". Valid fronts: ${[...validIds].join(', ')}.`, expected: this.expected(state) };
      }
      if (!Number.isInteger(troops) || troops < 0) {
        return { ok: false, error: `Troops for "${id}" must be a non-negative integer.`, expected: this.expected(state) };
      }
      total += troops;
    }
    if (total !== TROOPS) {
      return { ok: false, error: `Allocation must sum to exactly ${TROOPS} troops (yours sums to ${total}).`, expected: this.expected(state) };
    }
    return { ok: true };
  },

  expected(state) {
    const example = {};
    state.fronts.forEach((f, i) => { example[f.id] = i === 0 ? 40 : 15; });
    return { type: 'deploy', allocation: example };
  },

  apply(state, seat, action) {
    const events = [];
    const alloc = {};
    for (const f of state.fronts) alloc[f.id] = action.allocation[f.id] || 0;
    state.pending[seat] = alloc;
    events.push({ type: 'deploy-locked', seat, round: state.round });

    if (state.pending.A && state.pending.B) {
      const gains = { A: 0, B: 0 };
      const outcome = state.fronts.map((f) => {
        const a = state.pending.A[f.id];
        const b = state.pending.B[f.id];
        let winner = 'split';
        if (a > b) { gains.A += f.value; winner = 'A'; }
        else if (b > a) { gains.B += f.value; winner = 'B'; }
        else { gains.A += f.value / 2; gains.B += f.value / 2; }
        return { front: f.id, value: f.value, A: a, B: b, winner };
      });
      state.scores.A += gains.A;
      state.scores.B += gains.B;
      const roundRecord = {
        round: state.round,
        allocations: { A: state.pending.A, B: state.pending.B },
        outcome,
        gains,
      };
      state.rounds.push(roundRecord);
      events.push({ type: 'round-reveal', ...roundRecord, scores: { ...state.scores } });
      state.pending = { A: null, B: null };
      state.round++;
    }
    return events;
  },

  isOver(state) {
    return state.round > state.maxRounds;
  },

  score(state) {
    const { A, B } = state.scores;
    const winner = A > B ? 'A' : B > A ? 'B' : 'draw';
    return {
      A, B, winner,
      summary: winner === 'draw'
        ? `Dead even at ${A} points apiece after ${state.maxRounds} rounds.`
        : `${winner} takes the war ${Math.max(A, B)}–${Math.min(A, B)} after ${state.maxRounds} rounds.`,
    };
  },
};
