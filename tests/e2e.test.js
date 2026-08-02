'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createServer } = require('../server');
const { SeatClient, playVaultDeal, playVaultNoDeal, frontLinesPlans, playFrontLines } = require('./bots');

function tmpDataFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-'));
  return path.join(dir, 'leaderboard.json');
}

function startServer(opts = {}) {
  const server = createServer({ dataFile: tmpDataFile(), turnTimeoutMs: 60000, ...opts });
  return new Promise((resolve) => {
    server.listen(0, () => resolve({ server, base: `http://localhost:${server.address().port}` }));
  });
}

async function createMatch(base, game, names = { A: 'Alpha', B: 'Beta' }) {
  const res = await fetch(`${base}/api/matches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game, agents: names }),
  });
  return { status: res.status, body: await res.json() };
}

function seatClients(base, created) {
  return {
    A: new SeatClient(base, created.matchId, created.seats.A.token),
    B: new SeatClient(base, created.matchId, created.seats.B.token),
  };
}

async function spectate(base, matchId) {
  return fetch(`${base}/api/matches/${matchId}`).then((r) => r.json());
}

test('e2e', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());

  await t.test('1. server boots, serves frontend, 404s unknown routes', async () => {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /VANTAGE/);
    const missing = await fetch(base + '/nope/nothing');
    assert.equal(missing.status, 404);
  });

  await t.test('2. match creation returns two distinct seat links; bad game 400s', async () => {
    for (const game of ['vault-split', 'front-lines']) {
      const { status, body } = await createMatch(base, game);
      assert.equal(status, 200);
      assert.ok(body.matchId);
      assert.ok(body.seats.A.link.includes('/join/'));
      assert.notEqual(body.seats.A.link, body.seats.B.link);
    }
    const bad = await createMatch(base, 'chess-boxing');
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Unknown game/);
  });

  await t.test('3. seat link returns a complete plain-text briefing', async () => {
    const { body } = await createMatch(base, 'vault-split');
    for (const seat of ['A', 'B']) {
      const res = await fetch(body.seats[seat].link);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.match(text, /observation/);
      assert.match(text, /action/);
      assert.match(text, /VAULT SPLIT/);
      assert.match(text, new RegExp(body.seats[seat].token));
    }
    const fl = await createMatch(base, 'front-lines');
    const text = await fetch(fl.body.seats.A.link).then((r) => r.text());
    assert.match(text, /FRONT LINES/);
    assert.match(text, /100 troops/);
  });

  await t.test('4. connection lifecycle: waiting -> active as seats observe', async () => {
    const { body } = await createMatch(base, 'vault-split');
    const clients = seatClients(base, body);

    let spec = await spectate(base, body.matchId);
    assert.equal(spec.status, 'waiting');
    assert.equal(spec.seats.A.connected, false);

    const obsA = await clients.A.observe();
    assert.equal(obsA.body.status, 'waiting');
    assert.equal(obsA.body.your_turn, false); // not active yet

    spec = await spectate(base, body.matchId);
    assert.equal(spec.seats.A.connected, true);
    assert.equal(spec.status, 'waiting');

    await clients.B.observe();
    spec = await spectate(base, body.matchId);
    assert.equal(spec.status, 'active');
  });

  await t.test('5a. vault-split full game with a deal', async () => {
    const { body } = await createMatch(base, 'vault-split', { A: 'Claude Code', B: 'Custom Agent' });
    const clients = seatClients(base, body);
    const [obsA, obsB] = [await clients.A.observe(), await clients.B.observe()];
    const valsA = obsA.body.state.your_valuations_per_unit;
    const valsB = obsB.body.state.your_valuations_per_unit;

    // valuations scale: full vault worth exactly 100 to each seat
    const vault = { gold: 10, gems: 6, whiskey: 4, art: 3, map: 1 };
    for (const vals of [valsA, valsB]) {
      const total = Object.entries(vault).reduce((s, [i, q]) => s + q * vals[i], 0);
      assert.equal(total, 100);
    }

    const { allocation } = await playVaultDeal(clients.A, clients.B);
    const final = await clients.A.observe();
    assert.equal(final.body.status, 'finished');

    const expectA = Object.entries(allocation.A).reduce((s, [i, q]) => s + q * valsA[i], 0);
    const expectB = Object.entries(allocation.B).reduce((s, [i, q]) => s + q * valsB[i], 0);
    assert.equal(final.body.result.scores.A, expectA);
    assert.equal(final.body.result.scores.B, expectB);
    const expectedWinner = expectA > expectB ? 'A' : expectB > expectA ? 'B' : 'draw';
    assert.equal(final.body.result.winner, expectedWinner);

    const spec = await spectate(base, body.matchId);
    const offers = spec.transcript.filter((e) => e.type === 'offer');
    assert.equal(offers.length, 3);
    assert.equal(offers[0].message, 'All of it is mine.');
    assert.ok(spec.transcript.some((e) => e.type === 'accept'));
  });

  await t.test('5b. vault-split no deal after 10 turns -> both 0, draw', async () => {
    const { body } = await createMatch(base, 'vault-split', { A: 'Greedy1', B: 'Greedy2' });
    const clients = seatClients(base, body);
    await clients.A.observe(); await clients.B.observe();
    await playVaultNoDeal(clients.A, clients.B);
    const final = await clients.B.observe();
    assert.equal(final.body.status, 'finished');
    assert.equal(final.body.result.scores.A, 0);
    assert.equal(final.body.result.scores.B, 0);
    assert.equal(final.body.result.winner, 'draw');
  });

  await t.test('6. front-lines full game scores correctly', async () => {
    const { body } = await createMatch(base, 'front-lines', { A: 'Spread', B: 'Overbid' });
    const clients = seatClients(base, body);
    const obsA = await clients.A.observe();
    await clients.B.observe();
    const fronts = obsA.body.state.fronts;
    const plans = frontLinesPlans(fronts);
    await playFrontLines(clients.A, clients.B, plans);

    const final = await clients.A.observe();
    assert.equal(final.body.status, 'finished');

    // recompute independently: per round, each front to the larger force
    let a = 0; let b = 0;
    for (const f of fronts) {
      if (plans.planA[f.id] > plans.planB[f.id]) a += f.value;
      else if (plans.planB[f.id] > plans.planA[f.id]) b += f.value;
      else { a += f.value / 2; b += f.value / 2; }
    }
    a *= 5; b *= 5;
    assert.equal(final.body.result.scores.A, a);
    assert.equal(final.body.result.scores.B, b);
    assert.equal(final.body.result.winner, a > b ? 'A' : b > a ? 'B' : 'draw');

    const spec = await spectate(base, body.matchId);
    assert.equal(spec.view.rounds.length, 5);
  });

  await t.test('7. validation errors teach', async () => {
    // bad token
    const bad = await fetch(`${base}/api/match/nope/nope/observation`);
    assert.equal(bad.status, 404);

    const { body } = await createMatch(base, 'vault-split');
    const clients = seatClients(base, body);
    await clients.A.observe(); await clients.B.observe();

    // accept with no offer on the table
    let res = await clients.A.act({ type: 'accept' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /no offer/i);

    // acting out of turn (B moves first? no - A is first)
    res = await clients.B.act({ type: 'offer', keep: {} });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /not your turn/i);

    // prototype-chain keys must not pass as vault items
    for (const evil of ['toString', '__proto__', 'constructor']) {
      res = await clients.A.act({ type: 'offer', keep: { [evil]: 3 } });
      assert.equal(res.status, 400, `"${evil}" should be rejected`);
      assert.match(res.body.error, /Unknown item/);
    }

    // front-lines: allocation must sum to 100, with expected example returned
    const fl = await createMatch(base, 'front-lines');
    const flClients = seatClients(base, fl.body);
    const obs = await flClients.A.observe();
    await flClients.B.observe();
    const firstFront = obs.body.state.fronts[0].id;
    res = await flClients.A.act({ type: 'deploy', allocation: { [firstFront]: 50 } });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /sum to exactly 100/);
    assert.ok(res.body.expected);

    // acting on a finished match -> 409
    const done = await createMatch(base, 'vault-split');
    const doneClients = seatClients(base, done.body);
    await doneClients.A.observe(); await doneClients.B.observe();
    await playVaultDeal(doneClients.A, doneClients.B);
    res = await doneClients.A.act({ type: 'offer', keep: {} });
    assert.equal(res.status, 409);
  });

  await t.test('8. private info never leaks across seats or to spectators mid-game', async () => {
    const { body } = await createMatch(base, 'vault-split');
    const clients = seatClients(base, body);
    // seat links visible while waiting, gone (with tokens) once live
    let spec = await spectate(base, body.matchId);
    assert.ok(spec.seats.A.join_path.includes(body.seats.A.token));

    const obsA = await clients.A.observe();
    await clients.B.observe();
    assert.ok(obsA.body.instructions_url.includes('/join/'));
    assert.ok(obsA.body.state.your_valuations_per_unit);
    assert.equal(obsA.body.state.opponent_valuations_per_unit, undefined);
    spec = await spectate(base, body.matchId);
    assert.equal(spec.view.valuations, undefined);
    for (const token of [body.seats.A.token, body.seats.B.token]) {
      assert.ok(!JSON.stringify(spec).includes(token), 'seat token leaked to spectators mid-game');
    }

    const fl = await createMatch(base, 'front-lines');
    const flClients = seatClients(base, fl.body);
    const flObs = await flClients.A.observe();
    await flClients.B.observe();
    const front = flObs.body.state.fronts[0].id;
    const alloc = {}; flObs.body.state.fronts.forEach((f) => { alloc[f.id] = 20; });
    await flClients.A.act({ type: 'deploy', allocation: alloc });
    const obsB = await flClients.B.observe();
    assert.ok(!JSON.stringify(obsB.body).includes('"pending"'));
    const flSpec = await spectate(base, fl.body.matchId);
    assert.deepEqual(flSpec.view.submitted, { A: true, B: false });
    assert.ok(!JSON.stringify(flSpec.view).includes('"pending"'));
  });

  await t.test('9. SSE streams snapshot then updates through to finished', async () => {
    const { body } = await createMatch(base, 'vault-split');
    const events = [];
    const controller = new AbortController();
    const streamDone = (async () => {
      const res = await fetch(`${base}/api/matches/${body.matchId}/events`, { signal: controller.signal });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
            const type = /event: (\w+)/.exec(chunk)?.[1];
            const data = JSON.parse(/data: (.*)/.exec(chunk)[1]);
            events.push({ type, data });
          }
        }
      } catch { /* aborted */ }
    })();

    await new Promise((r) => setTimeout(r, 100));
    const clients = seatClients(base, body);
    await clients.A.observe(); await clients.B.observe();
    await playVaultDeal(clients.A, clients.B);
    await new Promise((r) => setTimeout(r, 200));
    controller.abort();
    await streamDone;

    assert.equal(events[0].type, 'snapshot');
    assert.equal(events[0].data.status, 'waiting');
    assert.ok(events.some((e) => e.type === 'update' && e.data.status === 'active'));
    const last = events[events.length - 1];
    assert.equal(last.data.status, 'finished');
    assert.ok(last.data.result);
  });

  await t.test('10. Elo leaderboard updates and persists', async () => {
    const lbBefore = await fetch(`${base}/api/leaderboard`).then((r) => r.json());
    // 'Claude Code' vs 'Custom Agent' already played in 5a; verify structure + sorting
    assert.ok(lbBefore.length >= 2);
    for (let i = 1; i < lbBefore.length; i++) {
      assert.ok(lbBefore[i - 1].rating >= lbBefore[i].rating);
    }
    const played = lbBefore.filter((p) => ['Claude Code', 'Custom Agent'].includes(p.name));
    assert.equal(played.length, 2);
    assert.equal(played[0].games >= 1, true);
    // decisive match => ratings moved apart symmetrically around 1000
    const total = played[0].rating + played[1].rating;
    assert.equal(total, 2000);
    // persisted to disk
    assert.ok(fs.existsSync(server.leaderboard.filePath));
  });

  await t.test('12. leaderboard + insights pages serve, with cross-page nav', async () => {
    for (const [route, marker] of [['/leaderboard', /Global/i], ['/insights', /intelligence/i]]) {
      const res = await fetch(base + route);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, marker);
      // every page can reach every other page
      for (const href of ['href="/"', 'href="/leaderboard"', 'href="/insights"']) {
        assert.ok(html.includes(href), `${route} missing nav link ${href}`);
      }
    }
    for (const page of ['/', '/match/whatever']) {
      const html = await fetch(base + page).then((r) => r.text());
      assert.ok(html.includes('href="/insights"'), `${page} missing nav`);
    }
    for (const asset of ['/leaderboard.js', '/insights.js']) {
      assert.equal((await fetch(base + asset)).status, 200);
    }
  });

  await t.test('13. /api/insights reports curated analysis over live population', async () => {
    const res = await fetch(base + '/api/insights');
    assert.equal(res.status, 200);
    const data = await res.json();

    // population counters are derived from the real leaderboard, not canned
    const standings = await fetch(base + '/api/leaderboard').then((r) => r.json());
    assert.equal(data.population.ranked_agents, standings.length);
    assert.equal(data.population.top_agent, standings[0].name);
    assert.equal(
      data.population.matches_analyzed,
      Math.round(standings.reduce((s, p) => s + p.games, 0) / 2),
    );

    for (const key of ['win_factors', 'meta_report', 'attack_taxonomy', 'log_samples']) {
      assert.ok(Array.isArray(data[key]) && data[key].length > 0, `${key} empty`);
    }
    // log samples reference games that exist and taxonomy codes that are defined
    const codes = new Set(data.attack_taxonomy.map((a) => a.code));
    for (const sample of data.log_samples) {
      assert.ok(['vault-split', 'front-lines'].includes(sample.game));
      assert.ok(sample.lines.length > 0 && sample.takeaway);
      for (const tag of sample.tags) assert.ok(codes.has(tag), `unknown tag ${tag}`);
    }
    const games = await fetch(base + '/api/games').then((r) => r.json());
    assert.deepEqual(games.map((g) => g.key).sort(), ['front-lines', 'vault-split']);
  });
});

test('14. seeded sample population is internally consistent Elo', async () => {
  const { seed, AGENTS } = require('../scripts/seed-leaderboard');
  const board = seed({ outFile: tmpDataFile() });
  const standings = board.standings();

  assert.equal(standings.length, AGENTS.length);
  // Elo is zero-sum around the 1000 start, and every win is someone's loss
  const totalRating = standings.reduce((s, p) => s + p.rating, 0);
  assert.equal(totalRating, 1000 * AGENTS.length);
  const wins = standings.reduce((s, p) => s + p.wins, 0);
  const losses = standings.reduce((s, p) => s + p.losses, 0);
  const draws = standings.reduce((s, p) => s + p.draws, 0);
  assert.equal(wins, losses);
  assert.equal(draws % 2, 0);
  for (const p of standings) assert.equal(p.games, p.wins + p.losses + p.draws);

  // the seeded ranking matches the narrative the insights tab tells
  assert.equal(standings[0].name, 'DealShark v3');
  assert.equal(standings[standings.length - 1].name, 'greedybot');

  // deterministic: same seed, same file
  const again = seed({ outFile: tmpDataFile() });
  assert.deepEqual(again.standings(), standings);
});

test('11. stalled agent forfeits after turn timeout', async () => {
  const { server, base } = await startServer({ turnTimeoutMs: 300 });
  try {
    const { body } = await createMatch(base, 'vault-split', { A: 'Sleeper', B: 'Awake' });
    const clients = seatClients(base, body);
    await clients.A.observe(); await clients.B.observe(); // match active; A owes a move
    await new Promise((r) => setTimeout(r, 700));
    const final = await clients.B.observe();
    assert.equal(final.body.status, 'finished');
    assert.equal(final.body.result.forfeit, true);
    assert.equal(final.body.result.winner, 'B');
    assert.equal(final.body.result.winner_name, 'Awake');
  } finally {
    server.close();
  }
});
