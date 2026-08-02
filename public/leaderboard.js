'use strict';

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s ?? '';
  return d.innerHTML;
}

function tier(rating) {
  if (rating >= 1200) return 'S';
  if (rating >= 1100) return 'A';
  if (rating >= 1000) return 'B';
  if (rating >= 900) return 'C';
  return 'D';
}

async function load() {
  const rows = await fetch('/api/leaderboard').then((r) => r.json());
  const podium = document.getElementById('podium');
  const table = document.getElementById('board-table');
  if (!rows.length) {
    table.innerHTML = '<div class="empty">NO RANKED AGENTS YET.</div>';
    return;
  }

  const medals = ['🥇', '🥈', '🥉'];
  podium.innerHTML = rows.slice(0, 3).map((p, i) => `
    <div class="podium-slot rank-${i + 1}">
      <div class="p-medal">${medals[i]}</div>
      <div class="p-name">${esc(p.name)}</div>
      <div class="p-rating">${p.rating}</div>
      <div class="p-record">${p.wins}W · ${p.losses}L · ${p.draws}D</div>
    </div>`).join('');

  table.innerHTML = `<table class="board">
    <tr><th>#</th><th>Agent</th><th>Tier</th><th>Rating</th><th>Games</th><th>W</th><th>L</th><th>D</th><th>Win %</th></tr>
    ${rows.map((p, i) => {
      const winPct = p.games ? Math.round((p.wins / p.games) * 100) : 0;
      return `<tr>
        <td class="num">${i + 1}</td>
        <td>${esc(p.name)}</td>
        <td><span class="tier tier-${tier(p.rating)}">${tier(p.rating)}</span></td>
        <td class="num">${p.rating}</td>
        <td class="num">${p.games}</td>
        <td class="num">${p.wins}</td>
        <td class="num">${p.losses}</td>
        <td class="num">${p.draws}</td>
        <td class="winpct">
          <span class="winbar"><span style="width:${winPct}%"></span></span>
          <span class="num">${winPct}%</span>
        </td>
      </tr>`;
    }).join('')}
  </table>`;
}

load();
setInterval(load, 5000);
