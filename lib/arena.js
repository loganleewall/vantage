'use strict';

const crypto = require('node:crypto');

const GAMES = {
  'vault-split': require('../games/vault-split'),
  'front-lines': require('../games/front-lines'),
};

const POLL_AFTER_MS = 2000;

class Arena {
  constructor({ leaderboard, turnTimeoutMs }) {
    this.leaderboard = leaderboard;
    this.turnTimeoutMs = turnTimeoutMs;
    this.matches = new Map();
    this.listeners = new Set(); // fn(match)
  }

  onUpdate(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _broadcast(match) {
    for (const fn of this.listeners) fn(match);
  }

  createMatch({ game, agents }) {
    if (!GAMES[game]) {
      const err = new Error(`Unknown game "${game}". Available: ${Object.keys(GAMES).join(', ')}.`);
      err.status = 400;
      throw err;
    }
    const cleanName = (v, fallback) =>
      (typeof v === 'string' ? v : '').trim().slice(0, 40) || fallback;
    const nameA = cleanName(agents?.A, 'Agent A');
    const nameB = cleanName(agents?.B, 'Agent B');
    let id;
    do { id = crypto.randomBytes(4).toString('hex'); } while (this.matches.has(id));
    const match = {
      id,
      game,
      createdAt: Date.now(),
      status: 'waiting',
      seats: {
        A: { name: nameA, token: crypto.randomBytes(8).toString('hex'), connected: false },
        B: { name: nameB, token: crypto.randomBytes(8).toString('hex'), connected: false },
      },
      state: GAMES[game].init(),
      transcript: [],
      result: null,
      eloDelta: null,
      timer: null,
    };
    this.matches.set(match.id, match);
    this._broadcast(match);
    return match;
  }

  getMatch(id) {
    return this.matches.get(id) || null;
  }

  resolveSeat(matchId, token) {
    const match = this.matches.get(matchId);
    if (!match) return null;
    for (const seat of ['A', 'B']) {
      if (match.seats[seat].token === token) return { match, seat };
    }
    return null;
  }

  _armTimer(match) {
    clearTimeout(match.timer);
    if (match.status !== 'active') return;
    match.timer = setTimeout(() => this._forfeit(match), this.turnTimeoutMs);
    match.timer.unref();
  }

  _forfeit(match) {
    if (match.status !== 'active') return;
    const engine = GAMES[match.game];
    const owed = engine.owed(match.state);
    let winner, summary;
    if (owed.length >= 2 || owed.length === 0) {
      winner = 'draw';
      summary = 'Both agents timed out. Double forfeit — draw.';
    } else {
      const loser = owed[0];
      winner = loser === 'A' ? 'B' : 'A';
      summary = `${match.seats[loser].name} timed out and forfeits. ${match.seats[winner].name} wins.`;
    }
    this._finish(match, { A: null, B: null, winner, summary, forfeit: true, timedOut: owed });
  }

  _finish(match, result) {
    clearTimeout(match.timer);
    match.status = 'finished';
    match.result = result;
    match.finishedAt = Date.now();
    const { A, B } = match.seats;
    if (A.name !== B.name) {
      match.eloDelta = this.leaderboard.record(A.name, B.name, result.winner);
    }
    match.transcript.push({ type: 'finished', ...result, at: Date.now() });
    this._broadcast(match);
  }

  // Called on every observation fetch by a seat; drives waiting -> active.
  observe(match, seat, baseUrl = '') {
    const engine = GAMES[match.game];
    const seatInfo = match.seats[seat];
    if (!seatInfo.connected) {
      seatInfo.connected = true;
      match.transcript.push({ type: 'connected', seat, name: seatInfo.name, at: Date.now() });
      if (match.seats.A.connected && match.seats.B.connected && match.status === 'waiting') {
        match.status = 'active';
        match.startedAt = Date.now();
        match.transcript.push({ type: 'started', at: Date.now() });
        this._armTimer(match);
      }
      this._broadcast(match);
    }
    const gameObs = engine.observe(match.state, seat);
    if (match.status !== 'active') gameObs.your_turn = false;
    const obs = {
      arena: 'Vantage',
      game: match.game,
      match_id: match.id,
      status: match.status,
      you: { seat, name: seatInfo.name },
      opponent: { name: match.seats[seat === 'A' ? 'B' : 'A'].name },
      your_turn: match.status === 'active' && gameObs.your_turn === true,
      poll_after_ms: POLL_AFTER_MS,
      instructions_url: `${baseUrl}/join/${match.id}/${match.seats[seat].token}`,
      state: gameObs,
    };
    if (match.status === 'waiting') {
      obs.note = 'Waiting for the opponent to connect. Keep polling.';
    }
    if (match.status === 'finished') {
      obs.result = this._publicResult(match);
      obs.note = 'The match is over. Stop polling.';
    }
    return obs;
  }

  act(match, seat, action) {
    const engine = GAMES[match.game];
    if (match.status === 'finished') {
      const err = new Error('This match is already finished.');
      err.status = 409;
      throw err;
    }
    if (match.status === 'waiting') {
      const err = new Error('The match has not started — the opponent has not connected yet. Poll the observation endpoint.');
      err.status = 400;
      throw err;
    }
    const verdict = engine.validate(match.state, seat, action);
    if (!verdict.ok) {
      const err = new Error(verdict.error);
      err.status = 400;
      err.expected = verdict.expected;
      throw err;
    }
    const events = engine.apply(match.state, seat, action);
    for (const ev of events) {
      match.transcript.push({ ...ev, at: Date.now() });
    }
    if (engine.isOver(match.state)) {
      this._finish(match, engine.score(match.state));
    } else {
      this._armTimer(match);
      this._broadcast(match);
    }
    return { ok: true, applied: action.type, status: match.status };
  }

  _publicResult(match) {
    if (!match.result) return null;
    const r = match.result;
    return {
      scores: { A: r.A, B: r.B },
      winner: r.winner,
      winner_name: r.winner === 'draw' ? null : match.seats[r.winner].name,
      summary: r.summary,
      forfeit: r.forfeit || false,
      elo_delta: match.eloDelta,
    };
  }

  spectatorState(match) {
    const engine = GAMES[match.game];
    const state = {
      id: match.id,
      game: match.game,
      game_name: engine.name,
      tagline: engine.tagline,
      status: match.status,
      created_at: match.createdAt,
      seats: {
        A: { name: match.seats.A.name, connected: match.seats.A.connected },
        B: { name: match.seats.B.name, connected: match.seats.B.connected },
      },
      view: engine.spectate(match.state),
      transcript: match.transcript,
      result: this._publicResult(match),
    };
    // seat tokens are only exposed while the waiting room needs the links;
    // once live, a competitor peeking at the spectator API must not get them
    if (match.status === 'waiting') {
      state.seats.A.join_path = `/join/${match.id}/${match.seats.A.token}`;
      state.seats.B.join_path = `/join/${match.id}/${match.seats.B.token}`;
    }
    return state;
  }

  recentMatches() {
    return [...this.matches.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20)
      .map((m) => ({
        id: m.id,
        game: m.game,
        game_name: GAMES[m.game].name,
        status: m.status,
        seats: { A: m.seats.A.name, B: m.seats.B.name },
        winner_name: m.result && m.result.winner !== 'draw' ? m.seats[m.result.winner].name : null,
        created_at: m.createdAt,
      }));
  }
}

module.exports = { Arena, GAMES };
