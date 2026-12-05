// node --test   (run from the project folder)
const test = require('node:test');
const assert = require('node:assert');
process.env.DATA_DIR = require('os').tmpdir() + '/jeopardy-test';
const { parseGame, isPlayable, parseGameRef } = require('../jarchive');
const { judge } = require('../judge');

// Builds HTML shaped like a J! Archive showgame page.
// J round uses the current layout (hidden _r cell); DJ uses the older onmouseover layout.
function fixture() {
  const cats = (k) => `<tr>${[1, 2, 3, 4, 5, 6].map((c) => `<td class="category"><table><tr><td class="category_name">${k} CAT ${c}</td></tr></table></td>`).join('')}</tr>`;
  const newClue = (k, c, r, dd) => `<td class="clue"><table><tr><td class="clue_header"><table><tr><td class="${dd ? 'clue_value_daily_double' : 'clue_value'}">${dd ? 'DD: $1,000' : '$' + r * 200}</td></tr></table></td></tr>
    <tr><td id="clue_${k}_${c}_${r}" class="clue_text">This &amp; that clue ${c}-${r}<br />second line</td>
    <td id="clue_${k}_${c}_${r}_r" class="clue_text" style="display:none;"><em class="correct_response">(Abraham) Lincoln ${c}${r}</em><table><tr><td class="right">Amy</td></tr></table></td></tr></table></td>`;
  const oldClue = (k, c, r) => `<td class="clue"><table><tr><td class="clue_header"><div onmouseover="toggle('clue_${k}_${c}_${r}', 'clue_${k}_${c}_${r}_stuck', '&lt;em class=&quot;correct_response&quot;&gt;Old answer ${c}${r}&lt;/em&gt;&lt;br /&gt;&lt;table&gt;&lt;/table&gt;')" onmouseout="toggle('clue_${k}_${c}_${r}', 'clue_${k}_${c}_${r}_stuck', 'x')"><table><tr><td class="clue_value">$${r * 400}</td></tr></table></div></td></tr>
    <tr><td id="clue_${k}_${c}_${r}" class="clue_text">Old clue ${c}-${r} <a href="media/2004_pic.jpg" target="_blank">this</a></td></tr></table></td>`;
  const rows = (k, fn) => [1, 2, 3, 4, 5].map((r) => `<tr>${[1, 2, 3, 4, 5, 6].map((c) => (k === 'DJ' && c === 6 && r === 5 ? '<td class="clue"></td>' : fn(k, c, r))).join('')}</tr>`).join('');
  return `<html><body><div id="game_title"><h1>Show #9999 - Friday, May 1, 2026</h1></div><div id="game_comments">Tournament game.</div>
  <div id="jeopardy_round"><table class="round">${cats('J')}${rows('J', (k, c, r) => newClue(k, c, r, c === 3 && r === 4))}</table></div>
  <div id="double_jeopardy_round"><table class="round">${cats('DJ')}${rows('DJ', oldClue)}</table></div>
  <div id="final_jeopardy_round"><table class="final_round"><tr><td class="category"><table><tr><td class="category_name">U.S. PRESIDENTS</td></tr></table></td></tr>
  <tr><td class="clue"><table><tr><td id="clue_FJ" class="clue_text">He was the 16th president</td><td id="clue_FJ_r" style="display:none"><em class="correct_response">Abraham Lincoln</em></td></tr></table></td></tr></table></div>
  </body></html>`;
}

test('parses both J! Archive layouts', () => {
  const g = parseGame(fixture(), 9999);
  assert.match(g.title, /Show #9999/);
  assert.equal(g.rounds.length, 2);
  const [jr, dj] = g.rounds;
  assert.equal(jr.categories.length, 6);
  assert.equal(jr.categories[0].name, 'J CAT 1');
  assert.equal(jr.usable, 30);
  const c11 = jr.categories[0].clues[0];
  assert.equal(c11.text, 'This & that clue 1-1 second line');
  assert.equal(c11.answer, '(Abraham) Lincoln 11');
  assert.equal(c11.value, 200);
  assert.equal(jr.categories[2].clues[3].dd, true);
  assert.equal(jr.categories[0].clues[0].dd, false);
  assert.equal(dj.categories[1].clues[2].answer, 'Old answer 23');
  assert.equal(dj.categories[1].clues[2].value, 1200);
  assert.equal(dj.categories[5].clues[4].text, null);
  assert.equal(dj.usable, 29);
  assert.ok(dj.categories[0].clues[0].media.endsWith('/media/2004_pic.jpg'));
  assert.equal(g.final.category, 'U.S. PRESIDENTS');
  assert.equal(g.final.answer, 'Abraham Lincoln');
  assert.ok(isPlayable(g));
});

test('game refs', () => {
  assert.equal(parseGameRef('https://j-archive.com/showgame.php?game_id=8123'), 8123);
  assert.equal(parseGameRef(' 777 '), 777);
  assert.equal(parseGameRef('nope'), null);
});

test('auto-judge', () => {
  const yes = [
    ['what is lincoln', '(Abraham) Lincoln'],
    ['Abe Lincoln', 'Abraham Lincoln'],
    ['lincoln', 'Abraham Lincoln'],
    ["who's abraham lincon", '(Abraham) Lincoln'],
    ['Mississippi River', 'the Mississippi River'],
    ['missisipi', 'the Mississippi'],
    ['Kyiv', 'Kiev (or Kyiv)'],
    ['a cat', 'cats'],
    ['4', 'four'],
    ['pride & prejudice', 'Pride and Prejudice'],
    ['Beyonce', 'Beyoncé'],
    ['tea', 'tea or coffee'],
  ];
  const no = [
    ['', 'Lincoln'],
    ['Washington', 'George Washington Carver'],
    ['iron', 'zinc'],
    ['cat', 'bat'],
    ['new jersey', 'New York'],
    ['five', 'four'],
  ];
  for (const [r, a] of yes) assert.ok(judge(r, a), `expected "${r}" ≈ "${a}"`);
  for (const [r, a] of no) assert.ok(!judge(r, a), `expected "${r}" ≠ "${a}"`);
});
