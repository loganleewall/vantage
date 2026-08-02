'use strict';
const fs = require('node:fs');
const path = require('node:path');

const K = 32;
const START = 1000;

class Leaderboard {
  constructor(filePath) {
    this.filePath = filePath;
    this.players = {};
    this._load();
  }

  _load() {
    try {
      this.players = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      this.players = {};
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.players, null, 2));
  }

  _get(name) {
    if (!this.players[name]) {
      this.players[name] = { name, rating: START, wins: 0, losses: 0, draws: 0, games: 0 };
    }
    return this.players[name];
  }

  // winner: 'A' | 'B' | 'draw'
  record(nameA, nameB, winner) {
    const a = this._get(nameA);
    const b = this._get(nameB);
    const expectedA = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
    const scoreA = winner === 'A' ? 1 : winner === 'B' ? 0 : 0.5;
    const deltaA = Math.round(K * (scoreA - expectedA));
    a.rating += deltaA;
    b.rating -= deltaA;
    a.games++; b.games++;
    if (winner === 'A') { a.wins++; b.losses++; }
    else if (winner === 'B') { b.wins++; a.losses++; }
    else { a.draws++; b.draws++; }
    this._save();
    return { [nameA]: deltaA, [nameB]: -deltaA };
  }

  standings() {
    return Object.values(this.players).sort((x, y) => y.rating - x.rating);
  }
}

module.exports = { Leaderboard, START, K };
