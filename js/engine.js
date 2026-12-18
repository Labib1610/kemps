// Kemps game engine — pure rules, no networking or DOM.
// The host device owns the full state; every player only receives viewFor(state, playerId).

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const SUITS = ['♠', '♥', '♦', '♣'];
export const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Gold', 'Purple', 'Orange'];
export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 12;
export const HAND_SIZE = 4;
export const TABLE_SIZE = 4;

export const SIGNAL_IDEAS = [
  'Touch your left earlobe', 'Puff out your cheeks', 'Tap your chin twice', 'Raise both eyebrows',
  'Wink with your left eye', 'Pucker your lips', 'Scratch your nose', 'Tuck hair behind your ear',
  'Rub your eyebrow', 'Blink slowly three times', 'Tilt your head to the right', 'Bite your lower lip',
  'Touch your collar', 'Rest your chin on your fist', 'Lick your lips', 'Glance at the ceiling',
  'Crack your knuckles', 'Adjust your glasses or sleeve', 'Stretch your neck', 'Smile with closed lips',
];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function createDeck(numDecks = 1) {
  const cards = [];
  for (let d = 0; d < numDecks; d++)
    for (const s of SUITS)
      for (const r of RANKS) cards.push({ id: `${r}${s}${d}`, r, s });
  return cards;
}

export function decksFor(state) {
  const s = state.settings.decks;
  if (s === 1 || s === 2) return s;
  return state.players.length <= 4 ? 1 : 2; // 'auto'
}

export function isFourOfAKind(hand) {
  return hand.length === HAND_SIZE && hand.every(c => c.r === hand[0].r);
}

export function partnerSeat(seat, n) { return (seat + n / 2) % n; }
export function teamOfSeat(seat, n) { return seat % (n / 2); }

function ok(extra = {}) { return { ok: true, ...extra }; }
function fail(error) { return { ok: false, error }; }

function player(state, pid) { return state.players.find(p => p.id === pid); }

function log(state, text) {
  state.log.push({ t: Date.now(), text });
  if (state.log.length > 30) state.log.shift();
}

// ---------- Lobby ----------

export function createGame(settings = {}) {
  return {
    v: 1,
    phase: 'lobby',
    settings: { targetScore: 4, decks: 'auto', ...settings },
    players: [],          // {id, name, seat, team, ready}
    teams: [],            // {id, name, score}
    teamSignals: {},      // teamId -> suggested signal (private to team)
    round: 0,
    dealerSeat: -1,
    deck: [], discard: [], table: [], hands: {},
    passVotes: [],
    reveal: null,
    winnerTeam: null,
    log: [],
    seq: 0,
  };
}

export function addPlayer(state, id, name) {
  if (player(state, id)) return ok();
  if (state.phase !== 'lobby') return fail('The game has already started.');
  if (state.players.length >= MAX_PLAYERS) return fail(`Max ${MAX_PLAYERS} players.`);
  name = String(name || '').trim().slice(0, 16) || 'Player';
  let base = name, n = 2;
  while (state.players.some(p => p.name.toLowerCase() === name.toLowerCase())) name = `${base} ${n++}`;
  state.players.push({ id, name, seat: state.players.length, team: null, ready: false });
  return ok({ name });
}

export function removePlayer(state, id) {
  if (state.phase !== 'lobby') return fail('Players can only be removed in the lobby.');
  state.players = state.players.filter(p => p.id !== id);
  state.players.forEach((p, i) => (p.seat = i));
  return ok();
}

export function updateSettings(state, patch) {
  if (state.phase !== 'lobby' && state.phase !== 'seating' && state.phase !== 'gameOver')
    return fail('Settings can only change between games.');
  const s = { ...state.settings };
  if (patch.targetScore != null) s.targetScore = Math.max(1, Math.min(20, Math.round(+patch.targetScore) || 4));
  if (patch.decks != null) s.decks = [1, 2].includes(+patch.decks) ? +patch.decks : 'auto';
  state.settings = s;
  return ok();
}

// Randomly seat everyone; partners end up directly across the circle.
export function assignSeats(state, rng = Math.random) {
  const n = state.players.length;
  if (n < MIN_PLAYERS) return fail(`Need at least ${MIN_PLAYERS} players.`);
  if (n % 2) return fail('Kemps needs an even number of players (teams of two).');
  const order = shuffle(state.players, rng);
  order.forEach((p, i) => { p.seat = i; p.team = teamOfSeat(i, n); p.ready = false; });
  state.players = order;
  const ideas = shuffle(SIGNAL_IDEAS, rng);
  state.teams = Array.from({ length: n / 2 }, (_, t) => ({ id: t, name: TEAM_NAMES[t], score: 0 }));
  state.teamSignals = {};
  state.teams.forEach((t, i) => (state.teamSignals[t.id] = ideas[i % ideas.length]));
  state.phase = 'seating';
  state.round = 0;
  state.winnerTeam = null;
  state.dealerSeat = Math.floor(rng() * n) - 1;
  log(state, 'Seats and partners assigned.');
  return ok();
}

export function setReady(state, pid, ready = true) {
  if (state.phase !== 'seating') return fail('Not in seating phase.');
  const p = player(state, pid);
  if (!p) return fail('Unknown player.');
  p.ready = !!ready;
  return ok({ allReady: state.players.every(q => q.ready) });
}

export function newSignalIdea(state, pid, rng = Math.random) {
  const p = player(state, pid);
  if (!p || p.team == null) return fail('No team yet.');
  const cur = state.teamSignals[p.team];
  const options = SIGNAL_IDEAS.filter(s => s !== cur);
  state.teamSignals[p.team] = options[Math.floor(rng() * options.length)];
  return ok();
}

// ---------- Rounds ----------

function draw(state, rng) {
  if (state.deck.length === 0) {
    if (state.discard.length === 0) return null;
    state.deck = shuffle(state.discard, rng);
    state.discard = [];
    log(state, 'Discard pile reshuffled into the deck.');
  }
  return state.deck.pop();
}

export function startRound(state, rng = Math.random) {
  if (!['seating', 'roundOver', 'countdown'].includes(state.phase)) return fail('Cannot start a round now.');
  const n = state.players.length;
  state.round += 1;
  state.dealerSeat = (state.dealerSeat + 1 + n) % n;
  state.deck = shuffle(createDeck(decksFor(state)), rng);
  state.discard = [];
  state.hands = {};
  // Deal one card at a time starting left of the dealer, like at a real table.
  for (let k = 0; k < HAND_SIZE; k++)
    for (let i = 1; i <= n; i++) {
      const p = state.players[(state.dealerSeat + i) % n];
      (state.hands[p.id] ||= []).push(state.deck.pop());
    }
  state.table = Array.from({ length: TABLE_SIZE }, () => state.deck.pop());
  state.passVotes = [];
  state.reveal = null;
  state.phase = 'playing';
  log(state, `Round ${state.round} — ${state.players[state.dealerSeat].name} deals.`);
  return ok();
}

// Discard one hand card onto a table slot and take the card that was there.
export function swap(state, pid, handCardId, slot, expectedTableCardId) {
  if (state.phase !== 'playing') return fail('Play is paused.');
  const hand = state.hands[pid];
  if (!hand) return fail('You are not in this round.');
  const hi = hand.findIndex(c => c.id === handCardId);
  if (hi < 0) return fail('That card is not in your hand.');
  if (!(slot >= 0 && slot < TABLE_SIZE)) return fail('Bad table slot.');
  const tableCard = state.table[slot];
  if (!tableCard || tableCard.id !== expectedTableCardId) return fail('Too slow — someone grabbed that card!');
  const handCard = hand[hi];
  hand[hi] = tableCard;
  state.table[slot] = handCard;
  state.passVotes = [];
  return ok();
}

function refreshTable(state, rng, why) {
  for (const c of state.table) if (c) state.discard.push(c);
  state.table = Array.from({ length: TABLE_SIZE }, () => draw(state, rng));
  state.passVotes = [];
  log(state, why);
}

// The dealer may clear the table and deal four new cards at any time.
export function dealerRefresh(state, pid, rng = Math.random) {
  if (state.phase !== 'playing') return fail('Play is paused.');
  const p = player(state, pid);
  if (!p) return fail('Unknown player.');
  if (p.seat !== state.dealerSeat) return fail('Only the dealer can deal new cards. Vote instead!');
  refreshTable(state, rng, `${p.name} (dealer) dealt four new cards.`);
  return ok();
}

// Anyone can vote "nobody wants these"; when everyone votes, new cards are dealt automatically.
export function votePass(state, pid, on = true, rng = Math.random) {
  if (state.phase !== 'playing') return fail('Play is paused.');
  if (!player(state, pid)) return fail('Unknown player.');
  state.passVotes = state.passVotes.filter(x => x !== pid);
  if (on) state.passVotes.push(pid);
  if (state.passVotes.length === state.players.length) {
    refreshTable(state, rng, 'Everyone passed — four new cards dealt.');
    return ok({ refreshed: true });
  }
  return ok();
}

// Call "Kemps!" on a player (your partner, or an opponent you think has four of a kind).
export function callKemps(state, callerId, targetId) {
  if (state.phase !== 'playing') return fail('Play is paused.');
  const caller = player(state, callerId), target = player(state, targetId);
  if (!caller || !target) return fail('Unknown player.');
  if (callerId === targetId) return fail("You can't call Kemps on yourself — signal your partner!");
  const hand = state.hands[targetId].slice();
  const hasFour = isFourOfAKind(hand);
  const onPartner = caller.team === target.team;
  const team = state.teams[caller.team];
  const delta = hasFour ? 1 : -1;
  team.score += delta;
  const endsRound = hasFour;
  state.reveal = {
    callerId, targetId, hand, hasFour, onPartner, teamId: team.id, delta, endsRound, at: Date.now(),
  };
  if (hasFour && team.score >= state.settings.targetScore) state.winnerTeam = team.id;
  state.phase = 'reveal';
  log(state, `${caller.name} called KEMPS on ${target.name}: ${hasFour ? 'correct' : 'wrong'} (${team.name} ${delta > 0 ? '+1' : '−1'}).`);
  return ok({ hasFour });
}

// Host calls this a few seconds after a reveal.
export function finishReveal(state) {
  if (state.phase !== 'reveal' || !state.reveal) return fail('Nothing to finish.');
  if (state.winnerTeam != null) state.phase = 'gameOver';
  else if (state.reveal.endsRound) state.phase = 'roundOver';
  else { state.phase = 'playing'; state.reveal = null; }
  return ok();
}

export function playAgain(state, rng = Math.random, reseat = false) {
  if (state.phase !== 'gameOver') return fail('Game is not over.');
  if (reseat) return assignSeats(state, rng);
  state.teams.forEach(t => (t.score = 0));
  state.winnerTeam = null;
  state.round = 0;
  state.reveal = null;
  state.players.forEach(p => (p.ready = false));
  state.phase = 'seating';
  return ok();
}

// Lightweight action dispatcher used by the host.
export function applyAction(state, pid, a, rng = Math.random) {
  switch (a && a.type) {
    case 'swap': return swap(state, pid, a.handCardId, a.slot, a.tableCardId);
    case 'refresh': return dealerRefresh(state, pid, rng);
    case 'pass': return votePass(state, pid, !!a.on, rng);
    case 'kemps': return callKemps(state, pid, a.targetId);
    case 'ready': return setReady(state, pid, a.ready !== false);
    case 'signal': return newSignalIdea(state, pid, rng);
    default: return fail('Unknown action.');
  }
}

// What a single player is allowed to see.
export function viewFor(state, pid) {
  const me = player(state, pid);
  const n = state.players.length;
  return {
    phase: state.phase,
    settings: state.settings,
    decks: state.players.length ? decksFor(state) : 1,
    me: me ? { id: me.id, name: me.name, seat: me.seat, team: me.team } : null,
    partnerId: me && me.team != null ? state.players[partnerSeat(me.seat, n)]?.id : null,
    players: state.players.map(p => ({ id: p.id, name: p.name, seat: p.seat, team: p.team, ready: p.ready })),
    teams: state.teams,
    signal: me && me.team != null ? state.teamSignals[me.team] : null,
    round: state.round,
    dealerSeat: state.dealerSeat,
    table: state.table,
    hand: (me && state.hands[me.id]) || [],
    deckCount: state.deck.length,
    passVotes: state.passVotes,
    reveal: state.reveal,
    winnerTeam: state.winnerTeam,
    log: state.log.slice(-6),
    hostId: state.hostId || null,
    seq: state.seq,
  };
}
