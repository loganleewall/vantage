'use strict';

// Split Stack — the cooperative game.
//
// Two agents build one app. A owns the `core` module, B owns the `api` module,
// and neither may write the other's file. The coordination problem is created by
// two things, and nothing else:
//
//   1. CROSSWISE REQUIREMENTS. Some of the requirements that must be implemented
//      in A's module appear only in B's brief. They cannot be implemented unless
//      B tells A about them. This is the information-transmission bottleneck.
//
//   2. AN UNSPECIFIED INTERFACE. The modules must agree on a small contract
//      (three slots — think function name, error shape, payload key). Neither
//      brief specifies it, and each agent has its own arbitrary preference.
//      Agreement is only reachable by talking, and someone has to give way.
//
// The app itself is abstracted: "implementing" a requirement is a unit of work,
// not generated code. That keeps a full study free and instant while preserving
// every variable the study is actually about. Swapping in real coding agents
// means replacing the policy in agents.js — the engine, scoring and analysis are
// unchanged. What this version cannot tell you is anything about how a language
// model writes or reads prose; see the caveats in the report.

const REQS = 12;          // requirements, split evenly across the two modules
const CROSSWISE = 6;      // requirements that live in the wrong agent's brief
const SLOTS = 3;          // interface slots that must match
const DOMAIN = 4;         // candidate values per slot
const WORK_PER_WRITE = 1; // requirements implemented per write action
const ROUNDS = 9;         // rounds; both agents act each round

// Calibration note. The budget is deliberately just short of comfortable: with
// perfect play each agent needs 6 writes plus ~3 messages, against 9 rounds. A
// first pass used 10 rounds and 4 crosswise requirements, and every style
// finished ~85–89% of the app — a ceiling, with enough slack that even the
// least talkative agents got their information across in spare rounds at the
// end. Timing then carried no cost and the study measured nothing. These
// numbers put the mean back in the band where an effect has room to move in
// both directions.

const MODULE_OF_SEAT = { A: 'core', B: 'api' };
const SEAT_OF_MODULE = { core: 'A', api: 'B' };

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function makeTask(rng) {
  const reqs = [];
  for (let i = 0; i < REQS; i++) {
    reqs.push({ id: i, module: i < REQS / 2 ? 'core' : 'api', holder: null });
  }
  // Default: the module owner also holds the requirement in its brief.
  for (const r of reqs) r.holder = SEAT_OF_MODULE[r.module];
  // Then move CROSSWISE/2 in each direction into the other agent's brief.
  const core = shuffle(reqs.filter((r) => r.module === 'core'), rng);
  const api = shuffle(reqs.filter((r) => r.module === 'api'), rng);
  for (let i = 0; i < CROSSWISE / 2; i++) {
    core[i].holder = 'B';
    api[i].holder = 'A';
  }
  const prefs = { A: [], B: [] };
  for (let s = 0; s < SLOTS; s++) {
    prefs.A.push(Math.floor(rng() * DOMAIN));
    // Preferences differ often but not always, which is what makes some tasks
    // easy by luck — exactly the variance the paired design has to cancel.
    prefs.B.push(Math.floor(rng() * DOMAIN));
  }
  return { reqs, prefs, slots: SLOTS, rounds: ROUNDS };
}

// What an agent is handed at the start: its own brief, and nothing else.
function brief(task, seat) {
  return {
    myModule: MODULE_OF_SEAT[seat],
    known: task.reqs.filter((r) => r.holder === seat).map((r) => ({ id: r.id, module: r.module })),
    prefs: task.prefs[seat],
  };
}

// 12 unit tests (1 point) + 3 integration tests (2 points) = 18.
// A unit test passes when the module's owner implemented that requirement.
// An integration test passes when both sides committed the same interface value.
function score(task, agents) {
  let unit = 0;
  for (const r of task.reqs) {
    const owner = SEAT_OF_MODULE[r.module];
    if (agents[owner].implemented.has(r.id)) unit++;
  }
  let integration = 0;
  for (let s = 0; s < task.slots; s++) {
    if (agents.A.iface[s] === agents.B.iface[s]) integration += 2;
  }
  const max = REQS + task.slots * 2;
  return { unit, integration, points: unit + integration, max, effectiveness: (unit + integration) / max };
}

// The solo control. One agent holds both briefs and owns both modules, so its
// interface is trivially self-consistent — but it has the same per-round work
// capacity, so it must do twice the building with half the hands. This is what
// makes "was the collaboration worth it?" a real question rather than a
// rhetorical one.
function scoreSolo(task, implemented) {
  let unit = 0;
  for (const r of task.reqs) if (implemented.has(r.id)) unit++;
  const max = REQS + task.slots * 2;
  const integration = task.slots * 2; // one mind, one interface
  return { unit, integration, points: unit + integration, max, effectiveness: (unit + integration) / max };
}

module.exports = {
  makeTask, brief, score, scoreSolo, shuffle,
  REQS, CROSSWISE, SLOTS, DOMAIN, WORK_PER_WRITE, ROUNDS,
  MODULE_OF_SEAT, SEAT_OF_MODULE,
};
