// Online rooms: one endpoint, same origin only, no accounts.
//   GET  /api/room?code=ABCD                    -> the room as this caller may see it
//   POST /api/room {action: create|join|start|guess|ready|leave|drop|again, ...}
// A seat is "playerId.secret", issued on create/join and sent back in the X-Seat header.
// Answers and other people's guesses are only sent once a round is revealed.
const crypto = require('node:crypto');

globalThis.window = globalThis.window || {};
require('../cities.js');
const G = require('../game.js');
const store = require('./_store.js');

const { rows } = globalThis.window.CITY_DATA;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O: they read as 1 and 0
const CODE = /^[A-HJ-NP-Z]{4}$/;
const POOLS = ['major', 'capitals', 'all'];
const MAX_PLAYERS = 5;
const MAX_ROUNDS = 20;
const ROOM_LIFE = 24 * 3600e3;
const COUNTDOWN = 3000; // ms between the last player saying "ready" and the next city
const FRESH = 600; // ms a room listing is reused, so five players polling cost one read

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const hashOf = (secret) => crypto.createHash('sha256').update(secret).digest('hex').slice(0, 32);
const cache = new Map();

async function load(code, fresh) {
  const hit = cache.get(code);
  if (!fresh && hit && Date.now() - hit.at < FRESH) return read(hit.blobs);
  const blobs = await store.list(`r/${code}/`);
  cache.set(code, { at: Date.now(), blobs });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return read(blobs);
}

// Rebuild the room from its markers. Where two markers compete, the earlier one stands.
function read(blobs) {
  const items = blobs.map((b) => ({ at: b.at, path: b.path, part: b.path.split('/').slice(2) }))
    .sort((a, b) => a.at - b.at || (a.path < b.path ? -1 : 1));
  const first = (kind) => items.find((i) => i.part[0] === kind);
  const meta = first('meta');
  if (!meta || Date.now() - meta.at > ROOM_LIFE) return null;
  const picks = meta.part[2].split('.').map(Number);
  const cities = picks.map((i) => rows[i]);
  const pool = POOLS.includes(meta.part[3]) ? meta.part[3] : 'major';

  const out = {}; // player id -> when they left or were dropped; it is permanent
  for (const { part, at } of items) if (part[0] === 'out' && !(part[1] in out)) out[part[1]] = at;
  const seats = [];
  for (const { part } of items) {
    if (part[0] === 'p' && !seats.some((p) => p.id === part[1])) seats.push({ id: part[1], hash: part[2], name: Buffer.from(part[3], 'base64url').toString('utf8') });
  }
  const start = first('start');
  // Before the game starts the room is whoever is still here, five at most. Starting freezes it.
  const roster = start ? start.part[1].split('.').map((id) => seats.find((p) => p.id === id)).filter(Boolean)
    : seats.filter((p) => !(p.id in out)).slice(0, MAX_PLAYERS);
  const active = roster.filter((p) => !(p.id in out));

  const guesses = cities.map(() => ({}));
  const ready = cities.map(() => ({})); // player id -> when they said so
  for (const { part, at } of items) {
    if (part[0] !== 'g' && part[0] !== 'rdy') continue;
    const [kind, round, id, n] = part;
    const into = kind === 'g' ? guesses[+round] : ready[+round];
    if (into && roster.some((p) => p.id === id) && !(id in into)) into[id] = kind === 'g' ? +n : at;
  }
  // A round is over once everyone still playing has guessed and said "ready", and the countdown
  // that starts with the last of those has run out. Nobody has to press anything at that moment.
  const all = (map) => active.every((p) => p.id in map);
  let idx = 0;
  let countdown = null;
  while (start && active.length && idx < cities.length && all(guesses[idx]) && all(ready[idx])) {
    const left = Math.max(...active.map((p) => ready[idx][p.id]), ...Object.values(out)) + COUNTDOWN - Date.now();
    if (left > 0) { countdown = left; break; }
    idx++;
  }
  const status = !start ? 'lobby' : idx >= cities.length || !active.length ? 'final' : all(guesses[idx]) ? 'reveal' : 'play';
  const next = first('next');
  return { cities, picks, pool, roster, active, out, idx, guesses, ready, countdown, status, next: next ? next.part[1] : null, version: items.length };
}

function view(code, room, me) {
  const { cities, roster, active, idx, guesses, status } = room;
  // rounds whose answers are out; a game everyone walked away from ends where it stopped
  const shown = status === 'reveal' ? idx + 1 : status === 'final' ? cities.filter((_, r) => Object.keys(guesses[r]).length).length : idx;
  const q = status === 'play' ? G.toCity(cities[idx]) : null;
  return {
    code, status, idx, version: room.version, rounds: cities.length, pool: room.pool, you: me,
    host: active[0] ? active[0].id : null, next: room.next,
    players: roster.map(({ id, name }) => ({ id, name, out: id in room.out })),
    history: cities.slice(0, shown).map((row, r) => ({ city: G.toCity(row), guesses: roster.map((p) => (p.id in guesses[r] ? guesses[r][p.id] : null)) })),
    question: q && { name: q.name, country: q.country, area: q.area },
    locked: q ? active.filter((p) => p.id in guesses[idx]).map((p) => p.id) : [],
    mine: q && me && guesses[idx][me] !== undefined ? guesses[idx][me] : null,
    ready: status === 'reveal' ? active.filter((p) => p.id in room.ready[idx]).map((p) => p.id) : [],
    countdown: status === 'reveal' ? room.countdown : null,
  };
}

// The caller's player id, if the X-Seat header holds the secret that seat was issued with
// and the seat is still in the game.
function seatOf(req, room) {
  const [id, secret] = String(req.headers['x-seat'] || '').split('.');
  const p = secret && room.active.find((q) => q.id === id);
  if (!p) return null;
  const a = Buffer.from(hashOf(secret));
  const b = Buffer.from(p.hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? id : null;
}

function cleanName(name) {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  return s || fail(400, 'Add a name first.');
}

async function seat(code, name) {
  const id = crypto.randomBytes(3).toString('hex');
  const secret = crypto.randomBytes(16).toString('hex');
  const path = `r/${code}/p/${id}/${hashOf(secret)}/${Buffer.from(name).toString('base64url')}`;
  await store.add(path);
  return { id, path, seat: `${id}.${secret}` };
}

// Rooms are throwaway: clear out anything older than two days whenever a new one is made.
async function sweep() {
  const old = (await store.list('r/')).filter((b) => Date.now() - b.at > 2 * ROOM_LIFE).map((b) => b.path);
  await store.remove(old.slice(0, 1000));
}

// A new empty room with its cities already chosen, skipping any in `avoid`.
async function open(rounds, pool, avoid = []) {
  await sweep().catch(() => {});
  let code;
  for (let tries = 0; ; tries++) {
    code = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
    if (!(await store.list(`r/${code}/`)).length) break;
    if (tries === 5) fail(503, 'Could not open a room. Try again.');
  }
  const inPool = new Set(G.poolOf(rows, pool));
  let from = rows.map((_, i) => i).filter((i) => inPool.has(rows[i]) && !avoid.includes(i));
  if (from.length < rounds) from = rows.map((_, i) => i).filter((i) => inPool.has(rows[i]));
  const picks = Array.from({ length: rounds }, () => from.splice(crypto.randomInt(from.length), 1)[0]);
  await store.add(`r/${code}/meta/${rounds}/${picks.join('.')}/${pool}`);
  return code;
}

const actions = {
  async create(req, body) {
    const name = cleanName(body.name);
    const rounds = Number.isInteger(body.rounds) && body.rounds >= 1 && body.rounds <= MAX_ROUNDS ? body.rounds : fail(400, 'Rounds must be 1 to 20.');
    const code = await open(rounds, POOLS.includes(body.pool) ? body.pool : 'major');
    const s = await seat(code, name);
    return { code, seat: s.seat, me: s.id };
  },

  async join(req, body, code, room) {
    const name = cleanName(body.name);
    if (room.status !== 'lobby') fail(409, 'That game has already started.');
    if (room.roster.length >= MAX_PLAYERS) fail(409, 'That room is full.');
    const s = await seat(code, name);
    const after = await load(code, true);
    if (!after.roster.some((p) => p.id === s.id)) { // lost a race for the last seat, or the game began
      await store.remove([s.path]);
      fail(409, after.status === 'lobby' ? 'That room is full.' : 'That game has already started.');
    }
    return { code, seat: s.seat, me: s.id };
  },

  async start(req, body, code, room, me) {
    if (!me || me !== room.active[0].id) fail(403, 'Only the host can start the game.');
    if (room.status !== 'lobby') return {};
    if (room.roster.length < 2) fail(409, 'Wait for someone to join first.');
    await store.add(`r/${code}/start/${room.roster.map((p) => p.id).join('.')}`);
    return {};
  },

  async guess(req, body, code, room, me) {
    if (!me) fail(403, 'You are not in this game.');
    if (room.status !== 'play' || body.round !== room.idx) fail(409, 'That round is over.');
    if (me in room.guesses[room.idx]) fail(409, 'You have already guessed.');
    const n = body.n;
    if (!Number.isInteger(n) || n < 1 || n > G.MAX_GUESS) fail(400, 'A whole number, please.');
    await store.add(`r/${code}/g/${room.idx}/${me}/${n}`);
    return {};
  },

  async ready(req, body, code, room, me) {
    if (!me) fail(403, 'You are not in this game.');
    if (room.status === 'reveal' && body.round === room.idx && !(me in room.ready[room.idx])) await store.add(`r/${code}/rdy/${room.idx}/${me}`);
    return {};
  },

  // Walk away; the others carry on without waiting for you.
  async leave(req, body, code, room, me) {
    if (me && room.status !== 'final') await store.add(`r/${code}/out/${me}`);
    return { me: null };
  },

  // Carry on without someone who has stopped responding. Only a player the game is
  // currently waiting on can be dropped, and only by someone who is not holding it up too.
  async drop(req, body, code, room, me) {
    if (!me) fail(403, 'You are not in this game.');
    const who = room.active.find((p) => p.id === body.player && p.id !== me);
    const step = room.status === 'play' ? room.guesses[room.idx] : room.status === 'reveal' ? room.ready[room.idx] : null;
    if (!who || !step || who.id in step || !(me in step)) fail(409, 'The game is not waiting on them.');
    await store.add(`r/${code}/out/${who.id}`);
    return {};
  },

  // A rematch: a fresh room with the same settings and new cities, linked from the old one.
  async again(req, body, code, room, me) {
    if (!me) fail(403, 'You are not in this game.');
    if (room.status !== 'final') fail(409, 'The game is not over yet.');
    if (!room.next) await store.add(`r/${code}/next/${await open(room.cities.length, room.pool, room.picks)}`);
    return {};
  },
};

async function bodyOf(req) {
  let raw = req.body; // Vercel parses it; plain Node does not
  if (raw === undefined) {
    raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2000) fail(413, 'Too much.');
    }
  }
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : {};
  try { return JSON.parse(raw || '{}') || {}; } catch { return fail(400, 'Bad request.'); }
}

module.exports = async function handler(req, res) {
  const send = (status, data) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(data));
  };
  try {
    if (req.method === 'GET') {
      const code = new URL(req.url, 'http://x').searchParams.get('code') || '';
      const room = CODE.test(code) && await load(code);
      if (!room) fail(404, 'No room with that code. It may have expired.');
      return send(200, view(code, room, seatOf(req, room)));
    }
    if (req.method !== 'POST') fail(405, 'Method not allowed.');
    const body = await bodyOf(req);
    const act = Object.hasOwn(actions, body.action) ? actions[body.action] : fail(400, 'Unknown action.');
    let code = body.code;
    let room = null;
    let me = null;
    if (body.action !== 'create') {
      room = CODE.test(code) && await load(code, true);
      if (!room) fail(404, 'No room with that code. It may have expired.');
      me = seatOf(req, room);
    }
    const made = await act(req, body, code, room, me);
    code = made.code || code;
    room = await load(code, true);
    return send(200, { seat: made.seat, state: view(code, room, 'me' in made ? made.me : me) });
  } catch (err) {
    if (!err.status) console.error(err);
    return send(err.status || 500, { error: err.status ? err.message : 'Something went wrong. Try again.' });
  }
};
