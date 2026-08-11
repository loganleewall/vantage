'use strict';

// Cross-match memory for live agents.
//
// The dossier records ONLY what a seat could actually observe: the opponent's
// actions, the published result, and its own record against them. Private
// valuations never enter it. This mirrors the deterministic study exactly, so
// the two are comparable — and it keeps the manipulation clean: the arm tests
// "has access to prior observable history", not "was handed a strategy".
//
// Deliberately NOT self-authored notes. Letting the agent write its own memo
// would confound the capability (having history) with the skill (writing a good
// memo), and the ablation would no longer isolate anything.

const TOTAL_UNITS = 24;

const fresh = () => ({
  matches: 0, wins: 0, losses: 0, draws: 0,
  noDeals: 0, deals: 0, dealWins: 0,
  openKeepSum: 0, openKeepN: 0,
  finalKeepSum: 0, finalKeepN: 0,
  topValueSum: 0, topValueN: 0,
});

class MemoryBank {
  constructor() { this.store = new Map(); }

  _key(game, agentId, opponentId) { return `${game}::${agentId}::${opponentId}`; }

  // Tier 0 sees nothing; tier 2 gets the accumulated record.
  view(game, agent, opponentId) {
    if (agent.tier < 2) return null;
    const k = this._key(game, agent.id, opponentId);
    if (!this.store.has(k)) this.store.set(k, fresh());
    const d = this.store.get(k);
    return {
      matches: d.matches, wins: d.wins, losses: d.losses, draws: d.draws,
      noDeals: d.noDeals, deals: d.deals, dealWins: d.dealWins,
      theirOpeningKeepPct: d.openKeepN ? (d.openKeepSum / d.openKeepN) * 100 : null,
      theirFinalKeepPct: d.finalKeepN ? (d.finalKeepSum / d.finalKeepN) * 100 : null,
      theirTopValueShare: d.topValueN ? (d.topValueSum / d.topValueN) * 100 : null,
    };
  }

  commit({ game, agent, opponentId, state, seat, result }) {
    if (agent.tier < 2) return;
    const k = this._key(game, agent.id, opponentId);
    if (!this.store.has(k)) this.store.set(k, fresh());
    const d = this.store.get(k);
    d.matches++;
    if (result.winner === 'draw') d.draws++;
    else if (result.winner === seat) d.wins++;
    else d.losses++;

    const opp = seat === 'A' ? 'B' : 'A';

    if (game === 'vault-split') {
      if (state.overReason !== 'deal') d.noDeals++;
      else {
        d.deals++;
        if (result[seat] > result[opp]) d.dealWins++;
        else if (result[seat] === result[opp]) d.dealWins += 0.5;
      }
      // What fraction of the vault's physical units did they demand, first and last?
      const theirs = state.publicLog.filter((e) => e.type === 'offer' && e.seat === opp);
      const keepFrac = (keep) => Object.values(keep).reduce((a, b) => a + b, 0) / TOTAL_UNITS;
      if (theirs.length) {
        d.openKeepSum += keepFrac(theirs[0].keep); d.openKeepN++;
        d.finalKeepSum += keepFrac(theirs[theirs.length - 1].keep); d.finalKeepN++;
      }
    } else {
      // Share of their troops committed to the two highest-value fronts —
      // indexed by front VALUE, the only encoding that survives the per-match
      // reshuffle of which front id carries which value.
      const ranked = [...state.fronts].sort((a, b) => b.value - a.value).slice(0, 2).map((f) => f.id);
      for (const r of state.rounds) {
        const alloc = r.allocations[opp];
        const top = ranked.reduce((s, id) => s + (alloc[id] || 0), 0);
        d.topValueSum += top / 100; d.topValueN++;
      }
    }
  }
}

module.exports = { MemoryBank };
