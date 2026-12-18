import assert from 'node:assert/strict';
import * as E from '../js/engine.js';

const rng = E.mulberry32(42);
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('✓', name); };

function newGame(n = 4, settings) {
  const s = E.createGame(settings);
  for (let i = 0; i < n; i++) assert.ok(E.addPlayer(s, 'p' + i, 'P' + i).ok);
  return s;
}
function started(n = 4) {
  const s = newGame(n);
  assert.ok(E.assignSeats(s, rng).ok);
  assert.ok(E.startRound(s, rng).ok);
  return s;
}
function countCards(s) {
  return s.deck.length + s.discard.length + s.table.filter(Boolean).length + Object.values(s.hands).reduce((a, h) => a + h.length, 0);
}
function allIds(s) {
  return [...s.deck, ...s.discard, ...s.table, ...Object.values(s.hands).flat()].map(c => c.id);
}

test('deck sizes', () => {
  assert.equal(E.createDeck(1).length, 52);
  assert.equal(new Set(E.createDeck(2).map(c => c.id)).size, 104);
});

test('needs even players >= 4', () => {
  assert.equal(E.assignSeats(newGame(3), rng).ok, false);
  assert.equal(E.assignSeats(newGame(5), rng).ok, false);
  assert.equal(E.assignSeats(newGame(2), rng).ok, false);
  assert.ok(E.assignSeats(newGame(6), rng).ok);
});

test('duplicate names get suffixed', () => {
  const s = E.createGame();
  E.addPlayer(s, 'a', 'Sam'); E.addPlayer(s, 'b', 'sam');
  assert.equal(s.players[1].name, 'sam 2');
});

test('partners sit across, teams of two', () => {
  for (const n of [4, 6, 8, 12]) {
    const s = newGame(n); E.assignSeats(s, rng);
    assert.equal(s.teams.length, n / 2);
    for (const p of s.players) {
      const partner = s.players.find(q => q.seat === (p.seat + n / 2) % n);
      assert.equal(partner.team, p.team);
      assert.notEqual(partner.id, p.id);
    }
  }
});

test('deal: 4 cards each, 4 on table, auto decks', () => {
  const s = started(4);
  assert.equal(E.decksFor(s), 1);
  for (const p of s.players) assert.equal(s.hands[p.id].length, 4);
  assert.equal(s.table.length, 4);
  assert.equal(countCards(s), 52);
  const s6 = started(6);
  assert.equal(E.decksFor(s6), 2);
  assert.equal(countCards(s6), 104);
});

test('swap exchanges one hand card with a table card', () => {
  const s = started();
  const pid = s.players[0].id;
  const h = s.hands[pid][0], t = s.table[2];
  assert.ok(E.swap(s, pid, h.id, 2, t.id).ok);
  assert.equal(s.table[2].id, h.id);
  assert.ok(s.hands[pid].some(c => c.id === t.id));
  assert.equal(s.hands[pid].length, 4);
  assert.equal(countCards(s), 52);
  assert.equal(new Set(allIds(s)).size, 52);
});

test('stale swap (card already taken) is rejected', () => {
  const s = started();
  const [a, b] = s.players.map(p => p.id);
  const t = s.table[0];
  assert.ok(E.swap(s, a, s.hands[a][0].id, 0, t.id).ok);
  const r = E.swap(s, b, s.hands[b][0].id, 0, t.id);
  assert.equal(r.ok, false);
  assert.match(r.error, /Too slow/);
});

test('cannot swap a card you do not hold', () => {
  const s = started();
  const [a, b] = s.players.map(p => p.id);
  assert.equal(E.swap(s, a, s.hands[b][0].id, 0, s.table[0].id).ok, false);
});

test('only dealer can refresh; refresh conserves cards', () => {
  const s = started();
  const dealer = s.players[s.dealerSeat].id;
  const other = s.players.find(p => p.id !== dealer).id;
  assert.equal(E.dealerRefresh(s, other, rng).ok, false);
  const before = s.table.map(c => c.id).join();
  assert.ok(E.dealerRefresh(s, dealer, rng).ok);
  assert.notEqual(s.table.map(c => c.id).join(), before);
  assert.equal(s.discard.length, 4);
  assert.equal(countCards(s), 52);
});

test('everyone passing refreshes table; swap clears votes', () => {
  const s = started();
  const ids = s.players.map(p => p.id);
  E.votePass(s, ids[0], true, rng); E.votePass(s, ids[1], true, rng);
  assert.equal(s.passVotes.length, 2);
  E.swap(s, ids[2], s.hands[ids[2]][0].id, 0, s.table[0].id);
  assert.equal(s.passVotes.length, 0);
  const before = s.table.map(c => c.id).join();
  let r;
  for (const id of ids) r = E.votePass(s, id, true, rng);
  assert.ok(r.refreshed);
  assert.notEqual(s.table.map(c => c.id).join(), before);
});

test('deck reshuffles discard when it runs out', () => {
  const s = started();
  const dealer = s.players[s.dealerSeat].id;
  for (let i = 0; i < 30; i++) assert.ok(E.dealerRefresh(s, dealer, rng).ok);
  assert.equal(countCards(s), 52);
  assert.equal(new Set(allIds(s)).size, 52);
  assert.ok(s.table.every(Boolean));
});

function giveFour(s, pid, rank = '8') {
  // move four cards of `rank` into pid's hand (swap ownership around for test only)
  const want = [...s.deck, ...s.table, ...Object.values(s.hands).flat()].filter(c => c.r === rank).slice(0, 4);
  const others = s.hands[pid].filter(c => c.r !== rank);
  // put pid's old cards where the wanted cards came from
  for (const w of want) {
    if (s.hands[pid].some(c => c.id === w.id)) continue;
    const give = others.pop();
    for (const key of Object.keys(s.hands)) { const i = s.hands[key].findIndex(c => c.id === w.id); if (i >= 0) s.hands[key][i] = give; }
    let i = s.table.findIndex(c => c.id === w.id); if (i >= 0) s.table[i] = give;
    i = s.deck.findIndex(c => c.id === w.id); if (i >= 0) s.deck[i] = give;
    const j = s.hands[pid].findIndex(c => c.id === give.id); s.hands[pid][j] = w;
  }
  assert.ok(E.isFourOfAKind(s.hands[pid]));
}

test('correct Kemps on partner: +1, round ends', () => {
  const s = started();
  const a = s.players[0], partner = s.players[2];
  assert.equal(a.team, partner.team);
  giveFour(s, partner.id);
  assert.equal(countCards(s), 52);
  const r = E.callKemps(s, a.id, partner.id);
  assert.ok(r.ok && r.hasFour);
  assert.equal(s.teams[a.team].score, 1);
  assert.equal(s.phase, 'reveal');
  E.finishReveal(s);
  assert.equal(s.phase, 'roundOver');
  assert.ok(E.startRound(s, rng).ok);
  assert.equal(s.round, 2);
});

test('wrong Kemps on partner: −1, play continues', () => {
  const s = started();
  const a = s.players[0], partner = s.players[2];
  if (E.isFourOfAKind(s.hands[partner.id])) return;
  E.callKemps(s, a.id, partner.id);
  assert.equal(s.teams[a.team].score, -1);
  E.finishReveal(s);
  assert.equal(s.phase, 'playing');
});

test('catching an opponent: +1 to caller; wrong: −1', () => {
  const s = started();
  const a = s.players[0], opp = s.players[1];
  assert.notEqual(a.team, opp.team);
  giveFour(s, opp.id, 'Q');
  E.callKemps(s, a.id, opp.id);
  assert.equal(s.teams[a.team].score, 1);
  assert.equal(s.teams[opp.team].score, 0);
  E.finishReveal(s); E.startRound(s, rng);
  const opp2 = s.players[3];
  if (!E.isFourOfAKind(s.hands[opp2.id])) { E.callKemps(s, a.id, opp2.id); assert.equal(s.teams[a.team].score, 0); }
});

test('cannot call on yourself; cannot act during reveal', () => {
  const s = started();
  const a = s.players[0];
  assert.equal(E.callKemps(s, a.id, a.id).ok, false);
  E.callKemps(s, a.id, s.players[1].id);
  assert.equal(E.callKemps(s, s.players[1].id, a.id).ok, false);
  assert.equal(E.swap(s, a.id, s.hands[a.id][0].id, 0, s.table[0].id).ok, false);
});

test('game ends at target score, play again resets', () => {
  const s = newGame(4, { targetScore: 2 });
  E.assignSeats(s, rng);
  const a = s.players[0], partner = s.players[2];
  for (let round = 0; round < 2; round++) {
    E.startRound(s, rng);
    giveFour(s, partner.id, 'K');
    E.callKemps(s, a.id, partner.id);
    E.finishReveal(s);
  }
  assert.equal(s.phase, 'gameOver');
  assert.equal(s.winnerTeam, a.team);
  assert.ok(E.playAgain(s, rng).ok);
  assert.equal(s.phase, 'seating');
  assert.ok(s.teams.every(t => t.score === 0));
});

test('views hide other hands', () => {
  const s = started();
  const v = E.viewFor(s, s.players[0].id);
  assert.deepEqual(v.hand, s.hands[s.players[0].id]);
  assert.ok(!('hands' in v) && !('deck' in v));
  assert.equal(v.partnerId, s.players[2].id);
  assert.equal(v.signal, s.teamSignals[s.players[0].team]);
  const json = JSON.stringify(v);
  for (const c of s.hands[s.players[1].id]) assert.ok(!json.includes(`"${c.id}"`) || s.table.some(t => t.id === c.id));
});

test('random play keeps invariants (fuzz)', () => {
  for (let g = 0; g < 50; g++) {
    const n = [4, 6, 8][g % 3];
    const s = started(n);
    const total = countCards(s);
    for (let step = 0; step < 400; step++) {
      const p = s.players[Math.floor(rng() * n)];
      const x = rng();
      if (s.phase !== 'playing') { E.finishReveal(s); if (s.phase === 'roundOver') E.startRound(s, rng); if (s.phase === 'gameOver') break; continue; }
      if (x < 0.85) { const slot = Math.floor(rng() * 4); E.swap(s, p.id, s.hands[p.id][Math.floor(rng() * 4)].id, slot, s.table[slot].id); }
      else if (x < 0.93) E.votePass(s, p.id, true, rng);
      else if (x < 0.97) E.dealerRefresh(s, s.players[s.dealerSeat].id, rng);
      else E.callKemps(s, p.id, s.players[(p.seat + 1 + Math.floor(rng() * (n - 1))) % n].id);
      assert.equal(countCards(s), total);
      assert.equal(new Set(allIds(s)).size, total);
      for (const q of s.players) assert.equal(s.hands[q.id].length, 4);
    }
  }
});

console.log(`\nAll ${passed} tests passed.`);
