// Home Jeopardy — TV board + phone buzzers, clues from J! Archive.
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const J = require('./jarchive');
const { judge } = require('./judge');

const PORT = Number(process.env.PORT) || 8095;
const HOST_KEY = process.env.HOST_KEY || '';
const PUBLIC_URL = process.env.PUBLIC_URL || '';

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/tv', (_, res) => res.sendFile(path.join(__dirname, 'public', 'tv.html')));
app.get('/config', (_, res) => res.json({ publicUrl: PUBLIC_URL, hostKeyRequired: !!HOST_KEY }));
app.get('/qr.svg', async (req, res) => {
  const svg = await QRCode.toString(String(req.query.text || ''), { type: 'svg', margin: 1 });
  res.type('image/svg+xml').send(svg);
});

// ---------------- state ----------------
const S = {
  phase: 'lobby', // lobby | round_intro | board | dd_wager | clue | reveal | final_wager | final_clue | final_reveal | gameover
  settings: { readAloud: true, buzzSeconds: 6, answerSeconds: 15, ddSeconds: 20, finalSeconds: 30 },
  game: null,
  loading: false,
  loadError: null,
  roundIndex: 0,
  players: new Map(),
  order: [],
  control: null,
  cur: null,
  final: null,
  seq: 0,
  hold: false,
};

let timer = null;
const setTimer = (ms, fn) => { clearTimeout(timer); timer = setTimeout(() => { timer = null; fn(); }, ms); };
const clearTimer = () => { clearTimeout(timer); timer = null; };
const now = () => Date.now();
const round = () => (S.game ? S.game.rounds[S.roundIndex] : null);
const player = (id) => S.players.get(id);
const fx = (name) => io.emit('fx', name);

function readMs(text) {
  const words = String(text || '').split(/\s+/).length;
  return S.settings.readAloud ? Math.min(25000, 3500 + words * 450) : Math.min(15000, 1500 + words * 250);
}

// ---------------- public state ----------------
function publicState() {
  const r = round();
  const cur = S.cur;
  const f = S.final;
  const fg = S.game && S.game.final;
  const finalShowsClue = ['final_clue', 'final_reveal', 'gameover'].includes(S.phase);
  return {
    phase: S.phase,
    settings: S.settings,
    serverNow: now(),
    hold: S.hold,
    loading: S.loading,
    loadError: S.loadError,
    game: S.game ? { id: S.game.id, title: S.game.title, comments: S.game.comments, rounds: S.game.rounds.length } : null,
    roundIndex: S.roundIndex,
    roundName: r && r.name,
    roundMax: r && r.max,
    board: r
      ? r.categories.map((c) => ({ name: c.name, clues: c.clues.map((cl) => ({ value: cl.value, avail: !!cl.text && !cl.used })) }))
      : null,
    players: S.order.map((id) => {
      const p = player(id);
      return { id, name: p.name, score: p.score, connected: p.connected };
    }),
    control: S.control,
    clue: cur
      ? {
          c: cur.c, row: cur.row, seq: cur.seq, category: r.categories[cur.c].name,
          value: cur.value, dd: cur.dd, sub: cur.sub,
          text: S.phase === 'dd_wager' ? null : cur.cl.text,
          media: S.phase === 'dd_wager' ? null : cur.cl.media,
          answer: S.phase === 'reveal' ? cur.cl.answer : null,
          answering: cur.answering, deadline: cur.deadline,
          buzzedOut: [...cur.buzzedOut], ddPlayer: cur.ddPlayer, wager: cur.wager,
          attempts: cur.attempts.map((a) => ({ pid: a.pid, text: a.text, correct: a.correct, v: a.v })),
        }
      : null,
    final: f
      ? {
          category: fg.category,
          seq: f.seq,
          sub: f.sub,
          text: finalShowsClue ? fg.text : null,
          media: finalShowsClue ? fg.media : null,
          answer: f.showAnswer ? fg.answer : null,
          eligible: f.eligible,
          wagered: Object.keys(f.wagers),
          answered: Object.keys(f.locked || {}),
          deadline: f.deadline,
          revealOrder: f.revealOrder,
          revealIdx: f.revealIdx,
          results: f.results,
        }
      : null,
  };
}
const broadcast = () => io.emit('state', publicState());

// ---------------- game flow ----------------
function resetScores() {
  for (const p of S.players.values()) p.score = 0;
}

function startGame() {
  if (!S.game || !S.order.length) return;
  for (const r of S.game.rounds) for (const c of r.categories) for (const cl of c.clues) cl.used = false;
  resetScores();
  S.final = null;
  S.cur = null;
  const live = S.order.filter((id) => player(id).connected);
  S.control = (live.length ? live : S.order)[Math.floor(Math.random() * (live.length || S.order.length))];
  startRound(0);
}

function startRound(i) {
  S.roundIndex = i;
  S.cur = null;
  if (i > 0) {
    // control goes to the lowest score, like the show
    const sorted = [...S.order].sort((a, b) => player(a).score - player(b).score);
    if (sorted.length) S.control = sorted[0];
  }
  S.phase = 'round_intro';
  fx('round');
  broadcast();
  setTimer(4500, () => { if (S.phase === 'round_intro') { S.phase = 'board'; broadcast(); } });
}

const roundDone = () => round().categories.every((c) => c.clues.every((cl) => cl.used || !cl.text));

function nextAfterRound() {
  if (S.roundIndex + 1 < S.game.rounds.length) startRound(S.roundIndex + 1);
  else startFinal();
}

function pickClue(c, row) {
  if (!['board', 'reveal'].includes(S.phase)) return;
  const r = round();
  const cl = r && r.categories[c] && r.categories[c].clues[row];
  if (!cl || !cl.text || cl.used) return;
  clearTimer();
  cl.used = true;
  S.hold = false;
  S.cur = {
    c, row, cl, value: cl.value, dd: cl.dd, seq: ++S.seq, sub: null,
    attempts: [], buzzedOut: new Set(), lock: new Map(), drafts: {},
    answering: null, deadline: null, wager: null, ddPlayer: null,
  };
  if (cl.dd) {
    S.phase = 'dd_wager';
    S.cur.ddPlayer = S.control;
    fx('dd');
    broadcast();
  } else startReading();
}

function startReading() {
  const cur = S.cur;
  S.phase = 'clue';
  cur.sub = 'reading';
  cur.answering = null;
  cur.deadline = null;
  broadcast();
  setTimer(readMs(cur.cl.text), afterRead);
}

function afterRead() {
  const cur = S.cur;
  if (S.phase !== 'clue' || !cur || cur.sub !== 'reading') return;
  if (cur.dd) startAnswer(cur.ddPlayer, S.settings.ddSeconds);
  else openBuzz();
}

function openBuzz() {
  const cur = S.cur;
  cur.sub = 'open';
  cur.answering = null;
  cur.deadline = now() + S.settings.buzzSeconds * 1000;
  broadcast();
  setTimer(S.settings.buzzSeconds * 1000, () => { fx('timeup'); reveal(); });
}

function buzz(pid) {
  const cur = S.cur;
  if (S.phase !== 'clue' || !cur || cur.dd) return 'ignored';
  if (cur.sub === 'reading') {
    cur.lock.set(pid, now() + 250); // early-buzz penalty, like the show
    return 'early';
  }
  if (cur.sub !== 'open' || cur.buzzedOut.has(pid)) return 'ignored';
  if ((cur.lock.get(pid) || 0) > now()) return 'early';
  fx('buzz');
  startAnswer(pid, S.settings.answerSeconds);
  return 'ok';
}

function startAnswer(pid, secs) {
  const cur = S.cur;
  cur.sub = 'answering';
  cur.answering = pid;
  cur.deadline = now() + secs * 1000;
  cur.drafts[pid] = '';
  broadcast();
  setTimer(secs * 1000 + 600, () => submitAnswer(pid, cur.drafts[pid] || ''));
}

function submitAnswer(pid, text) {
  const cur = S.cur;
  if (S.phase !== 'clue' || !cur || cur.sub !== 'answering' || cur.answering !== pid) return;
  clearTimer();
  text = String(text || '').slice(0, 200).trim();
  const correct = judge(text, cur.cl.answer);
  const v = cur.dd ? cur.wager : cur.value;
  const p = player(pid);
  if (p) p.score += correct ? v : -v;
  cur.attempts.push({ pid, text, correct, v });
  fx(correct ? 'correct' : 'wrong');
  if (correct) {
    S.control = pid;
    return reveal();
  }
  cur.buzzedOut.add(pid);
  const stillIn = S.order.filter((id) => player(id).connected && !cur.buzzedOut.has(id));
  if (cur.dd || !stillIn.length) return reveal();
  openBuzz();
}

function reveal() {
  if (!S.cur) return;
  S.phase = 'reveal';
  S.cur.sub = 'reveal';
  S.cur.answering = null;
  S.cur.deadline = null;
  S.hold = false;
  broadcast();
  setTimer(10000, afterReveal);
}

function afterReveal() {
  if (S.phase !== 'reveal') return;
  clearTimer();
  S.cur = null;
  S.hold = false;
  if (roundDone()) return nextAfterRound();
  S.phase = 'board';
  broadcast();
}

function override(i) {
  const cur = S.cur;
  if (S.phase !== 'reveal' || !cur || !cur.attempts[i]) return;
  const a = cur.attempts[i];
  const p = player(a.pid);
  a.correct = !a.correct;
  if (p) p.score += a.correct ? 2 * a.v : -2 * a.v;
  if (a.correct) S.control = a.pid;
  S.hold = true; // give the room a moment to argue
  clearTimer();
  broadcast();
}

function ddWager(pid, amount) {
  const cur = S.cur;
  if (S.phase !== 'dd_wager' || !cur || cur.ddPlayer !== pid) return 'Not your Daily Double';
  const p = player(pid);
  const max = Math.max(p.score, round().max);
  const w = Math.floor(Number(amount));
  if (!Number.isFinite(w) || w < 5 || w > max) return `Wager $5 to $${max.toLocaleString()}`;
  cur.wager = w;
  startReading();
  return null;
}

// ---------------- Final Jeopardy ----------------
function startFinal() {
  clearTimer();
  S.cur = null;
  const fg = S.game.final;
  const eligible = S.order.filter((id) => player(id).score > 0);
  if (!fg || !eligible.length) return gameOver();
  S.final = {
    eligible, wagers: {}, answers: {}, seq: ++S.seq, sub: null, deadline: null,
    revealOrder: [], revealIdx: -1, results: {}, showAnswer: false,
  };
  S.phase = 'final_wager';
  fx('round');
  broadcast();
}

function finalWager(pid, amount) {
  const f = S.final;
  if (S.phase !== 'final_wager' || !f || !f.eligible.includes(pid)) return 'Not eligible';
  const p = player(pid);
  const w = Math.floor(Number(amount));
  if (!Number.isFinite(w) || w < 0 || w > p.score) return `Wager $0 to $${p.score.toLocaleString()}`;
  f.wagers[pid] = w;
  broadcast();
  if (f.eligible.every((id) => id in f.wagers)) setTimer(2500, startFinalClue);
  return null;
}

function startFinalClue() {
  const f = S.final;
  if (S.phase !== 'final_wager') return;
  for (const id of f.eligible) if (!(id in f.wagers)) f.wagers[id] = 0;
  S.phase = 'final_clue';
  f.sub = 'reading';
  broadcast();
  setTimer(readMs(S.game.final.text), finalThink);
}

function finalThink() {
  const f = S.final;
  if (S.phase !== 'final_clue' || f.sub !== 'reading') return;
  f.sub = 'answering';
  f.deadline = now() + S.settings.finalSeconds * 1000;
  fx('think');
  broadcast();
  const allLocked = f.eligible.every((id) => f.locked && f.locked[id]);
  setTimer(allLocked ? 2000 : S.settings.finalSeconds * 1000 + 1000, startFinalReveal);
}

function finalAnswer(pid, text, final) {
  const f = S.final;
  if (S.phase !== 'final_clue' || !f || !f.eligible.includes(pid)) return;
  f.answers[pid] = String(text || '').slice(0, 200).trim();
  if (final) {
    f.locked = f.locked || {};
    f.locked[pid] = true;
  }
  broadcast();
  if (f.sub === 'answering' && f.eligible.every((id) => f.locked && f.locked[id])) setTimer(1500, startFinalReveal);
}

function startFinalReveal() {
  const f = S.final;
  if (S.phase !== 'final_clue') return;
  clearTimer();
  S.phase = 'final_reveal';
  f.sub = 'reveal';
  f.deadline = null;
  f.revealOrder = [...f.eligible].sort((a, b) => player(a).score - player(b).score);
  f.revealIdx = -1;
  fx('timeup');
  broadcast();
  setTimer(4000, finalStep);
}

function finalStep() {
  const f = S.final;
  if (S.phase !== 'final_reveal') return;
  clearTimer();
  if (f.revealIdx + 1 < f.revealOrder.length) {
    f.revealIdx++;
    const pid = f.revealOrder[f.revealIdx];
    const text = f.answers[pid] || '';
    const correct = judge(text, S.game.final.answer);
    const wager = f.wagers[pid] || 0;
    const p = player(pid);
    if (p) p.score += correct ? wager : -wager;
    f.results[pid] = { text, correct, wager };
    fx(correct ? 'correct' : 'wrong');
  } else if (!f.showAnswer) {
    f.showAnswer = true;
  } else return gameOver();
  broadcast();
  if (!S.hold) setTimer(7000, finalStep);
}

function finalOverride(pid) {
  const f = S.final;
  if (!f || !f.results[pid] || !['final_reveal', 'gameover'].includes(S.phase)) return;
  const r = f.results[pid];
  r.correct = !r.correct;
  const p = player(pid);
  if (p) p.score += r.correct ? 2 * r.wager : -2 * r.wager;
  if (S.phase === 'final_reveal') { S.hold = true; clearTimer(); }
  broadcast();
}

function gameOver() {
  clearTimer();
  S.phase = 'gameover';
  S.hold = false;
  if (S.final) S.final.showAnswer = true;
  fx('gameover');
  broadcast();
}

function hostContinue() {
  switch (S.phase) {
    case 'round_intro': clearTimer(); S.phase = 'board'; return broadcast();
    case 'reveal': return afterReveal();
    case 'final_wager': return startFinalClue();
    case 'final_clue':
      if (S.final.sub === 'reading') { clearTimer(); return finalThink(); }
      return startFinalReveal();
    case 'final_reveal': S.hold = false; return finalStep();
  }
}

function hostSkip() {
  if (['dd_wager', 'clue'].includes(S.phase)) { clearTimer(); return reveal(); }
  if (['board', 'round_intro'].includes(S.phase)) {
    // skip the rest of this round
    clearTimer();
    for (const c of round().categories) for (const cl of c.clues) cl.used = true;
    return nextAfterRound();
  }
}

function newGame() {
  clearTimer();
  S.phase = 'lobby';
  S.game = null;
  S.cur = null;
  S.final = null;
  S.hold = false;
  S.loadError = null;
  resetScores();
  for (const id of [...S.order]) if (!player(id).connected) removePlayer(id);
  broadcast();
}

function removePlayer(id) {
  S.players.delete(id);
  S.order = S.order.filter((x) => x !== id);
  if (S.control === id) S.control = S.order[0] || null;
}

async function loadGame(mode, value) {
  if (S.loading) return;
  S.loading = true;
  S.loadError = null;
  broadcast();
  try {
    let g;
    if (mode === 'game') {
      const id = J.parseGameRef(value);
      if (!id) throw new Error('Enter a J! Archive game id or showgame URL');
      g = await J.loadGame(id);
    } else g = await J.loadRandom(mode, value);
    S.game = JSON.parse(JSON.stringify(g));
  } catch (e) {
    S.loadError = e.message || String(e);
  }
  S.loading = false;
  broadcast();
}

// ---------------- sockets ----------------
io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  socket.data.isHost = auth.role === 'tv' && (!HOST_KEY || auth.key === HOST_KEY);
  socket.emit('hello', { isHost: socket.data.isHost });
  socket.emit('state', publicState());

  const me = () => socket.data.pid;

  socket.on('join', ({ name, pid } = {}, cb = () => {}) => {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    let p = pid && player(pid);
    if (!p) {
      if (!name) return cb({ error: 'Enter a name' });
      let n = name, k = 2;
      const taken = new Set([...S.players.values()].map((x) => x.name.toLowerCase()));
      while (taken.has(n.toLowerCase())) n = `${name} ${k++}`;
      pid = crypto.randomBytes(5).toString('hex');
      p = { id: pid, name: n, score: 0, connected: true, socketId: socket.id };
      S.players.set(pid, p);
      S.order.push(pid);
    }
    p.connected = true;
    p.socketId = socket.id;
    socket.data.pid = p.id;
    cb({ pid: p.id, name: p.name });
    broadcast();
  });

  socket.on('leave', () => {
    if (me()) { removePlayer(me()); socket.data.pid = null; broadcast(); }
  });

  socket.on('pick', ({ c, row } = {}) => { if (me() && me() === S.control) pickClue(+c, +row); });
  socket.on('buzz', (cb = () => {}) => {
    if (!me()) return;
    const r = buzz(me());
    if (typeof cb === 'function') cb(r);
  });
  socket.on('draft', ({ text } = {}) => {
    if (S.cur && S.cur.answering === me()) S.cur.drafts[me()] = String(text || '').slice(0, 200);
  });
  socket.on('answer', ({ text } = {}) => me() && submitAnswer(me(), text));
  socket.on('wager', ({ amount } = {}, cb = () => {}) => cb({ error: me() ? ddWager(me(), amount) : 'Join first' }));
  socket.on('finalWager', ({ amount } = {}, cb = () => {}) => cb({ error: me() ? finalWager(me(), amount) : 'Join first' }));
  socket.on('finalAnswer', ({ text, final } = {}) => me() && finalAnswer(me(), text, final));

  // ---- host (TV) ----
  const host = (ev, fn) => socket.on(ev, (...args) => { if (socket.data.isHost) fn(...args); });
  host('host:load', ({ mode, value } = {}) => loadGame(mode, value));
  host('host:start', () => { if (S.phase === 'lobby' || S.phase === 'gameover') startGame(); });
  host('host:pick', ({ c, row } = {}) => pickClue(+c, +row));
  host('host:readDone', ({ seq } = {}) => {
    if (S.phase === 'clue' && S.cur && S.cur.seq === seq && S.cur.sub === 'reading') { clearTimer(); afterRead(); }
    else if (S.phase === 'final_clue' && S.final && S.final.seq === seq && S.final.sub === 'reading') { clearTimer(); finalThink(); }
  });
  host('host:override', ({ i } = {}) => override(+i));
  host('host:finalOverride', ({ pid } = {}) => finalOverride(pid));
  host('host:continue', hostContinue);
  host('host:skip', hostSkip);
  host('host:hold', () => {
    if (!['reveal', 'final_reveal'].includes(S.phase)) return;
    S.hold = !S.hold;
    if (S.hold) clearTimer();
    else if (S.phase === 'reveal') setTimer(4000, afterReveal);
    else setTimer(4000, finalStep);
    broadcast();
  });
  host('host:setScore', ({ pid, score } = {}) => {
    const p = player(pid);
    if (p && Number.isFinite(+score)) { p.score = Math.round(+score); broadcast(); }
  });
  host('host:control', ({ pid } = {}) => { if (player(pid)) { S.control = pid; broadcast(); } });
  host('host:kick', ({ pid } = {}) => {
    const p = player(pid);
    if (!p) return;
    const s = io.sockets.sockets.get(p.socketId);
    if (s) { s.emit('kicked'); s.data.pid = null; }
    removePlayer(pid);
    broadcast();
  });
  host('host:settings', (patch = {}) => {
    for (const k of Object.keys(S.settings)) {
      if (!(k in patch)) continue;
      S.settings[k] = typeof S.settings[k] === 'boolean' ? !!patch[k] : Math.max(3, Math.min(120, +patch[k] || S.settings[k]));
    }
    broadcast();
  });
  host('host:newGame', newGame);

  socket.on('disconnect', () => {
    const p = me() && player(me());
    if (p && p.socketId === socket.id) { p.connected = false; broadcast(); }
  });
});

server.listen(PORT, () => {
  console.log(`Jeopardy on http://0.0.0.0:${PORT}  (TV: /tv, phones: /)`);
  if (!HOST_KEY) console.log('HOST_KEY not set: any TV screen can control the game.');
});
