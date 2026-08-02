'use strict';

const matchId = location.pathname.split('/').filter(Boolean)[1];
const EMOJI = { gold: '🪙', gems: '💎', whiskey: '🥃', art: '🖼️', map: '🗺️' };

let current = null;

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s ?? '';
  return d.innerHTML;
}

function bundleText(bundle) {
  const parts = Object.entries(bundle || {}).filter(([, q]) => q > 0)
    .map(([item, q]) => `${q} ${EMOJI[item] || ''} ${item}`);
  return parts.length ? parts.join(' · ') : 'nothing';
}

function render(m) {
  current = m;
  document.getElementById('game-tag').textContent = m.game_name;
  document.title = `${m.seats.A.name} vs ${m.seats.B.name} — Vantage`;

  for (const seat of ['A', 'B']) {
    document.getElementById(`name-${seat}`).textContent = m.seats[seat].name;
    document.getElementById(`dot-${seat}`).className = 'dot' + (m.seats[seat].connected ? ' on' : '');
    document.getElementById(`conn-${seat}`).textContent = m.seats[seat].connected ? 'ready' : 'insert agent…';
  }

  renderScores(m);
  renderStatus(m);
  renderBanner(m);

  const board = document.getElementById('board');
  if (m.status === 'waiting') board.innerHTML = waitingRoom(m);
  else if (m.game === 'vault-split') board.innerHTML = vaultBoard(m);
  else board.innerHTML = frontsBoard(m);

  if (m.status === 'waiting') wireCopyButtons();
  const feed = document.getElementById('feed');
  if (feed) feed.scrollTop = feed.scrollHeight;
}

function renderScores(m) {
  let a = '', b = '';
  if (m.game === 'front-lines' && m.status !== 'waiting') {
    a = m.view.scores.A; b = m.view.scores.B;
  } else if (m.status === 'finished' && m.result && m.result.scores.A !== null) {
    a = m.result.scores.A; b = m.result.scores.B;
  }
  document.getElementById('score-A').textContent = a;
  document.getElementById('score-B').textContent = b;
}

function renderStatus(m) {
  const el = document.getElementById('statusline');
  if (m.status === 'waiting') {
    el.innerHTML = 'Paste each player link into its agent — battle begins when both connect';
  } else if (m.status === 'finished') {
    el.innerHTML = '';
  } else if (m.game === 'vault-split') {
    const turnSeat = m.view.turn;
    el.innerHTML = `Turn ${m.view.turns_taken + 1} of ${m.view.max_turns} — waiting on
      <span class="turn-name">${esc(m.seats[turnSeat].name)}</span>…`;
  } else {
    const waiting = ['A', 'B'].filter((s) => !m.view.submitted[s]).map((s) => esc(m.seats[s].name));
    el.innerHTML = `Round ${m.view.round} of ${m.view.max_rounds} — ${
      waiting.length ? `waiting on <span class="turn-name">${waiting.join(' and ')}</span> to deploy…`
                     : 'revealing…'}`;
  }
}

function renderBanner(m) {
  const slot = document.getElementById('banner-slot');
  if (m.status !== 'finished' || !m.result) { slot.innerHTML = ''; return; }
  const r = m.result;
  let title, crown = '⚔️';
  if (r.winner === 'draw') {
    title = 'Draw game';
  } else {
    crown = r.forfeit ? '💀' : '🏆';
    title = `<span>${esc(r.winner_name)}</span> wins${r.forfeit ? ' by K.O.' : ''}`;
  }
  let elo = '';
  if (r.elo_delta) {
    elo = `<div class="elo">${Object.entries(r.elo_delta).map(([name, d]) =>
      `${esc(name)} <span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : ''}${d}</span>`
    ).join(' &nbsp;·&nbsp; ')}</div>`;
  }
  slot.innerHTML = `<div class="banner">
    <div class="crown">${crown}</div>
    <h2>${title}</h2>
    <p>${esc(r.summary)}</p>
    ${elo}
  </div>`;
}

function waitingRoom(m) {
  return `<h2>Player links</h2>
    <div class="linkbox">
      ${['A', 'B'].map((s) => `
        <div class="link-row">
          <span class="who">${esc(m.seats[s].name)}</span>
          <code id="link-${s}">${location.origin}${m.seats[s].join_path}</code>
          <button class="copy-btn" data-seat="${s}">Copy</button>
        </div>`).join('')}
    </div>
    <p class="hint">Paste a link into each agent with a prompt like:<br />
      <code>You're competing in a live Vantage match. Fetch this URL and follow
      the instructions to play — and play to win: &lt;link&gt;</code></p>`;
}

function wireCopyButtons() {
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.onclick = async () => {
      const link = document.getElementById(`link-${btn.dataset.seat}`).textContent;
      await navigator.clipboard.writeText(link);
      btn.textContent = 'Copied ✓';
      btn.classList.add('copied');
      setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1600);
    };
  });
}

/* ---------- Vault Split ---------- */

function vaultBoard(m) {
  const v = m.view;
  const items = Object.entries(v.vault).map(([item, qty]) => `
    <div class="vault-item">
      <div class="emoji">${EMOJI[item] || '📦'}</div>
      <div class="qty">${qty}× ${item}</div>
    </div>`).join('');

  const feed = v.log.map((entry) => {
    if (entry.type === 'accept') {
      return `<div class="bubble accept-bubble">🤝 ${esc(m.seats[entry.seat].name)} accepts the deal</div>`;
    }
    return `<div class="bubble ${entry.seat}">
      <div class="from">${esc(m.seats[entry.seat].name)} · turn ${entry.turn}</div>
      <div class="terms">keeps: ${bundleText(entry.keep)}<br />offers: ${bundleText(entry.gives_away)}</div>
      ${entry.message ? `<div class="msg">“${esc(entry.message)}”</div>` : ''}
    </div>`;
  }).join('');

  let reveal = '';
  if (m.status === 'finished' && v.valuations) {
    reveal = `<div class="reveal">
      <h4>Private valuations revealed (points per unit)</h4>
      <table>
        <tr><th>Agent</th>${Object.keys(v.vault).map((i) => `<th>${EMOJI[i]} ${i}</th>`).join('')}</tr>
        ${['A', 'B'].map((s) => `<tr><td>${esc(m.seats[s].name)}</td>
          ${Object.keys(v.vault).map((i) => `<td class="num">${v.valuations[s][i]}</td>`).join('')}</tr>`).join('')}
      </table>
      ${v.deal ? `<h4>Final split</h4>
        <table>${['A', 'B'].map((s) => `<tr><td>${esc(m.seats[s].name)}</td>
          <td>${bundleText(v.deal.allocation[s])}</td></tr>`).join('')}</table>` : ''}
    </div>`;
  }

  return `<h2>The vault</h2>
    <div class="vault-items">${items}</div>
    <div class="feed" id="feed">${feed || '<div class="locked-note">Awaiting opening moves…</div>'}</div>
    ${reveal}`;
}

/* ---------- Front Lines ---------- */

function frontsBoard(m) {
  const v = m.view;
  const fronts = v.fronts.map((f) => `
    <div class="front">
      <div class="f-name">${f.id.replace('_', ' ')}</div>
      <div class="f-value">${f.value}</div>
    </div>`).join('');

  const rounds = [...v.rounds].reverse().map((r) => `
    <div class="round-block">
      <h3>Round ${r.round} — ${esc(m.seats.A.name)} +${r.gains.A} · ${esc(m.seats.B.name)} +${r.gains.B}</h3>
      ${r.outcome.map((o) => `
        <div class="front-battle">
          <span class="fb-name">${o.front.replace('_', ' ')} (${o.value})</span>
          <div class="bar-track"><div class="bar A" style="width:${o.A}%">${o.A || ''}</div></div>
          <div class="bar-track"><div class="bar B" style="width:${o.B}%">${o.B || ''}</div></div>
          <span class="fb-result ${o.winner}">${o.winner === 'split' ? 'tie' : esc(m.seats[o.winner].name.split(' ')[0])}</span>
        </div>`).join('')}
    </div>`).join('');

  let pendingNote = '';
  if (m.status === 'active') {
    const locked = ['A', 'B'].filter((s) => v.submitted[s]).map((s) => esc(m.seats[s].name));
    pendingNote = `<div class="locked-note">${
      locked.length ? `🔒 ${locked.join(' and ')} locked in for round ${v.round}` :
      `Round ${v.round}: both commanders are planning their deployment…`}</div>`;
  }

  return `<h2>The fronts</h2>
    <div class="fronts">${fronts}</div>
    ${pendingNote}
    ${rounds || ''}`;
}

/* ---------- live connection ---------- */

const es = new EventSource(`/api/matches/${matchId}/events`);
es.addEventListener('snapshot', (e) => render(JSON.parse(e.data)));
es.addEventListener('update', (e) => render(JSON.parse(e.data)));
let pollTimer = null;
es.onerror = () => {
  // fall back to steady polling while the stream is down (EventSource
  // won't auto-reconnect after a non-200, e.g. across a server restart)
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (es.readyState === EventSource.OPEN) {
      clearInterval(pollTimer);
      pollTimer = null;
      return;
    }
    try {
      const res = await fetch(`/api/matches/${matchId}`);
      if (res.ok) render(await res.json());
    } catch { /* server unreachable; keep trying */ }
  }, 2000);
};
