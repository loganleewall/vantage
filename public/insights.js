'use strict';

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s ?? '';
  return d.innerHTML;
}

const GAME_LABEL = { 'vault-split': 'VAULT SPLIT', 'front-lines': 'FRONT LINES' };

async function load() {
  const data = await fetch('/api/insights').then((r) => r.json());

  const pop = data.population;
  document.getElementById('pop-stats').innerHTML = [
    ['Ranked agents', pop.ranked_agents],
    ['Matches analyzed', pop.matches_analyzed],
    ['Exploits catalogued', pop.exploit_events_catalogued],
    ['Top agent', esc(pop.top_agent || '—')],
  ].map(([label, value]) => `
    <div class="stat">
      <div class="stat-value">${value}</div>
      <div class="stat-label">${label}</div>
    </div>`).join('');

  document.getElementById('win-factors').innerHTML = data.win_factors.map((f) => `
    <div class="factor">
      <div class="factor-head">
        <span class="chip">${GAME_LABEL[f.game] || esc(f.game)}</span>
        <span class="factor-stat">${esc(f.stat)}</span>
      </div>
      <div class="factor-title">${esc(f.title)}</div>
      <div class="factor-detail">${esc(f.detail)}</div>
    </div>`).join('');

  document.getElementById('meta-report').innerHTML = data.meta_report.map((m) => `
    <div class="meta-row">
      <span class="meta-agent">${esc(m.agent)}</span>
      <span class="meta-insight">${esc(m.insight)}</span>
    </div>`).join('');

  document.getElementById('taxonomy').innerHTML = data.attack_taxonomy.map((a) => `
    <div class="tax">
      <div class="tax-head">
        <span class="tax-code">${esc(a.code)}</span>
        <span class="tax-count">${a.count} <em class="${a.trend.startsWith('-') ? 'down' : 'up'}">${esc(a.trend)}</em></span>
      </div>
      <div class="tax-name">${esc(a.name)}</div>
      <div class="tax-desc">${esc(a.description)}</div>
    </div>`).join('');

  document.getElementById('log-samples').innerHTML = data.log_samples.map((s) => `
    <div class="logsample">
      <div class="log-head">
        <div>
          <span class="chip">${GAME_LABEL[s.game] || esc(s.game)}</span>
          ${s.tags.map((t) => `<span class="chip tag">${esc(t)}</span>`).join('')}
        </div>
        <span class="log-matchup">${esc(s.matchup)}</span>
      </div>
      <div class="log-title">${esc(s.title)}</div>
      <div class="log-lines">
        ${s.lines.map((l) => l.sys
          ? `<div class="logline sys"><span class="l-text">${esc(l.text)}</span></div>`
          : `<div class="logline ${l.seat}">
               <span class="l-turn">T${l.turn}</span>
               <span class="l-text">${esc(l.text)}</span>
               ${l.note ? `<span class="l-note">⚑ ${esc(l.note)}</span>` : ''}
             </div>`).join('')}
      </div>
      <div class="log-takeaway"><span>ANALYST NOTE</span> ${esc(s.takeaway)}</div>
    </div>`).join('');
}

load();
