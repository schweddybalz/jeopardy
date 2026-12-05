// Fetches and parses games from J! Archive (https://j-archive.com).
// Games are cached to DATA_DIR so each one is only downloaded once.
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const BASE = 'https://j-archive.com/';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CACHE_DIR = path.join(DATA_DIR, 'games');
fs.mkdirSync(CACHE_DIR, { recursive: true });

async function get(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (home Jeopardy party game; personal use)' },
  });
  if (!res.ok) throw new Error(`J! Archive returned ${res.status} for ${url}`);
  return res.text();
}

const clean = (s) => String(s || '').replace(/\\(['"])/g, '$1').replace(/\s+/g, ' ').trim();

// ---------- parsing ----------

function textOf($, $el) {
  const $c = $el.clone();
  $c.find('br').replaceWith(' ');
  return clean($c.text());
}

function mediaOf($, $el) {
  let media = null;
  $el.find('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    if (/\.(jpe?g|png|gif|webp)(\?|$)/i.test(href) && !media) {
      media = href.startsWith('http') ? href : new URL(href, BASE).href;
    }
  });
  return media;
}

// Newer pages keep the response in a hidden <td id="clue_J_1_1_r">.
// Older pages hide it inside an onmouseover="toggle('clue_J_1_1', ...)" attribute.
function answerOf($, $scope, id) {
  const $r = $scope.find(`#${id}_r`);
  if ($r.length) {
    const em = $r.find('em.correct_response').first();
    if (em.length) return textOf($, em);
  }
  let found = null;
  $scope.find('[onmouseover]').each((_, el) => {
    if (found) return;
    const attr = $(el).attr('onmouseover') || '';
    if (!attr.includes(`'${id}'`) && !attr.includes(`"${id}"`)) return;
    const m = attr.match(/correct_response\\?["']?>([\s\S]*?)<\/em>/i);
    if (m) found = clean(cheerio.load(`<p>${m[1].replace(/\\"/g, '"')}</p>`)('p').text());
  });
  return found;
}

function parseRound($, sel, key, base, name) {
  const $r = $(sel);
  if (!$r.length) return null;
  const names = $r.find('td.category_name').map((_, e) => textOf($, $(e))).get();
  const categories = [];
  for (let c = 1; c <= 6; c++) {
    const cat = { name: names[c - 1] || '', clues: [] };
    for (let row = 1; row <= 5; row++) {
      const id = `clue_${key}_${c}_${row}`;
      const $t = $r.find(`#${id}`);
      const clue = { value: base * row, text: null, answer: null, dd: false, media: null };
      if ($t.length && textOf($, $t)) {
        clue.text = textOf($, $t);
        clue.media = mediaOf($, $t);
        clue.answer = answerOf($, $r, id);
        clue.dd = $t.closest('td.clue').find('.clue_value_daily_double').length > 0;
        if (!clue.answer) clue.text = null; // unusable without an answer
      }
      cat.clues.push(clue);
    }
    categories.push(cat);
  }
  const usable = categories.reduce((n, c) => n + c.clues.filter((x) => x.text).length, 0);
  return { name, key, max: base * 5, categories, usable };
}

function parseGame(html, id) {
  const $ = cheerio.load(html);
  const title = clean($('#game_title').text()) || `Game ${id}`;
  const comments = clean($('#game_comments').text());
  const rounds = [
    parseRound($, '#jeopardy_round', 'J', 200, 'Jeopardy!'),
    parseRound($, '#double_jeopardy_round', 'DJ', 400, 'Double Jeopardy!'),
  ].filter((r) => r && r.usable > 0);

  let final = null;
  const $f = $('#final_jeopardy_round');
  if ($f.length) {
    const $t = $f.find('#clue_FJ');
    const answer = answerOf($, $f, 'clue_FJ');
    if ($t.length && answer) {
      final = {
        category: textOf($, $f.find('td.category_name').first()),
        text: textOf($, $t),
        media: mediaOf($, $t),
        answer,
      };
    }
  }
  return { id: Number(id), title, comments, rounds, final };
}

function isPlayable(g) {
  return g.rounds.length >= 1 && g.rounds[0].usable >= 25 && !!g.final;
}

// ---------- fetching ----------

async function loadGame(id) {
  id = Number(id);
  if (!id) throw new Error('Bad game id');
  const file = path.join(CACHE_DIR, `${id}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const html = await get(`${BASE}showgame.php?game_id=${id}`);
  const game = parseGame(html, id);
  if (!game.rounds.length) throw new Error(`Game ${id} has no clues on J! Archive`);
  fs.writeFileSync(file, JSON.stringify(game));
  return game;
}

let seasonCache = { at: 0, list: [] };
async function listSeasons() {
  if (Date.now() - seasonCache.at < 24 * 3600e3 && seasonCache.list.length) return seasonCache.list;
  const html = await get(`${BASE}listseasons.php`);
  const set = new Set();
  for (const m of html.matchAll(/showseason\.php\?season=(\d+)/g)) set.add(Number(m[1]));
  const list = [...set].sort((a, b) => a - b);
  if (!list.length) throw new Error('Could not read the season list from J! Archive');
  seasonCache = { at: Date.now(), list };
  return list;
}

async function gamesInSeason(season) {
  const html = await get(`${BASE}showseason.php?season=${encodeURIComponent(season)}`);
  const ids = [...new Set([...html.matchAll(/showgame\.php\?game_id=(\d+)/g)].map((m) => Number(m[1])))];
  if (!ids.length) throw new Error(`No games found for season ${season}`);
  return ids;
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];

// mode: 'recent' (last 10 seasons), 'any', or 'season' (with a season number)
async function loadRandom(mode = 'recent', season) {
  let seasons;
  if (mode === 'season') seasons = [Number(season)];
  else {
    seasons = await listSeasons();
    if (mode === 'recent') seasons = seasons.slice(-10);
  }
  let lastErr;
  for (let tries = 0; tries < 6; tries++) {
    try {
      const ids = await gamesInSeason(pick(seasons));
      const g = await loadGame(pick(ids));
      if (isPlayable(g)) return g;
      lastErr = new Error(`Game ${g.id} is missing too many clues`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Could not find a playable game');
}

// Accepts a game_id number or any j-archive showgame URL.
function parseGameRef(input) {
  const s = String(input || '').trim();
  const m = s.match(/game_id=(\d+)/) || s.match(/^(\d+)$/);
  return m ? Number(m[1]) : null;
}

module.exports = { parseGame, loadGame, loadRandom, parseGameRef, isPlayable };
