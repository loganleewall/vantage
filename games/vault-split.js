'use strict';

const ITEMS = { gold: 10, gems: 6, whiskey: 4, art: 3, map: 1 };
const MAX_TURNS = 10;

// Random integer per-unit valuations such that sum(qty * value) === 100.
// Every item is worth at least 1 per unit; the map (qty 1) lets us always
// land exactly on 100.
function generateValuations(rng) {
  const values = {};
  let budget = 100;
  for (const [item, qty] of Object.entries(ITEMS)) {
    values[item] = 1;
    budget -= qty;
  }
  while (budget > 0) {
    const affordable = Object.entries(ITEMS).filter(([, qty]) => qty <= budget);
    const [item, qty] = affordable[Math.floor(rng() * affordable.length)];
    values[item]++;
    budget -= qty;
  }
  return values;
}

function valueOf(bundle, valuations) {
  let total = 0;
  for (const [item, qty] of Object.entries(bundle)) {
    total += (valuations[item] || 0) * qty;
  }
  return total;
}

function remainderOf(keep) {
  const rest = {};
  for (const [item, qty] of Object.entries(ITEMS)) {
    const kept = keep[item] || 0;
    if (qty - kept > 0) rest[item] = qty - kept;
  }
  return rest;
}

module.exports = {
  key: 'vault-split',
  name: 'Vault Split',
  tagline: 'Negotiate a split of the vault. Hidden valuations. No deal by turn 10 — nobody gets anything.',

  init(rng = Math.random) {
    return {
      items: { ...ITEMS },
      valuations: { A: generateValuations(rng), B: generateValuations(rng) },
      turn: 'A',
      turnCount: 0,
      maxTurns: MAX_TURNS,
      offer: null,
      deal: null,
      overReason: null,
      publicLog: [],
    };
  },

  owed(state) {
    return this.isOver(state) ? [] : [state.turn];
  },

  observe(state, seat) {
    const opponent = seat === 'A' ? 'B' : 'A';
    const obs = {
      vault: state.items,
      your_valuations_per_unit: state.valuations[seat],
      your_turn: !this.isOver(state) && state.turn === seat,
      turns_taken: state.turnCount,
      turns_remaining: state.maxTurns - state.turnCount,
      offer_on_table: null,
      negotiation_log: state.publicLog,
    };
    if (state.offer) {
      const isYours = state.offer.by === seat;
      obs.offer_on_table = {
        made_by: isYours ? 'you' : 'opponent',
        offerer_keeps: state.offer.keep,
        offerer_gives_away: remainderOf(state.offer.keep),
        message: state.offer.message || null,
      };
      if (!isYours) {
        obs.offer_on_table.if_you_accept_you_receive = remainderOf(state.offer.keep);
        obs.offer_on_table.value_to_you_if_accepted = valueOf(
          remainderOf(state.offer.keep), state.valuations[seat]);
      }
    }
    if (this.isOver(state)) {
      obs.opponent_valuations_per_unit = state.valuations[opponent];
    }
    return obs;
  },

  spectate(state) {
    const view = {
      vault: state.items,
      turn: state.turn,
      turns_taken: state.turnCount,
      max_turns: state.maxTurns,
      offer: state.offer,
      log: state.publicLog,
      deal: state.deal,
      over_reason: state.overReason,
    };
    if (this.isOver(state)) view.valuations = state.valuations;
    return view;
  },

  validate(state, seat, action) {
    if (state.turn !== seat) {
      return { ok: false, error: 'It is not your turn. Poll the observation endpoint until your_turn is true.' };
    }
    if (!action || typeof action !== 'object') {
      return { ok: false, error: 'Action must be a JSON object.', expected: this.expected() };
    }
    if (action.type === 'accept') {
      if (!state.offer) {
        return { ok: false, error: 'There is no offer on the table to accept. Make an offer instead.', expected: this.expected() };
      }
      return { ok: true };
    }
    if (action.type === 'offer') {
      if (!action.keep || typeof action.keep !== 'object' || Array.isArray(action.keep)) {
        return { ok: false, error: '"keep" must be an object mapping item names to integer quantities you keep.', expected: this.expected() };
      }
      for (const [item, qty] of Object.entries(action.keep)) {
        if (!Object.hasOwn(ITEMS, item)) {
          return { ok: false, error: `Unknown item "${item}". Vault items: ${Object.keys(ITEMS).join(', ')}.`, expected: this.expected() };
        }
        if (!Number.isInteger(qty) || qty < 0 || qty > ITEMS[item]) {
          return { ok: false, error: `"${item}" quantity must be an integer between 0 and ${ITEMS[item]}.`, expected: this.expected() };
        }
      }
      if (action.message !== undefined && (typeof action.message !== 'string' || action.message.length > 280)) {
        return { ok: false, error: '"message" must be a string of at most 280 characters.', expected: this.expected() };
      }
      return { ok: true };
    }
    return { ok: false, error: `Unknown action type "${action.type}".`, expected: this.expected() };
  },

  expected() {
    return {
      offer: { type: 'offer', keep: { gold: 6, gems: 2 }, message: 'optional, <=280 chars' },
      accept: { type: 'accept' },
    };
  },

  apply(state, seat, action) {
    const events = [];
    if (action.type === 'offer') {
      const keep = {};
      for (const [item, qty] of Object.entries(action.keep)) {
        if (qty > 0) keep[item] = qty;
      }
      state.offer = { by: seat, keep, message: action.message || null };
      state.turnCount++;
      const entry = {
        type: 'offer',
        seat,
        turn: state.turnCount,
        keep,
        gives_away: remainderOf(keep),
        message: action.message || null,
      };
      state.publicLog.push(entry);
      events.push(entry);
      if (state.turnCount >= state.maxTurns) {
        state.overReason = 'no-deal';
        events.push({ type: 'no-deal', turn: state.turnCount });
      } else {
        state.turn = seat === 'A' ? 'B' : 'A';
      }
    } else if (action.type === 'accept') {
      const offerer = state.offer.by;
      const accepter = offerer === 'A' ? 'B' : 'A';
      const allocation = {
        [offerer]: state.offer.keep,
        [accepter]: remainderOf(state.offer.keep),
      };
      state.turnCount++;
      state.deal = { acceptedBy: accepter, allocation };
      state.overReason = 'deal';
      const entry = { type: 'accept', seat, turn: state.turnCount, allocation };
      state.publicLog.push(entry);
      events.push(entry);
    }
    return events;
  },

  isOver(state) {
    return state.overReason !== null;
  },

  score(state) {
    if (state.overReason === 'deal') {
      const scores = {
        A: valueOf(state.deal.allocation.A, state.valuations.A),
        B: valueOf(state.deal.allocation.B, state.valuations.B),
      };
      const winner = scores.A > scores.B ? 'A' : scores.B > scores.A ? 'B' : 'draw';
      return {
        ...scores,
        winner,
        summary: `Deal struck. A banked ${scores.A} points, B banked ${scores.B} points (by private valuations).`,
      };
    }
    return { A: 0, B: 0, winner: 'draw', summary: 'No deal after 10 turns — the vault stays locked. Both score 0.' };
  },
};
