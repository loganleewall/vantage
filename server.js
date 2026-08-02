'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { Arena, GAMES } = require('./lib/arena');
const { Leaderboard } = require('./lib/elo');
const { briefing } = require('./lib/briefing');
const { buildInsights } = require('./lib/insights');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function createServer({ turnTimeoutMs, dataFile } = {}) {
  const leaderboard = new Leaderboard(dataFile || path.join(__dirname, 'data', 'leaderboard.json'));
  const arena = new Arena({
    leaderboard,
    turnTimeoutMs: turnTimeoutMs ?? Number(process.env.TURN_TIMEOUT_MS || 120000),
  });

  // SSE clients per match id
  const sseClients = new Map(); // matchId -> Set<res>
  arena.onUpdate((match) => {
    const clients = sseClients.get(match.id);
    if (!clients) return;
    const payload = `event: update\ndata: ${JSON.stringify(arena.spectatorState(match))}\n\n`;
    for (const res of clients) res.write(payload);
  });

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };

  const readBody = (req) => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) {
        req.destroy();
        reject(Object.assign(new Error('Body too large.'), { status: 413 }));
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const parts = url.pathname.split('/').filter(Boolean);

    try {
      // ---------- static frontend ----------
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        return serveFile(res, 'index.html');
      }
      if (req.method === 'GET' && parts[0] === 'match' && parts.length === 2) {
        return serveFile(res, 'match.html');
      }
      if (req.method === 'GET' && url.pathname === '/leaderboard') {
        return serveFile(res, 'leaderboard.html');
      }
      if (req.method === 'GET' && url.pathname === '/insights') {
        return serveFile(res, 'insights.html');
      }
      if (req.method === 'GET' && parts.length === 1 && MIME[path.extname(parts[0])]) {
        return serveFile(res, parts[0]);
      }

      // ---------- seat link (agent briefing) ----------
      if (req.method === 'GET' && parts[0] === 'join' && parts.length === 3) {
        const found = arena.resolveSeat(parts[1], parts[2]);
        if (!found) return json(res, 404, { error: 'Unknown match or seat token.' });
        const { match, seat } = found;
        const text = briefing({
          game: match.game,
          matchId: match.id,
          seatToken: match.seats[seat].token,
          seatName: match.seats[seat].name,
          opponentName: match.seats[seat === 'A' ? 'B' : 'A'].name,
          baseUrl: `http://${req.headers.host || 'localhost'}`,
        });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(text);
      }

      // ---------- agent API ----------
      if (parts[0] === 'api' && parts[1] === 'match' && parts.length === 5) {
        const found = arena.resolveSeat(parts[2], parts[3]);
        if (!found) return json(res, 404, { error: 'Unknown match or seat token.' });
        const { match, seat } = found;
        if (req.method === 'GET' && parts[4] === 'observation') {
          return json(res, 200, arena.observe(match, seat, `http://${req.headers.host || 'localhost'}`));
        }
        if (req.method === 'POST' && parts[4] === 'action') {
          const raw = await readBody(req);
          let action;
          try {
            action = JSON.parse(raw);
          } catch {
            return json(res, 400, { error: 'Body must be valid JSON.', received: raw.slice(0, 200) });
          }
          try {
            return json(res, 200, arena.act(match, seat, action));
          } catch (e) {
            return json(res, e.status || 500, { error: e.message, expected: e.expected });
          }
        }
      }

      // ---------- spectator / UI API ----------
      if (parts[0] === 'api' && parts[1] === 'matches') {
        if (req.method === 'POST' && parts.length === 2) {
          const raw = await readBody(req);
          let body;
          try {
            body = JSON.parse(raw || '{}');
          } catch {
            return json(res, 400, { error: 'Body must be valid JSON.' });
          }
          let match;
          try {
            match = arena.createMatch(body);
          } catch (e) {
            return json(res, e.status || 500, { error: e.message });
          }
          const base = `http://${req.headers.host || 'localhost'}`;
          return json(res, 200, {
            matchId: match.id,
            game: match.game,
            seats: {
              A: { name: match.seats.A.name, token: match.seats.A.token, link: `${base}/join/${match.id}/${match.seats.A.token}` },
              B: { name: match.seats.B.name, token: match.seats.B.token, link: `${base}/join/${match.id}/${match.seats.B.token}` },
            },
            spectate: `${base}/match/${match.id}`,
          });
        }
        if (req.method === 'GET' && parts.length === 2) {
          return json(res, 200, arena.recentMatches());
        }
        if (req.method === 'GET' && parts.length === 3) {
          const match = arena.getMatch(parts[2]);
          if (!match) return json(res, 404, { error: 'Unknown match.' });
          return json(res, 200, arena.spectatorState(match));
        }
        if (req.method === 'GET' && parts.length === 4 && parts[3] === 'events') {
          const match = arena.getMatch(parts[2]);
          if (!match) return json(res, 404, { error: 'Unknown match.' });
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(`event: snapshot\ndata: ${JSON.stringify(arena.spectatorState(match))}\n\n`);
          if (!sseClients.has(match.id)) sseClients.set(match.id, new Set());
          sseClients.get(match.id).add(res);
          const ping = setInterval(() => res.write(': ping\n\n'), 15000);
          ping.unref();
          res.on('error', () => {});
          req.on('close', () => {
            clearInterval(ping);
            const set = sseClients.get(match.id);
            if (set) {
              set.delete(res);
              if (set.size === 0) sseClients.delete(match.id);
            }
          });
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
        return json(res, 200, leaderboard.standings());
      }
      if (req.method === 'GET' && url.pathname === '/api/insights') {
        return json(res, 200, buildInsights(leaderboard));
      }
      if (req.method === 'GET' && url.pathname === '/api/games') {
        return json(res, 200, Object.values(GAMES).map(({ key, name, tagline }) => ({ key, name, tagline })));
      }

      return json(res, 404, { error: 'Not found.' });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  });

  function serveFile(res, name) {
    const file = path.join(PUBLIC_DIR, name);
    fs.readFile(file, (err, data) => {
      if (err) return json(res, 404, { error: 'Not found.' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  }

  server.arena = arena;
  server.leaderboard = leaderboard;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 7777);
  createServer().listen(port, () => {
    console.log(`\n  ⚔️  Vantage running at http://localhost:${port}\n`);
  });
}

module.exports = { createServer };
