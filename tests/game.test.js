// node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../game.js');

global.window = {};
require('../cities.js');
const { rows, meta } = window.CITY_DATA;

test('parseGuess reads the ways people write big numbers', () => {
  assert.equal(G.parseGuess('1,200,000'), 1200000);
  assert.equal(G.parseGuess(' 1 200 000 '), 1200000);
  assert.equal(G.parseGuess('1.200.000'), 1200000);
  assert.equal(G.parseGuess('1.2m'), 1200000);
  assert.equal(G.parseGuess('850K'), 850000);
  assert.equal(G.parseGuess('3 million'), 3000000);
  assert.equal(G.parseGuess('1.5bn'), 1500000000);
  assert.equal(G.parseGuess('42'), 42);
  for (const bad of ['', 'abc', '0', '-5', '1.5', '1e6', '12m3', '99999999999']) assert.equal(G.parseGuess(bad), null, bad);
});

test('closest guess wins the round, above or below', () => {
  const r = G.scoreRound([900000, 1500000, 400000], 1000000);
  assert.deepEqual(r.entries.map((e) => e.won), [true, false, false]);
  assert.equal(r.entries[1].miss, 500000);
  assert.equal(r.entries[1].pct, 0.5);
});

test('equal misses share the round, including identical guesses', () => {
  assert.deepEqual(G.scoreRound([900000, 1100000, 5], 1000000).entries.map((e) => e.won), [true, true, false]);
  assert.deepEqual(G.scoreRound([700, 700], 1000).entries.map((e) => e.won), [true, true]);
});

test('most rounds won takes the game', () => {
  const rounds = [G.scoreRound([10, 50, 90], 12), G.scoreRound([10, 50, 90], 11), G.scoreRound([10, 50, 90], 88)];
  const s = G.standings(3, rounds);
  assert.deepEqual(s.champions, [0]);
  assert.equal(s.decidedBy, 'rounds');
  assert.deepEqual(s.table.map((t) => [t.player, t.wins, t.rank]), [[0, 2, 1], [2, 1, 2], [1, 0, 3]]);
});

test('level on rounds: the lower average miss takes it', () => {
  // one round each; player 1 is 10% and 50% out, player 0 is 20% and 100% out
  const rounds = [G.scoreRound([120, 150], 100), G.scoreRound([200, 110], 100)];
  const s = G.standings(2, rounds);
  assert.deepEqual(s.table.map((t) => t.wins), [1, 1]);
  assert.deepEqual(s.champions, [1]);
  assert.equal(s.decidedBy, 'accuracy');
  assert.deepEqual(s.table.map((t) => t.rank), [1, 2]);
});

test('level on rounds and accuracy: the win is shared', () => {
  const rounds = [G.scoreRound([90, 110, 500], 100), G.scoreRound([110, 90, 500], 100)];
  const s = G.standings(3, rounds);
  assert.deepEqual(s.champions.sort(), [0, 1]);
  assert.equal(s.decidedBy, 'shared');
  assert.deepEqual(s.table.map((t) => t.rank), [1, 1, 3]);
});

test('a solo game still produces a result', () => {
  const s = G.standings(1, [G.scoreRound([80], 100)]);
  assert.deepEqual(s.champions, [0]);
  assert.ok(Math.abs(s.table[0].avgPct - 0.2) < 1e-12);
});

test('pickCities gives distinct cities from the chosen pool', () => {
  const major = G.pickCities(rows, 20, 'major');
  assert.equal(new Set(major.map((c) => c.name + c.country)).size, 20);
  assert.ok(major.every((c) => c.population >= 1e6));
  assert.equal(G.pickCities(rows, 5, 'all', () => 0).length, 5);
  assert.equal(G.pickCities(rows.slice(0, 3), 5, 'all').length, 3);
});

test('every city carries an area label, a real figure and a basis year', () => {
  assert.ok(rows.length > 1500);
  assert.equal(meta.year, 2018);
  const seen = new Set();
  for (const r of rows) {
    const c = G.toCity(r);
    assert.ok(G.AREAS[c.area], `${c.name}: area ${c.area}`);
    assert.ok(c.name && c.country, 'name and country');
    assert.ok(c.population >= 300000 && c.population < 4e7, `${c.name}: ${c.population}`);
    assert.ok(c.basis >= 2005 && c.basis <= meta.year, `${c.name}: basis ${c.basis}`);
    const key = `${c.name}|${c.country}`;
    assert.ok(!seen.has(key), `duplicate ${key}`);
    seen.add(key);
  }
});

test('known label traps are not in the data', () => {
  const find = (name, country) => rows.find((r) => r[0] === name && r[1] === country);
  // the UN lists these as "city proper" with metro-sized figures; the build drops them
  assert.equal(find('Barcelona', 'Spain'), undefined);
  assert.equal(find('Madrid', 'Spain'), undefined);
  assert.equal(find('Paris', 'France')[2], 'ua');
  assert.equal(find('Tokyo', 'Japan')[2], 'ma');
  assert.equal(find('Berlin', 'Germany')[2], 'cp');
});

test('no guess never wins and counts as 100% out', () => {
  const r = G.scoreRound([null, 150, 90], 100);
  assert.deepEqual(r.entries.map((e) => [e.guess, e.pct, e.won]), [[null, 1, false], [150, 0.5, false], [90, 0.1, true]]);
  const s = G.standings(3, [r, G.scoreRound([null, 100, 300], 100)]);
  assert.deepEqual(s.table.map((t) => t.player), [1, 2, 0]);
  assert.equal(s.table[2].avgPct, 1);
  assert.deepEqual(G.scoreRound([null, null], 100).entries.map((e) => e.won), [false, false]);
});

test('awards name the best and worst guess and who leaned high or low', () => {
  // player 0 always doubles the figure, player 1 always halves it, player 2 is spot on once
  const rounds = [G.scoreRound([200, 50, 100], 100), G.scoreRound([2000, 500, 5000], 1000)];
  const a = Object.fromEntries(G.awards(rounds).map((x) => [x.id, x]));
  assert.deepEqual([a.sharp.player, a.sharp.round, a.sharp.pct], [2, 0, 0]);
  assert.deepEqual([a.wild.player, a.wild.round, a.wild.pct], [2, 1, 4]);
  assert.equal(a.big.player, 2);
  assert.equal(a.small.player, 1);
  assert.deepEqual(G.awards([G.scoreRound([100], 100)]).map((x) => x.id), ['sharp'], 'one perfect guess: nothing else to say');
  assert.deepEqual(G.awards([G.scoreRound([null], 100)]), []);
});

test('the daily five is the same for everyone on a day and changes the next', () => {
  const a = G.dailyCities(rows, '2026-11-12');
  assert.deepEqual(G.dailyCities(rows, '2026-11-12'), a);
  assert.equal(new Set(a.map((c) => c.name + c.country)).size, 5);
  assert.ok(a.every((c) => c.population >= 1e6));
  assert.notDeepEqual(G.dailyCities(rows, '2026-11-13').map((c) => c.name), a.map((c) => c.name));
});

test('capitals are a pool, and a size twin is a capital measured the same way', () => {
  const caps = G.poolOf(rows, 'capitals');
  assert.ok(caps.length > 100 && caps.length < 200);
  for (const name of ['Paris', 'Tokyo', 'Berlin', 'Canberra']) assert.ok(caps.some((r) => r[0] === name), name);
  assert.ok(!caps.some((r) => r[0] === 'Sydney' || r[0] === 'New York-Newark'));
  let found = 0;
  for (const r of rows) {
    const c = G.toCity(r);
    const twin = G.sizeTwin(rows, c);
    if (!twin) continue;
    found++;
    assert.ok(twin.capital && twin.area === c.area && twin.name + twin.country !== c.name + c.country);
    assert.ok(Math.abs(Math.log(twin.population / c.population)) <= Math.log(1.15) + 1e-9);
  }
  assert.ok(found > 500, `twins for ${found}`);
  assert.equal(G.sizeTwin(rows, G.toCity(rows.find((r) => r[0] === 'Tokyo'))), null, 'nothing is the size of Tokyo');
});
