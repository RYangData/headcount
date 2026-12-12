// The online room API, run against the in-memory store.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const room = require('../api/room.js');

async function call(method, { body, seat, code } = {}) {
  const req = Readable.from(body ? [JSON.stringify(body)] : []);
  Object.assign(req, { method, url: `/api/room${code ? `?code=${code}` : ''}`, headers: seat ? { 'x-seat': seat } : {} });
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(text) { this.text = text; } };
  await room(req, res);
  return { status: res.statusCode, ...JSON.parse(res.text) };
}
const post = (body, seat) => call('POST', { body, seat });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('two players on two machines play a room to the end', async () => {
  const a = await post({ action: 'create', name: 'Ana', rounds: 2, pool: 'major' });
  assert.equal(a.status, 200);
  const code = a.state.code;
  assert.match(code, /^[A-HJ-NP-Z]{4}$/);
  assert.equal(a.state.status, 'lobby');
  assert.equal(a.state.you, a.state.host);

  assert.equal((await post({ action: 'start', code }, a.seat)).status, 409, 'cannot start alone');
  const b = await post({ action: 'join', code, name: '  Ben <b>  ' });
  assert.equal(b.status, 200);
  assert.deepEqual(b.state.players.map((p) => p.name), ['Ana', 'Ben <b>']);
  assert.equal((await post({ action: 'start', code }, b.seat)).status, 403, 'only the host starts');

  let s = (await post({ action: 'start', code }, a.seat)).state;
  assert.equal(s.status, 'play');
  assert.deepEqual(Object.keys(s.question).sort(), ['area', 'country', 'name'], 'no answer in the question');
  assert.equal(s.history.length, 0);
  assert.equal((await post({ action: 'join', code, name: 'Late' })).status, 409, 'no joining once started');

  // Ana guesses; Ben must not be able to see it
  assert.equal((await post({ action: 'guess', code, round: 0, n: 123456 }, a.seat)).state.mine, 123456);
  const bens = await call('GET', { code, seat: b.seat });
  assert.equal(bens.status, 'play');
  assert.equal(bens.mine, null);
  assert.deepEqual(bens.locked, [a.state.you]);
  assert.ok(!JSON.stringify(bens).includes('123456'), "Ana's guess is not sent to Ben");
  assert.equal((await call('GET', { code })).you, null, 'a stranger gets a spectator view');

  assert.equal((await post({ action: 'guess', code, round: 0, n: 5 }, a.seat)).status, 409, 'one guess each');
  assert.equal((await post({ action: 'guess', code, round: 0, n: 5 }, `${b.state.you}.${'0'.repeat(32)}`)).status, 403, 'a forged seat is refused');
  assert.equal((await post({ action: 'guess', code, round: 0, n: 1.5 }, b.seat)).status, 400);
  assert.equal((await post({ action: 'ready', code, round: 0 }, b.seat)).state.status, 'play', 'cannot be ready before the answer');

  s = (await post({ action: 'guess', code, round: 0, n: 2000000 }, b.seat)).state;
  assert.equal(s.status, 'reveal');
  assert.deepEqual(s.history[0].guesses, [123456, 2000000]);
  assert.ok(s.history[0].city.population >= 1e6 && s.history[0].city.basis >= 2005);
  assert.equal(s.history[0].city.name, bens.question.name);
  assert.equal(s.history[0].city.area, bens.question.area);

  // the next city waits for both players to say ready, then for the countdown
  s = (await post({ action: 'ready', code, round: 0 }, b.seat)).state;
  assert.deepEqual([s.status, s.idx, s.ready, s.countdown], ['reveal', 0, [b.state.you], null]);
  s = (await post({ action: 'ready', code, round: 0 }, a.seat)).state;
  assert.equal(s.status, 'reveal');
  assert.equal(s.ready.length, 2);
  assert.ok(s.countdown > 2500 && s.countdown <= 3050, `countdown ${s.countdown}`); // the test store's clock can run a few ms ahead
  assert.equal((await post({ action: 'guess', code, round: 1, n: 9 }, a.seat)).status, 409, 'no guessing during the countdown');
  await sleep(3100);
  s = await call('GET', { code, seat: a.seat });
  assert.equal(s.status, 'play');
  assert.equal(s.idx, 1);
  assert.equal(s.question.name === bens.question.name, false);
  assert.equal((await post({ action: 'guess', code, round: 0, n: 9 }, a.seat)).status, 409, 'stale round');
  await post({ action: 'guess', code, round: 1, n: 3000000 }, a.seat);
  await post({ action: 'guess', code, round: 1, n: 4000000 }, b.seat);
  await post({ action: 'ready', code, round: 1 }, a.seat);
  await post({ action: 'ready', code, round: 1 }, b.seat);
  await sleep(3100);
  s = await call('GET', { code, seat: b.seat });
  assert.equal(s.status, 'final');
  assert.equal(s.history.length, 2);
});

test('a room holds five and no more; bad input is refused', async () => {
  const a = await post({ action: 'create', name: 'Host', rounds: 1, pool: 'all' });
  const code = a.state.code;
  for (const name of ['B', 'C', 'D', 'E']) assert.equal((await post({ action: 'join', code, name })).status, 200);
  assert.equal((await post({ action: 'join', code, name: 'F' })).status, 409);
  assert.equal((await call('GET', { code })).players.length, 5);

  assert.equal((await post({ action: 'join', code, name: '   ' })).status, 400);
  assert.equal((await post({ action: 'create', name: 'x', rounds: 99 })).status, 400);
  assert.equal((await post({ action: '__proto__' })).status, 400);
  assert.equal((await call('GET', { code: 'ZZZZ' })).status, 404);
  assert.equal((await call('GET', { code: '../x' })).status, 404);
  assert.equal((await call('DELETE', { code })).status, 405);
});

test('a player can leave or be dropped and the game carries on', async () => {
  const a = await post({ action: 'create', name: 'Ana', rounds: 1, pool: 'capitals' });
  const code = a.state.code;
  assert.equal(a.state.pool, 'capitals');
  const b = await post({ action: 'join', code, name: 'Ben' });
  const c = await post({ action: 'join', code, name: 'Cy' });
  const d = await post({ action: 'join', code, name: 'Dee' });
  // Dee leaves the lobby and is simply gone
  assert.deepEqual((await post({ action: 'leave', code }, d.seat)).state.players.map((p) => p.name), ['Ana', 'Ben', 'Cy']);
  let s = (await post({ action: 'start', code }, a.seat)).state;
  assert.equal(s.players.length, 3);

  // nobody can be dropped by someone who has not guessed themselves
  assert.equal((await post({ action: 'drop', code, player: c.state.you }, a.seat)).status, 409);
  await post({ action: 'guess', code, round: 0, n: 1000000 }, a.seat);
  assert.equal((await post({ action: 'drop', code, player: a.state.you }, b.seat)).status, 409, 'Ana has guessed: not holding it up');
  s = (await post({ action: 'guess', code, round: 0, n: 2000000 }, b.seat)).state;
  assert.equal(s.status, 'play', 'still waiting on Cy');
  assert.equal((await post({ action: 'drop', code, player: c.state.you }, 'nobody.nothing')).status, 403);

  s = (await post({ action: 'drop', code, player: c.state.you }, a.seat)).state;
  assert.equal(s.status, 'reveal', 'the round resolves without Cy');
  assert.deepEqual(s.history[0].guesses, [1000000, 2000000, null]);
  assert.deepEqual(s.players.map((p) => p.out), [false, false, true]);
  assert.ok(s.history[0].city.capital);
  assert.equal((await call('GET', { code, seat: c.seat })).you, null, 'Cy now only watches');
  assert.equal((await post({ action: 'ready', code, round: 0 }, c.seat)).status, 403);

  // Ben walks away at the reveal: Ana alone decides when to move on
  await post({ action: 'leave', code }, b.seat);
  s = (await post({ action: 'ready', code, round: 0 }, a.seat)).state;
  assert.equal(s.ready.length, 1);
  assert.ok(s.countdown > 0);
  await sleep(3100);
  s = await call('GET', { code, seat: a.seat });
  assert.equal(s.status, 'final');
  assert.equal(s.host, a.state.you);
});

test('a rematch opens one linked room with the same settings and new cities', async () => {
  const a = await post({ action: 'create', name: 'Ana', rounds: 2, pool: 'capitals' });
  const code = a.state.code;
  const b = await post({ action: 'join', code, name: 'Ben' });
  await post({ action: 'start', code }, a.seat);
  assert.equal((await post({ action: 'again', code }, a.seat)).status, 409, 'not before the end');
  const names = [];
  for (const round of [0, 1]) {
    await post({ action: 'guess', code, round, n: 1 }, a.seat);
    const s = (await post({ action: 'guess', code, round, n: 2 }, b.seat)).state;
    names.push(s.history[round].city.name);
    await post({ action: 'ready', code, round }, a.seat);
    await post({ action: 'ready', code, round }, b.seat);
    await sleep(3100);
  }
  assert.equal((await post({ action: 'again', code })).status, 403, 'strangers cannot');
  const first = (await post({ action: 'again', code }, b.seat)).state;
  assert.equal(first.status, 'final');
  assert.match(first.next, /^[A-HJ-NP-Z]{4}$/);
  assert.notEqual(first.next, code);
  assert.equal((await post({ action: 'again', code }, a.seat)).state.next, first.next, 'the second request finds the same room');

  const b2 = await post({ action: 'join', code: first.next, name: 'Ben' });
  const a2 = await post({ action: 'join', code: first.next, name: 'Ana' });
  assert.deepEqual([a2.state.status, a2.state.rounds, a2.state.pool, a2.state.host], ['lobby', 2, 'capitals', b2.state.you]);
  await post({ action: 'start', code: first.next }, b2.seat);
  const q = await call('GET', { code: first.next, seat: a2.seat });
  assert.ok(!names.includes(q.question.name), 'cities from the last game are not repeated');
});
