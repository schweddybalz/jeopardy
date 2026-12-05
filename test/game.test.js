// End-to-end: a TV host and two phones play through a whole game against a local fixture.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeop-'));
process.env.DATA_DIR = dir;
process.env.PORT = 18000 + Math.floor(Math.random() * 1000);
process.env.HOST_KEY = 'secret';

const { io } = require('socket.io-client');

// fixture game, already "cached" so nothing is fetched
const cat = (k, c, base) => ({ name: `${k} CAT ${c}`, clues: [1, 2, 3, 4, 5].map((r) => ({ value: base * r, text: `${k} clue ${c}-${r}`, answer: `Answer ${k}${c}${r}`, dd: k === 'J' && c === 3 && r === 4, media: null })) });
const game = {
  id: 4242, title: 'Show #4242', comments: '',
  rounds: [
    { name: 'Jeopardy!', key: 'J', max: 1000, usable: 30, categories: [1, 2, 3, 4, 5, 6].map((c) => cat('J', c, 200)) },
    { name: 'Double Jeopardy!', key: 'DJ', max: 2000, usable: 30, categories: [1, 2, 3, 4, 5, 6].map((c) => cat('DJ', c, 400)) },
  ],
  final: { category: 'POTPOURRI', text: 'Final clue', answer: 'Mount Everest', media: null },
};
fs.mkdirSync(path.join(dir, 'games'), { recursive: true });
fs.writeFileSync(path.join(dir, 'games', '4242.json'), JSON.stringify(game));

require('../server.js');
const URL = `http://localhost:${process.env.PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(auth) {
  const s = io(URL, { auth, transports: ['websocket'] });
  s.state = null;
  s.on('state', (st) => (s.state = st));
  return s;
}
async function until(s, fn, ms = 4000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (s.state && fn(s.state)) return s.state; await wait(20); }
  throw new Error('timeout; phase=' + (s.state && s.state.phase));
}
const join = (s, name) => new Promise((r) => s.emit('join', { name }, r));
const score = (st, id) => st.players.find((p) => p.id === id).score;

test('full game flow', async () => {
  const bad = client({ role: 'tv', key: 'wrong' });
  const tv = client({ role: 'tv', key: 'secret' });
  const a = client({}), b = client({});
  await until(tv, () => true);
  const A = (await join(a, 'Amy')).pid;
  const B = (await join(b, 'Bob')).pid;
  assert.ok(A && B && A !== B);
  assert.equal((await join(client({}), 'amy')).name, 'amy 2', 'duplicate names get a suffix');

  // non-host TV cannot load
  bad.emit('host:load', { mode: 'game', value: '4242' });
  await wait(150);
  assert.equal(tv.state.game, null);

  tv.emit('host:settings', { readAloud: false });
  tv.emit('host:load', { mode: 'game', value: 'https://j-archive.com/showgame.php?game_id=4242' });
  await until(tv, (s) => s.game && s.game.id === 4242);
  tv.emit('host:kick', { pid: tv.state.players[2].id });
  await until(tv, (s) => s.players.length === 2);
  tv.emit('host:start');
  await until(tv, (s) => s.phase === 'round_intro');
  tv.emit('host:control', { pid: A });
  tv.emit('host:continue');
  let st = await until(tv, (s) => s.phase === 'board' && s.control === A);
  assert.equal(st.board[0].clues[0].value, 200);

  // Bob can't pick; Amy can
  b.emit('pick', { c: 0, row: 0 });
  await wait(100);
  assert.equal(tv.state.phase, 'board');
  a.emit('pick', { c: 0, row: 0 });
  st = await until(tv, (s) => s.phase === 'clue' && s.clue.sub === 'reading');
  assert.equal(st.clue.answer, null, 'answer hidden during clue');

  // Bob buzzes early -> locked briefly; host readDone opens buzzers
  const early = await new Promise((r) => b.emit('buzz', r));
  assert.equal(early, 'early');
  tv.emit('host:readDone', { seq: st.clue.seq });
  await until(tv, (s) => s.clue.sub === 'open');
  const bEarly = await new Promise((r) => b.emit('buzz', r));
  assert.equal(bEarly, 'early', 'early-buzz lockout still active');
  assert.equal(await new Promise((r) => a.emit('buzz', r)), 'ok');
  await until(tv, (s) => s.clue.sub === 'answering' && s.clue.answering === A);
  a.emit('answer', { text: 'what is a wrong thing' });
  st = await until(tv, (s) => s.clue && s.clue.sub === 'open' && s.clue.buzzedOut.includes(A));
  assert.equal(score(st, A), -200);
  assert.equal(await new Promise((r) => a.emit('buzz', r)), 'ignored');
  await wait(260);
  assert.equal(await new Promise((r) => b.emit('buzz', r)), 'ok');
  await until(tv, (s) => s.clue.answering === B);
  b.emit('draft', { text: 'answer j1' });
  b.emit('answer', { text: 'What is Answer J11?' });
  st = await until(tv, (s) => s.phase === 'reveal');
  assert.equal(st.clue.answer, 'Answer J11');
  assert.equal(score(st, B), 200);
  assert.equal(st.control, B);

  // host override Amy's miss -> correct (+400 swing)
  tv.emit('host:override', { i: 0 });
  st = await until(tv, (s) => score(s, A) === 200);
  assert.equal(st.hold, true);
  assert.equal(st.control, A);

  // Amy picks the Daily Double straight from the reveal screen
  a.emit('pick', { c: 2, row: 3 });
  st = await until(tv, (s) => s.phase === 'dd_wager' && s.clue.ddPlayer === A);
  const tooBig = await new Promise((r) => a.emit('wager', { amount: 5000 }, r));
  assert.match(tooBig.error, /\$1,000/);
  assert.equal((await new Promise((r) => a.emit('wager', { amount: 1000 }, r))).error, null);
  st = await until(tv, (s) => s.phase === 'clue' && s.clue.sub === 'reading');
  assert.equal(await new Promise((r) => b.emit('buzz', r)), 'ignored', 'no buzzing on a Daily Double');
  tv.emit('host:readDone', { seq: st.clue.seq });
  await until(tv, (s) => s.clue.sub === 'answering' && s.clue.answering === A);
  a.emit('answer', { text: 'answer j34' });
  st = await until(tv, (s) => s.phase === 'reveal');
  assert.equal(score(st, A), 1200);

  // skip to Double Jeopardy: control to lowest score (Bob)
  tv.emit('host:continue');
  await until(tv, (s) => s.phase === 'board');
  tv.emit('host:skip');
  st = await until(tv, (s) => s.phase === 'round_intro' && s.roundIndex === 1);
  assert.equal(st.control, B);
  tv.emit('host:continue');
  await until(tv, (s) => s.phase === 'board');
  b.emit('pick', { c: 5, row: 4 });
  st = await until(tv, (s) => s.phase === 'clue');
  tv.emit('host:readDone', { seq: st.clue.seq });
  await until(tv, (s) => s.clue.sub === 'open');
  b.emit('buzz');
  await until(tv, (s) => s.clue.answering === B);
  b.emit('answer', { text: 'answer dj65' });
  st = await until(tv, (s) => s.phase === 'reveal');
  assert.equal(score(st, B), 2200);

  // to Final
  tv.emit('host:continue');
  await until(tv, (s) => s.phase === 'board');
  tv.emit('host:skip');
  st = await until(tv, (s) => s.phase === 'final_wager');
  assert.deepEqual(st.final.eligible.sort(), [A, B].sort());
  assert.equal(st.final.text, null, 'final clue hidden during wagers');
  assert.ok((await new Promise((r) => a.emit('finalWager', { amount: 1201 }, r))).error);
  a.emit('finalWager', { amount: 1200 }, () => {});
  b.emit('finalWager', { amount: 100 }, () => {});
  st = await until(tv, (s) => s.phase === 'final_clue');
  assert.equal(st.final.text, 'Final clue');
  tv.emit('host:readDone', { seq: st.final.seq });
  await until(tv, (s) => s.final.sub === 'answering');
  a.emit('finalAnswer', { text: 'what is everest', final: true });
  b.emit('finalAnswer', { text: 'K2' }); // draft only: counts when time is ended
  await wait(100);
  tv.emit('host:continue'); // end & reveal
  st = await until(tv, (s) => s.phase === 'final_reveal');
  assert.deepEqual(st.final.revealOrder, [A, B]); // lowest first
  tv.emit('host:continue');
  st = await until(tv, (s) => s.final.revealIdx === 0);
  assert.equal(score(st, A), 2400);
  tv.emit('host:continue');
  st = await until(tv, (s) => s.final.revealIdx === 1);
  assert.equal(st.final.results[B].text, 'K2');
  assert.equal(score(st, B), 2100);
  tv.emit('host:finalOverride', { pid: B });
  st = await until(tv, (s) => score(s, B) === 2300);
  tv.emit('host:continue');
  st = await until(tv, (s) => s.final.answer === 'Mount Everest');
  tv.emit('host:continue');
  st = await until(tv, (s) => s.phase === 'gameover');

  // reconnect keeps your seat
  const a2 = client({});
  const again = await new Promise((r) => a2.emit('join', { pid: A }, r));
  assert.equal(again.pid, A);

  tv.emit('host:newGame');
  st = await until(tv, (s) => s.phase === 'lobby' && !s.game);
  assert.ok(st.players.every((p) => p.score === 0));
  for (const s of [bad, tv, a, b, a2]) s.close();
  setTimeout(() => process.exit(0), 50);
});
