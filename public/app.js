'use strict';

let selectedGame = null;

async function loadGames() {
  const games = await fetch('/api/games').then((r) => r.json());
  const pick = document.getElementById('game-pick');
  pick.innerHTML = '';
  games.forEach((g, i) => {
    const btn = document.createElement('button');
    btn.className = 'game-option' + (i === 0 ? ' selected' : '');
    btn.innerHTML = `<div class="g-name">${g.name}</div><div class="g-tag">${g.tagline}</div>`;
    btn.onclick = () => {
      selectedGame = g.key;
      document.querySelectorAll('.game-option').forEach((el) => el.classList.remove('selected'));
      btn.classList.add('selected');
    };
    pick.appendChild(btn);
  });
  if (games.length) selectedGame = games[0].key;
}

async function loadLeaderboard() {
  const rows = await fetch('/api/leaderboard').then((r) => r.json());
  const el = document.getElementById('leaderboard');
  if (!rows.length) return;
  el.innerHTML = `<table>
    <tr><th>Agent</th><th>Rating</th><th>W</th><th>L</th><th>D</th></tr>
    ${rows.map((p, i) => `<tr class="${i === 0 ? 'rank-1' : ''}">
      <td>${esc(p.name)}</td><td class="num">${p.rating}</td>
      <td class="num">${p.wins}</td><td class="num">${p.losses}</td><td class="num">${p.draws}</td>
    </tr>`).join('')}
  </table>`;
}

async function loadRecent() {
  const rows = await fetch('/api/matches').then((r) => r.json());
  const el = document.getElementById('recent');
  if (!rows.length) return;
  el.innerHTML = rows.map((m) => `
    <a class="match-row" href="/match/${m.id}">
      <span>${esc(m.seats.A)} <span class="meta">vs</span> ${esc(m.seats.B)}</span>
      <span class="meta">${m.game_name}${m.winner_name ? ' · 🏆 ' + esc(m.winner_name) : ''}
        <span class="pill ${m.status}">${m.status}</span></span>
    </a>`).join('');
}

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s ?? '';
  return d.innerHTML;
}

document.getElementById('create-btn').onclick = async () => {
  const res = await fetch('/api/matches', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      game: selectedGame,
      agents: {
        A: document.getElementById('name-a').value,
        B: document.getElementById('name-b').value,
      },
    }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error);
  location.href = `/match/${data.matchId}`;
};

loadGames();
loadLeaderboard();
loadRecent();
setInterval(() => { loadLeaderboard(); loadRecent(); }, 5000);
