import * as E from './engine.js';
import * as Net from './net.js';

// ---------------------------------------------------------------- setup
const params = new URLSearchParams(location.search);
const LOCAL = params.get('local') === '1';
// In local test mode every tab must be a different "device", so use per-tab storage.
const store = LOCAL ? sessionStorage : localStorage;
const TEAM_COLORS = ['#e5484d', '#3e8cf0', '#30a46c', '#e2a400', '#8e4ec6', '#f76b15'];
const SESSION_TTL = 12 * 60 * 60 * 1000;

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = () => Math.random().toString(36).slice(2, 10);

function token() {
  let t = store.getItem('kemps-token');
  if (!t) { t = rid() + rid(); store.setItem('kemps-token', t); }
  return t;
}
function loadJSON(k) { try { return JSON.parse(store.getItem(k)); } catch { return null; } }
function saveJSON(k, v) { try { store.setItem(k, JSON.stringify(v)); } catch {} }

const app = {
  host: null,        // Host instance if this device hosts
  client: null,      // Client instance (every device, including host, has one)
  view: null,
  online: [],
  code: null,
  sel: { hand: null, slot: null, slotCardId: null },
  overlay: null,     // 'picker' | 'menu' | 'qr'
  showSignal: false,
  hideHand: false,
  prevTable: [],
  flash: new Set(),
  lastPhase: null,
};

// ---------------------------------------------------------------- host
class Host {
  constructor(room, saved) {
    this.room = room;
    this.code = room.code;
    this.state = saved?.state || E.createGame();
    this.tokens = saved?.tokens || {};
    this.conns = new Map();
    this.lastSeen = {};
    this.revealTimer = null;
    this.onlineSig = '';
    room.onConnection(conn => this.attach(conn));
    this.tick = setInterval(() => this.checkOnline(), 3000);
    // Recover from transient phases after a reload.
    if (this.state.phase === 'countdown') { this.state.phase = 'seating'; this.startCountdown(); }
    if (this.state.phase === 'reveal') this.changed();
  }

  attach(conn) {
    conn.onData(m => this.onMsg(conn, m));
    conn.onClose(() => {
      for (const [pid, c] of this.conns) if (c === conn) this.conns.delete(pid);
      this.broadcast();
    });
  }

  isOnline(pid) {
    if (pid === this.state.hostId) return true;
    return this.conns.has(pid) && Date.now() - (this.lastSeen[pid] || 0) < 15000;
  }

  onMsg(conn, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join') return this.join(conn, m);
    const pid = conn.pid;
    if (!pid) return;
    this.lastSeen[pid] = Date.now();
    if (m.t === 'ping') return conn.send({ t: 'pong' });
    if (m.t === 'action') {
      const a = m.a || {};
      const r = a.type === 'next' ? this.nextRound() : E.applyAction(this.state, pid, a);
      if (!r.ok) return conn.send({ t: 'error', msg: r.error });
      if (a.type === 'ready' && r.allReady) this.startCountdown();
      if (a.type !== 'next') this.changed();
    }
  }

  join(conn, { name, token: tok, asHost }) {
    let pid = this.tokens[tok];
    if (!pid || !this.state.players.some(p => p.id === pid)) {
      const nm = String(name || '').trim().toLowerCase();
      const byName = this.state.players.find(p => p.name.toLowerCase() === nm && !this.isOnline(p.id));
      if (this.state.phase !== 'lobby') {
        if (!byName) return conn.send({ t: 'error', fatal: true, msg: 'This game has already started. Ask the host to go "Back to lobby" so you can join, or rejoin using exactly the same name as before.' });
        pid = byName.id;
      } else {
        pid = 'p' + rid();
        const r = E.addPlayer(this.state, pid, name);
        if (!r.ok) return conn.send({ t: 'error', fatal: true, msg: r.error });
      }
      this.tokens[tok] = pid;
    }
    if (asHost) this.state.hostId = pid;
    const old = this.conns.get(pid);
    if (old && old !== conn) { old.pid = null; old.close(); }
    conn.pid = pid;
    this.conns.set(pid, conn);
    this.lastSeen[pid] = Date.now();
    conn.send({ t: 'welcome', pid, code: this.code });
    this.changed();
  }

  changed() {
    this.state.seq++;
    this.save();
    if (this.state.phase === 'reveal' && !this.revealTimer) {
      this.revealTimer = setTimeout(() => {
        this.revealTimer = null;
        E.finishReveal(this.state);
        this.changed();
      }, 4200);
    }
    this.broadcast();
  }

  broadcast() {
    const online = this.state.players.filter(p => this.isOnline(p.id)).map(p => p.id);
    this.onlineSig = online.join(',');
    for (const [pid, conn] of this.conns)
      conn.send({ t: 'state', view: E.viewFor(this.state, pid), online, code: this.code });
  }

  checkOnline() {
    const sig = this.state.players.filter(p => this.isOnline(p.id)).map(p => p.id).join(',');
    if (sig !== this.onlineSig) this.broadcast();
  }

  save() {
    saveJSON('kemps-host', { code: this.code, state: this.state, tokens: this.tokens, savedAt: Date.now(), local: LOCAL });
  }

  // ---- host-only controls
  run(r) { if (!r.ok) toast(r.error); else this.changed(); return r; }
  startGame() { return this.run(E.assignSeats(this.state)); }
  reseat() { return this.run(E.assignSeats(this.state)); }
  settings(patch) { return this.run(E.updateSettings(this.state, patch)); }
  kick(pid) {
    const r = E.removePlayer(this.state, pid);
    if (!r.ok) return toast(r.error);
    for (const t in this.tokens) if (this.tokens[t] === pid) delete this.tokens[t];
    const c = this.conns.get(pid);
    if (c) { c.send({ t: 'error', fatal: true, msg: 'The host removed you from the room.' }); this.conns.delete(pid); setTimeout(() => c.close(), 300); }
    this.changed();
  }
  startCountdown() {
    if (this.state.phase !== 'seating') return;
    if (this.state.players.length < E.MIN_PLAYERS || this.state.players.length % 2) return toast('Need an even number of players (4+).');
    this.state.phase = 'countdown';
    this.changed();
    setTimeout(() => { if (this.state.phase === 'countdown') this.run(E.startRound(this.state)); }, 3300);
  }
  nextRound() {
    if (this.state.phase !== 'roundOver') return { ok: false, error: 'Round is not over.' };
    const r = E.startRound(this.state);
    if (r.ok) this.changed();
    return r;
  }
  playAgain(reseat) { return this.run(E.playAgain(this.state, Math.random, reseat)); }
  backToLobby() {
    const s = this.state;
    s.phase = 'lobby'; s.teams = []; s.round = 0; s.reveal = null; s.winnerTeam = null; s.hands = {}; s.table = [];
    s.players.forEach((p, i) => { p.seat = i; p.team = null; p.ready = false; });
    this.changed();
  }
  destroy() { clearInterval(this.tick); clearTimeout(this.revealTimer); this.room.destroy(); }
}

// ---------------------------------------------------------------- client
class Client {
  constructor({ code, name, conn, loopback = false }) {
    this.code = code;
    this.name = name;
    this.loopback = loopback;
    this.pid = null;
    this.reconnecting = false;
    this.closed = false;
    this.attach(conn);
    if (!loopback) {
      this.hb = setInterval(() => {
        if (this.reconnecting || this.closed) return;
        this.conn.send({ t: 'ping' });
        if (Date.now() - this.lastMsg > 12000) this.lost();
      }, 4000);
      this.onVis = () => { if (document.visibilityState === 'visible' && Date.now() - this.lastMsg > 6000) this.lost(); };
      document.addEventListener('visibilitychange', this.onVis);
    }
  }

  attach(conn) {
    this.conn = conn;
    this.lastMsg = Date.now();
    conn.onData(m => this.onMsg(m));
    conn.onClose(() => { if (this.conn === conn) this.lost(); });
    conn.send({ t: 'join', name: this.name, token: token(), asHost: this.loopback });
  }

  onMsg(m) {
    this.lastMsg = Date.now();
    if (m.t === 'welcome') {
      this.pid = m.pid;
      if (!this.loopback) saveJSON('kemps-client', { code: this.code, name: this.name, savedAt: Date.now(), local: LOCAL });
    } else if (m.t === 'state') {
      app.online = m.online || [];
      app.code = m.code;
      setView(m.view);
    } else if (m.t === 'error') {
      toast(m.msg);
      if (m.fatal) { store.removeItem('kemps-client'); leave(true); }
    }
  }

  send(a) { if (!this.reconnecting) this.conn.send({ t: 'action', a }); else toast('Reconnecting… try again in a second.'); }

  async lost() {
    if (this.reconnecting || this.closed || this.loopback) return;
    this.reconnecting = true;
    $('#conn-banner').classList.remove('hidden');
    try { this.conn.close(); } catch {}
    while (!this.closed) {
      try {
        const conn = await Net.joinRoom(this.code, { local: LOCAL });
        if (this.closed) { conn.close(); return; }
        this.reconnecting = false;
        $('#conn-banner').classList.add('hidden');
        this.attach(conn);
        return;
      } catch (e) {
        await new Promise(r => setTimeout(r, 3000));
      }
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.hb);
    if (this.onVis) document.removeEventListener('visibilitychange', this.onVis);
    try { this.conn.close(); } catch {}
    $('#conn-banner').classList.add('hidden');
  }
}

// ---------------------------------------------------------------- flows
function getName() {
  const n = $('#name-input').value.trim();
  if (!n) { toast('Type your name first.'); $('#name-input').focus(); return null; }
  localStorage.setItem('kemps-name', n);
  return n;
}

async function startHosting(saved) {
  const name = saved ? (localStorage.getItem('kemps-name') || 'Host') : getName();
  if (!name) return;
  busy(true, saved ? 'Reopening your room…' : 'Creating room…');
  let room = null, lastErr = null;
  for (let i = 0; i < 12 && !room; i++) {
    const code = saved ? saved.code : Net.makeCode();
    try { room = await Net.hostRoom(code, { local: LOCAL }); }
    catch (e) {
      lastErr = e;
      if (e.type === 'unavailable-id') { await new Promise(r => setTimeout(r, saved ? 3000 : 200)); continue; }
      break;
    }
  }
  busy(false);
  if (!room) { toast('Could not create the room: ' + (lastErr?.message || lastErr || 'unknown error')); return; }
  app.host = new Host(room, saved);
  const [clientSide, hostSide] = Net.loopbackPair();
  app.host.attach(hostSide);
  app.client = new Client({ code: room.code, name, conn: clientSide, loopback: true });
  app.code = room.code;
  history.replaceState(null, '', location.pathname + (LOCAL ? '?local=1' : ''));
  requestWakeLock();
}

async function joinGame(code, nameOverride) {
  const name = nameOverride || getName();
  if (!name) return;
  code = Net.normalizeCode(code);
  if (code.length !== 4) { toast('Room codes have 4 letters.'); return; }
  busy(true, `Joining ${code}…`);
  try {
    const conn = await Net.joinRoom(code, { local: LOCAL });
    app.client = new Client({ code, name, conn });
    app.code = code;
    requestWakeLock();
  } catch (e) {
    busy(false);
    toast(e.message || String(e));
    return;
  }
  busy(false);
}

function leave(silent) {
  if (!silent) {
    const msg = app.host ? 'Close the room? The game ends for everyone.' : 'Leave this game? You can rejoin later with the same name.';
    if (!confirm(msg)) return;
  }
  if (app.client) app.client.close();
  if (app.host) { app.host.destroy(); store.removeItem('kemps-host'); }
  else if (!silent) store.removeItem('kemps-client');
  app.host = app.client = app.view = null;
  app.overlay = null;
  app.lastPhase = null;
  closeOverlay();
  $('#countdown').classList.add('hidden');
  showScreen('home');
  renderHome();
}

// ---------------------------------------------------------------- view handling
function setView(v) {
  const prev = app.view;
  app.view = v;
  // flash table slots that changed
  if (prev && v.table && prev.phase === 'playing') {
    v.table.forEach((c, i) => { if (c && prev.table[i] && prev.table[i].id !== c.id) app.flash.add(c.id); });
  }
  if (v.phase !== prev?.phase) onPhaseChange(prev?.phase, v.phase);
  // drop stale selections
  if (app.sel.hand && !v.hand.some(c => c.id === app.sel.hand)) app.sel.hand = null;
  if (app.sel.slot != null && v.table[app.sel.slot]?.id !== app.sel.slotCardId) { app.sel.slot = null; app.sel.slotCardId = null; }
  render();
  if (app.flash.size) setTimeout(() => { app.flash.clear(); document.querySelectorAll('.card.flash').forEach(el => el.classList.remove('flash')); }, 700);
}

function onPhaseChange(from, to) {
  if (to === 'countdown') playCountdown();
  if (to === 'reveal') { app.overlay = null; vibrate([80, 40, 80]); }
  if (to === 'playing' && from !== 'reveal') { app.sel = { hand: null, slot: null, slotCardId: null }; }
  if (to === 'seating') app.showSignal = false;
}

function render() {
  const v = app.view;
  if (!v) return;
  const p = v.phase;
  if (p === 'lobby') { showScreen('lobby'); renderLobby(v); }
  else if (p === 'seating' || p === 'countdown') { showScreen('seating'); renderSeating(v); }
  else { showScreen('game'); renderGame(v); }
  renderOverlay(v);
}

function showScreen(name) {
  for (const s of ['home', 'lobby', 'seating', 'game']) $('#screen-' + s).classList.toggle('hidden', s !== name);
}

// ---------------------------------------------------------------- UI pieces
const teamColor = t => TEAM_COLORS[t % TEAM_COLORS.length];
const nameOf = (v, id) => v.players.find(p => p.id === id)?.name || '?';
const isRed = c => c.s === '♥' || c.s === '♦';

function cardHTML(c, { attrs = '', cls = '' } = {}) {
  if (!c) return `<div class="card empty"></div>`;
  return `<button class="card ${isRed(c) ? 'red' : ''} ${cls}" ${attrs}>
    <span class="c-corner">${c.r}<br>${c.s}</span>
    <span class="c-rank">${c.r}</span>
    <span class="c-suit">${c.s}</span>
    <span class="c-corner br">${c.r}<br>${c.s}</span>
  </button>`;
}

function topbar(title, right = '') {
  return `<header class="topbar">
    <button class="icon-btn" data-act="leave" aria-label="Leave">✕</button>
    <div class="topbar-title">${title}</div>
    <div class="topbar-right">${right}</div>
  </header>`;
}

function joinURL(code) {
  return `${location.origin}${location.pathname}?room=${code}${LOCAL ? '&local=1' : ''}`;
}

function qrSVG(text) {
  try {
    const q = window.qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch { return ''; }
}

// ---------------------------------------------------------------- HOME
function renderHome() {
  const box = $('#resume-box');
  const h = loadJSON('kemps-host');
  const c = loadJSON('kemps-client');
  let html = '';
  if (h && Date.now() - h.savedAt < SESSION_TTL && !!h.local === LOCAL)
    html += `<button class="btn resume" data-act="resume-host">↻ Resume hosting room <b>${esc(h.code)}</b></button>`;
  if (c && Date.now() - c.savedAt < SESSION_TTL && !!c.local === LOCAL)
    html += `<button class="btn resume" data-act="resume-client">↻ Rejoin room <b>${esc(c.code)}</b> as ${esc(c.name)}</button>`;
  box.innerHTML = html;
  box.classList.toggle('hidden', !html);
}

// ---------------------------------------------------------------- LOBBY
function renderLobby(v) {
  const isHost = !!app.host;
  const n = v.players.length;
  const url = joinURL(app.code);
  const okCount = n >= E.MIN_PLAYERS && n % 2 === 0;
  const status = n < E.MIN_PLAYERS ? `Need at least ${E.MIN_PLAYERS} players (${E.MIN_PLAYERS - n} more).`
    : n % 2 ? 'Need an even number of players — one more!' : `Ready: ${n / 2} teams of two.`;
  const decksLabel = v.settings.decks === 'auto' ? `Auto (${n <= 4 ? 1 : 2})` : v.settings.decks;
  $('#screen-lobby').innerHTML = `
    ${topbar('Lobby')}
    <div class="panel center">
      <div class="label">Room code</div>
      <div class="room-code">${esc(app.code)}</div>
      ${isHost ? `<div class="qr">${qrSVG(url)}</div>
      <div class="share-row">
        <button class="btn small" data-act="copy-link">Copy invite link</button>
        ${navigator.share ? `<button class="btn small" data-act="share-link">Share…</button>` : ''}
      </div>
      <p class="hint">Others open this site and type the code, or scan the QR with their camera.</p>`
      : `<p class="hint">You're in! Waiting for the host to start.</p>`}
    </div>
    <div class="panel">
      <h3>Players <span class="count">${n}</span></h3>
      <ul class="plist">
        ${v.players.map(p => `<li>
          <span class="dot ${app.online.includes(p.id) ? 'on' : ''}"></span>
          <span class="pname">${esc(p.name)}</span>
          ${p.id === v.me?.id ? '<span class="tag">You</span>' : ''}
          ${p.id === v.hostId ? '<span class="tag gold">Host</span>' : ''}
          ${isHost && p.id !== v.hostId ? `<button class="icon-btn tiny" data-act="kick" data-id="${p.id}" aria-label="Remove">✕</button>` : ''}
        </li>`).join('')}
      </ul>
      <p class="status ${okCount ? 'good' : ''}">${status}</p>
    </div>
    ${isHost ? `
    <div class="panel settings">
      <h3>Settings</h3>
      <div class="setting">
        <span>Points to win</span>
        <div class="stepper">
          <button class="btn small" data-act="score-dn">−</button>
          <b>${v.settings.targetScore}</b>
          <button class="btn small" data-act="score-up">+</button>
        </div>
      </div>
      <div class="setting">
        <span>Card decks</span>
        <div class="seg">
          ${['auto', 1, 2].map(d => `<button class="${String(v.settings.decks) === String(d) ? 'on' : ''}" data-act="decks" data-val="${d}">${d === 'auto' ? 'Auto' : d}</button>`).join('')}
        </div>
      </div>
      <p class="hint small">Decks: ${decksLabel}. Rules suggest 1 deck for 4 players, 2 for bigger groups.</p>
    </div>
    <button class="btn primary big sticky" data-act="start" ${okCount ? '' : 'disabled'}>Pair up &amp; pick seats →</button>`
    : `<p class="hint center">Points to win: <b>${v.settings.targetScore}</b> · Decks: <b>${decksLabel}</b></p>`}
  `;
}

// ---------------------------------------------------------------- SEATING
function renderSeating(v) {
  const isHost = !!app.host;
  const n = v.players.length;
  const me = v.me;
  const partner = v.players.find(p => p.id === v.partnerId);
  const myTeam = v.teams[me.team];
  const readyCount = v.players.filter(p => p.ready).length;
  const meReady = v.players.find(p => p.id === me.id)?.ready;
  const seats = v.players.map(p => {
    const ang = (90 + (p.seat - me.seat) * 360 / n) * Math.PI / 180;
    const x = 50 + 39 * Math.cos(ang), y = 50 + 39 * Math.sin(ang);
    const cls = p.id === me.id ? 'me' : p.id === v.partnerId ? 'partner' : '';
    return `<div class="seat ${cls}" style="left:${x}%;top:${y}%;--tc:${teamColor(p.team)}">
      <span class="seat-name">${esc(p.name)}</span>
      ${p.ready ? '<span class="seat-ready">✓</span>' : ''}
    </div>`;
  }).join('');
  const line = partner ? `<div class="partner-line" style="--tc:${teamColor(me.team)}"></div>` : '';
  $('#screen-seating').innerHTML = `
    ${topbar('Seats &amp; partners')}
    <p class="lead">Sit around the table in this order. <b>Your partner sits directly across from you.</b></p>
    <div class="circle-wrap"><div class="circle">${line}<div class="circle-table">TABLE</div>${seats}</div></div>
    <div class="panel partner-card" style="--tc:${teamColor(me.team)}">
      <div class="label">Your partner</div>
      <div class="partner-name">${esc(partner?.name)}</div>
      <div class="team-name">Team ${esc(myTeam?.name)}</div>
    </div>
    <div class="panel secret">
      <div class="label">🤫 Secret signal idea — only your team sees this</div>
      <button class="signal ${app.showSignal ? 'shown' : ''}" data-act="toggle-signal">
        ${app.showSignal ? esc(v.signal) : 'Tap to reveal (cover your screen!)'}
      </button>
      <div class="share-row">
        <button class="btn small" data-act="new-signal">Suggest another</button>
      </div>
      <p class="hint small">Quietly agree on a signal with your partner — use this one or invent your own. It must be silent and subtle. Opponents will be watching!</p>
    </div>
    <button class="btn ${meReady ? '' : 'primary'} big" data-act="ready">${meReady ? '✓ Ready — waiting for others' : "I'm seated &amp; we have a signal"}</button>
    <p class="hint center">${readyCount}/${n} ready · the game starts when everyone is ready</p>
    ${isHost ? `<div class="share-row host-tools">
      <button class="btn small" data-act="reseat">Shuffle partners</button>
      <button class="btn small" data-act="force-start">Start now</button>
      <button class="btn small" data-act="to-lobby">Back to lobby</button>
    </div>` : ''}
  `;
}

// ---------------------------------------------------------------- GAME
function renderGame(v) {
  const me = v.me;
  const n = v.players.length;
  const dealer = v.players.find(p => p.seat === v.dealerSeat);
  const iAmDealer = dealer?.id === me.id;
  const passed = v.passVotes.includes(me.id);
  const order = [...v.players].sort((a, b) => ((a.seat - me.seat + n) % n) - ((b.seat - me.seat + n) % n));
  const scores = v.teams.map(t => `<div class="score ${t.id === me.team ? 'mine' : ''}" style="--tc:${teamColor(t.id)}">
      <span class="sname">${esc(t.name)}${t.id === me.team ? ' (you)' : ''}</span>
      <span class="sval">${t.score}</span>
    </div>`).join('');
  const strip = order.map(p => `<div class="chip ${app.online.includes(p.id) ? '' : 'off'} ${p.id === me.id ? 'me' : ''}" style="--tc:${teamColor(p.team)}">
      ${p.id === v.partnerId ? '<span class="star">★</span>' : ''}${esc(p.name)}${p.seat === v.dealerSeat ? ' <span class="dealer-tag">D</span>' : ''}${v.passVotes.includes(p.id) ? ' <span class="pass-tag">✓</span>' : ''}
    </div>`).join('');
  const table = v.table.map((c, i) => cardHTML(c, {
    attrs: c ? `data-act="slot" data-slot="${i}" data-id="${c.id}"` : '',
    cls: `${app.sel.slot === i ? 'sel' : ''} ${c && app.flash.has(c.id) ? 'flash' : ''}`,
  })).join('');
  const hand = app.hideHand
    ? v.hand.map(() => `<div class="card back"></div>`).join('')
    : v.hand.map(c => cardHTML(c, {
      attrs: `data-act="hand" data-id="${c.id}"`,
      cls: `${app.sel.hand === c.id ? 'sel' : ''} ${app.flash.has('h:' + c.id) ? 'flash' : ''}`,
    })).join('');
  const hint = app.sel.hand ? 'Now tap a table card to swap it in.'
    : app.sel.slot != null ? 'Now tap the card in your hand to give up.'
      : 'Tap a card in your hand, then a table card, to swap.';
  $('#screen-game').innerHTML = `
    <header class="game-top">
      <div class="scores">${scores}</div>
      <button class="icon-btn" data-act="menu" aria-label="Menu">☰</button>
    </header>
    <div class="meta">Round ${v.round} · first to ${v.settings.targetScore} · room ${esc(app.code)}</div>
    <div class="strip">${strip}</div>
    <div class="felt">
      <div class="felt-label">Table · dealer: ${esc(dealer?.name)}${iAmDealer ? ' (you)' : ''}</div>
      <div class="cards-row table-row">${table}</div>
      <div class="felt-actions">
        <button class="btn small ${passed ? 'on' : ''}" data-act="pass">${passed ? '✓ ' : ''}New cards? ${v.passVotes.length}/${n}</button>
        ${iAmDealer ? `<button class="btn small gold" data-act="refresh">Deal 4 new</button>` : ''}
        <span class="deck">🂠 ${v.deckCount}</span>
      </div>
    </div>
    <div class="hand-area">
      <div class="hand-label"><span>Your hand</span>
        <button class="btn tiny" data-act="hide-hand">${app.hideHand ? '👁 Show' : '🙈 Hide'}</button>
      </div>
      <div class="cards-row hand-row">${hand}</div>
      <div class="hint small center">${hint}</div>
    </div>
    <button class="kemps-btn" data-act="kemps">KEMPS!</button>
  `;
}

// ---------------------------------------------------------------- OVERLAYS
function closeOverlay() { $('#overlay').classList.add('hidden'); $('#overlay').innerHTML = ''; }

function renderOverlay(v) {
  const el = $('#overlay');
  let html = '';
  const ph = v.phase;
  if (v.reveal && ['reveal', 'roundOver', 'gameOver'].includes(ph)) html = revealHTML(v);
  else if (app.overlay === 'picker' && ph === 'playing') html = pickerHTML(v);
  else if (app.overlay === 'menu') html = menuHTML(v);
  else if (app.overlay === 'qr') html = `<div class="sheet center"><h2>Room ${esc(app.code)}</h2><div class="qr big">${qrSVG(joinURL(app.code))}</div><button class="btn big" data-act="close">Close</button></div>`;
  else app.overlay = null;
  el.innerHTML = html;
  el.classList.toggle('hidden', !html);
}

function pickerHTML(v) {
  const partner = v.players.find(p => p.id === v.partnerId);
  const opps = v.players.filter(p => p.team !== v.me.team);
  return `<div class="sheet">
    <h2>Call KEMPS! on…</h2>
    <button class="pick partner" style="--tc:${teamColor(v.me.team)}" data-act="call" data-id="${partner.id}">
      <span class="pick-name">★ ${esc(partner.name)}</span>
      <span class="pick-sub">your partner — they gave the signal</span>
    </button>
    <div class="label">…or catch an opponent holding four of a kind</div>
    <div class="opps">
      ${opps.map(p => `<button class="pick opp" style="--tc:${teamColor(p.team)}" data-act="call" data-id="${p.id}">
        <span class="pick-name">${esc(p.name)}</span><span class="pick-sub">Team ${esc(v.teams[p.team].name)}</span></button>`).join('')}
    </div>
    <p class="hint small center">Right: +1 for your team. Wrong: −1.</p>
    <button class="btn big" data-act="close">Cancel</button>
  </div>`;
}

function revealHTML(v) {
  const r = v.reveal;
  const team = v.teams[r.teamId];
  const caller = nameOf(v, r.callerId), target = nameOf(v, r.targetId);
  const ph = v.phase;
  let footer = '';
  if (ph === 'reveal') footer = `<p class="hint center">${r.endsRound ? 'Round over!' : 'Play resumes in a moment…'}</p>`;
  if (ph === 'roundOver') footer = `
    <div class="mini-scores">${v.teams.map(t => `<span style="--tc:${teamColor(t.id)}">${esc(t.name)} <b>${t.score}</b></span>`).join('')}</div>
    <button class="btn primary big" data-act="next">Deal next round</button>
    <p class="hint small center">Anyone can tap to deal.</p>`;
  if (ph === 'gameOver') {
    const w = v.teams[v.winnerTeam];
    const members = v.players.filter(p => p.team === w.id).map(p => esc(p.name)).join(' &amp; ');
    footer = `<div class="winner" style="--tc:${teamColor(w.id)}">🏆 Team ${esc(w.name)} wins!<div class="winner-names">${members}</div></div>
      <div class="mini-scores">${v.teams.map(t => `<span style="--tc:${teamColor(t.id)}">${esc(t.name)} <b>${t.score}</b></span>`).join('')}</div>
      ${app.host ? `<button class="btn primary big" data-act="again">Play again (same partners)</button>
        <button class="btn big" data-act="again-new">Play again with new partners</button>
        <button class="btn small" data-act="to-lobby">Back to lobby (add/remove players)</button>`
        : `<p class="hint center">Waiting for the host to start another game…</p>`}`;
  }
  return `<div class="sheet reveal ${r.hasFour ? 'good' : 'bad'}">
    <div class="callout">KEMPS!</div>
    <p class="center"><b>${esc(caller)}</b> called it on <b>${esc(target)}</b> <span class="muted">(${r.onPartner ? 'partner' : 'opponent'})</span></p>
    <div class="cards-row reveal-row">${r.hand.map(c => cardHTML(c, { cls: 'static' })).join('')}</div>
    <div class="verdict">${r.hasFour ? `✔ Four of a kind! Team ${esc(team.name)} +1` : `✘ Not four of a kind. Team ${esc(team.name)} −1`}</div>
    ${footer}
  </div>`;
}

function menuHTML(v) {
  const isHost = !!app.host;
  return `<div class="sheet">
    <h2>Menu</h2>
    <p class="hint">Room <b>${esc(app.code)}</b> · ${v.players.length} players · first to ${v.settings.targetScore}</p>
    ${isHost ? `<button class="btn big" data-act="show-qr">Show join QR</button>
      <button class="btn big" data-act="to-lobby">Back to lobby (ends this game)</button>` : ''}
    <details class="rules-mini"><summary>Quick rules</summary>
      <ul>
        <li>No turns: swap one hand card with one table card anytime.</li>
        <li>Four of a kind? Give your secret signal.</li>
        <li>Partner taps KEMPS! on you: +1 if you have it, −1 if not.</li>
        <li>Catch an opponent with four of a kind: +1. Wrong guess: −1.</li>
        <li>Dealer can deal 4 new table cards; or everyone votes "New cards".</li>
      </ul>
    </details>
    <button class="btn big danger" data-act="leave">${isHost ? 'Close room' : 'Leave game'}</button>
    <button class="btn big" data-act="close">Back to game</button>
  </div>`;
}

// ---------------------------------------------------------------- actions
function act(name, el) {
  const v = app.view;
  const send = a => app.client?.send(a);
  switch (name) {
    case 'leave': return leave(false);
    case 'resume-host': return startHosting(loadJSON('kemps-host'));
    case 'resume-client': {
      const c = loadJSON('kemps-client');
      if (c) { $('#name-input').value = c.name; return joinGame(c.code, c.name); }
      return;
    }
    case 'copy-link': return copyText(joinURL(app.code));
    case 'share-link': return navigator.share?.({ title: 'Join my Kemps game', text: `Room code ${app.code}`, url: joinURL(app.code) }).catch(() => {});
    case 'kick': return app.host?.kick(el.dataset.id);
    case 'score-up': return app.host?.settings({ targetScore: v.settings.targetScore + 1 });
    case 'score-dn': return app.host?.settings({ targetScore: v.settings.targetScore - 1 });
    case 'decks': return app.host?.settings({ decks: el.dataset.val });
    case 'start': return app.host?.startGame();
    case 'reseat': return app.host?.reseat();
    case 'force-start': return app.host?.startCountdown();
    case 'to-lobby':
      if (app.host && (v.phase === 'lobby' || confirm('Go back to the lobby? The current game ends.'))) { app.overlay = null; app.host.backToLobby(); }
      return;
    case 'toggle-signal': app.showSignal = !app.showSignal; return render();
    case 'new-signal': app.showSignal = true; return send({ type: 'signal' });
    case 'ready': {
      const meReady = v.players.find(p => p.id === v.me.id)?.ready;
      return send({ type: 'ready', ready: !meReady });
    }
    case 'hand': {
      const id = el.dataset.id;
      if (app.sel.slot != null) return doSwap(id, app.sel.slot, app.sel.slotCardId);
      app.sel.hand = app.sel.hand === id ? null : id;
      return render();
    }
    case 'slot': {
      const slot = +el.dataset.slot, id = el.dataset.id;
      if (app.sel.hand) return doSwap(app.sel.hand, slot, id);
      if (app.sel.slot === slot) { app.sel.slot = null; app.sel.slotCardId = null; }
      else { app.sel.slot = slot; app.sel.slotCardId = id; }
      return render();
    }
    case 'pass': return send({ type: 'pass', on: !v.passVotes.includes(v.me.id) });
    case 'refresh': return send({ type: 'refresh' });
    case 'hide-hand': app.hideHand = !app.hideHand; app.sel.hand = null; return render();
    case 'kemps': app.overlay = 'picker'; return render();
    case 'call': app.overlay = null; send({ type: 'kemps', targetId: el.dataset.id }); return render();
    case 'next': return send({ type: 'next' });
    case 'again': return app.host?.playAgain(false);
    case 'again-new': return app.host?.playAgain(true);
    case 'menu': app.overlay = 'menu'; return render();
    case 'show-qr': app.overlay = 'qr'; return render();
    case 'close': app.overlay = null; return render();
  }
}

function doSwap(handCardId, slot, tableCardId) {
  app.client?.send({ type: 'swap', handCardId, slot, tableCardId });
  app.flash.add('h:' + tableCardId);
  app.sel = { hand: null, slot: null, slotCardId: null };
  render();
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  e.preventDefault();
  act(el.dataset.act, el);
});

// tap outside a sheet closes picker/menu
$('#overlay').addEventListener('click', e => {
  if (e.target.id === 'overlay' && ['picker', 'menu', 'qr'].includes(app.overlay)) { app.overlay = null; render(); }
});

// ---------------------------------------------------------------- misc helpers
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
}

function busy(on, msg = '') {
  document.body.classList.toggle('busy', on);
  ['#btn-host', '#btn-join'].forEach(s => ($(s).disabled = on));
  if (on && msg) toast(msg);
  if (!on) $('#toast').classList.add('hidden');
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Invite link copied!'); }
  catch { prompt('Copy this link:', text); }
}

function vibrate(p) { try { navigator.vibrate?.(p); } catch {} }

function playCountdown() {
  const el = $('#countdown');
  const steps = ['Ready…', 'Set…', 'GO!'];
  el.classList.remove('hidden');
  steps.forEach((s, i) => setTimeout(() => { el.textContent = s; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }, i * 1000));
  setTimeout(() => el.classList.add('hidden'), 3600);
}

let wakeLock = null;
async function requestWakeLock() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => { if (app.client && document.visibilityState === 'visible') requestWakeLock(); });

window.addEventListener('beforeunload', e => {
  if (app.host && app.view && app.view.phase !== 'lobby') { e.preventDefault(); e.returnValue = ''; }
});

// ---------------------------------------------------------------- boot
function boot() {
  $('#name-input').value = localStorage.getItem('kemps-name') || '';
  const room = Net.normalizeCode(params.get('room'));
  if (room) $('#code-input').value = room;
  $('#code-input').addEventListener('input', e => { e.target.value = Net.normalizeCode(e.target.value); });
  $('#btn-host').addEventListener('click', () => startHosting(null));
  $('#btn-join').addEventListener('click', () => joinGame($('#code-input').value));
  $('#code-input').addEventListener('keydown', e => { if (e.key === 'Enter') joinGame($('#code-input').value); });
  $('#link-local').addEventListener('click', e => { e.preventDefault(); location.href = location.pathname + '?local=1'; });
  if (LOCAL) {
    document.body.classList.add('local-mode');
    $('.foot').innerHTML = '<b>Local test mode:</b> every browser tab is a separate player. <a href="./">Back to normal mode</a>';
  }
  renderHome();
  // Auto-rejoin when opening an invite link for a room you were already in.
  const c = loadJSON('kemps-client');
  if (room && c && c.code === room && Date.now() - c.savedAt < SESSION_TTL && !!c.local === LOCAL) {
    $('#name-input').value = c.name;
    joinGame(room, c.name);
  } else if (room) {
    (localStorage.getItem('kemps-name') ? $('#btn-join') : $('#name-input')).focus();
  }
}
boot();

// Expose for debugging in the console.
window.kemps = app;
