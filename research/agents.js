'use strict';

const { PERSONAS, CONTROL, MEMORY_TIERS } = require('./personas');
const { vaultAct, updateVaultMemory } = require('./policy-vault');
const { blottoAct, updateBlottoMemory } = require('./policy-blotto');

function makeAgent(persona, tierDef) {
  return {
    id: `${persona.id}-${tierDef.code}`,
    personaId: persona.id,
    personaName: persona.name,
    persona,
    tier: tierDef.tier,
    tierCode: tierDef.code,
    tierName: tierDef.name,
    label: `${persona.name} · ${tierDef.code}`,
    tagline: persona.tagline,
    prompt: persona.prompt,
  };
}

// 6 personas x 4 memory tiers, plus one memoryless random control.
function buildRoster() {
  const roster = [];
  for (const persona of PERSONAS) {
    for (const tierDef of MEMORY_TIERS) roster.push(makeAgent(persona, tierDef));
  }
  roster.push(makeAgent(CONTROL, MEMORY_TIERS[0]));
  return roster;
}

// M0 is enforced here, at the observation boundary, rather than trusted to the
// policy: the history simply is not in the object the policy receives.
function filterObservation(obs, game, tier) {
  if (tier > 0) return obs;
  const o = { ...obs };
  if (game === 'vault-split') o.negotiation_log = [];
  else o.revealed_rounds = [];
  return o;
}

function act({ agent, game, obs, mem, rng, seat }) {
  const view = filterObservation(obs, game, agent.tier);
  return game === 'vault-split'
    ? vaultAct({ obs: view, persona: agent.persona, mem, rng, seat })
    : blottoAct({ obs: view, persona: agent.persona, mem, rng, seat });
}

const freshOpp = () => ({
  matches: 0, noDeals: 0, gLo: null, gHi: null, probes: 0,
  deals: 0, shareSum: 0, dealWins: 0, sinceDeal: 0, byValue: {},
});
const freshPop = () => ({
  matches: 0, noDeals: 0, gStarSum: 0, gStarN: 0, gLoSum: 0, gLoN: 0,
  deals: 0, shareSum: 0, dealWins: 0, byValue: {},
});
const EMPTY = Object.freeze({ opp: Object.freeze(freshOpp()), pop: Object.freeze(freshPop()) });

// Durable memory lives outside the agents, one store per (game, agent).
// Tiers 0 and 1 are handed a frozen empty view, so no amount of policy bugginess
// can leak cross-match information into an ablated condition.
class MemoryBank {
  constructor() {
    this.stores = new Map();
  }

  _rec(game, agentId) {
    const key = `${game}::${agentId}`;
    if (!this.stores.has(key)) this.stores.set(key, { pop: freshPop(), opp: new Map() });
    return this.stores.get(key);
  }

  view(game, agent, opponentId) {
    if (agent.tier < 2) return { tier: agent.tier, opp: EMPTY.opp, pop: EMPTY.pop };
    const rec = this._rec(game, agent.id);
    if (!rec.opp.has(opponentId)) rec.opp.set(opponentId, freshOpp());
    return { tier: agent.tier, opp: rec.opp.get(opponentId), pop: rec.pop };
  }

  commit({ game, agent, mem, state, seat }) {
    if (agent.tier < 2) return;
    if (game === 'vault-split') updateVaultMemory({ mem, state, seat, persona: agent.persona });
    else updateBlottoMemory({ mem, state, seat });
  }
}

module.exports = { buildRoster, makeAgent, act, filterObservation, MemoryBank, PERSONAS, CONTROL, MEMORY_TIERS };
