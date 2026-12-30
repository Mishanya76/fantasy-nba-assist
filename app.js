/* ============================================================
   DraftAssist — ассистент драфта фэнтези НБА (9-кат, 16 команд)
   ============================================================ */

const TEAMS = 16;
const TEAM_SIZES = [8, 10, 12, 14, 16]; // максимум 16 команд
const ROSTER = 11;
/* Допустимые размеры ростера. Реальный максимум зависит от числа команд
   и размера пула — см. rosterCap(). */
const ROSTER_SIZES = [8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20];
const CSV_SEP = ';';

const CATEGORIES = [
  { key: 'PTS',  label: 'PTS',  pos: true  },
  { key: 'TREB', label: 'REB',  pos: true  },
  { key: 'AST',  label: 'AST',  pos: true  },
  { key: 'STL',  label: 'STL',  pos: true  },
  { key: 'BLK',  label: 'BLK',  pos: true  },
  { key: '3PM',  label: '3PM',  pos: true  },
  { key: 'FG%',  label: 'FG%',  pos: true  },
  { key: 'FT%',  label: 'FT%',  pos: true  },
  { key: 'TO',   label: 'TO',   pos: false },
];

const pctCat = (c) => c === 'FG%' || c === 'FT%';

const ORIGINAL_CSV = (window.PLAYERS_CSV || '');

/* ---------- CSV ---------- */
function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const header = lines[0].split(CSV_SEP).map((s) => s.trim());
  return lines.slice(1).map((line) => {
    const parts = line.split(CSV_SEP);
    const row = {};
    header.forEach((h, i) => { row[h] = (parts[i] || '').trim(); });
    return row;
  });
}

/* ---------- Z-score engine ---------- */
function num(s) {
  const t = String(s || '').trim();
  if (!t) return NaN;
  return parseFloat(t.replace(',', '.'));
}

function cleanName(n) {
  let name = String(n || '').trim();
  name = name.replace(/\s*,\s*$/, '');
  name = name.replace(/([A-Z]),(?=\s*[A-Z])/g, '$1.');
  name = name.replace('Alperen Seng?n', 'Alperen Sengün');
  name = name.replace('Moussa Diabat?', 'Moussa Diabaté');
  return name;
}

function statOf(vals) {
  const mean = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
  const std = Math.sqrt(
    vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (vals.length || 1)
  ) || 1;
  return { mean, std };
}

/*
 * Проценты считаются с весами по попыткам, как у Hashtag Basketball:
 * FG% вклад = FGM - FGA * (средний FG% по лиге). Так игрок с 10 точными
 * из 12 бросает важнее, чем игрок с 1 из 2 (50%), хотя % одинаковый.
 */
function computeZ(rows) {
  let sumFGM = 0, sumFGA = 0, sumFTM = 0, sumFTA = 0;
  rows.forEach((r) => {
    sumFGM += r._fgm || 0;
    sumFGA += r._fga || 0;
    sumFTM += r._ftm || 0;
    sumFTA += r._fta || 0;
  });
  const leagueFG = sumFGA ? sumFGM / sumFGA : 0;
  const leagueFT = sumFTA ? sumFTM / sumFTA : 0;
  rows.forEach((r) => {
    r._fgMetric = r._fga ? (r._fgm - r._fga * leagueFG) : 0;
    r._ftMetric = r._fta ? (r._ftm - r._fta * leagueFT) : 0;
  });

  const simpleCats = CATEGORIES.filter((c) => c.key !== 'FG%' && c.key !== 'FT%');
  const stats = simpleCats.map((cat) => {
    const vals = rows.map((r) => num(r[cat.key])).filter((v) => !isNaN(v));
    return { cat, ...statOf(vals) };
  });
  const stFG = statOf(rows.map((r) => r._fgMetric));
  const stFT = statOf(rows.map((r) => r._ftMetric));

  rows.forEach((r) => {
    r.z = {};
    r.ztotal = 0;
    stats.forEach(({ cat, mean, std }) => {
      const v = num(r[cat.key]);
      const z = isNaN(v) ? 0 : (v - mean) / std;
      r.z[cat.key] = cat.pos ? z : -z;
      r.ztotal += r.z[cat.key];
    });
    const zfg = (r._fgMetric - stFG.mean) / stFG.std;
    r.z['FG%'] = zfg;
    r.ztotal += zfg;
    const zft = (r._ftMetric - stFT.mean) / stFT.std;
    r.z['FT%'] = zft;
    r.ztotal += zft;
  });

  rows.sort((a, b) => b.ztotal - a.ztotal);
  rows.forEach((r, i) => { r.rank = i + 1; });
}

function fmt(v, cat) {
  if (v == null || isNaN(v)) return '';
  if (pctCat(cat)) return (v * 100).toFixed(1) + '%';
  return v.toFixed(1);
}

function catLabel(key) {
  const c = CATEGORIES.find((x) => x.key === key);
  return c ? c.label : key;
}

/* ---------- Пант: Z-score без одной категории ----------
   Нужен только для оценки игроков на рынке — на матч-ап, сводку и ростеры
   не влияет: Z игрока в таблице и подсказках считается без выбранной категории.
*/
function puntCat() {
  const el = $('punt-cat');
  return (el && el.value) || '';
}

function zNoPunt(p) {
  const c = puntCat();
  return c ? p.ztotal - (p.z[c] || 0) : p.ztotal;
}

/* ---------- State ---------- */
const state = {
  myTeam: 1,
  target: 1,
  myName: '',
  tnames: [],     // 16 имён команд текущей лиги
  players: [],
  picks: {},      // player name -> team number
  log: [],        // {name, team}
  swaps: [],      // {a, b, ta, tb} — журнал замен после драфта (ta/tb: 0 = пул)
  sortKey: 'ztotal',
  sortDir: -1,
  punt: '',       // категория, исключённая из Z (только оценка на рынке)
};

let manualOrder = [];   // ручной порядок игроков (имена)
let swapMode = false;   // режим «Замены»: клики по игрокам = замена вместо забора
let swapSel = null;     // первый клик: игрок, которого убирают/меняют
let swapMsg = '';       // последнее сообщение режима замен

function readLS(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); }
  catch (e) { return null; }
}

function writeLS(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
}

/* ---------- Leagues ---------- */
const LEAGUES_MAX = 4;
let leagues = [];
let activeLg = 0;
let ready = false;

/* Размер лиги (число команд и игроков в ростере) — свой для каждой лиги */
function leagueTeams() {
  const s = (lg() && lg().size) || TEAMS;
  return TEAM_SIZES.indexOf(s) >= 0 ? s : TEAMS;
}

function leagueRoster() {
  const cap = rosterCap();
  const s = (lg() && lg().roster) || ROSTER;
  const fallback = Math.min(ROSTER, cap);
  return Math.min(ROSTER_SIZES.indexOf(s) >= 0 ? s : fallback, cap);
}

/* Сколько игроков в пуле — от этого зависит лимит ростера */
function poolCount() {
  return (state.players && state.players.length) || 0;
}

/* Максимальный ростер при T командах: пул делится на команды, результат
   округляется вниз до допустимого размера. Для пула из 200 игроков:
   16 команд → 12, 14 → 14, 12 → 16 (значит, при 12 командах доступны 13). */
function rosterCap(teams) {
  const T = teams || leagueTeams();
  const pool = poolCount();
  const max = ROSTER_SIZES[ROSTER_SIZES.length - 1];
  if (!T || !pool) return max;
  const fits = Math.floor(pool / T);
  let cap = ROSTER_SIZES[0];
  ROSTER_SIZES.forEach((n) => { if (n <= fits) cap = n; });
  return Math.min(cap, max);
}

/* Варианты селекта «в ростере» под число команд */
function rosterOptions(teams) {
  const cap = rosterCap(teams);
  return ROSTER_SIZES.filter((n) => n <= cap);
}

function defaultLeague(i) {
  return {
    name: 'Лига ' + (i + 1),
    size: TEAMS,
    roster: ROSTER,
    myTeam: 1,
    target: 1,
    myName: '',
    tnames: [],
    picks: {},
    log: [],
    swaps: [],
    order: [],
    punt: '',
    week: { n: 1, games: {} },
    facts: { n: 1, b: 0, day: 0, days: {}, rem: {} },
  };
}

function normTnames(l) {
  const arr = [];
  for (let i = 0; i < TEAMS; i++) arr[i] = ((l.tnames && l.tnames[i]) || '');
  if (l.myName && !arr[l.myTeam - 1]) arr[l.myTeam - 1] = l.myName;
  return arr;
}

/* Приводим лигу к допустимым настройкам и обрезаем лишние пики */
function trimLeaguePicks(l) {
  if (!Array.isArray(l.log) || !l.log.length) return;
  const perTeam = {};
  l.log = l.log.filter((x) => {
    if (x.team > l.size) { delete l.picks[x.name]; return false; }
    perTeam[x.team] = (perTeam[x.team] || 0) + 1;
    if (perTeam[x.team] > l.roster) { delete l.picks[x.name]; return false; }
    return true;
  });
}

function normalizeLeague(l) {
  if (!l) return l;
  const maxTeams = TEAM_SIZES[TEAM_SIZES.length - 1];
  const maxRoster = ROSTER_SIZES[ROSTER_SIZES.length - 1];
  if (!l.picks) l.picks = {};
  if (!Array.isArray(l.log)) l.log = [];
  if (TEAM_SIZES.indexOf(l.size) < 0) l.size = l.size > maxTeams ? maxTeams : TEAMS;
  const cap = rosterCap(l.size);
  if (ROSTER_SIZES.indexOf(l.roster) < 0) l.roster = l.roster > maxRoster ? maxRoster : ROSTER;
  l.roster = Math.min(l.roster, cap);
  trimLeaguePicks(l);
  return l;
}

function loadLeagues() {
  const saved = readLS('fa_leagues');
  if (Array.isArray(saved) && saved.length) {
    leagues = saved;
  } else {
    leagues = [defaultLeague(0), defaultLeague(1), defaultLeague(2)];
  }
  leagues.forEach((l) => {
    if (!l.log) l.log = [];
    if (!l.picks) l.picks = {};
    if (!Array.isArray(l.swaps)) l.swaps = [];
    if (!l.week) l.week = { n: 1, games: {} };
    if (!l.facts || typeof l.facts !== 'object') l.facts = { n: 1, b: 0, day: 0, days: {}, rem: {} };
    if (!l.facts.days || typeof l.facts.days !== 'object') l.facts.days = {};
    if (!l.facts.rem || typeof l.facts.rem !== 'object') l.facts.rem = {};
    delete l.facts.remT;
    // старый формат «по игрокам»: ключи внутри дня — имена; новый — номера команд
    Object.keys(l.facts.days).forEach((iso) => {
      const d = l.facts.days[iso];
      if (!d || typeof d !== 'object') { delete l.facts.days[iso]; return; }
      Object.keys(d).forEach((k) => { if (!/^\d+$/.test(k)) delete d[k]; });
      if (!Object.keys(d).length) delete l.facts.days[iso];
    });
    if (!l.order) l.order = [];
    if (!l.punt) l.punt = '';
    normalizeLeague(l);
    if (!l.name) l.name = 'Лига ' + (leagues.indexOf(l) + 1);
    l.tnames = normTnames(l);
  });
  const savedActive = readLS('fa_activeLg');
  if (typeof savedActive === 'number' && savedActive >= 0 && savedActive < leagues.length) activeLg = savedActive;
  else activeLg = 0;
}

function lg() { return leagues[activeLg]; }

function persistCurrent() {
  if (!ready) return;
  const l = lg();
  l.myTeam = state.myTeam;
  l.target = state.target;
  l.myName = state.myName;
  l.tnames = state.tnames;
  l.picks = state.picks;
  l.log = state.log;
  l.swaps = state.swaps;
  l.order = manualOrder;
  l.punt = state.punt;
  l.week = week;
  l.facts = facts;
  writeLS('fa_leagues', leagues);
}

function renderLeaguesUI() {
  const chips = $('league-chips');
  chips.innerHTML = '';
  leagues.forEach((l, i) => {
    const chip = document.createElement('button');
    chip.className = 'league-chip' + (i === activeLg ? ' active' : '');
    chip.textContent = l.name;
    chip.title = 'Лига ' + (i + 1) + ' · ' + (l.size || TEAMS) + ' команд';
    chip.addEventListener('click', () => { if (i !== activeLg) restoreLeague(i); });
    chips.appendChild(chip);
  });
  $('league-name').value = lg().name;
  $('team-size').value = String(leagueTeams());
  syncRosterOptions();
  const addBtn = $('league-add');
  const delBtn = $('league-del');
  addBtn.disabled = leagues.length >= LEAGUES_MAX;
  delBtn.disabled = leagues.length <= 1;
}

/* Селекты команд строятся под размер текущей лиги и показывают её названия */
function syncTeamSelects() {
  const T = leagueTeams();
  const ids = [['my-team', state.myTeam], ['target-team', state.target],
    ['mv-team-a', null], ['mv-team-b', null], ['fw-team-b', null]];
  ids.forEach(([id, want]) => {
    const sel = $(id);
    if (!sel) return;
    const cur = want != null ? want : (parseInt(sel.value, 10) || 0);
    sel.innerHTML = '';
    for (let n = 1; n <= T; n++) {
      const o = document.createElement('option');
      o.value = String(n);
      o.textContent = teamName(n);
      sel.appendChild(o);
    }
    sel.value = String(Math.min(Math.max(cur || 1, 1), T));
  });
  const a = $('mv-team-a');
  const b = $('mv-team-b');
  if (T > 1 && a.value === b.value) {
    b.value = String(+a.value >= T ? +a.value - 1 : +a.value + 1);
  }
}

/* Селект «в ростере» пересобирается под число команд. При 12 командах
   и пуле из 200 игроков доступны 12–16 игроков. */
function syncRosterOptions() {
  const sel = $('roster-size');
  if (!sel) return;
  const opts = rosterOptions(leagueTeams());
  const cur = leagueRoster();
  sel.innerHTML = '';
  opts.forEach((n) => {
    const o = document.createElement('option');
    o.value = String(n);
    o.textContent = String(n);
    sel.appendChild(o);
  });
  if (opts.indexOf(cur) < 0) {
    const o = document.createElement('option');
    o.value = String(cur);
    o.textContent = String(cur);
    sel.appendChild(o);
  }
  sel.value = String(cur);
}

function renderLeagueSizeWarn() {
  const need = leagueTeams() * leagueRoster();
  const pool = state.players.length;
  const el = $('league-warn');
  el.textContent = need > pool ? pool + ' игроков на ' + need + ' мест' : '';
  el.title = need > pool
    ? 'Игроков в пуле не хватит на все ростеры: ' + need + ' мест при ' + pool + ' игроках. Уменьши число команд или игроков в ростере, либо добавь игроков в CSV.'
    : '';
}

function restoreLeague(idx) {
  persistCurrent();
  activeLg = idx;
  writeLS('fa_activeLg', activeLg);
  const l = normalizeLeague(lg());
  const T = leagueTeams();
  state.myTeam = Math.min(l.myTeam || 1, T);
  state.target = Math.min(l.target || state.myTeam, T);
  state.myName = l.myName || '';
  state.tnames = normTnames(l);
  state.picks = {};
  state.log = [];
  Object.assign(state.picks, l.picks || {});
  state.log = (l.log || []).slice();
  state.swaps = (l.swaps || []).slice();
  swapMode = false;
  swapSel = null;
  swapMsg = '';
  state.punt = l.punt || '';
  manualOrder = (l.order && l.order.length) ? l.order.slice() : state.players.map((p) => p._name);
  week = l.week ? { n: l.week.n || 1, games: l.week.games || {} } : { n: 1, games: {} };
  fillWeekFromCalendar(week.n, false);
  facts = (l.facts && typeof l.facts === 'object') ? {
    n: l.facts.n || 1,
    b: l.facts.b || 0,
    day: typeof l.facts.day === 'number' ? l.facts.day : 0,
    days: l.facts.days || {},
    rem: l.facts.rem || {},
  } : { n: 1, b: 0, day: 0, days: {}, rem: {} };
  $('my-name').value = state.myName;
  const mvA = $('mv-team-a');
  const mvB = $('mv-team-b');
  if (mvA && mvB) {
    mvA.value = String(state.myTeam);
    mvB.value = state.myTeam >= T ? String(T - 1) : String(state.myTeam + 1);
  }
  $('punt-cat').value = state.punt;
  ready = true;
  renderLeaguesUI();
  renderAll();
  persistCurrent(); // игры недели, подставленные из календаря, сразу сохраняем
}

function initManualOrder(names) {
  const saved = readLS('fa_order');
  manualOrder = Array.isArray(saved) ? saved.filter((n) => names.includes(n)) : [];
  names.forEach((n) => { if (!manualOrder.includes(n)) manualOrder.push(n); });
}

function isManual() {
  const el = $('manual-order');
  return !!el && el.checked;
}

function orderedPlayers() {
  const byName = {};
  state.players.forEach((p) => { byName[p._name] = p; });
  const known = {};
  const ordered = [];
  manualOrder.forEach((n) => {
    const p = byName[n];
    if (p) { ordered.push(p); known[p._name] = true; }
  });
  state.players.forEach((p) => { if (!known[p._name]) ordered.push(p); });
  return ordered;
}

function reorderManual(fromIdx, toIdx) {
  if (fromIdx === toIdx || toIdx < 0 || toIdx >= manualOrder.length) return;
  const item = manualOrder.splice(fromIdx, 1)[0];
  manualOrder.splice(toIdx, 0, item);
  writeLS('fa_order', manualOrder);
  renderTable();
}

function setAllGames(g) {
  state.players.forEach((p) => { week.games[p._name] = g; });
  saveWeek();
  renderSched();
  if (!$('tab-matchup').hidden) renderMatchup();
}

function teamName(n) {
  const t = state.tnames && state.tnames[n - 1];
  if (t && t.trim()) return t.trim();
  if (n === state.myTeam && state.myName) return state.myName;
  return 'Команда ' + n;
}

function snakeOrder() {
  const total = state.log.length;
  const T = leagueTeams();
  const round = Math.floor(total / T) + 1;
  const posInRound = (total % T) + 1;
  const team = round % 2 === 1 ? posInRound : T + 1 - posInRound;
  return { round, posInRound, team };
}

function myRoster() {
  return state.players.filter((p) => state.picks[p._name] === state.myTeam);
}

function catSum(catKey) {
  return myRoster().reduce((s, p) => s + (p.z[catKey] || 0), 0);
}

/* ---------- DOM refs ---------- */
const $ = (id) => document.getElementById(id);

/* ---------- Render ---------- */
function renderAll() {
  syncTeamSelects();
  renderTeams();
  renderTable();
  renderRoster();
  renderBars();
  renderLog();
  renderCounters();
  renderRecommendations();
  renderLeagueSizeWarn();
  renderSwapHint();
  if (!$('tab-standings').hidden) renderStandings();
  if (!$('tab-facts').hidden) renderFacts();
  persistCurrent();
}

function renderTeams() {
  const el = $('teams');
  el.innerHTML = '';
  const T = leagueTeams();
  const cap = leagueRoster();
  el.style.gridTemplateColumns = 'repeat(' + Math.min(T, 8) + ', 1fr)';
  for (let n = 1; n <= T; n++) {
    const count = Object.values(state.picks).filter((t) => t === n).length;
    const chip = document.createElement('button');
    chip.className = 'team-chip';
    if (n === state.target) chip.classList.add('is-target');
    if (n === state.myTeam) chip.classList.add('is-mine');
    if (count >= cap) chip.classList.add('is-full');
    chip.title = 'Забирать в «' + teamName(n) + '»';
    chip.innerHTML =
      '<span class="t-name">' + esc(teamName(n)) + '</span>' +
      '<span class="t-count">' + count + ' / ' + cap + '</span>';
    chip.addEventListener('click', () => {
      state.target = n;
      $('target-team').value = String(n);
      renderAll();
    });
    el.appendChild(chip);
  }
  $('team-panel-title').textContent = 'Состав: ' + teamName(state.myTeam);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[m]));
}

function buildTableRows() {
  const q = ($('search').value || '').trim().toLowerCase();
  const showTaken = $('show-taken').checked;
  const manual = isManual();
  let base = manual ? orderedPlayers() : state.players;
  let rows = base.filter((p) => {
    if (state.picks[p._name] && !showTaken && !swapMode) return false;
    return !q || p._name.toLowerCase().includes(q);
  });
  if (!manual) {
    rows.sort((a, b) => {
      const isName = state.sortKey === 'name';
      if (isName) return a._name.localeCompare(b._name) * state.sortDir * -1;
      if (state.sortKey === 'zpunt') return (zNoPunt(a) - zNoPunt(b)) * state.sortDir;
      return (a['_num_' + state.sortKey] - b['_num_' + state.sortKey]) * state.sortDir;
    });
  }
  return rows;
}

function updatePuntNote() {
  const c = puntCat();
  $('punt-note').textContent = c
    ? 'Z считается без ' + catLabel(c) + ' — только подсказка, матч-ап и сводка не меняются'
    : '';
}

function renderTable() {
  const wrap = $('table-wrap');
  const manual = isManual();
  const punt = puntCat();
  updatePuntNote();
  const headCols = [['name', 'Игрок']]
    .concat(CATEGORIES.map((c) => [c.key, c.label]))
    .concat([['ztotal', 'Z']]);
  if (punt) headCols.push(['zpunt', 'Z без ' + catLabel(punt)]);
  const head = headCols.map(([key, label]) => {
    const arrow = state.sortKey === key ? (state.sortDir === -1 ? ' ↓' : ' ↑') : '';
    const cls = key === punt ? ' class="punt-col"' : '';
    return '<th data-key="' + key + '"' + cls + '>' + label + arrow + '</th>';
  }).join('');

  const hdr = manual
    ? '<tr><th></th><th>#</th>' + head + '<th></th></tr>'
    : '<tr><th>#</th>' + head + '<th></th></tr>';

  const rows = buildTableRows();
  let body = '';
  rows.forEach((p) => {
    const takenBy = state.picks[p._name];
    const taken = !!takenBy;
    const zcls = p.ztotal > 1 ? 'z-good' : p.ztotal < -1 ? 'z-bad' : 'z-mid';
    const grip = manual
      ? '<td class="grip" draggable="true" title="Перетащи">⠿</td>'
      : '';
    const cells = grip +
      '<td class="rank">' + p.rank + '</td>' +
      '<td>' +
        esc(p._name) +
        (taken ? ' <span class="taken-tag">· ' + esc(teamName(takenBy)) + '</span>' : '') +
      '</td>' +
      CATEGORIES.map((c) => {
        const v = num(p[c.key]);
        const cls = c.key === punt ? ' class="punt-col"' : '';
        return '<td' + cls + '>' + (isNaN(v) ? '—' : fmt(v, c.key)) + '</td>';
      }).join('') +
      '<td><span class="z-badge ' + zcls + '">' + p.ztotal.toFixed(2) + '</span></td>' +
      (punt
        ? '<td><span class="z-badge z-punt">' + zNoPunt(p).toFixed(2) + '</span></td>'
        : '');

    const act = swapMode
      ? ''
      : taken
        ? '<button class="pick-btn" disabled>забран</button>'
        : '<button class="pick-btn" data-pick="' + esc(p._name) + '">Забрать → ' + state.target + '</button>';

    const rowCls = (taken ? 'taken' : '') +
      (swapMode ? ' is-swap' : '') +
      (swapMode && p._name === swapSel ? ' is-swap-sel' : '');
    const swapAttr = swapMode ? ' data-swap="' + esc(p._name) + '"' : '';

    body += '<tr class="' + rowCls + '"' + swapAttr + (manual ? ' draggable="true"' : '') + '>' +
      cells +
      '<td>' + act + '</td></tr>';
  });

  const avail = Object.values(state.picks).filter(Boolean).length;
  $('available-count').textContent = rows.filter((r) => !state.picks[r._name]).length;

  wrap.innerHTML =
    '<table class="players"><thead>' + hdr + '</thead>' +
    '<tbody>' + (body || '<tr><td colspan="' + (headCols.length + 2 + (manual ? 1 : 0)) + '" style="padding:24px;color:#8b93a9">Никого не найдено</td></tr>') +
    '</tbody></table>';

  wrap.querySelectorAll('th').forEach((th) => {
    th.addEventListener('click', () => {
      if (isManual()) return;
      const k = th.dataset.key;
      if (!k) return;
      if (state.sortKey === k) state.sortDir *= -1;
      else { state.sortKey = k; state.sortDir = -1; }
      renderTable();
    });
  });

  wrap.querySelectorAll('[data-pick]').forEach((btn) => {
    btn.addEventListener('click', () => assign(btn.dataset.pick, state.target));
  });

  if (swapMode) {
    wrap.querySelectorAll('[data-swap]').forEach((tr) => {
      tr.addEventListener('click', () => selectSwap(tr.dataset.swap));
    });
  }

  if (manual && !swapMode) bindDrag(wrap);
}

function bindDrag(wrap) {
  const tbody = wrap.querySelector('tbody');
  if (!tbody) return;
  tbody.querySelectorAll('tr').forEach((tr, i) => {
    tr.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', String(i));
      e.dataTransfer.effectAllowed = 'move';
      setTimeout(() => tr.classList.add('dragging'), 0);
    });
    tr.addEventListener('dragover', (e) => { e.preventDefault(); });
    tr.addEventListener('drop', (e) => {
      e.preventDefault();
      reorderManual(parseInt(e.dataTransfer.getData('text/plain'), 10) || 0, i);
    });
    tr.addEventListener('dragend', () => tr.classList.remove('dragging'));
  });
}

function renderRoster() {
  const el = $('roster');
  const roster = myRoster().slice().sort((a, b) => b.ztotal - a.ztotal);
  if (!roster.length) {
    el.innerHTML = '<div class="roster-empty">Пока пусто. Забирай игроков на рынке — они появятся здесь.</div>';
    return;
  }
  el.innerHTML = roster.map((p) => {
    const bar = '<span class="r-bars">' +
      CATEGORIES.map((c) => '<span class="r-bar' + (p.z[c.key] > 0 ? ' on' : '') + '"></span>').join('') +
      '</span>';
    const cls = 'roster-item' +
      (swapMode ? ' is-swap' : '') +
      (swapMode && p._name === swapSel ? ' is-swap-sel' : '');
    return '<div class="' + cls + '" data-name="' + esc(p._name) + '"' +
      (swapMode ? ' title="Клик — выбрать для замены"' : '') + '>' +
      '<span class="r-rank">#' + p.rank + '</span>' +
      '<span class="r-name">' + esc(p._name) + '</span>' +
      bar +
      '<span class="r-z" style="color:' + (p.ztotal > 0 ? 'var(--green)' : 'var(--red)') + '">' +
        p.ztotal.toFixed(1) +
      '</span></div>';
  }).join('');
}

function renderBars() {
  const el = $('catbars');
  const sums = CATEGORIES.map((c) => ({ cat: c, v: catSum(c.key) }));
  const maxAbs = Math.max(1, ...sums.map((s) => Math.abs(s.v)));
  el.innerHTML = sums.map(({ cat, v }) => {
    const pct = Math.min(50, (Math.abs(v) / maxAbs) * 50);
    const fill = v >= 0
      ? '<div class="cb-fill pos" style="width:' + pct + '%"></div>'
      : '<div class="cb-fill neg" style="width:' + pct + '%"></div>';
    return '<div class="catbar">' +
      '<span class="cb-label">' + cat.label + '</span>' +
      '<span class="cb-track">' + fill + '<span class="cb-zero"></span></span>' +
      '<span class="cb-val">' + (v >= 0 ? '+' : '') + v.toFixed(2) + '</span>' +
      '</div>';
  }).join('');
}

function renderLog() {
  const el = $('log');
  if (!state.log.length) {
    el.innerHTML = '<div class="log-empty">Пиков пока нет.</div>';
    return;
  }
  el.innerHTML = state.log.map((l, i) => {
    const idx = state.log.length - i;
    return '<div class="log-item">' +
      '<span class="l-team">' + idx + '.</span>' +
      '<span>' + (l.team === state.myTeam ? '🏠 ' : '') + esc(teamName(l.team)) + '</span>' +
      '<span>— ' + esc(l.name) + '</span></div>';
  }).join('');
}

function renderCounters() {
  const el = $('counters');
  const taken = state.log.length;
  const T = leagueTeams();
  const cap = leagueRoster();
  const { round, posInRound, team } = snakeOrder();
  const myCount = myRoster().length;
  const pool = state.players.length - taken;
  let html =
    '<span>Пиков сделано: <b>' + taken + '</b></span>' +
    '<span>Игроков в пуле: <b>' + pool + '</b></span>' +
    '<span>Раунд <b>' + round + '</b> · ход <b>' + posInRound + '</b> → забирает <b>Команда ' + team + '</b></span>' +
    '<span>Моя команда: <b>' + myCount + ' / ' + cap + '</b></span>';
  if (myCount >= cap) {
    html = '<div class="end-banner" style="width:100%">Ростер укомплектован (' + cap + ' из ' + cap + ').</div>' + html;
  } else if (taken >= T * cap) {
    html = '<div class="end-banner" style="width:100%">Весь драфт завершён — все ростеры заполнены.</div>' + html;
  } else if (pool <= 0) {
    html = '<div class="end-banner" style="width:100%">Пул игроков исчерпан, а ростеры не заполнены.</div>' + html;
  }
  el.innerHTML = html;
}

function renderRecommendations() {
  const avail = state.players
    .filter((p) => !state.picks[p._name])
    .slice(0, 3);
  const card = $('recommendation').querySelector('.recommend-value');
  if (!avail.length) {
    card.innerHTML = 'Пул пуст';
    return;
  }
  const c = puntCat();
  card.innerHTML = avail.map((p, i) =>
    '<div>' + esc(p._name) + ' · Z <b style="color:var(--accent)">' + p.ztotal.toFixed(1) + '</b>' +
      (c ? ' <span style="color:var(--green)">→ ' + zNoPunt(p).toFixed(1) + ' без ' + catLabel(c) + '</span>' : '') +
      (i === 0 ? ' <span style="color:var(--amber)">← лучший</span>' : '') +
    '</div>'
  ).join('');
}

/* ---------- Actions ---------- */
function assign(name, team) {
  if (state.picks[name]) return;
  const cap = leagueRoster();
  const count = Object.values(state.picks).filter((t) => t === team).length;
  if (count >= cap) {
    alert('У команды ' + teamName(team) + ' уже ' + cap + ' игроков.');
    return;
  }
  state.picks[name] = team;
  state.log.push({ name, team });
  renderAll();
}

function undo() {
  const last = state.log.pop();
  if (last) { delete state.picks[last.name]; renderAll(); }
}

/* ---------- Замены после драфта ----------
   Режим «⇄ Замены»: первый клик — игрок, которого убирают/меняют,
   второй — кем заменить. Два занятых меняются командами, свободный
   агент занимает место в ростере. История пиков и драфт-борд не меняются.
*/
function toggleSwapMode() {
  swapMode = !swapMode;
  swapSel = null;
  swapMsg = '';
  if (swapMode) $('show-taken').checked = true;
  renderAll();
}

function swapApply(a, b) {
  const ta = state.picks[a] || 0;
  const tb = state.picks[b] || 0;
  if (!ta && !tb) { swapMsg = 'Оба игрока свободны — замена не нужна'; return false; }
  if (ta === tb) { swapMsg = 'Оба в «' + teamName(ta) + '» — нечего менять'; return false; }
  state.swaps.push({ a, b, ta, tb });
  if (ta && tb) {
    state.picks[a] = tb;
    state.picks[b] = ta;
    swapMsg = a + ' \u2194 ' + b + ' — обмен «' + teamName(ta) + '» и «' + teamName(tb) + '»';
  } else if (ta) {
    state.picks[b] = ta;
    delete state.picks[a];
    swapMsg = b + ' в «' + teamName(ta) + '» вместо ' + a;
  } else {
    state.picks[a] = tb;
    delete state.picks[b];
    swapMsg = a + ' в «' + teamName(tb) + '» вместо ' + b;
  }
  return true;
}

function selectSwap(name) {
  if (!swapMode) return;
  if (!swapSel) {
    swapSel = name;
    swapMsg = '';
    renderAll();
    return;
  }
  if (swapSel === name) {
    swapSel = null;
    swapMsg = '';
    renderAll();
    return;
  }
  swapApply(swapSel, name);
  swapSel = null;
  renderAll();
}

function undoSwap() {
  const s = state.swaps.pop();
  if (!s) return;
  if (s.ta) state.picks[s.a] = s.ta; else delete state.picks[s.a];
  if (s.tb) state.picks[s.b] = s.tb; else delete state.picks[s.b];
  swapMsg = 'Замена отменена: ' + s.a + ' / ' + s.b;
  renderAll();
}

function renderSwapHint() {
  const el = $('swap-hint');
  const btn = $('swap-mode');
  if (btn) {
    btn.classList.toggle('is-on', swapMode);
    btn.title = swapMode
      ? 'Выключить режим замен'
      : 'Заменять игроков в ростерах после драфта: обмен между командами или подсадка свободного агента';
  }
  if (!el) return;
  if (!swapMode) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  let html = '';
  if (swapSel) html += '<span>Выбран: <b>' + esc(swapSel) + '</b> — кликни, кем его заменить</span>';
  else html += '<span>' + (swapMsg
    ? esc(swapMsg)
    : 'Кликни игрока, которого убираешь (в ростере или на рынке), затем — кем его заменить') + '</span>';
  html += '<span class="swap-cnt">Замен: <b>' + state.swaps.length + '</b></span>';
  if (state.swaps.length) {
    html += '<button class="btn btn-ghost btn-xs" id="swap-undo" title="Вернуть предыдущее состояние ростеров">↶ Отменить последнюю</button>';
  }
  el.innerHTML = html;
}

function reset() {
  if (state.log.length && !confirm('Начать драфт заново?')) return;
  state.picks = {};
  state.log = [];
  state.swaps = [];
  swapSel = null;
  swapMsg = '';
  renderAll();
}

/* ---------- Tabs ---------- */
function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
  });
  $('tab-draft').hidden = name !== 'draft';
  $('tab-matchup').hidden = name !== 'matchup';
  $('tab-facts').hidden = name !== 'facts';
  $('tab-standings').hidden = name !== 'standings';
  if (name === 'matchup') renderMatchup();
  if (name === 'facts') renderFacts();
  if (name === 'standings') renderStandings();
}

/* ---------- Matchup ---------- */
let week = null; // { n: 1, games: {игрок: матчи} }
let facts = { n: 1, b: 0, day: 0, days: {}, rem: {} };
// facts: n — неделя, b — соперник, day — день недели (0..6),
// days: { 'YYYY-MM-DD': { номерКоманды: { PTS:.., FG%:.. } } } — дневные итоги команд,
// rem: { имя игрока: остаток матчей на неделю } — правка вручную, влияет на прогноз.

function saveWeek() { persistCurrent(); }

/* ---------- Календарь НБА: матчи игроков по неделе ----------
   У каждого игрока в CSV есть NBA-команда (_team). В календаре
   сокращения местами другие: PHO→PHX, UTA→UTAH, WAS→WSH. */
const CAL_ALIAS = {
  PHO: 'PHX', UTA: 'UTAH', WAS: 'WSH',
  BRK: 'BKN', GSW: 'GS', NOP: 'NO', SAS: 'SA', NYK: 'NY',
};

function calTeamIndex(abbr) {
  if (!window.CAL || !CAL.t || !abbr) return -1;
  const raw = String(abbr).trim().toUpperCase();
  const key = CAL_ALIAS[raw] || raw;
  for (let i = 0; i < CAL.t.length; i++) if (CAL.t[i][0] === key) return i;
  return -1;
}

/* Сколько матчей у NBA-команды на неделе n (null — команда не найдена) */
function calGames(abbr, n) {
  if (!window.CAL || !CAL.w || !CAL.w[n - 1]) return null;
  const idx = calTeamIndex(abbr);
  if (idx < 0) return null;
  const grid = CAL.w[n - 1].g;
  let games = 0;
  for (let d = 0; d < 7; d++) if (grid[idx] && grid[idx][d]) games++;
  return games;
}

/* Подставить игры из календаря в разметку недели.
   overwrite=false — заполняем только пустые значения (ручные правки не трогаем),
   overwrite=true — перезаписываем всё (смена недели / кнопка «Из календаря»). */
function fillWeekFromCalendar(n, overwrite) {
  n = n || week.n || 1;
  /* Если в сохранённой лиге все игры нулевые (например, старые данные без NBA-команд),
     считаем разметку пустой и заполняем заново. */
  const allZero = state.players.length > 0 &&
    state.players.every((p) => !week.games[p._name]);
  let filled = 0;
  state.players.forEach((p) => {
    const g = calGames(p._team, n);
    if (g == null) return;
    if (overwrite || week.games[p._name] == null ||
        (week.games[p._name] === 0 && g > 0) || allZero) {
      week.games[p._name] = g;
      filled++;
    }
  });
  return filled;
}

function teamRoster(n) {
  return state.players.filter((p) => state.picks[p._name] === n);
}

function teamScores(team, withWeek) {
  const roster = teamRoster(team);
  const s = {};
  CATEGORIES.forEach((c) => {
    s[c.key] = roster.reduce((t, p) => {
      const g = withWeek ? (week.games[p._name] || 0) : 1;
      return t + (p.z[c.key] || 0) * g;
    }, 0);
  });
  s.__cnt = roster.length;
  s.__games = roster.reduce((t, p) => t + (withWeek ? (week.games[p._name] || 0) : 1), 0);
  return s;
}

function renderMatchup() {
  const a = parseInt($('mv-team-a').value, 10);
  const b = parseInt($('mv-team-b').value, 10);
  const withWeek = $('mv-weekly').checked;
  const sa = teamScores(a, withWeek);
  const sb = teamScores(b, withWeek);

  let winA = 0, winB = 0;
  const rows = CATEGORIES.map((c) => {
    const va = sa[c.key], vb = sb[c.key];
    const win = va > vb ? 'A' : va < vb ? 'B' : 'T';
    if (win === 'A') winA++; else if (win === 'B') winB++;
    return { c, va, vb, win };
  });

  $('mv-week-label').textContent = withWeek
    ? 'Неделя ' + week.n + ' · матчей: ' + sa.__games + ' — ' + sb.__games
    : 'Без учёта недели (среднее за игру)';

  const rowsHtml = rows.map(({ c, va, vb, win }) =>
    '<tr>' +
    '<td class="cat">' + c.label + '</td>' +
    '<td class="' + (win === 'A' ? 'mv-win' : 'mv-lose') + '">' + va.toFixed(2) + '</td>' +
    '<td class="' + (win === 'B' ? 'mv-win' : 'mv-lose') + '">' + vb.toFixed(2) + '</td>' +
    '</tr>'
  ).join('');

  const verdict = winA === winB ? 'Ничья' : (winA > winB ? teamName(a) + ' сильнее' : teamName(b) + ' сильнее');

  $('mv-body').innerHTML =
    '<div class="matchup-grid">' +
      '<div class="mv-card' + (winA >= winB ? ' winner-card' : '') + '">' +
        '<h3>' + esc(teamName(a)) + '</h3>' +
        '<div class="mv-total" style="color:' + (winA >= winB ? 'var(--green)' : 'var(--text)') + '">' + winA + ' <span>из 9</span></div>' +
        '<div class="mv-sub">' + sa.__cnt + ' игроков' + (withWeek ? ' · ' + sa.__games + ' матчей' : '') + '</div>' +
      '</div>' +
      '<div class="mv-card mv-vs-card">' +
        '<div class="mv-score">' + winA + ' : ' + winB + '</div>' +
        '<div class="mv-note">' + verdict + (withWeek ? ' · неделя ' + week.n : ' · сезон') + '</div>' +
      '</div>' +
      '<div class="mv-card' + (winB >= winA ? ' winner-card' : '') + '">' +
        '<h3>' + esc(teamName(b)) + '</h3>' +
        '<div class="mv-total" style="color:' + (winB >= winA ? 'var(--green)' : 'var(--text)') + '">' + winB + ' <span>из 9</span></div>' +
        '<div class="mv-sub">' + sb.__cnt + ' игроков' + (withWeek ? ' · ' + sb.__games + ' матчей' : '') + '</div>' +
      '</div>' +
    '</div>' +
    '<table class="mv-table"><thead><tr><th>Категория</th><th>' + esc(teamName(a)) + '</th><th>' + esc(teamName(b)) + '</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table>' +
    (withWeek && (sa.__games + sb.__games === 0 || !Object.keys(week.games).length)
      ? '<p class="editor-note" style="padding:10px 4px 0;color:var(--amber)">' +
        (teamRoster(a).concat(teamRoster(b)).some((p) => !p._team)
          ? 'В данных игроков нет NBA-команд — загрузи CSV с колонкой TEAM (кнопка «✎ Данные»).'
          : 'Матчи не заполнены — нажми «↺ Из календаря» в панели матч-апа.') +
        '</p>'
      : '');
}

/* ---------- Facts: фактический матч-ап недели ----------
   Ввод фактических итогов команды за день (одна строка на команду, не по игрокам).
   Сравнение — общие показатели недели (суммы), не Z-score.
   Остаток матчей — одна цифра на команду (влияет на прогноз).
   Хранение: days['YYYY-MM-DD'][номер команды] = { категория: значение }.
*/
const FW_MON = ['', 'янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const FW_WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const FW_WD_FULL = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];

function fwWeekDays(n) {
  if (window.CAL && CAL.w && CAL.w[n - 1]) return CAL.w[n - 1].d;
  const base = Date.UTC(2026, 9, 19); // пн 19.10.2026 — тот же календарь, что на лендинге
  const out = [];
  for (let i = 0; i < 7; i++) out.push(new Date(base + (7 * (n - 1) + i) * 864e5).toISOString().slice(0, 10));
  return out;
}

function fwRangeLabel(isoList) {
  const a = isoList[0], b = isoList[6];
  const am = parseInt(a.slice(5, 7), 10), bm = parseInt(b.slice(5, 7), 10);
  const ad = parseInt(a.slice(8, 10), 10), bd = parseInt(b.slice(8, 10), 10);
  return am === bm ? ad + '–' + bd + ' ' + FW_MON[am] : ad + ' ' + FW_MON[am] + ' – ' + bd + ' ' + FW_MON[bm];
}

function fwDayISO() { return fwWeekDays(facts.n)[facts.day]; }

function fwParseVal(cat, raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return null;
  let v = parseFloat(t.replace(',', '.'));
  if (isNaN(v)) return null;
  if (pctCat(cat)) v = v > 1.5 ? v / 100 : v;
  return v;
}

function fwFmt(v, cat, empty) {
  if (v == null) return empty || '—';
  if (pctCat(cat)) return (v * 100).toFixed(1) + '%';
  return (Math.round(v * 10) % 10 === 0 ? String(Math.round(v)) : v.toFixed(1));
}

function fwDayHasEntries(iso) {
  const d = facts.days[iso];
  if (!d) return false;
  return Object.keys(d).some((t) => /^\d+$/.test(t) && Object.keys(d[t] || {}).length > 0);
}

/* Сколько дней недели введено по команде */
function fwDaysEntered(team, isoList) {
  return isoList.filter((iso) => {
    const e = facts.days[iso] && facts.days[iso][team];
    return e && Object.keys(e).length;
  }).length;
}

/* Остаток матчей игрока: правка вручную, либо «Игр недели» × невведённая доля
   недели (если заполнены игры недели в матч-апе и та же неделя выбрана). */
function fwRem(name) {
  if (facts.rem[name] != null) return facts.rem[name];
  const team = state.picks[name];
  if (team && week && week.n === facts.n && week.games && week.games[name] != null) {
    return Math.round((week.games[name] || 0) * (7 - fwDaysEntered(team, fwWeekDays(facts.n))) / 7);
  }
  return null;
}

/* Итоги недели по команде: счётчики — сумма дневных итогов, % — среднее введённых дней */
function fwTotals(team, isoList) {
  const out = {};
  CATEGORIES.forEach((c) => { out[c.key] = { sum: 0, n: 0 }; });
  isoList.forEach((iso) => {
    const e = facts.days[iso] && facts.days[iso][team];
    if (!e) return;
    CATEGORIES.forEach((c) => {
      const v = e[c.key];
      if (v == null) return;
      out[c.key].sum += v;
      out[c.key].n++;
    });
  });
  const res = {};
  CATEGORIES.forEach((c) => {
    res[c.key] = pctCat(c.key) ? (out[c.key].n ? out[c.key].sum / out[c.key].n : 0) : out[c.key].sum;
  });
  return res;
}

/* Прогноз недели команды: факт команды по дням + сезонные средние игроков
   × их остаток матчей. %: (Σ дней + Σ season% × rem) / (дней + Σ rem). */
function fwProjTeam(team, isoList) {
  const actual = fwTotals(team, isoList);
  const proj = {};
  const pctAcc = {};
  CATEGORIES.forEach((c) => {
    if (pctCat(c.key)) pctAcc[c.key] = { v: 0, g: 0 };
    else proj[c.key] = actual[c.key];
  });
  teamRoster(team).forEach((p) => {
    const rem = fwRem(p._name) || 0;
    CATEGORIES.forEach((c) => {
      const season = p['_num_' + c.key] || 0;
      if (pctCat(c.key)) { pctAcc[c.key].v += season * rem; pctAcc[c.key].g += rem; }
      else proj[c.key] += season * rem;
    });
  });
  CATEGORIES.filter((c) => pctCat(c.key)).forEach((c) => {
    isoList.forEach((iso) => {
      const e = facts.days[iso] && facts.days[iso][team];
      if (e && e[c.key] != null) { pctAcc[c.key].v += e[c.key]; pctAcc[c.key].g++; }
    });
    proj[c.key] = pctAcc[c.key].g ? pctAcc[c.key].v / pctAcc[c.key].g : null;
  });
  return { actual, proj };
}

/* Диаграмма прогноза: 9 категорий, бары «факт + прогноз остатка»,
   счёт прогноза по сырым итогам (TO меньше — лучше). */
function renderFactsChart(isoList, winA, winB, ga, gb) {
  const pa = fwProjTeam(state.myTeam, isoList);
  const pb = fwProjTeam(facts.b, isoList);
  let wA = 0, wB = 0, ties = 0;

  function cmpVal(v, cat) {
    if (v == null) return cat === 'TO' ? Infinity : -Infinity;
    return v;
  }

  function barRow(sideCls, winCls, act, proj, cat, scale) {
    const isPct = pctCat(cat);
    const aW = act == null ? 0 : Math.max(0, Math.min(100, act / scale * 100));
    let inner = '<i class="fw-seg-a" style="width:' + aW.toFixed(2) + '%"></i>';
    if (isPct) {
      if (proj != null) {
        const pos = Math.max(0, Math.min(99, proj / scale * 100));
        inner += '<i class="fw-tick" style="left:' + pos.toFixed(2) + '%"></i>';
      }
    } else {
      const base = act || 0;
      const target = proj == null ? base : Math.max(proj, base);
      inner += '<i class="fw-seg-p" style="width:' + ((target - base) / scale * 100).toFixed(2) + '%"></i>';
    }
    const txt = (act == null && proj == null) ? '—'
      : (proj == null || (act != null && Math.abs(proj - act) < 1e-9))
        ? fwFmt(act, cat)
        : fwFmt(act, cat) + ' → ' + fwFmt(proj, cat);
    return '<div class="fw-row ' + sideCls + '"><div class="fw-track">' + inner + '</div>' +
      '<span class="fw-val ' + winCls + '">' + txt + '</span></div>';
  }

  const cats = CATEGORIES.map((c) => {
    const va = pa.actual[c.key], vb = pb.actual[c.key];
    const xa = pa.proj[c.key], xb = pb.proj[c.key];
    const ca = cmpVal(xa, c.key), cb = cmpVal(xb, c.key);
    let win = c.key === 'TO'
      ? (ca < cb ? 'A' : ca > cb ? 'B' : 'T')
      : (ca > cb ? 'A' : ca < cb ? 'B' : 'T');
    if (win === 'A') wA++; else if (win === 'B') wB++; else ties++;
    const scale = Math.max(va || 0, vb || 0, xa || 0, xb || 0) || 1;
    return '<div class="fw-cat"><span class="fw-cat-label">' + c.label + '</span><div class="fw-rows">' +
      barRow('mine', win === 'A' ? 'win' : win === 'B' ? 'lose' : '', va, xa, c.key, scale) +
      barRow('opp', win === 'B' ? 'win' : win === 'A' ? 'lose' : '', vb, xb, c.key, scale) +
      '</div></div>';
  }).join('');

  const remTxt = (ga.remKnown && gb.remKnown)
    ? 'осталось матчей: <b>' + ga.rem + '</b> — <b>' + gb.rem + '</b>'
    : 'остатки частично неизвестны — прогноз по известным';

  $('fw-chart').innerHTML =
    '<div class="fw-chart-head">' +
      '<span class="fw-chart-title">Прогноз</span>' +
      '<span class="fw-score">' + wA + ' : ' + wB + '</span>' +
      '<span class="fw-chart-sub">факт ' + winA + ' : ' + winB +
      (ties ? ' · ничьих: ' + ties : '') + ' · ' + remTxt + '</span>' +
    '</div>' + cats +
    '<div class="fw-legend"><span><i class="fw-lg-a"></i>факт</span>' +
    '<span><i class="fw-lg-p"></i>прогноз остатка</span>' +
    '<span><i class="fw-lg-t"></i>прогноз для %</span></div>';
}

function renderFacts() {
  const host = $('tab-facts');
  if (!host || host.hidden) return;
  const T = leagueTeams();
  if (!facts.b || facts.b > T || facts.b === state.myTeam) {
    facts.b = state.myTeam >= T ? (T > 1 ? T - 1 : 1) : state.myTeam + 1;
  }
  if (!facts.n || facts.n < 1 || facts.n > 25) facts.n = 1;
  if (facts.day == null || facts.day < 0 || facts.day > 6) facts.day = 0;
  $('fw-team-b').value = String(facts.b);
  $('fw-week').value = String(facts.n);

  const isoList = fwWeekDays(facts.n);
  $('fw-label').textContent = 'Неделя ' + facts.n + ' · ' + fwRangeLabel(isoList) + ' · соперник: ' + teamName(facts.b);

  $('fw-days').innerHTML = isoList.map((iso, i) =>
    '<button type="button" class="fw-d' + (i === facts.day ? ' on' : '') +
    (fwDayHasEntries(iso) ? ' has' : '') + '" data-i="' + i + '">' +
    FW_WD[i] + ' ' + parseInt(iso.slice(8, 10), 10) + '.' + iso.slice(5, 7) + '</button>'
  ).join('');

  renderFactsEntry(isoList);
  renderFactsSide(isoList);
}

function renderFactsEntry(isoList) {
  const iso = isoList[facts.day];
  const dayData = facts.days[iso] || {};
  $('fw-entry-title').textContent =
    'Ввод за день — ' + FW_WD_FULL[facts.day].toLowerCase() + ', ' +
    parseInt(iso.slice(8, 10), 10) + ' ' + FW_MON[parseInt(iso.slice(5, 7), 10)];

  function rowFor(team, side, sideCls, sideTitle) {
    const e = dayData[team] || {};
    return '<tr class="fw-trow ' + sideCls + '"><td class="fw-name">' + esc(sideTitle) + '</td>' +
      CATEGORIES.map((c) => {
        const v = e[c.key];
        const shown = v == null ? '' : (pctCat(c.key) ? Math.round(v * 1000) / 10 : v);
        return '<td><input type="number" step="any" class="fw-in" data-side="' + side +
          '" data-cat="' + c.key + '" value="' + shown + '" /></td>';
      }).join('') + '</tr>';
  }

  $('fw-entry').innerHTML =
    '<table class="fw-table"><thead><tr><th>Команда</th>' +
    CATEGORIES.map((c) => '<th>' + c.label + '</th>').join('') +
    '</tr></thead><tbody>' +
    rowFor(state.myTeam, 'a', 'fw-mine', teamName(state.myTeam)) +
    rowFor(facts.b, 'b', 'fw-opp', teamName(facts.b)) +
    '</tbody></table>';
}

function renderFactsSide(isoList) {
  const a = state.myTeam, b = facts.b;
  const sa = fwTotals(a, isoList);
  const sb = fwTotals(b, isoList);
  let winA = 0, winB = 0, ties = 0;
  const rows = CATEGORIES.map((c) => {
    const va = sa[c.key], vb = sb[c.key];
    let win = va > vb ? 'A' : va < vb ? 'B' : 'T';
    if (c.key === 'TO') win = va < vb ? 'A' : va > vb ? 'B' : 'T';
    if (win === 'A') winA++; else if (win === 'B') winB++; else ties++;
    return '<tr><td class="cat">' + c.label + '</td>' +
      '<td class="' + (win === 'A' ? 'mv-win' : 'mv-lose') + '">' + fwFmt(va, c.key) + '</td>' +
      '<td class="' + (win === 'B' ? 'mv-win' : 'mv-lose') + '">' + fwFmt(vb, c.key) + '</td></tr>';
  }).join('');

  function sideInfo(team) {
    let rem = 0, remKnown = true;
    teamRoster(team).forEach((p) => {
      const r = fwRem(p._name);
      if (r == null) remKnown = false; else rem += r;
    });
    return { days: fwDaysEntered(team, isoList), rem, remKnown };
  }
  const ga = sideInfo(a), gb = sideInfo(b);
  const verdict = winA === winB ? 'Ничья' : (winA > winB ? teamName(a) + ' впереди' : teamName(b) + ' впереди');

  renderFactsChart(isoList, winA, winB, ga, gb);

  $('fw-summary').innerHTML =
    '<div class="fw-scoreline">' +
      '<span class="fw-score">' + winA + ' : ' + winB + '</span>' +
      '<span class="fw-verdict">' + verdict + (ties ? ' · ничьих: ' + ties : '') + '</span>' +
    '</div>' +
    '<table class="mv-table"><thead><tr><th>Категория</th><th>' + esc(teamName(a)) + '</th><th>' + esc(teamName(b)) + '</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table>' +
    '<p class="fw-note">Дней с вводом: <b>' + ga.days + '</b> — <b>' + gb.days + '</b>' +
    (ga.remKnown && gb.remKnown ? ' · остаток матчей: <b>' + ga.rem + '</b> — <b>' + gb.rem + '</b>' : '') +
    '. Сравнение — общие показатели недели; % — среднее по введённым дням.</p>';

  function remRows(team, cls, title) {
    const roster = teamRoster(team).slice().sort((x, y) => y.ztotal - x.ztotal);
    if (!roster.length) {
      return '<tr><td colspan="2" class="fw-empty">' + esc(title) + ': ростер пуст</td></tr>';
    }
    return '<tr class="fw-side ' + cls + '"><td colspan="2">' + esc(title) + '</td></tr>' +
      roster.map((p) => {
        const r = fwRem(p._name);
        return '<tr class="' + cls + '"><td class="fw-name">' + esc(p._name) + '</td>' +
          '<td><input type="number" min="0" max="10" class="fw-in fw-rem" data-name="' + esc(p._name) +
          '" value="' + (r == null ? '' : r) +
          '" title="Сколько матчей у игрока осталось на неделю — влияет на прогноз" /></td></tr>';
      }).join('');
  }

  $('fw-games').innerHTML =
    '<table class="fw-table fw-rem-table"><thead><tr><th>Игрок</th><th>Ост.</th></tr></thead><tbody>' +
    remRows(a, 'fw-mine', 'Моя команда — ' + teamName(a)) +
    remRows(b, 'fw-opp', 'Соперник — ' + teamName(b)) +
    '</tbody></table>';
}

function factsInputHandler(e) {
  const inp = e.target;
  if (!inp.classList || !inp.classList.contains('fw-in')) return;
  if (inp.classList.contains('fw-rem')) {
    const name = inp.dataset.name;
    if (!name) return;
    const v = parseInt(inp.value, 10);
    if (isNaN(v) || v < 0) delete facts.rem[name];
    else facts.rem[name] = v;
  } else {
    const side = inp.dataset.side;
    if (!side) return;
    const team = side === 'a' ? state.myTeam : facts.b;
    const cat = inp.dataset.cat;
    const iso = fwDayISO();
    const v = fwParseVal(cat, inp.value);
    if (!facts.days[iso]) facts.days[iso] = {};
    if (!facts.days[iso][team]) facts.days[iso][team] = {};
    if (v == null) {
      delete facts.days[iso][team][cat];
      if (!Object.keys(facts.days[iso][team]).length) delete facts.days[iso][team];
      if (!Object.keys(facts.days[iso]).length) delete facts.days[iso];
    } else {
      facts.days[iso][team][cat] = v;
    }
  }
  renderFactsSide(fwWeekDays(facts.n));
  const isoList = fwWeekDays(facts.n);
  $('fw-days').querySelectorAll('.fw-d').forEach((btn, i) => {
    btn.classList.toggle('has', fwDayHasEntries(isoList[i]));
  });
  persistCurrent();
}

/* ---------- Standings: все команды в одной таблице ---------- */
let stSort = { key: 'wins', dir: -1 };

function stRawMode() { return !!$('st-raw') && $('st-raw').checked; }
function stWeekMode() { return !!$('st-weekly') && $('st-weekly').checked && !!week; }

/*
 * Сырые итоги команды: суммы по категориям, FG%/FT% — взвешенные по попыткам
 * (как в реальной статистике), а не средние проценты игроков.
 */
function teamRaw(team, withWeek) {
  const out = {};
  CATEGORIES.forEach((c) => { out[c.key] = 0; });
  let fgm = 0, fga = 0, ftm = 0, fta = 0;
  teamRoster(team).forEach((p) => {
    const g = withWeek ? (week.games[p._name] || 0) : 1;
    CATEGORIES.forEach((c) => {
      if (pctCat(c.key)) return;
      out[c.key] += (num(p[c.key]) || 0) * g;
    });
    fgm += (p._fgm || 0) * g;
    fga += (p._fga || 0) * g;
    ftm += (p._ftm || 0) * g;
    fta += (p._fta || 0) * g;
  });
  out['FG%'] = fga ? fgm / fga : 0;
  out['FT%'] = fta ? ftm / fta : 0;
  return out;
}

function stDefaultDir(key) {
  return (stRawMode() && key === 'TO') ? 1 : -1;
}

function stBuildRows(rawMode, withWeek) {
  if (rawMode === undefined) rawMode = stRawMode();
  if (withWeek === undefined) withWeek = stWeekMode();
  const rows = [];
  for (let n = 1; n <= leagueTeams(); n++) {
    const z = teamScores(n, withWeek);
    const raw = rawMode ? teamRaw(n, withWeek) : null;
    const vals = {};
    CATEGORIES.forEach((c) => { vals[c.key] = rawMode ? raw[c.key] : (z[c.key] || 0); });
    rows.push({
      team: n,
      name: teamName(n),
      cnt: z.__cnt,
      games: z.__games,
      vals: vals,
      sum: CATEGORIES.reduce((t, c) => t + (z[c.key] || 0), 0),
      wins: 0,
      marks: {},
    });
  }

  const live = rows.filter((r) => r.cnt > 0);
  CATEGORIES.forEach((c) => {
    if (!live.length) return;
    const vals = live.map((r) => r.vals[c.key]);
    const best = c.pos ? Math.max(...vals) : Math.min(...vals);
    const worst = c.pos ? Math.min(...vals) : Math.max(...vals);
    live.forEach((r) => {
      if (r.vals[c.key] === best) { r.wins++; r.marks[c.key] = 'lead'; }
      else if (r.vals[c.key] === worst) r.marks[c.key] = 'lag';
    });
  });
  return rows;
}

function stSortRows(rows) {
  const key = stSort.key;
  const dir = stSort.dir;
  rows.sort((a, b) => {
    let d;
    if (key === 'team') d = a.team - b.team;
    else if (key === 'name') d = a.name.localeCompare(b.name);
    else if (key === 'cnt' || key === 'games' || key === 'wins' || key === 'sum') d = a[key] - b[key];
    else d = a.vals[key] - b.vals[key];
    return d * dir;
  });
  return rows;
}

function stFmt(v, key) {
  return stRawMode() ? fmt(v, key) : v.toFixed(2);
}

function renderStandings() {
  const el = $('st-body');
  const rawMode = stRawMode();
  const withWeek = stWeekMode();
  const rows = stSortRows(stBuildRows());

  $('st-week-label').textContent = withWeek
    ? 'Неделя ' + week.n + ' — проекция на ' + week.n + '-ю неделю'
    : 'Среднее за игру (без недели)';
  $('st-mode-note').textContent = rawMode
    ? 'Режим: сырые итоги, FG%/FT% взвешены по попыткам'
    : 'Режим: z-score, как в матч-апе';

  const headCols = [['team', '#'], ['name', 'Команда'], ['cnt', 'Игроки']]
    .concat(CATEGORIES.map((c) => [c.key, c.label]))
    .concat([['sum', 'Σ Z'], ['wins', 'W']]);
  const head = headCols.map(([k, label]) => {
    const arrow = stSort.key === k ? (stSort.dir === -1 ? ' ↓' : ' ↑') : '';
    return '<th data-key="' + k + '">' + label + arrow + '</th>';
  }).join('');

  const body = rows.map((r, i) => {
    const cells = '<td class="st-rank">' + (i + 1) + '</td>' +
      '<td class="st-team">' + esc(r.name) + '</td>' +
      '<td class="st-cnt">' + r.cnt + ' / ' + leagueRoster() + '</td>' +
      CATEGORIES.map((c) => {
        const mark = r.marks[c.key] || '';
        const txt = r.cnt ? stFmt(r.vals[c.key], c.key) : '—';
        return '<td class="st-' + mark + '">' + txt + '</td>';
      }).join('') +
      '<td class="st-sum">' + r.sum.toFixed(1) + '</td>' +
      '<td class="st-wins">' + r.wins + '</td>';
    const cls = (r.team === state.myTeam ? ' is-mine' : '') + (r.cnt ? '' : ' is-empty');
    return '<tr class="' + cls + '">' + cells + '</tr>';
  }).join('');

  const live = rows.filter((r) => r.cnt > 0);
  const avg = (key) => live.length
    ? live.reduce((t, r) => t + (key === 'sum' ? r.sum : key === 'wins' ? r.wins : r.vals[key]), 0) / live.length
    : 0;
  const foot = '<tr><td></td><td class="st-team">Среднее по лиге</td><td class="st-cnt">' +
    (live.length ? live.length + ' команд' : '—') + '</td>' +
    CATEGORIES.map((c) => '<td>' + (live.length ? stFmt(avg(c.key), c.key) : '—') + '</td>').join('') +
    '<td class="st-sum">' + (live.length ? avg('sum').toFixed(1) : '—') + '</td>' +
    '<td class="st-wins">' + (live.length ? avg('wins').toFixed(1) : '—') + '</td></tr>';

  el.innerHTML =
    '<table class="standings"><thead><tr>' + head + '</tr></thead><tbody>' +
    (body || '<tr><td colspan="' + (headCols.length) + '" class="st-empty">Пиков пока нет — отметь игроков во вкладке «Драфт».</td></tr>') +
    '</tbody><tfoot>' + foot + '</tfoot></table>';

  el.querySelectorAll('th[data-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.key;
      if (!k) return;
      if (stSort.key === k) stSort.dir *= -1;
      else { stSort.key = k; stSort.dir = stDefaultDir(k); }
      renderStandings();
    });
  });
}

/* ---------- Export: результаты драфта ---------- */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function csvTable(rows) {
  return rows.map((r) => r.map(csvCell).join(CSV_SEP)).join('\r\n');
}

function fileSlug(s) {
  return String(s || '').trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '-') || 'liga';
}

function downloadText(filename, text) {
  const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function draftBoard() {
  const T = leagueTeams();
  return state.log.map((l, i) => {
    const p = state.players.find((x) => x._name === l.name);
    return {
      n: i + 1,
      round: Math.floor(i / T) + 1,
      pos: (i % T) + 1,
      team: l.team,
      name: teamName(l.team),
      player: l.name,
      rank: p ? p.rank : '',
      z: p ? p.ztotal : 0,
    };
  });
}

function boardCsv() {
  const rows = [['Пик', 'Раунд', 'Ход', 'Команда', 'Игрок', 'Ранг', 'Z']];
  draftBoard().forEach((r) => {
    rows.push([r.n, r.round, r.pos, r.name, r.player, r.rank, r.z.toFixed(2)]);
  });
  return rows;
}

function rostersCsv() {
  const T = leagueTeams();
  const rows = [['Команда', 'Пик', 'Раунд', 'Игрок', 'Ранг']
    .concat(CATEGORIES.map((c) => c.label), ['Z'])];
  for (let n = 1; n <= T; n++) {
    const roster = teamRoster(n);
    if (!roster.length) continue;
    roster.slice().sort((a, b) => a.rank - b.rank).forEach((p) => {
      const pick = state.log.findIndex((l) => l.name === p._name);
      rows.push([
        teamName(n),
        pick >= 0 ? pick + 1 : '',
        pick >= 0 ? Math.floor(pick / T) + 1 : '',
        p._name,
        p.rank,
      ].concat(CATEGORIES.map((c) => {
        if (pctCat(c.key)) {
          const v = num(p[c.key]);
          return isNaN(v) ? '' : (v * 100).toFixed(1) + '%';
        }
        const v = num(p[c.key]);
        return isNaN(v) ? 0 : v;
      })).concat([p.ztotal.toFixed(2)]));
    });
  }
  return rows;
}

function standingsCsv(rawMode, withWeek) {
  if (withWeek === undefined) withWeek = stWeekMode();
  const rows = [['#', 'Команда', 'Игроки', 'Матчей']
    .concat(CATEGORIES.map((c) => c.label), ['Σ Z', 'W (лидерств)'])];
  stSortRows(stBuildRows(rawMode, withWeek)).forEach((r, i) => {
    const cells = CATEGORIES.map((c) => {
      if (!r.cnt) return '';
      return rawMode ? (pctCat(c.key) ? (r.vals[c.key] * 100).toFixed(1) + '%' : r.vals[c.key].toFixed(1)) : r.vals[c.key].toFixed(2);
    });
    rows.push([i + 1, r.name, r.cnt, withWeek ? r.games : ''].concat(cells)
      .concat([r.sum.toFixed(2), r.wins]));
  });
  return rows;
}

function exportDraftBoard() {
  if (!state.log.length) { alert('Пиков пока нет — нечего выгружать.'); return; }
  downloadText(fileSlug(lg().name) + '_draft-bord.csv', csvTable(boardCsv()));
}

function exportRosters() {
  if (!state.log.length) { alert('Пиков пока нет — нечего выгружать.'); return; }
  downloadText(fileSlug(lg().name) + '_roster.csv', csvTable(rostersCsv()));
}

function exportStandings() {
  if (!state.log.length) { alert('Пиков пока нет — нечего выгружать.'); return; }
  downloadText(fileSlug(lg().name) + '_svodka.csv', csvTable(standingsCsv(stRawMode())));
}

function exportAll() {
  if (!state.log.length) { alert('Пиков пока нет — нечего выгружать.'); return; }
  const parts = [
    '=== ДРАФТ-БОРД ===',
    csvTable(boardCsv()),
    '',
    '=== РОСТЕРЫ ===',
    csvTable(rostersCsv()),
    '',
    '=== СВОДКА (z-score) ===',
    csvTable(standingsCsv(false)),
    '',
    '=== СВОДКА (сырые итоги) ===',
    csvTable(standingsCsv(true)),
  ];
  downloadText(fileSlug(lg().name) + '_itog.csv', parts.join('\r\n'));
}

/* ---------- Team names modal ---------- */
function openNames() {
  const grid = $('names-grid');
  grid.innerHTML = '';
  const T = leagueTeams();
  $('names-count').textContent = T + ' команд · лига «' + lg().name + '»';
  for (let n = 1; n <= T; n++) {
    const row = document.createElement('div');
    row.className = 'names-row';
    row.innerHTML =
      '<label>' + n + '</label>' +
      '<input data-team="' + n + '" maxlength="22" placeholder="Команда ' + n + '" value="' + esc(state.tnames[n - 1] || '') + '" />';
    grid.appendChild(row);
  }
  $('names-modal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function applyNames() {
  const inputs = $('names-grid').querySelectorAll('input');
  inputs.forEach((inp) => {
    state.tnames[+inp.dataset.team - 1] = inp.value.trim();
  });
  persistCurrent();
  renderAll();
  closeNames();
}

function closeNames() {
  $('names-modal').classList.remove('open');
  document.body.style.overflow = '';
}

/* ---------- Week schedule modal ---------- */
function openSched() {
  renderSched();
  $('sched-modal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeSched() {
  $('sched-modal').classList.remove('open');
  document.body.style.overflow = '';
}

function renderSched() {
  const q = ($('sched-search').value || '').trim().toLowerCase();
  const list = state.players.filter((p) => !q || p._name.toLowerCase().includes(q));
  $('sched-week-n').value = week.n;
  $('sched-count').textContent = 'Заполнено: ' + Object.keys(week.games).length + ' из ' + state.players.length;

  const tb = $('sched-tbody');
  tb.innerHTML = '';
  list.forEach((p) => {
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td class="sched-name">' + esc(p._name) + '</td>' +
      '<td class="sched-team">' + esc(p._team || '—') + '</td>' +
      '<td><input type="number" class="sched-g" min="0" max="8" data-name="' + esc(p._name) + '" value="' + (week.games[p._name] == null ? '' : week.games[p._name]) + '" /></td>';
    tb.appendChild(tr);
  });
}

/* ---------- Editor ---------- */
let editRows = [];
let editorLeague = null;

function leagueStats(rows) {
  const stats = {};
  let sFGM = 0, sFGA = 0, sFTM = 0, sFTA = 0;
  rows.forEach((r) => {
    sFGM += r._fgm || 0; sFGA += r._fga || 0;
    sFTM += r._ftm || 0; sFTA += r._fta || 0;
  });
  const leagueFG = sFGA ? sFGM / sFGA : 0;
  const leagueFT = sFTA ? sFTM / sFTA : 0;
  const metrics = { 'FG%': [], 'FT%': [] };
  rows.forEach((r) => {
    metrics['FG%'].push(r._fga ? (r._fgm - r._fga * leagueFG) : 0);
    metrics['FT%'].push(r._fta ? (r._ftm - r._fta * leagueFT) : 0);
  });
  CATEGORIES.forEach((c) => {
    if (c.key === 'FG%' || c.key === 'FT%') {
      const st = statOf(metrics[c.key]);
      stats[c.key] = { mean: st.mean, std: st.std, metric: true, league: c.key === 'FG%' ? leagueFG : leagueFT };
    } else {
      const vals = rows.map((r) => num(r[c.key])).filter((v) => !isNaN(v));
      stats[c.key] = statOf(vals);
    }
  });
  return stats;
}

function rowZ(row) {
  let z = 0;
  CATEGORIES.forEach((c, j) => {
    const st = editorLeague[c.key];
    if (c.key === 'FG%' || c.key === 'FT%') {
      const att = c.key === 'FG%' ? (row._fga || 0) : (row._fta || 0);
      const made = c.key === 'FG%' ? (row._fgm || 0) : (row._ftm || 0);
      const v = att ? (made - att * st.league) : 0;
      z += (v - st.mean) / st.std;
      return;
    }
    const v = num(row.vals[j]);
    if (isNaN(v)) return;
    const zz = (v - st.mean) / st.std;
    z += c.pos ? zz : -zz;
  });
  return z;
}

function openEditor() {
  editRows = state.players.map((r) => ({
    name: r._name,
    team: r._team || '',
    vals: CATEGORIES.map((c) => r[c.key] || ''),
    _fgm: r._fgm || 0, _fga: r._fga || 0,
    _ftm: r._ftm || 0, _fta: r._fta || 0,
  }));
  editorLeague = leagueStats(state.players);
  renderEditor();
  $('editor-modal').classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeEditor() {
  $('editor-modal').classList.remove('open');
  document.body.style.overflow = '';
}

function renderEditor() {
  const tb = $('editor-tbody');
  tb.innerHTML = '';
  $('editor-count').textContent = editRows.length + ' игроков';

  editRows.forEach((row, i) => {
    const tr = document.createElement('tr');
    const z = rowZ(row);
    tr.innerHTML =
      '<td>' + (i + 1) + '</td>' +
      '<td><input class="ed-name" data-i="' + i + '" value="' + esc(row.name) + '" /></td>' +
      CATEGORIES.map((c, j) =>
        '<td><input data-i="' + i + '" data-j="' + j + '" value="' + esc(row.vals[j]) + '" /></td>'
      ).join('') +
      '<td class="ed-z" data-z style="color:' + (z > 0 ? 'var(--green)' : 'var(--red)') + '">' + z.toFixed(2) + '</td>' +
      '<td><button class="ed-del" data-del="' + i + '" title="Удалить">✕</button></td>';
    tb.appendChild(tr);
  });

  tb.querySelectorAll('input').forEach((inp) => {
    inp.addEventListener('input', () => {
      const i = +inp.dataset.i;
      const j = inp.dataset.j;
      const row = editRows[i];
      if (j === undefined) row.name = inp.value;
      else row.vals[j] = inp.value;
      document.querySelectorAll('.bad').forEach((b) => b.classList.remove('bad'));
      const z = rowZ(row);
      const zc = tr(tb, i).querySelector('[data-z]');
      zc.textContent = z.toFixed(2);
      zc.style.color = z > 0 ? 'var(--green)' : 'var(--red)';
      editRows[i].vals.forEach((vv, k) => {
        const raw = String(vv).trim();
        const input = tb.querySelector('input[data-i="' + i + '"][data-j="' + k + '"]');
        if (raw && isNaN(num(raw))) input.classList.add('bad');
      });
    });
  });

  tb.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (!del) return;
    editRows.splice(+del.dataset.del, 1);
    renderEditor();
  });
}

function tr(tb, i) { return tb.querySelector('tr:nth-child(' + (i + 1) + ')'); }

function applyEdits() {
  const validated = [];
  let bad = false;
  editRows.forEach((row) => {
    const name = row.name.trim();
    if (!name) return;
    const obj = { name, _team: row.team || '' };
    CATEGORIES.forEach((c, j) => {
      const raw = String(row.vals[j]).trim();
      if (raw && isNaN(num(raw))) { bad = true; return; }
      if (c.key === 'FG%' || c.key === 'FT%') {
        const pct = raw ? num(raw) : NaN;
        obj[c.key] = isNaN(pct) ? '' : String(pct);
        if (c.key === 'FG%') {
          obj._fga = row._fga || 0;
          obj._fgm = isNaN(pct) ? 0 : (row._fga || 0) * pct;
        } else {
          obj._fta = row._fta || 0;
          obj._ftm = isNaN(pct) ? 0 : (row._fta || 0) * pct;
        }
      } else {
        obj[c.key] = raw ? String(num(raw)) : '';
      }
    });
    if (!bad) validated.push(obj);
  });
  if (bad) {
    alert('Есть некорректные числа (подсвечены красным). Проверь проценты: десятичная дробь, например 0.569. Попытки в FG%/FT% сохраняются автоматически.');
    return;
  }
  state.players = validated.map((o) => {
    const r = { ...o, _name: o.name };
    CATEGORIES.forEach((c) => { r['_num_' + c.key] = num(r[c.key]) || 0; });
    if (!r._fga) r._fga = 0;
    if (!r._fgm) r._fgm = 0;
    if (!r._fta) r._fta = 0;
    if (!r._ftm) r._ftm = 0;
    return r;
  });
  computeZ(state.players);
  closeEditor();
  renderAll();
}

function exportCsv() {
  let out = 'PLAYER;' + CATEGORIES.map((c) => c.key).join(';');
  state.players.forEach((r) => {
    const cells = CATEGORIES.map((c) => {
      if (c.key === 'FG%' || c.key === 'FT%') {
        const att = c.key === 'FG%' ? (r._fga || 0) : (r._fta || 0);
        const made = c.key === 'FG%' ? (r._fgm || 0) : (r._ftm || 0);
        if (att) return (r[c.key] || '') + ' (' + made.toFixed(1) + '/' + att.toFixed(1) + ')';
        return r[c.key] || '';
      }
      return r[c.key] || '';
    });
    out += '\n' + csvCell(r._name) + ';' + cells.map(csvCell).join(';');
  });
  downloadText('players.csv', out);
}

function resetData() {
  if (!confirm('Вернуть исходные данные из data/players.csv? Драфт будет сброшен.')) return;
  loadPlayers(ORIGINAL_CSV);
  closeEditor();
}

/* ---------- Init ---------- */
function init() {
  state.myName = localStorage.getItem('fa_myName') || '';
  if (readLS('fa_weekly') === false) $('mv-weekly').checked = false;

  const mySel = $('my-team');
  const tgtSel = $('target-team');

  $('my-name').value = state.myName;

  mySel.addEventListener('change', () => {
    state.myTeam = parseInt(mySel.value, 10);
    state.target = state.myTeam;
    tgtSel.value = String(state.target);
    renderAll();
  });

  tgtSel.addEventListener('change', () => {
    state.target = parseInt(tgtSel.value, 10);
    renderTeams();
    renderTable();
  });

  $('my-name').addEventListener('input', (e) => {
    state.myName = e.target.value.trim();
    state.tnames[state.myTeam - 1] = state.myName;
    localStorage.setItem('fa_myName', state.myName);
    renderAll();
  });

  $('undo').addEventListener('click', undo);
  $('reset').addEventListener('click', reset);

  /* Замены после драфта */
  $('swap-mode').addEventListener('click', toggleSwapMode);
  $('swap-hint').addEventListener('click', (e) => {
    if (e.target.closest('#swap-undo')) undoSwap();
  });
  $('roster').addEventListener('click', (e) => {
    if (!swapMode) return;
    const it = e.target.closest('.roster-item');
    if (it && it.dataset.name) selectSwap(it.dataset.name);
  });

  $('edit-names').addEventListener('click', openNames);
  $('names-apply').addEventListener('click', applyNames);
  $('names-close').addEventListener('click', closeNames);
  $('edit-data').addEventListener('click', openEditor);
  $('ed-close').addEventListener('click', closeEditor);
  $('ed-apply').addEventListener('click', applyEdits);
  $('ed-export').addEventListener('click', exportCsv);
  $('ed-reset').addEventListener('click', resetData);
  $('ed-add').addEventListener('click', () => {
    editRows.push({ name: '', team: '', vals: CATEGORIES.map(() => '') });
    renderEditor();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeEditor(); });

  $('search').addEventListener('input', renderTable);
  $('show-taken').addEventListener('change', renderTable);
  $('manual-order').addEventListener('change', renderTable);

  /* Пант: категория, исключённая из Z на рынке */
  const puntSel = $('punt-cat');
  CATEGORIES.forEach((c) => {
    const o = document.createElement('option');
    o.value = c.key;
    o.textContent = c.label;
    puntSel.appendChild(o);
  });
  puntSel.addEventListener('change', () => {
    state.punt = puntSel.value;
    persistCurrent();
    renderTable();
    renderRecommendations();
  });

  /* Tabs */
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  });

  /* Matchup */
  const mvA = $('mv-team-a');
  const mvB = $('mv-team-b');
  mvA.addEventListener('change', renderMatchup);
  mvB.addEventListener('change', renderMatchup);
  $('mv-weekly').addEventListener('change', () => {
    writeLS('fa_weekly', $('mv-weekly').checked);
    renderMatchup();
  });

  /* Facts: фактический матч-ап по дням */
  const fwWeekSel = $('fw-week');
  for (let n = 1; n <= 25; n++) {
    const o = document.createElement('option');
    o.value = String(n);
    o.textContent = 'Неделя ' + n + ' · ' + fwRangeLabel(fwWeekDays(n));
    fwWeekSel.appendChild(o);
  }
  fwWeekSel.addEventListener('change', () => {
    facts.n = parseInt(fwWeekSel.value, 10) || 1;
    facts.day = 0;
    renderFacts();
    persistCurrent();
  });
  $('fw-team-b').addEventListener('change', () => {
    facts.b = parseInt($('fw-team-b').value, 10);
    renderFacts();
    persistCurrent();
  });
  $('fw-days').addEventListener('click', (e) => {
    const btn = e.target.closest('.fw-d');
    if (!btn) return;
    facts.day = parseInt(btn.dataset.i, 10) || 0;
    renderFacts();
    persistCurrent();
  });
  $('fw-entry').addEventListener('input', factsInputHandler);
  $('fw-games').addEventListener('input', factsInputHandler);
  $('fw-clear-day').addEventListener('click', () => {
    const iso = fwDayISO();
    if (!facts.days[iso]) return;
    if (!confirm('Очистить ввод за ' + parseInt(iso.slice(8, 10), 10) + '.' + iso.slice(5, 7) + '?')) return;
    delete facts.days[iso];
    renderFacts();
    persistCurrent();
  });
  $('fw-clear-week').addEventListener('click', () => {
    if (!confirm('Очистить весь ввод и остатки за неделю ' + facts.n + '?')) return;
    fwWeekDays(facts.n).forEach((iso) => { delete facts.days[iso]; });
    facts.rem = {};
    renderFacts();
    persistCurrent();
  });
  $('mv-sched').addEventListener('click', openSched);
  $('mv-cal').addEventListener('click', () => {
    fillWeekFromCalendar(week.n, true);
    saveWeek();
    renderSched();
    renderMatchup();
    if (!$('tab-standings').hidden) renderStandings();
  });
  $('sched-close').addEventListener('click', closeSched);

  /* Standings + export */
  $('st-raw').addEventListener('change', renderStandings);
  $('st-weekly').addEventListener('change', renderStandings);
  $('exp-board').addEventListener('click', exportDraftBoard);
  $('exp-rosters').addEventListener('click', exportRosters);
  $('exp-standings').addEventListener('click', exportStandings);
  $('exp-all').addEventListener('click', exportAll);

  $('sched-search').addEventListener('input', renderSched);
  $('sched-week-n').addEventListener('change', (e) => {
    week.n = parseInt(e.target.value, 10) || 1;
    fillWeekFromCalendar(week.n, true);
    saveWeek();
    renderSched();
    if (!$('tab-matchup').hidden) renderMatchup();
  });
  $('sched-tbody').addEventListener('input', (e) => {
    if (!e.target.classList.contains('sched-g')) return;
    const name = e.target.dataset.name;
    const v = parseInt(e.target.value, 10);
    if (v >= 0) week.games[name] = v;
    else delete week.games[name];
    saveWeek();
    renderSched();
    if (!$('tab-matchup').hidden) renderMatchup();
  });
  $('sched-all3').addEventListener('click', () => { setAllGames(3); });
  $('sched-all4').addEventListener('click', () => { setAllGames(4); });
  $('sched-cal').addEventListener('click', () => {
    const n = fillWeekFromCalendar(week.n, true);
    saveWeek();
    renderSched();
    if (!$('tab-matchup').hidden) renderMatchup();
    $('sched-count').textContent = 'Из календаря: ' + n + ' игроков · неделя ' + week.n;
  });
  $('sched-clear').addEventListener('click', () => { week.games = {}; saveWeek(); renderSched(); if (!$('tab-matchup').hidden) renderMatchup(); });

  /* Leagues */
  const sizeSel = $('team-size');
  TEAM_SIZES.forEach((n) => {
    const o = document.createElement('option');
    o.value = String(n);
    o.textContent = String(n);
    sizeSel.appendChild(o);
  });
  const rosterSel = $('roster-size');
  ROSTER_SIZES.forEach((n) => {
    const o = document.createElement('option');
    o.value = String(n);
    o.textContent = String(n);
    rosterSel.appendChild(o);
  });
  loadLeagues();
  $('team-size').addEventListener('change', (e) => {
    const n = parseInt(e.target.value, 10) || TEAMS;
    const l = lg();
    if (n === l.size) return;

    /* Сначала все подтверждения, потом изменения — чтобы отказ
       не оставлял лигу в полуизменённом состоянии. */
    const lost = n < l.size ? state.log.filter((x) => x.team > n) : [];
    if (lost.length) {
      const msg = 'В лиге ' + l.size + ' команд, а пики есть у команд ' + (n + 1) + '–' + l.size + '.\n\n' +
        'Уменьшить до ' + n + ' команд? Пики этих команд (' + lost.length + ' шт.) будут удалены.';
      if (!confirm(msg)) { e.target.value = String(l.size); return; }
    }

    const cap = rosterCap(n);
    const shrinkRoster = l.roster > cap;
    const dropped = [];
    if (shrinkRoster) {
      const perTeam = {};
      state.log.forEach((x) => {
        if (x.team > n) return;
        perTeam[x.team] = (perTeam[x.team] || 0) + 1;
        if (perTeam[x.team] > cap) dropped.push(x);
      });
      const msg = 'При ' + n + ' командах и пуле из ' + poolCount() + ' игроков максимум — ' +
        cap + ' игроков в ростере (сейчас ' + l.roster + ').\n\n' +
        (dropped.length
          ? 'Уменьшить ростер до ' + cap + '? Лишние пики (' + dropped.length + ' шт.) будут удалены.'
          : 'Уменьшить ростер до ' + cap + '?');
      if (!confirm(msg)) { e.target.value = String(l.size); return; }
    }

    lost.forEach((x) => { delete state.picks[x.name]; });
    state.log = state.log.filter((x) => x.team <= n);
    if (shrinkRoster) {
      l.roster = cap;
      dropped.forEach((x) => { delete state.picks[x.name]; });
      state.log = state.log.filter((x) => dropped.indexOf(x) < 0);
    }
    l.size = n;
    state.myTeam = Math.min(state.myTeam, n);
    state.target = Math.min(state.target, n);
    writeLS('fa_leagues', leagues);
    syncRosterOptions();
    syncTeamSelects();
    renderAll();
  });

  $('roster-size').addEventListener('change', (e) => {
    const cap = rosterCap();
    const chosen = parseInt(e.target.value, 10);
    if (isNaN(chosen)) { syncRosterOptions(); return; }
    let n = chosen;
    if (n > cap) {
      alert('При ' + leagueTeams() + ' командах и пуле из ' + poolCount() + ' игроков максимум — ' + cap + ' в ростере.');
      n = cap;
      e.target.value = String(cap);
      syncRosterOptions();
      return;
    }
    const l = lg();
    if (n === l.roster) { syncRosterOptions(); return; }
    if (n < l.roster) {
      /* оставляем первые n пиков каждой команды в порядке драфта */
      const perTeam = {};
      const keep = [];
      const dropped = [];
      state.log.forEach((x) => {
        perTeam[x.team] = (perTeam[x.team] || 0) + 1;
        if (perTeam[x.team] <= n) keep.push(x);
        else dropped.push(x);
      });
      if (dropped.length) {
        const teams = Object.keys(perTeam).filter((t) => perTeam[t] > n).length;
        const msg = 'В лиге по ' + l.roster + ' игроков в ростере, а пиков больше.\n\n' +
          'Уменьшить до ' + n + '? Лишние пики (' + dropped.length + ' шт. в ' + teams +
          ' командах) будут удалены — останутся первые ' + n + ' пиков каждой команды.';
        if (!confirm(msg)) { e.target.value = String(l.roster); return; }
        dropped.forEach((x) => { delete state.picks[x.name]; });
        state.log = keep;
      }
    }
    l.roster = n;
    writeLS('fa_leagues', leagues);
    renderLeaguesUI();
    renderAll();
  });

  $('league-add').addEventListener('click', () => {
    if (leagues.length >= LEAGUES_MAX) { alert('Максимум ' + LEAGUES_MAX + ' лиги.'); return; }
    leagues.push(defaultLeague(leagues.length));
    writeLS('fa_leagues', leagues);
    renderLeaguesUI();
    restoreLeague(leagues.length - 1);
  });
  $('league-del').addEventListener('click', () => {
    if (leagues.length <= 1) return;
    if (!confirm('Удалить «' + lg().name + '» со всеми пиками?')) return;
    leagues.splice(activeLg, 1);
    if (activeLg >= leagues.length) activeLg = leagues.length - 1;
    writeLS('fa_leagues', leagues);
    restoreLeague(activeLg);
  });
  $('league-name').addEventListener('input', (e) => {
    const v = e.target.value.trim();
    if (v) lg().name = v;
    writeLS('fa_leagues', leagues);
    const chips = $('league-chips');
    const act = chips.querySelector('.league-chip.active');
    if (act) act.textContent = lg().name;
  });
  $('league-name').addEventListener('change', () => {
    const v = $('league-name').value.trim();
    if (v) lg().name = v;
    writeLS('fa_leagues', leagues);
    renderLeaguesUI();
  });
  $('league-name').addEventListener('blur', () => {
    const v = $('league-name').value.trim();
    if (v) lg().name = v;
    writeLS('fa_leagues', leagues);
    renderLeaguesUI();
  });

  $('csv-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (state.log.length && !confirm('Загрузить новый CSV? Текущий драфт будет сброшен.')) {
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => loadPlayers(String(reader.result));
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  });

  loadPlayers(window.PLAYERS_CSV || '');
  restoreLeague(activeLg);
}

function loadPlayers(text) {
  let rows = parseCSV(text);
  if (!rows.length) {
    alert('Не удалось распознать CSV. Нужны колонки: PLAYER;FG%;FT%;3PM;PTS;TREB;AST;STL;BLK;TO');
    return;
  }
  function grabAttempts(r) {
    const fg = String(r['FG%'] || '').match(/\(([\d.,]+)\s*\/\s*([\d.,]+)\)/);
    if (fg) { r._fgm = num(fg[1]) || 0; r._fga = num(fg[2]) || 0; }
    const ft = String(r['FT%'] || '').match(/\(([\d.,]+)\s*\/\s*([\d.,]+)\)/);
    if (ft) { r._ftm = num(ft[1]) || 0; r._fta = num(ft[2]) || 0; }
  }
  let fgaSum = 0, fgaCnt = 0, ftaSum = 0, ftaCnt = 0;
  rows.forEach((r) => {
    grabAttempts(r);
    if (r._fga) { fgaSum += r._fga; fgaCnt++; }
    if (r._fta) { ftaSum += r._fta; ftaCnt++; }
  });
  const avgFGA = fgaCnt ? fgaSum / fgaCnt : 15; // в CSV без попыток — равные веса для %
  const avgFTA = ftaCnt ? ftaSum / ftaCnt : 4;

  rows.forEach((r) => {
    r._name = cleanName(r['PLAYER'] || r['Имя игрока'] || r['Player'] || r['Name'] || '');
    r._team = String(r['TEAM'] || r['Team'] || '').trim();
    CATEGORIES.forEach((c) => {
      const raw = r[c.key] || '';
      if (c.key === 'FG%' || c.key === 'FT%') {
        const pct = num(raw.split(' ')[0]);
        r[c.key] = isNaN(pct) ? '' : String(pct);
        r['_num_' + c.key] = isNaN(pct) ? 0 : pct;
        if (c.key === 'FG%') {
          if (!r._fga) { r._fga = (isNaN(pct) || !pct) ? 0 : avgFGA; r._fgm = r._fga * (isNaN(pct) ? 1 : pct); }
        } else {
          if (!r._fta) { r._fta = (isNaN(pct) || !pct) ? 0 : avgFTA; r._ftm = r._fta * (isNaN(pct) ? 1 : pct); }
        }
      } else {
        const v = num(raw);
        r[c.key] = isNaN(v) ? '' : String(v);
        r['_num_' + c.key] = v;
      }
    });
    if (!r._fgm) r._fgm = 0;
    if (!r._fga) r._fga = 0;
    if (!r._ftm) r._ftm = 0;
    if (!r._fta) r._fta = 0;
  });
  rows = rows.filter((r) => r._name && String(r['PTS'] || '') !== '');
  computeZ(rows);
  state.players = rows;
  initManualOrder(rows.map((r) => r._name));
  const names = new Set(rows.map((r) => r._name));
  leagues.forEach((l) => {
    if (l.picks) {
      const clean = {};
      Object.keys(l.picks).forEach((n) => { if (names.has(n)) clean[n] = l.picks[n]; });
      l.picks = clean;
      if (l.log) l.log = l.log.filter((x) => names.has(x.name));
    }
  });
  /* Пул изменился — пересчитываем лимит ростера во всех лигах */
  leagues.forEach(normalizeLeague);
  syncRosterOptions();
  state.picks = {};
  state.log = [];
  renderAll();
}

document.addEventListener('DOMContentLoaded', init);