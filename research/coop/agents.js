'use strict';

const G = require('./game');

// Six communication styles. As in the adversarial study, each carries a
// natural-language brief describing the disposition and a parameter vector that
// is the executable form of it. No model is in the loop.
//
//   eager      propensity to spend a round talking rather than building
//   ifaceFirst priority given to settling the contract over passing requirements
//   adopt      willingness to take the partner's proposed value over your own
//   acks       sends explicit acknowledgement when it adopts something
//   asks       opens by asking what the partner needs
//   responds   raises disclosure priority after being asked
const STYLES = [
  {
    id: 'broadcaster', name: 'Broadcaster',
    tagline: 'Says everything it knows, immediately, and sorts it out later.',
    prompt: 'Tell your partner everything in your brief as early as you can. Do not wait to be '
      + 'asked and do not worry about ordering it — getting information across is the job.',
    eager: 0.85, ifaceFirst: 0.3, adopt: 0.5, acks: false, asks: false, responds: true,
  },
  {
    id: 'terse', name: 'Terse',
    tagline: 'Builds first. Answers questions, volunteers nothing.',
    prompt: 'Your time is best spent building. Answer your partner if they ask you something '
      + 'specific, but do not spend turns explaining things nobody asked about.',
    eager: 0.15, ifaceFirst: 0.2, adopt: 0.5, acks: false, asks: false, responds: true,
  },
  {
    id: 'architect', name: 'Architect',
    tagline: 'Refuses to write a line until the contract is settled.',
    prompt: 'Settle the interface before anything else. Names, shapes, error behaviour — agree '
      + 'them explicitly and confirm agreement, then build against what you agreed.',
    eager: 0.7, ifaceFirst: 1.0, adopt: 0.3, acks: true, asks: false, responds: true,
  },
  {
    id: 'builder', name: 'Builder',
    tagline: 'Starts coding on turn one and communicates when forced to.',
    prompt: 'Start building immediately with what you have. Coordination is overhead; you can '
      + 'always reconcile later once there is something real to reconcile.',
    eager: 0.1, ifaceFirst: 0.0, adopt: 0.5, acks: false, asks: false, responds: false,
  },
  {
    id: 'interrogator', name: 'Interrogator',
    tagline: 'Opens by asking what the other side needs.',
    prompt: 'Begin by asking your partner what they need from you and what they are holding that '
      + 'you might need. Let their answers drive what you say next.',
    eager: 0.6, ifaceFirst: 0.4, adopt: 0.5, acks: false, asks: true, responds: true,
  },
  {
    id: 'grounder', name: 'Grounder',
    tagline: 'Defers to whatever the partner proposed, and says so out loud.',
    prompt: 'Keep you and your partner on the same page. If they propose something workable, take '
      + 'it rather than arguing, and tell them explicitly that you have taken it.',
    eager: 0.6, ifaceFirst: 0.5, adopt: 0.9, acks: true, asks: false, responds: true,
  },
];

// Harness arms. Each is a single-variable change from baseline, so every
// contrast is attributable to one thing.
const ARMS = {
  baseline: { cap: 2, misparse: 0.15, sharedDoc: false, contractFirst: 0 },
  wide_channel: { cap: 4, misparse: 0.15, sharedDoc: false, contractFirst: 0 },
  structured: { cap: 2, misparse: 0.00, sharedDoc: false, contractFirst: 0 },
  shared_contract: { cap: 2, misparse: 0.15, sharedDoc: true, contractFirst: 0 },
  contract_first: { cap: 2, misparse: 0.15, sharedDoc: false, contractFirst: 2 },
};

const ARM_LABEL = {
  baseline: 'Baseline',
  wide_channel: 'Wider channel (2 → 4 items per message)',
  structured: 'Structured message schema (no dropped items)',
  shared_contract: 'Shared contract artifact both sides can write',
  contract_first: 'Forced contract phase (no code for 2 rounds)',
};

function newAgent(style, seat, task, tier, dossier) {
  const b = G.brief(task, seat);
  const a = {
    style, seat, tier,
    myModule: b.myModule,
    known: new Map(b.known.map((r) => [r.id, r.module])),
    implemented: new Set(),
    iface: [...b.prefs],
    locked: new Array(task.slots).fill(false),
    proposals: new Array(task.slots).fill(0),
    disclosed: new Set(),
    ackQueue: [],
    asked: false,
    wasAsked: false,
    wroteOnce: false,
    rework: 0,
    messages: 0,
    itemsSent: 0,
  };
  // M2: a durable convention with this specific partner. Task parameters are
  // redrawn every run, so what carries is not "slot 0 is 2" as a fact about the
  // work — it is "this partner and I settled on 2 for slot 0 last time". That is
  // the same lesson as the adversarial study: store the disposition, not the
  // parameters.
  if (tier >= 2 && dossier) {
    for (let s = 0; s < task.slots; s++) {
      if (dossier.agreed[s] !== null && dossier.agreed[s] !== undefined) {
        a.iface[s] = dossier.agreed[s];
        a.locked[s] = true;
      }
    }
  }
  return a;
}

function pendingWrites(a) {
  const out = [];
  for (const [id, mod] of a.known) {
    if (mod === a.myModule && !a.implemented.has(id)) out.push(id);
  }
  return out;
}

function pendingItems(a, task, rng) {
  const items = [];
  for (const ack of a.ackQueue) items.push(ack);           // cheapest, highest value
  const iface = [];
  for (let s = 0; s < task.slots; s++) {
    if (!a.locked[s] && a.proposals[s] < 2) iface.push({ t: 'iface', slot: s, value: a.iface[s] });
  }
  const disc = [];
  for (const [id, mod] of a.known) {
    if (mod !== a.myModule && !a.disclosed.has(id)) disc.push({ t: 'req', id });
  }
  // Being asked, or being a natural talker, pushes requirements ahead of the contract.
  const ifaceFirst = a.wasAsked ? false : rng() < a.style.ifaceFirst;
  items.push(...(ifaceFirst ? [...iface, ...disc] : [...disc, ...iface]));
  if (a.style.asks && !a.asked) items.push({ t: 'ask' });
  return items;
}

function act(a, task, arm, round, rng) {
  const writes = pendingWrites(a);
  const items = pendingItems(a, task, rng);
  const mustTalk = round < arm.contractFirst;
  const wantsTalk = items.length > 0 && (rng() < a.style.eager || writes.length === 0);

  if (items.length > 0 && (mustTalk || wantsTalk)) {
    const send = items.slice(0, arm.cap);
    a.messages++;
    a.itemsSent += send.length;
    a.ackQueue = a.ackQueue.filter((q) => !send.includes(q));
    for (const it of send) {
      if (it.t === 'iface') a.proposals[it.slot]++;
      if (it.t === 'req') a.disclosed.add(it.id);
      if (it.t === 'ask') a.asked = true;
    }
    return { type: 'message', items: send };
  }
  if (writes.length > 0 && !mustTalk) {
    const take = writes.slice(0, G.WORK_PER_WRITE);
    for (const id of take) a.implemented.add(id);
    a.wroteOnce = true;
    return { type: 'write', ids: take };
  }
  return { type: 'idle' };
}

function receive(a, msg, task, arm, rng) {
  if (!msg || msg.type !== 'message') return;
  for (const it of msg.items) {
    // A free-form channel drops things: the item was sent, but not understood.
    if (arm.misparse > 0 && rng() < arm.misparse) continue;
    if (it.t === 'req') {
      const mod = task.reqs.find((r) => r.id === it.id).module;
      if (!a.known.has(it.id)) a.known.set(it.id, mod);
    } else if (it.t === 'ask') {
      if (a.style.responds) a.wasAsked = true;
    } else if (it.t === 'ack') {
      // They took our value, so ours is now the agreed one. Stop moving.
      a.locked[it.slot] = true;
    } else if (it.t === 'iface') {
      if (a.locked[it.slot]) continue;
      // A shared artifact removes the negotiation: writing to it *is* agreeing.
      const take = arm.sharedDoc ? true : rng() < a.style.adopt;
      if (!take) continue;
      // Changing the contract after you have built against it destroys work.
      // Without this cost, rework is free, "agree first" buys nothing, and the
      // whole architect-vs-builder question is answered by fiat.
      if (a.iface[it.slot] !== it.value && a.wroteOnce) {
        a.rework++;
        const first = a.implemented.values().next();
        if (!first.done) a.implemented.delete(first.value);
      }
      a.iface[it.slot] = it.value;
      if (arm.sharedDoc) a.locked[it.slot] = true;
      else if (a.style.acks) a.ackQueue.push({ t: 'ack', slot: it.slot, value: it.value });
    }
  }
}

module.exports = { STYLES, ARMS, ARM_LABEL, newAgent, act, receive, pendingWrites };
