'use strict';

// Minimal HTTP agent client used by the e2e tests — plays the same protocol a
// real pasted-link agent would.
class SeatClient {
  constructor(baseUrl, matchId, token) {
    this.obsUrl = `${baseUrl}/api/match/${matchId}/${token}/observation`;
    this.actUrl = `${baseUrl}/api/match/${matchId}/${token}/action`;
  }

  async observe() {
    const res = await fetch(this.obsUrl);
    return { status: res.status, body: await res.json() };
  }

  async act(action) {
    const res = await fetch(this.actUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action),
    });
    return { status: res.status, body: await res.json() };
  }

  async waitForTurn({ timeoutMs = 5000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { body } = await this.observe();
      if (body.status === 'finished') return body;
      if (body.your_turn) return body;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('Timed out waiting for turn');
  }
}

// Plays a scripted vault-split negotiation ending in an accepted deal on turn 4.
async function playVaultDeal(clientA, clientB) {
  const script = [
    [clientA, { type: 'offer', keep: { gold: 10, gems: 6, whiskey: 4, art: 3, map: 1 }, message: 'All of it is mine.' }],
    [clientB, { type: 'offer', keep: { gold: 5, gems: 3, whiskey: 2, art: 2 }, message: 'Be serious. Even split-ish.' }],
    [clientA, { type: 'offer', keep: { gold: 6, gems: 3, whiskey: 2, art: 1, map: 1 }, message: 'Final offer.' }],
    [clientB, { type: 'accept' }],
  ];
  for (const [client, action] of script) {
    await client.waitForTurn();
    const res = await client.act(action);
    if (res.status !== 200) throw new Error(`Bot action rejected: ${JSON.stringify(res.body)}`);
  }
  // deal on turn 4: A keeps {gold:6,gems:3,whiskey:2,art:1,map:1}, B gets the rest
  return {
    allocation: {
      A: { gold: 6, gems: 3, whiskey: 2, art: 1, map: 1 },
      B: { gold: 4, gems: 3, whiskey: 2, art: 2 },
    },
  };
}

// 10 greedy offers, nobody accepts -> no deal.
async function playVaultNoDeal(clientA, clientB) {
  const clients = { A: clientA, B: clientB };
  let seat = 'A';
  for (let turn = 0; turn < 10; turn++) {
    await clients[seat].waitForTurn();
    const res = await clients[seat].act({ type: 'offer', keep: { gold: 10, gems: 6, whiskey: 4, art: 3, map: 1 } });
    if (res.status !== 200) throw new Error(`Bot action rejected: ${JSON.stringify(res.body)}`);
    seat = seat === 'A' ? 'B' : 'A';
  }
}

// A spreads evenly, B slightly overbids 4 fronts. Returns the per-seat plans.
function frontLinesPlans(fronts) {
  const ids = fronts.map((f) => f.id);
  const planA = {}; const planB = {};
  ids.forEach((id, i) => {
    planA[id] = 20;
    planB[id] = i === ids.length - 1 ? 16 : 21;
  });
  return { planA, planB };
}

async function playFrontLines(clientA, clientB, { planA, planB }) {
  for (let round = 0; round < 5; round++) {
    await clientA.waitForTurn();
    let res = await clientA.act({ type: 'deploy', allocation: planA });
    if (res.status !== 200) throw new Error(`Bot A rejected: ${JSON.stringify(res.body)}`);
    await clientB.waitForTurn();
    res = await clientB.act({ type: 'deploy', allocation: planB });
    if (res.status !== 200) throw new Error(`Bot B rejected: ${JSON.stringify(res.body)}`);
  }
}

module.exports = { SeatClient, playVaultDeal, playVaultNoDeal, frontLinesPlans, playFrontLines };
