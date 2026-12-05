// Forgiving auto-judge for typed responses. The host can always override.

const NUM = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100, thousand: 1000, million: 1000000,
};

function norm(s) {
  s = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/&/g, ' and ').replace(/['’`]/g, '');
  s = s.replace(/^\s*(what|who|where|when|which|how)\s*(is|are|was|were|s)\s+/, '');
  s = s.replace(/^\s*(what|who|where)\s*s\s+/, '');
  s = s.replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(a|an|the) /, '');
  s = s.split(' ').map((w) => (w in NUM ? String(NUM[w]) : w)).join(' ');
  return s;
}

const depluralize = (s) => s.split(' ').map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)).join(' ');

function lev(a, b) {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

function close(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const L = Math.max(a.length, b.length);
  const d = lev(a, b);
  if (L <= 3) return false;
  if (L <= 6) return d <= 1;
  return d / L <= 0.2;
}

// "(Abraham) Lincoln" -> ["Lincoln", "Abraham Lincoln"]; "Kiev (or Kyiv)" -> [..., "Kyiv"]; "A or B" -> [A, B]
function variants(answer) {
  const out = new Set();
  const raw = String(answer || '');
  const add = (s) => { const n = norm(s); if (n) out.add(n); };
  const noParens = raw.replace(/\([^)]*\)/g, ' ');
  add(noParens);
  add(raw.replace(/[()]/g, ' '));
  for (const m of raw.matchAll(/\(([^)]*)\)/g)) {
    const inner = m[1].trim();
    if (/^(or|accept|also)\b/i.test(inner) || /\baccepted\b/i.test(inner)) {
      add(inner.replace(/^(or|accept(ed)?:?|also)\s+/i, '').replace(/\baccepted\b/i, ''));
    }
  }
  for (const part of noParens.split(/\s+or\s+|\s*\/\s*|;/i)) add(part);
  return [...out];
}

function judge(response, answer) {
  const r = norm(response);
  if (!r) return false;
  const rd = depluralize(r);
  const raw = String(answer || '').replace(/\([^)]*\)/g, ' ').trim();
  const looksLikeName = /^([A-Z][\w.'-]*\s){1,2}[A-Z][\w'-]+$/.test(raw);
  for (const v of variants(answer)) {
    if (close(r, v) || close(rd, depluralize(v))) return true;
    // they typed extra words around the right answer: "president lincoln"
    if (v.length >= 4 && (` ${r} `).includes(` ${v} `)) return true;
    // last name only for people: "Lincoln" for "Abraham Lincoln"
    if (looksLikeName) {
      const last = v.split(' ').pop();
      if (last.length >= 4 && close(r, last)) return true;
      // "Abe Lincoln" for "Abraham Lincoln"
      const rt = r.split(' ');
      if (last.length >= 4 && rt.length <= 3 && close(rt[rt.length - 1], last)) return true;
    }
  }
  return false;
}

module.exports = { judge, norm, variants };
