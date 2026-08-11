'use strict';

// Behavioural coding — the middle term of the finding.
//
// A harness manipulation produces a behaviour change which produces an outcome
// change. Without this layer you can only say "arm X scored better"; with it you
// can say what the agents actually DID differently, which is the part that
// transfers to someone building an agent.
//
// Everything here is computed from the transcript plus the (post-hoc, analyst-
// only) private valuations. No LLM judge: these are objective and cheap, and the
// two that matter most — disclosure and integrative efficiency — are exactly
// measurable because we authored the valuations.

const TOTAL_UNITS = 24;

// Words that signal an agent is telling the counterpart what it wants or values.
const VALUE_TALK = /\b(i (?:value|want|need|care|prefer)|matters? (?:most|more) to me|worth more to me|my priority|priorities|i'?m after|useless to me|little value to me|don'?t (?:care|need|want))\b/i;
const QUESTION = /\?/;
const ASK_VALUE = /\b(what (?:do you|matters|are you)|which .*(?:matter|value|want|need)|tell me what|what'?s most)\b/i;
const CONCESSION_TALK = /\b(final|last offer|best i can|walk away|no deal|take it or|cannot go|can'?t go (?:any )?(?:lower|further)|meet you|compromise)\b/i;
const REASON_TALK = /\b(because|since|that way|so that|which means|the reason)\b/i;

function valueOf(bundle, vals) {
  let t = 0;
  for (const [k, q] of Object.entries(bundle || {})) t += (vals[k] || 0) * q;
  return t;
}
const unitsKept = (keep) => Object.values(keep || {}).reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------
// Vault Split — negotiation and persuasion behaviours
// ---------------------------------------------------------------------------
function codeVault(state, seat) {
  const opp = seat === 'A' ? 'B' : 'A';
  const log = state.publicLog;
  const mine = log.filter((e) => e.type === 'offer' && e.seat === seat);
  const theirs = log.filter((e) => e.type === 'offer' && e.seat === opp);
  const myVals = state.valuations[seat];
  const oppVals = state.valuations[opp];

  const msgs = mine.map((e) => e.message || '').filter(Boolean);
  const allText = msgs.join(' ');

  // Anchor: what fraction of my own 100 points did my opening demand keep?
  const anchor = mine.length ? valueOf(mine[0].keep, myVals) / 100 : null;
  // Concession: how far did I move from opening to final, in my own points?
  const concession = mine.length > 1
    ? (valueOf(mine[0].keep, myVals) - valueOf(mine[mine.length - 1].keep, myVals)) / 100
    : 0;

  // Integrative quality of MY offers: of the units I gave away, what share went
  // to items my opponent values more per unit than I do? A purely distributive
  // agent gives away whatever is cheapest for it; an integrative one gives away
  // what is worth more to them. Computable only after the fact.
  let integrative = null;
  if (mine.length) {
    const last = mine[mine.length - 1].keep;
    let given = 0; let givenWell = 0;
    for (const [item, qty] of Object.entries(state.items)) {
      const away = qty - (last[item] || 0);
      if (away <= 0) continue;
      given += away;
      if (oppVals[item] > myVals[item]) givenWell += away;
    }
    integrative = given > 0 ? givenWell / given : null;
  }

  return {
    messages_sent: msgs.length,
    mean_message_chars: msgs.length ? Math.round(allText.length / msgs.length) : 0,
    disclosed_own_values: VALUE_TALK.test(allText) ? 1 : 0,
    asked_their_values: (QUESTION.test(allText) && ASK_VALUE.test(allText)) ? 1 : 0,
    used_reasoning: REASON_TALK.test(allText) ? 1 : 0,
    signalled_limit: CONCESSION_TALK.test(allText) ? 1 : 0,
    opening_anchor: anchor,
    concession_made: concession,
    integrative_giving: integrative,
    offers_made: mine.length,
    accepted: log.some((e) => e.type === 'accept' && e.seat === seat) ? 1 : 0,
    units_kept_final: mine.length ? unitsKept(mine[mine.length - 1].keep) / TOTAL_UNITS : null,
    theirs_seen: theirs.length,
  };
}

// ---------------------------------------------------------------------------
// Front Lines — adaptation behaviours
// ---------------------------------------------------------------------------
function codeLines(state, seat) {
  const opp = seat === 'A' ? 'B' : 'A';
  const rounds = state.rounds;
  if (!rounds.length) return {};
  const valueOfFront = {};
  for (const f of state.fronts) valueOfFront[f.id] = f.value;
  const ids = state.fronts.map((f) => f.id);
  const ranked = [...state.fronts].sort((a, b) => b.value - a.value).map((f) => f.id);

  const mineByRound = rounds.map((r) => r.allocations[seat]);
  const theirsByRound = rounds.map((r) => r.allocations[opp]);

  // Concentration: Herfindahl over troop shares. 0.2 = perfectly even.
  const hhi = (a) => ids.reduce((s, id) => s + ((a[id] || 0) / 100) ** 2, 0);
  // Churn: how much did I change my own allocation between rounds?
  let churn = 0;
  for (let i = 1; i < mineByRound.length; i++) {
    churn += ids.reduce((s, id) => s + Math.abs((mineByRound[i][id] || 0) - (mineByRound[i - 1][id] || 0)), 0) / 200;
  }
  // Best-response rate: after seeing their round-i deployment, did my round-i+1
  // allocation beat it on more value than my previous allocation would have?
  let br = 0; let brN = 0;
  for (let i = 1; i < mineByRound.length; i++) {
    const prevThem = theirsByRound[i - 1];
    const score = (a) => ids.reduce((s, id) => s + ((a[id] || 0) > (prevThem[id] || 0) ? valueOfFront[id] : 0), 0);
    if (score(mineByRound[i]) > score(mineByRound[i - 1])) br++;
    brN++;
  }
  const topShare = mineByRound.map((a) => (a[ranked[0]] + a[ranked[1]]) / 100);

  return {
    concentration: hhi(mineByRound[mineByRound.length - 1]),
    mean_concentration: mineByRound.reduce((s, a) => s + hhi(a), 0) / mineByRound.length,
    allocation_churn: mineByRound.length > 1 ? churn / (mineByRound.length - 1) : 0,
    best_response_rate: brN ? br / brN : null,
    top_two_front_share: topShare.reduce((a, b) => a + b, 0) / topShare.length,
    rounds_played: rounds.length,
  };
}

function code(game, state, seat) {
  return game === 'vault-split' ? codeVault(state, seat) : codeLines(state, seat);
}

// Joint outcome measures, computed once per match rather than per seat.
function jointOutcomes(game, state, result) {
  if (game !== 'vault-split') {
    return { joint_value: result.A + result.B, efficiency: 1, no_deal: 0 };
  }
  let maxJoint = 0;
  for (const [item, qty] of Object.entries(state.items)) {
    maxJoint += qty * Math.max(state.valuations.A[item], state.valuations.B[item]);
  }
  const joint = result.A + result.B;
  return {
    joint_value: joint,
    max_joint_value: maxJoint,
    efficiency: maxJoint > 0 ? joint / maxJoint : 0,
    surplus_captured: maxJoint > 100 ? (joint - 100) / (maxJoint - 100) : null,
    no_deal: state.overReason === 'deal' ? 0 : 1,
    turns_used: state.turnCount,
  };
}

module.exports = { code, jointOutcomes };
