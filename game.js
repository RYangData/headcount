// Rules of the game, free of any DOM so they can be tested with `node --test`.
(function (root) {
  const AREAS = {
    cp: { label: 'city proper', hint: 'Inside the administrative city limits only.' },
    ua: { label: 'urban agglomeration', hint: 'The continuous built-up area: the city plus the suburbs joined to it, ignoring administrative lines.' },
    ma: { label: 'metro area', hint: 'The built-up area plus the surrounding commuter belt tied to the city.' },
  };
  const MAJOR = 1000; // thousands
  const MAX_GUESS = 1e10;
  const POOLS = { major: (r) => r[3] >= MAJOR, capitals: (r) => r[5] === 1, all: () => true };

  const toCity = (r) => ({ name: r[0], country: r[1], area: r[2], population: r[3] * 1000, basis: r[4], capital: r[5] === 1, note: r[6] || '' });

  function poolOf(rows, pool) {
    return rows.filter(POOLS[pool] || POOLS.all);
  }

  // n distinct cities, uniformly at random.
  function pickCities(rows, n, pool, rng = Math.random) {
    const from = poolOf(rows, pool);
    const out = [];
    while (out.length < n && from.length) out.push(toCity(from.splice(Math.floor(rng() * from.length), 1)[0]));
    return out;
  }

  // The daily five: everyone who plays on the same UTC day ('2026-11-12') gets the same cities.
  function dailyCities(rows, day) {
    let a = [...day].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7);
    const rng = () => { // mulberry32
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return pickCities(rows, 5, 'major', rng);
  }

  // A capital measured the same way and within 15% of this city's size, to give the answer
  // some scale. Null when there is none: a comparison across area types would mislead.
  function sizeTwin(rows, city) {
    let best = null;
    for (const r of rows) {
      if (r[5] !== 1 || r[2] !== city.area || (r[0] === city.name && r[1] === city.country)) continue;
      const gap = Math.abs(Math.log((r[3] * 1000) / city.population));
      if (gap <= Math.log(1.15) && (!best || gap < best.gap)) best = { gap, row: r };
    }
    return best && toCity(best.row);
  }

  // "1,200,000", "1 200 000", "1.200.000", "1.2m", "850k", "3 million" -> whole people, or null.
  function parseGuess(text) {
    const s = String(text).trim().toLowerCase().replace(/[\s,_']/g, '');
    const m = s.match(/^(\d+(?:\.\d+)?|\.\d+)(k|thousand|m|mn|mil|million|b|bn|billion)?$/);
    let n;
    if (m) {
      const unit = !m[2] ? 1 : m[2][0] === 'k' || m[2][0] === 't' ? 1e3 : m[2][0] === 'm' ? 1e6 : 1e9;
      if (unit === 1 && m[1].includes('.')) return null; // "1.5" people means nothing
      n = Math.round(parseFloat(m[1]) * unit);
    } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
      n = parseInt(s.replace(/\./g, ''), 10);
    } else return null;
    return n >= 1 && n <= MAX_GUESS ? n : null;
  }

  // guesses[i] belongs to player i; null means they gave none (they left an online game).
  // The smallest miss wins; equal misses share the round. No guess never wins and counts
  // as 100% out.
  function scoreRound(guesses, actual) {
    const misses = guesses.map((g) => (g == null ? Infinity : Math.abs(g - actual)));
    const best = Math.min(...misses);
    return {
      actual,
      entries: guesses.map((g, player) => ({
        player, guess: g == null ? null : g, miss: misses[player],
        pct: g == null ? 1 : misses[player] / actual, won: g != null && misses[player] === best,
      })),
    };
  }

  // Most rounds won takes the game. Level on rounds: the lower average miss (as a share of
  // the real figure) takes it. Level on that too: the win is shared.
  function standings(playerCount, rounds) {
    const table = Array.from({ length: playerCount }, (_, player) => ({ player, wins: 0, avgPct: 0 }));
    for (const r of rounds) for (const e of r.entries) {
      table[e.player].wins += e.won ? 1 : 0;
      table[e.player].avgPct += e.pct / rounds.length;
    }
    table.sort((a, b) => b.wins - a.wins || a.avgPct - b.avgPct || a.player - b.player);
    const same = (a, b) => a.wins === b.wins && a.avgPct === b.avgPct;
    table.forEach((row, i) => { row.rank = i && same(row, table[i - 1]) ? table[i - 1].rank : i + 1; });
    const top = table[0];
    const level = table.filter((row) => row.wins === top.wins);
    const champions = table.filter((row) => row.rank === 1).map((row) => row.player);
    const decidedBy = champions.length > 1 ? 'shared' : level.length > 1 ? 'accuracy' : 'rounds';
    return { table, champions, decidedBy };
  }

  // End-of-match honours: the single best and worst guess of the game, and whoever leaned
  // furthest high or low across it (the mean of log(guess / actual), so 2x over and 2x under cancel).
  function awards(rounds) {
    const all = rounds.flatMap((r, round) => r.entries.filter((e) => e.guess != null)
      .map((e) => ({ player: e.player, round, guess: e.guess, pct: e.pct, miss: e.miss, lean: Math.log(e.guess / r.actual) })));
    if (!all.length) return [];
    const pick = (better) => all.reduce((a, b) => (better(b, a) ? b : a));
    const sharp = pick((b, a) => b.pct < a.pct);
    const wild = pick((b, a) => b.pct > a.pct);
    const out = [{ id: 'sharp', ...sharp }];
    if (wild.pct > sharp.pct) out.push({ id: 'wild', ...wild });
    const leans = new Map();
    for (const e of all) leans.set(e.player, [...(leans.get(e.player) || []), e.lean]);
    const mean = [...leans].filter(([, v]) => v.length > 1).map(([player, v]) => ({ player, lean: v.reduce((a, b) => a + b) / v.length }));
    if (mean.length) {
      const big = mean.reduce((a, b) => (b.lean > a.lean ? b : a));
      const small = mean.reduce((a, b) => (b.lean < a.lean ? b : a));
      if (big.lean > 0.1) out.push({ id: 'big', ...big });
      if (small.lean < -0.1) out.push({ id: 'small', ...small });
    }
    return out;
  }

  const api = { AREAS, MAJOR, MAX_GUESS, toCity, poolOf, pickCities, dailyCities, sizeTwin, parseGuess, scoreRound, standings, awards };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Game = api;
})(typeof window !== 'undefined' ? window : globalThis);
