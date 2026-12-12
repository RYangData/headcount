// Screens and input. The rules live in game.js, the cities in cities.js, online rooms in api/room.js.
(() => {
  const { rows, meta } = window.CITY_DATA;
  const G = window.Game;
  const $ = (id) => document.getElementById(id);
  const view = $('view');
  const COLORS = ['#8FB8DE', '#9CCFA8', '#C3A6E8', '#E2C275', '#7CCFC4'];
  const MAX_PLAYERS = 5;
  const MAX_ROUNDS = 20;
  const KEEP = 20; // finished games remembered on this device
  const IDLE = 20000; // ms of nothing happening before "carry on without them" is offered

  // What this device remembers: recent games, your name, your seat in a room.
  const disk = {
    get(key, fallback) { try { return JSON.parse(localStorage.getItem(`headcount:${key}`)) ?? fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(`headcount:${key}`, JSON.stringify(value)); } catch { /* private mode: nothing is kept */ } },
    del(key) { try { localStorage.removeItem(`headcount:${key}`); } catch { /* same */ } },
  };

  const setup = { mode: 'local', names: ['', ''], me: disk.get('name', ''), code: '', rounds: 5, pool: 'major', error: '', resume: '' };
  const seen = new Set(); // cities already asked this session
  const net = { code: '', seat: '', state: null, timer: 0, run: 0, ticker: 0, busy: false, fails: 0, moved: 0, nudged: false }; // the online room, if any
  let screen = 'setup';
  let game = null; // the game being played
  let past = null; // a finished game being looked at
  let armed = ''; // which two-tap button is waiting for its second tap
  let armTimer = 0;

  // ---------- formatting ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => n.toLocaleString('en-US');
  const trim = (x) => String(+x.toFixed(x < 10 ? 2 : 1));
  const short = (n) => (n >= 1e9 ? `${trim(n / 1e9)} billion` : n >= 1e6 ? `${trim(n / 1e6)} million` : n >= 1e3 ? `${trim(n / 1e3)} thousand` : fmt(n));
  const pct = (p) => `${p < 0.1 ? +(p * 100).toFixed(1) : fmt(Math.round(p * 100))}%`;
  const off = (e, actual) => (e.guess == null ? 'no guess' : e.miss === 0 ? 'spot on' : `${pct(e.pct)} ${e.guess > actual ? 'over' : 'under'}`);
  const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const icon = (name, cls = '') => `<i data-lucide="${name}" class="${cls}" aria-hidden="true"></i>`;
  const avatar = (p, cls = '') => `<span class="avatar ${cls}" style="--c:${p.color}" aria-hidden="true">${esc(p.name.trim()[0].toUpperCase())}</span>`;
  const place = (c) => `${esc(c.name)} <span class="area">(${G.AREAS[c.area].label})</span>`;
  const today = () => new Date().toISOString().slice(0, 10); // the daily five turns over at midnight UTC
  const dayLabel = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const whenLabel = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  // Where a figure sits on a track shared by `values`: a ratio scale with room at both ends.
  function scale(values) {
    const lo = Math.log(Math.min(...values) / 1.7);
    const hi = Math.log(Math.max(...values) * 1.7);
    return (v) => `${(((Math.log(v) - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  }

  // Who won and how, in words. Names are raw here: escape where they are shown.
  function outcome(g) {
    const s = G.standings(g.players.length, g.rounds);
    const name = (i) => g.players[i].name;
    const n = g.rounds.length;
    const top = s.table[0];
    const level = s.table.filter((t) => t.wins === top.wins);
    if (g.players.length === 1) return { s, headline: `${pct(top.avgPct)} out, on average`, detail: `Across ${plural(n, 'round')}.`, brief: `${pct(top.avgPct)} out on average` };
    if (s.decidedBy === 'shared') {
      const who = list(s.champions.map(name));
      return { s, headline: `${who} share the win`, detail: `Level on rounds (${top.wins} each) and on average miss (${pct(top.avgPct)}). Nothing separates them.`, brief: `${who} shared the win` };
    }
    const detail = s.decidedBy === 'rounds' ? `${plural(top.wins, 'round')} of ${n}, more than anyone else.`
      : `Level with ${list(level.slice(1).map((t) => name(t.player)))} on ${plural(top.wins, 'round')} each, but closer overall: ${pct(top.avgPct)} out on average against ${pct(level[1].avgPct)}.`;
    return { s, headline: `${name(top.player)} wins`, detail, brief: `${name(top.player)} beat ${list(s.table.slice(1).map((t) => name(t.player)))}` };
  }

  // ---------- recent games ----------
  const recent = () => disk.get('history', []);
  const revive = (rec) => ({
    ...rec, past: true,
    players: rec.players.map((p, i) => ({ name: String(p.name), color: COLORS[i] })),
    rounds: rec.guesses.map((g, i) => G.scoreRound(g, rec.cities[i].population)),
  });

  function remember(g) {
    const rec = {
      id: g.id, at: Date.now(), mode: g.mode, day: g.day,
      players: g.players.map(({ name }) => ({ name })),
      cities: g.cities.map(({ name, country, area, population, basis }) => ({ name, country, area, population, basis })),
      guesses: g.rounds.map((r) => r.entries.map((e) => e.guess)),
    };
    disk.set('history', [rec, ...recent().filter((r) => r.id !== g.id)].slice(0, KEEP));
  }

  function shareText(g) {
    const o = outcome(g);
    const url = location.origin + location.pathname;
    // the daily five must not give the cities away to someone who has yet to play
    if (g.mode === 'daily') return `Headcount daily five, ${dayLabel(g.day)}: ${o.brief}\n${g.rounds.map((r, i) => `${i + 1}. ${off(r.entries[0], r.actual)}`).join('   ')}\n${url}`;
    const lines = g.cities.map((c, i) => {
      const won = g.rounds[i].entries.filter((e) => e.won);
      const tail = g.players.length === 1 ? `I said ${fmt(won[0].guess)}` : `closest ${list(won.map((e) => g.players[e.player].name))}`;
      return `${i + 1}. ${c.name} (${G.AREAS[c.area].label}), ${c.country}: ${fmt(c.population)} · ${tail}`;
    });
    return `Headcount: ${o.headline}. ${o.detail}\n${lines.join('\n')}\n${url}`;
  }

  // ---------- one device ----------
  function start(players) {
    const key = (r) => `${r[0]}|${r[1]}`;
    let fresh = rows.filter((r) => !seen.has(key(r)));
    if (G.poolOf(fresh, setup.pool).length < setup.rounds) { seen.clear(); fresh = rows; }
    const cities = G.pickCities(fresh, setup.rounds, setup.pool);
    cities.forEach((c) => seen.add(`${c.name}|${c.country}`));
    play({ id: `l${Date.now()}`, mode: 'local', players, cities });
  }

  function daily() {
    const day = today();
    const done = recent().find((r) => r.id === `d${day}`);
    if (done) { past = revive(done); return go('past'); }
    play({ id: `d${day}`, mode: 'daily', day, players: [{ name: 'You', color: COLORS[0] }], cities: G.dailyCities(rows, day) });
  }

  function play(g) {
    game = { ...g, rounds: [], idx: 0, guesses: [], turn: 0, phase: g.players.length > 1 ? 'pass' : 'guess' };
    go('round');
  }

  function lockIn(n) {
    game.guesses[game.turn++] = n;
    if (game.turn < game.players.length) { game.phase = 'pass'; paintPanel(); }
    else if (game.players.length > 1) { game.phase = 'ready'; paintPanel(); }
    else reveal();
  }

  function reveal() {
    game.rounds[game.idx] = G.scoreRound(game.guesses, game.cities[game.idx].population);
    go('reveal');
  }

  function next() {
    if (++game.idx >= game.cities.length) return go('final');
    Object.assign(game, { guesses: [], turn: 0, phase: game.players.length > 1 ? 'pass' : 'guess' });
    go('round');
  }

  // ---------- online: every device asks the room API what has changed ----------
  async function api(method, body, code = net.code, seat = net.seat) {
    let res;
    try {
      res = await fetch(`api/room${method === 'GET' ? `?code=${code}` : ''}`, {
        method, cache: 'no-store', body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(seat && { 'X-Seat': seat }) },
      });
    } catch { throw new Error('Could not reach the server. Check your connection.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  // Run a room action, then show whatever the room now looks like. True if it went through.
  async function act(body, { fresh = false } = {}) {
    if (net.busy) return false;
    net.busy = true;
    try {
      const r = await api('POST', body);
      if (r.seat) {
        net.code = r.state.code;
        net.seat = r.seat;
        disk.set(`seat:${net.code}`, r.seat);
        disk.set('name', setup.me.trim());
      }
      if (fresh) net.state = null;
      adopt(r.state);
      watch();
      return true;
    } catch (err) {
      if ($('err')) $('err').textContent = err.message;
      if ($('lock')) $('lock').disabled = false;
      if (screen === 'reveal') paintAfter(); // give the buttons back
      return false;
    } finally { net.busy = false; }
  }

  async function openRoom(code) {
    const state = await api('GET', null, code, disk.get(`seat:${code}`, ''));
    Object.assign(net, { code, seat: disk.get(`seat:${code}`, ''), state: null });
    adopt(state);
    watch();
  }

  async function refresh() {
    if (net.busy || !net.code) return;
    const code = net.code;
    const s = await api('GET').catch(() => null);
    if (code !== net.code || net.busy) return;
    const lost = net.fails >= 2;
    net.fails = s ? 0 : net.fails + 1;
    if (lost !== net.fails >= 2) finish(false); // show or clear "Reconnecting"
    if (!s) return;
    adopt(s);
    // nothing has moved for a while: offer to carry on without whoever is missing
    if (!net.nudged && performance.now() - net.moved > IDLE) {
      net.nudged = true;
      if (screen === 'round' && s.mine !== null) paintPanel(true, false);
      else if (screen === 'reveal') paintAfter();
    }
  }

  // Keep asking the room what is new: briskly while things are moving, slowly once they are
  // not, and not at all in a hidden tab or long after the game has ended.
  function watch() {
    stopWatch();
    history.replaceState(null, '', `?room=${net.code}`);
    disk.set('room', net.code);
    const run = net.run;
    const loop = async () => {
      if (!document.hidden) await refresh();
      if (run !== net.run) return;
      const quiet = performance.now() - net.moved;
      const over = net.state && net.state.status === 'final';
      if (over && quiet > 600000) return;
      net.timer = setTimeout(loop, quiet < 120000 && !over ? 1500 : quiet < 600000 ? 4000 : 15000);
    };
    net.timer = setTimeout(loop, 1500);
  }

  function stopWatch() {
    net.run++;
    clearTimeout(net.timer);
  }

  // Once everyone is ready the server starts a short countdown; show it, then ask what is next.
  function tick() {
    clearInterval(net.ticker);
    if (!net.state || net.state.countdown === null) return;
    const end = performance.now() + net.state.countdown;
    const show = () => {
      const left = end - performance.now();
      if ($('tick')) $('tick').textContent = Math.max(1, Math.ceil(left / 1000));
      if (left > 0) return;
      clearInterval(net.ticker);
      refresh();
      setTimeout(refresh, 500);
    };
    show();
    net.ticker = setInterval(show, 100);
  }

  // Back to the start screen. Telling the room first lets the others carry on at once.
  function leave() {
    const s = net.state;
    if (s && s.you && s.status !== 'final') api('POST', { action: 'leave', code: net.code }).catch(() => {});
    stopWatch();
    clearInterval(net.ticker);
    disk.del('room');
    Object.assign(net, { code: '', seat: '', state: null, fails: 0 });
    game = null;
    setup.resume = '';
    history.replaceState(null, '', location.pathname);
    go('setup');
  }

  // Move from a finished room into its rematch, keeping the same name.
  async function rejoin() {
    const s = net.state;
    const mine = s.players.find((p) => p.id === s.you);
    const name = mine ? mine.name : setup.me.trim();
    stopWatch();
    if (name) {
      setup.me = name;
      Object.assign(net, { code: s.next, seat: '', state: null });
      if (await act({ action: 'join', code: s.next, name }, { fresh: true })) return;
    }
    openRoom(s.next).catch(leave); // full or already under way: watch, or pick a name first
  }

  // Turn the server's picture of the room into the same shape the one-device game uses.
  function adopt(s) {
    const was = net.state;
    if (was && (s.version < was.version || s.idx < was.idx)) return; // an older answer that arrived late
    if (!was || s.version !== was.version || s.status !== was.status || s.idx !== was.idx) { net.moved = performance.now(); net.nudged = false; }
    net.state = s;
    game = {
      id: `o${s.code}`, mode: 'online', online: true, idx: Math.min(s.idx, s.rounds - 1),
      players: s.players.map((p, i) => ({ ...p, color: COLORS[i] })),
      cities: s.status === 'final' ? s.history.map((h) => h.city)
        : Array.from({ length: s.rounds }, (_, i) => (s.history[i] ? s.history[i].city : i === s.idx ? s.question : null)),
      rounds: s.history.map((h) => G.scoreRound(h.guesses, h.city.population)),
    };
    const to = { lobby: 'lobby', play: 'round', reveal: 'reveal', final: 'final' }[s.status];
    if (!was || was.status !== s.status || was.idx !== s.idx || was.you !== s.you || screen !== to) return go(to);
    if (s.version === was.version) return;
    if (to === 'lobby') paintRoster();
    else if (to === 'round') paintPanel(s.mine !== null); // leave a half-typed guess alone
    else if (to === 'reveal') paintAfter();
    else paintAgain();
  }

  // ---------- screens ----------
  function viewSetup() {
    const pools = [['major', 'Major cities', '1M+'], ['capitals', 'Capitals', 'National'], ['all', 'Every city', '300k+']];
    const n = setup.names.length;
    const online = setup.mode === 'online';
    const day = today();
    const done = recent().find((r) => r.id === `d${day}`);
    const games = recent();
    return `
    <div class="grid gap-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,.95fr)] lg:gap-x-16 lg:pt-8 xl:gap-x-24">
      <section class="rise">
        <p class="eyebrow">A party game for one to five</p>
        <h1 class="mt-5 text-[clamp(2.6rem,7vw,5.25rem)] font-semibold leading-[0.98] tracking-[-0.045em]">How many people <span class="text-accent">live there?</span></h1>
        <p class="sub mt-6 max-w-xl text-[1.05rem]">Each round names a city and everyone guesses its population in secret. Closest guess takes the round. Pass one device around, or play online from your own.</p>

        <div class="card mt-8 flex max-w-xl flex-wrap items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <p class="eyebrow">Daily five · ${dayLabel(day)}</p>
            <p class="display mt-1.5 text-lg font-medium">${done ? `Today: ${esc(outcome(revive(done)).brief)}` : 'The same five cities for everyone, once a day'}</p>
          </div>
          <button type="button" class="btn" data-act="daily">${done ? 'See result' : `Play${icon('arrow-right', 'go')}`}</button>
        </div>
      </section>

      <form id="setup" class="card rise self-start p-5 sm:p-7 lg:col-start-2 lg:row-span-2 lg:row-start-1" style="--i:2" novalidate>
        ${setup.resume ? `
        <div class="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line p-3 pl-4 text-sm">
          <span>You're still in room <span class="num text-accent">${setup.resume}</span></span>
          <button type="button" class="btn btn-quiet" data-act="resume">Rejoin${icon('arrow-right', 'go')}</button>
        </div>` : ''}
        <div class="seg">
          ${[['local', 'One device', 'Pass it round the table'], ['online', 'Online', 'Everyone on their own']].map(([id, title, sub]) => `
          <button type="button" data-act="mode" data-i="${id}" aria-pressed="${setup.mode === id}"><span class="block text-sm font-medium">${title}</span><span class="block text-xs text-dim">${sub}</span></button>`).join('')}
        </div>

        ${online ? `
        <label for="me" class="mt-7 block text-xl font-semibold display">Your name</label>
        <input id="me" class="field mt-3" maxlength="16" autocomplete="off" placeholder="What should we call you?" value="${esc(setup.me)}">` : `
        <div class="mt-7 flex items-baseline justify-between">
          <h2 class="text-xl font-semibold">Who's playing?</h2>
          <span class="text-xs text-dim">${n} of ${MAX_PLAYERS}</span>
        </div>
        <div class="mt-4 space-y-2.5">
          ${setup.names.map((name, i) => `
          <div class="flex items-center gap-3">
            ${avatar({ name: name.trim() || String(i + 1), color: COLORS[i] })}
            <input class="field" data-name="${i}" maxlength="16" autocomplete="off" placeholder="Player ${i + 1}" aria-label="Player ${i + 1} name" value="${esc(name)}">
            <button type="button" class="icon-btn" data-act="drop" data-i="${i}" aria-label="Remove player ${i + 1}" ${n === 1 ? 'disabled' : ''}>${icon('x')}</button>
          </div>`).join('')}
        </div>
        <button type="button" class="btn btn-quiet mt-3" data-act="add" ${n === MAX_PLAYERS ? 'disabled' : ''}>${icon('plus')}Add player</button>`}

        <div class="mt-7 flex items-center justify-between gap-4 border-t border-line pt-6">
          <div><h2 class="text-base font-semibold">Rounds</h2><p class="sub text-sm">One city each.</p></div>
          <div class="flex items-center gap-2">
            <button type="button" class="icon-btn" data-act="less" aria-label="Fewer rounds" ${setup.rounds === 1 ? 'disabled' : ''}>${icon('minus')}</button>
            <output class="num w-12 text-center text-2xl" aria-label="Rounds">${setup.rounds}</output>
            <button type="button" class="icon-btn" data-act="more" aria-label="More rounds" ${setup.rounds === MAX_ROUNDS ? 'disabled' : ''}>${icon('plus')}</button>
          </div>
        </div>

        <div class="mt-6 border-t border-line pt-6">
          <h2 class="text-base font-semibold">Cities</h2>
          <div class="seg seg-3 mt-3">
            ${pools.map(([id, title, sub]) => `
            <button type="button" data-act="pool" data-i="${id}" aria-pressed="${setup.pool === id}"><span class="block text-sm font-medium">${title}</span><span class="block text-xs text-dim">${sub} · ${fmt(G.poolOf(rows, id).length)}</span></button>`).join('')}
          </div>
        </div>

        <button class="btn btn-primary mt-7 w-full">${online ? 'Create a room' : 'Start game'}${icon('arrow-right', 'go')}</button>
        ${online ? `
        <div class="mt-6 border-t border-line pt-6">
          <label for="code" class="text-base font-semibold display">Joining someone else's room?</label>
          <div class="mt-3 flex gap-3">
            <input id="code" class="field num uppercase tracking-[.2em]" maxlength="4" autocomplete="off" autocapitalize="characters" placeholder="CODE" value="${esc(setup.code)}">
            <button type="button" class="btn" data-act="find">Join</button>
          </div>
        </div>
        <p id="err" role="alert" class="mt-4 min-h-[1.25rem] text-sm text-accent">${esc(setup.error)}</p>` : ''}
      </form>

      <section class="rise lg:col-start-1 lg:row-start-2" style="--i:3">
        <div class="max-w-xl">
          <p class="eyebrow">Every question says which area counts</p>
          <dl class="rows mt-3">
            ${Object.values(G.AREAS).map((a) => `<div class="sm:grid-cols-[12.5rem_minmax(0,1fr)]"><dt class="area font-medium">(${a.label})</dt><dd class="sub text-sm">${a.hint}</dd></div>`).join('')}
          </dl>
        </div>

        ${games.length ? `
        <div class="mt-10 max-w-xl">
          <div class="flex items-baseline justify-between gap-4">
            <p class="eyebrow">Recent games on this device</p>
            <button type="button" class="text-xs text-dim transition-colors duration-200 hover:text-bone" data-act="forget">${armed === 'forget' ? 'Tap again to clear' : 'Clear'}</button>
          </div>
          <ul class="rows mt-3">
            ${games.slice(0, 6).map((r, i) => {
              const g = revive(r);
              const what = g.mode === 'daily' ? 'daily five' : g.mode === 'online' ? 'online' : g.players.length === 1 ? 'solo' : 'one device';
              return `
            <li class="stack"><button type="button" class="row-btn" data-act="past" data-i="${i}">
              <span class="num text-xs text-dim">${whenLabel(r.at)}</span>
              <span class="min-w-0"><span class="block truncate font-medium">${esc(outcome(g).brief)}</span><span class="block text-xs text-dim">${plural(g.rounds.length, 'round')} · ${what}</span></span>
              ${icon('chevron-right')}
            </button></li>`;
            }).join('')}
          </ul>
        </div>` : ''}
      </section>
    </div>`;
  }

  function viewLobby() {
    const s = net.state;
    const link = `${location.origin}${location.pathname}?room=${s.code}`;
    return `
    <div class="mx-auto max-w-[920px]">
      <p class="eyebrow">${s.you ? 'Your room is open' : "You're invited"}</p>
      <h1 class="rise mt-5 text-[clamp(2.2rem,6vw,4rem)] font-semibold leading-[1] tracking-[-0.045em]" tabindex="-1" ${s.you ? 'data-focus' : ''}>${s.you ? 'Bring the others in' : `Join room <span class="num text-accent">${s.code}</span>`}</h1>
      ${s.you ? `
      <section class="card rise mt-8 p-5 sm:p-7" style="--i:1">
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div><p class="eyebrow">Room code</p><p class="num mt-2 text-[clamp(2.6rem,10vw,4.5rem)] leading-none tracking-[.1em] text-accent">${s.code}</p></div>
          <button class="btn" data-act="copy">${icon('link')}<span>Copy invite link</span></button>
        </div>
        <p class="sub mt-5 break-all text-sm">Anyone who opens this link on their own laptop or phone joins this game:<br><span class="text-bone">${esc(link)}</span></p>
      </section>` : `
      <form id="join" class="card rise mt-8 p-5 sm:p-7" style="--i:1" novalidate>
        <label for="me" class="block text-xl font-semibold display">Your name</label>
        <div class="mt-3 flex flex-wrap gap-3">
          <input id="me" class="field min-w-[12rem] flex-1" maxlength="16" autocomplete="off" placeholder="What should we call you?" value="${esc(setup.me)}" data-focus>
          <button class="btn btn-primary">Join game${icon('arrow-right', 'go')}</button>
        </div>
        <p id="err" role="alert" class="mt-3 min-h-[1.25rem] text-sm text-accent"></p>
      </form>`}
      <section id="roster" class="rise mt-8" style="--i:2" aria-label="Players" aria-live="polite"></section>
    </div>`;
  }

  // The lobby's player list: repainted as people arrive, without touching the forms above it.
  function paintRoster() {
    const s = net.state;
    const full = s.players.length;
    const pool = { major: 'major cities', capitals: 'capitals', all: 'every city' }[s.pool];
    $('roster').innerHTML = `
      <div class="flex items-baseline justify-between">
        <h2 class="text-lg font-semibold">In the room</h2>
        <span class="text-xs text-dim">${full} of ${MAX_PLAYERS} · ${plural(s.rounds, 'round')} · ${pool}</span>
      </div>
      <ul class="rows mt-2">
        ${game.players.map((p) => `<li class="grid-cols-[auto_minmax(0,1fr)_auto]">${avatar(p)}<span class="truncate font-medium">${esc(p.name)}</span><span class="text-xs text-dim">${[p.id === s.host && 'host', p.id === s.you && 'you'].filter(Boolean).join(' · ')}</span></li>`).join('')}
      </ul>
      ${s.you && s.you === s.host ? `
      <div class="mt-6 flex flex-wrap items-center gap-4">
        <button class="btn btn-primary" data-act="begin" ${full < 2 ? 'disabled' : ''}>Start game${icon('arrow-right', 'go')}</button>
        <p class="sub text-sm">${full < 2 ? 'Waiting for someone to join.' : 'Start when everyone is in. Nobody can join after that.'}</p>
      </div>
      <p id="err" role="alert" class="mt-3 min-h-[1.25rem] text-sm text-accent"></p>`
      : s.you ? `<p class="sub mt-6 text-sm">Waiting for ${esc(game.players.find((p) => p.id === s.host).name)} to start the game.</p>` : ''}`;
    finish(false);
  }

  const progress = (label) => `
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <p class="eyebrow">${game.mode === 'daily' ? 'Daily five · ' : ''}Round ${game.idx + 1} of ${game.cities.length}${label ? ` · ${label}` : ''}</p>
      <div class="pips" aria-hidden="true">${game.cities.map((_, i) => `<span class="pip ${i < game.idx ? 'done' : i === game.idx ? 'now' : ''}"></span>`).join('')}</div>
    </div>`;

  function viewRound() {
    const c = game.cities[game.idx];
    const a = G.AREAS[c.area];
    return `
    <div class="mx-auto max-w-[920px]">
      ${progress()}
      <h1 class="rise mt-7">
        <span class="q-lead">How many people live in</span>
        <span class="q-city">${esc(c.name)}</span>
        <span class="q-area">(${a.label})?</span>
      </h1>
      <p class="rise mt-5 text-[1.05rem]" style="--i:1">${esc(c.country)} <span class="text-dim">·</span> <span class="sub">UN estimate for mid-${meta.year}</span></p>
      <p class="rise sub mt-2 max-w-2xl text-sm" style="--i:2"><span class="text-bone">${cap(a.label)}.</span> ${a.hint}</p>
      <section class="card rise mt-9 p-5 sm:p-7" style="--i:3" aria-label="Guesses"><div id="chips"></div><div id="turn"></div></section>
    </div>`;
  }

  const guessForm = (p, title, hint, button) => {
    const c = game.cities[game.idx];
    return `
      <form id="guess" novalidate>
        <label for="g" class="flex items-center gap-3">${avatar(p)}<span class="display text-lg font-medium">${title}</span></label>
        <p class="mt-3 text-sm">${place(c)}<span class="sub">, ${esc(c.country)}</span></p>
        <input id="g" class="field field-guess num mt-3" inputmode="numeric" enterkeyhint="done" autocomplete="off" placeholder="0" aria-describedby="echo" ${matchMedia('(pointer: fine)').matches || game.phase === 'guess' && game.players.length > 1 ? 'data-focus' : ''}>
        <p id="echo" class="sub mt-2 min-h-[1.5rem] text-sm" aria-live="polite">Shorthand works: 850k, 2.5m.</p>
        <div class="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span id="err" role="alert" class="text-xs text-dim">${hint}</span>
          <button id="lock" class="btn btn-primary" disabled>${button}</button>
        </div>
      </form>`;
  };

  // Offered once a wait has dragged on: carry on without whoever the game is stuck on.
  const skips = (stuck) => (net.nudged && net.state.you ? `<div class="mt-4 flex flex-wrap justify-center gap-2">${stuck.map((p) => `<button class="btn btn-quiet" data-act="skip" data-i="${p.id}">Carry on without ${esc(p.name)}</button>`).join('')}</div>` : '');

  // The part of a round that changes while guesses come in. `turn` false repaints only the
  // row of who has locked in.
  function paintPanel(turn = true, focus = true) {
    const { players } = game;
    const chip = (q, state) => `<span class="who ${state}">${avatar(q)}${esc(q.name)}${state === 'done' ? icon('lock') : ''}<span class="sr-only">${state === 'done' ? ' has guessed' : state === 'gone' ? ' has left' : ' has not guessed yet'}</span></span>`;
    let chips;
    let body;
    let say;
    if (game.online) {
      const s = net.state;
      const me = players.find((p) => p.id === s.you);
      const stuck = players.filter((p) => !p.out && !s.locked.includes(p.id));
      chips = players.map((q) => chip(q, s.locked.includes(q.id) ? 'done' : q.out ? 'gone' : q.id === s.you ? 'now' : '')).join('');
      body = !me ? `
      <div class="py-4 text-center">
        <h2 class="text-2xl font-semibold">${net.seat ? "You're out of this game" : "You're watching"}</h2>
        <p class="sub mt-1 text-sm">${net.seat ? 'The others are carrying on.' : 'This game started without you.'} The answer appears when everyone has guessed.</p>
      </div>` : s.mine === null ? guessForm(me, 'Your guess', 'Hidden from the others until everyone is in.', `${icon('lock')}Lock in`) : `
      <div class="flex flex-col items-center py-4 text-center">
        ${avatar(me, 'lg')}
        <h2 class="mt-4 text-2xl font-semibold">Locked in</h2>
        <p class="num mt-1 text-lg">${fmt(s.mine)}</p>
        <p class="sub mt-2 text-sm">Waiting for ${list(stuck.map((p) => esc(p.name)))}.</p>
        ${skips(stuck)}
        <p id="err" role="alert" class="mt-2 text-xs text-accent"></p>
      </div>`;
      say = me && s.mine !== null ? `Locked in. Waiting for ${list(stuck.map((p) => p.name))}.` : '';
    } else {
      const { turn: at, phase } = game;
      const p = players[at];
      const solo = players.length === 1;
      chips = solo ? '' : players.map((q, i) => chip(q, i < at ? 'done' : i === at ? 'now' : '')).join('');
      body = phase === 'pass' ? `
      <div class="flex flex-col items-center py-4 text-center">
        ${avatar(p, 'lg')}
        <h2 class="mt-4 text-2xl font-semibold">Pass to ${esc(p.name)}</h2>
        <p class="sub mt-1 text-sm">${at ? 'The last guess is locked away.' : 'Guesses stay hidden until everyone is in.'}</p>
        <button class="btn btn-primary mt-6" data-act="ready" data-focus>I'm ${esc(p.name)}${icon('arrow-right', 'go')}</button>
      </div>` : phase === 'guess' ? guessForm(p, solo ? 'Your guess' : `${esc(p.name)}, your guess`, solo ? '' : 'Hidden from the others once you lock in.', solo ? `See the answer${icon('arrow-right', 'go')}` : `${icon('lock')}Lock in`) : `
      <div class="flex flex-col items-center py-4 text-center">
        <h2 class="text-2xl font-semibold">All ${players.length} guesses are in</h2>
        <p class="sub mt-1 text-sm">Gather round.</p>
        <button class="btn btn-primary mt-6" data-act="reveal" data-focus>Reveal the answer${icon('arrow-right', 'go')}</button>
      </div>`;
      say = phase === 'pass' ? `Pass to ${p.name}` : phase === 'guess' ? `${p.name}, enter your guess` : 'All guesses are in';
    }
    $('chips').innerHTML = chips && `<div class="mb-6 flex flex-wrap gap-2">${chips}</div>`;
    if (turn) {
      $('turn').innerHTML = body;
      $('live').textContent = say;
    }
    finish(turn && focus);
  }

  function viewReveal() {
    const { players } = game;
    const c = game.cities[game.idx];
    const r = game.rounds[game.idx];
    const solo = players.length === 1;
    const order = [...r.entries].sort((a, b) => a.miss - b.miss || a.player - b.player);
    const winners = order.filter((e) => e.won).map((e) => esc(players[e.player].name));
    const x = scale([...r.entries.filter((e) => e.guess != null).map((e) => e.guess), r.actual]);
    const headline = solo ? `You were ${off(order[0], r.actual)}`
      : winners.length === players.length ? 'Everyone ties the round'
      : `${list(winners)} ${winners.length > 1 ? 'share' : 'takes'} the round`;
    const twin = G.sizeTwin(rows, c);
    return `
    <div class="mx-auto max-w-[1040px]">
      ${progress('the answer')}
      <h1 class="rise mt-7 text-[clamp(1.5rem,3.6vw,2.4rem)] font-semibold leading-tight" tabindex="-1" data-focus>${place(c)}<span class="sub font-normal">, ${esc(c.country)}</span></h1>
      <p class="answer num rise mt-5" style="--i:1"><span id="answer" aria-hidden="true">0</span><span class="sr-only">${fmt(r.actual)} people</span></p>
      <p class="rise sub mt-4 max-w-2xl text-sm" style="--i:2">People, as the UN estimated for mid-${meta.year}, working from census and official figures up to ${c.basis}. Source: ${meta.short}.</p>
      ${twin ? `<p class="rise mt-1 max-w-2xl text-sm" style="--i:2"><span class="sub">Close in size to</span> ${place(twin)}<span class="sub">, ${esc(twin.country)}:</span> <span class="num">${fmt(twin.population)}</span></p>` : ''}
      ${c.note ? `<p class="rise mt-1 max-w-2xl text-sm text-dim" style="--i:2">UN note: ${esc(c.note)}</p>` : ''}

      <section class="rise mt-10" style="--i:4" aria-label="Guesses">
        <h2 class="text-xl font-semibold">${headline}</h2>
        <div class="plot mt-4">
          ${order.map((e, i) => `
          <div class="plot-row ${e.won && !solo ? 'won' : ''}">
            <div class="name flex min-w-0 items-center gap-2.5">${avatar(players[e.player])}<b class="truncate font-medium text-mute">${esc(players[e.player].name)}</b>${e.won && !solo ? `<span class="tag">${icon('target')}Closest</span>` : ''}</div>
            <div class="fig text-right">${e.guess == null ? '<span class="sub text-xs">no guess</span>' : `<span class="num text-[.95rem]">${fmt(e.guess)}</span><span class="sub ml-2.5 text-xs">${off(e, r.actual)}</span>`}</div>
            <div class="track"><span class="truth" style="--x:${x(r.actual)}"></span>${e.guess == null ? '' : `<span class="dot" style="--x:${x(e.guess)};--c:${players[e.player].color};--i:${i}"></span>`}</div>
          </div>`).join('')}
        </div>
        <p class="mt-3 border-t border-line pt-3 text-xs text-dim">The line is the real figure. Dots sit on a ratio scale, so equal gaps mean equal multiples.</p>
      </section>

      <div id="after" class="rise mt-8 flex flex-wrap items-center justify-between gap-4" style="--i:5">${afterReveal()}</div>
      ${game.online ? '<p id="err" role="alert" class="mt-3 min-h-[1.25rem] text-right text-sm text-accent"></p>' : ''}
    </div>`;
  }

  // Under the answer: the score so far and the way on. One device has a button. Online, each
  // player says when they are ready and the next city follows a countdown.
  function afterReveal() {
    const { players } = game;
    const s = game.online ? net.state : null;
    const last = game.idx === game.cities.length - 1;
    const isReady = (p) => s && s.ready.includes(p.id);
    const score = players.length === 1 ? '' : G.standings(players.length, game.rounds).table.map((t) => {
      const p = players[t.player];
      return `<span class="who ${p.out ? 'gone' : 'done'}">${avatar(p)}${esc(p.name)}<span class="num text-bone">${t.wins}</span>${isReady(p) ? `${icon('check')}<span class="sr-only"> is ready</span>` : p.out ? '<span class="sr-only"> has left</span>' : ''}</span>`;
    }).join('');
    const stuck = players.filter((p) => !p.out && !isReady(p));
    const waiting = `Waiting for ${list(stuck.map((p) => esc(p.name)))}.`;
    const way = !s ? `<button class="btn btn-primary" data-act="next">${last ? 'Final result' : 'Next round'}${icon('arrow-right', 'go')}</button>`
      : s.countdown !== null ? `<p class="display text-xl font-semibold" role="status">${last ? 'Final result' : 'Next city'} in <span id="tick" class="num text-accent">3</span></p>`
      : !s.you ? `<p class="sub text-sm">${waiting}</p>`
      : s.ready.includes(s.you) ? `<div class="text-right"><p class="sub text-sm" role="status">You're ready. ${waiting}</p>${skips(stuck)}</div>`
      : `<button class="btn btn-primary" data-act="set">${icon('check')}${last ? 'Ready for the result' : 'Ready for the next city'}</button>`;
    return `<div class="flex flex-wrap gap-2">${score}</div>${way}`;
  }

  function paintAfter() {
    $('after').innerHTML = afterReveal();
    finish(false);
    tick();
  }

  const AWARDS = { sharp: ['crosshair', 'Sharpest guess'], wild: ['flame', 'Wildest guess'], big: ['trending-up', 'Thinks big'], small: ['trending-down', 'Thinks small'] };

  // The end of a game, or a game from the past: who won, the honours, and every round's
  // guesses laid out on the same ratio scale as the reveal.
  function viewFinal(g) {
    const { players, rounds, cities } = g;
    const solo = players.length === 1;
    const n = rounds.length;
    const label = g.mode === 'daily' ? `Daily five · ${dayLabel(g.day)}` : `${g.past ? whenLabel(g.at) : 'Final result'} · ${plural(n, 'round')}${g.mode === 'online' ? ' · online' : ''}`;
    const exits = `
      ${g.past ? `<button class="btn" data-act="home">${icon('arrow-left')}Back</button>` : g.online ? '<span id="again"></span><button class="btn" data-act="home">New game</button>'
      : g.mode === 'daily' ? '<button class="btn" data-act="home">Back to start</button>'
      : `<button class="btn btn-primary" data-act="rematch">${icon('rotate-ccw')}${solo ? 'Play again' : 'Rematch'}</button><button class="btn" data-act="home">New game</button>`}`;
    if (!n) return `
    <div class="mx-auto max-w-[1100px]">
      <p class="eyebrow">Game over</p>
      <h1 class="rise mt-6 text-[clamp(2.2rem,6.5vw,4.5rem)] font-semibold leading-[1] tracking-[-0.045em]" tabindex="-1" data-focus>Nobody finished a round</h1>
      <p class="rise sub mt-4 text-[1.05rem]" style="--i:1">Everyone left before the first answer.</p>
      <div class="rise mt-8 flex flex-wrap gap-3" style="--i:2">${exits}</div>
    </div>`;
    const o = outcome(g);
    const honours = G.awards(rounds).map((a) => {
      const who = esc(players[a.player].name);
      const text = a.id === 'big' || a.id === 'small' ? `${solo ? 'Your' : `${who}'s`} guesses ran ${a.id === 'big' ? 'high' : 'low'} overall`
        : `${solo ? '' : `${who}, `}${off(a, cities[a.round].population)} on ${esc(cities[a.round].name)}`;
      return `<li class="grid-cols-[auto_minmax(0,1fr)]"><span class="grid h-9 w-9 place-items-center rounded-xl bg-white/[0.04] text-accent [&_svg]:h-4 [&_svg]:w-4">${icon(AWARDS[a.id][0])}</span><span><span class="block text-sm font-medium">${AWARDS[a.id][1]}</span><span class="sub block text-sm">${text}</span></span></li>`;
    }).join('');
    return `
    <div class="mx-auto max-w-[1100px]">
      <p class="eyebrow">${label}</p>
      <div class="rise mt-6 flex flex-wrap items-center gap-4">
        ${solo ? '' : o.s.champions.map((i) => avatar(players[i], 'lg')).join('')}
        <h1 class="text-[clamp(2.2rem,6.5vw,4.5rem)] font-semibold leading-[1] tracking-[-0.045em]" tabindex="-1" data-focus>${esc(o.headline)}</h1>
      </div>
      <p class="rise sub mt-4 max-w-2xl text-[1.05rem]" style="--i:1">${esc(o.detail)}</p>

      <div class="mt-10 grid gap-6 lg:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)] lg:gap-8">
        <div class="space-y-6">
          ${solo ? '' : `
          <section class="card rise p-5 sm:p-6" style="--i:2">
            <h2 class="text-lg font-semibold">Standings</h2>
            <ol class="rows mt-2">
              ${o.s.table.map((t) => `
              <li class="grid-cols-[1.25rem_minmax(0,1fr)_auto]">
                <span class="num text-sm text-dim">${t.rank}</span>
                <span class="flex min-w-0 items-center gap-2.5">${avatar(players[t.player])}<span class="truncate font-medium">${esc(players[t.player].name)}</span></span>
                <span class="text-right"><span class="num">${t.wins}</span> <span class="sub text-sm">${t.wins === 1 ? 'round' : 'rounds'}</span><span class="block text-xs text-dim">${pct(t.avgPct)} out on average</span></span>
              </li>`).join('')}
            </ol>
            <p class="mt-3 border-t border-line pt-3 text-xs text-dim">Most rounds wins. Level on rounds, the smaller average miss wins.</p>
          </section>`}
          ${honours ? `
          <section class="card rise p-5 sm:p-6" style="--i:3">
            <h2 class="text-lg font-semibold">Honours</h2>
            <ul class="rows mt-2">${honours}</ul>
          </section>` : ''}
        </div>

        <section class="card rise self-start p-5 sm:p-6" style="--i:3">
          <h2 class="text-lg font-semibold">Round by round</h2>
          <ol class="rows mt-2">
            ${cities.map((c, i) => {
              const r = rounds[i];
              const said = r.entries.filter((e) => e.guess != null).sort((a, b) => a.miss - b.miss || a.player - b.player);
              const x = scale([...said.map((e) => e.guess), r.actual]);
              return `
            <li class="stack">
              <div class="flex items-baseline justify-between gap-4">
                <span class="min-w-0"><span class="num mr-2.5 text-sm text-dim">${i + 1}</span><span class="font-medium">${place(c)}</span><span class="sub text-sm">, ${esc(c.country)}</span></span>
                <span class="num shrink-0 text-sm">${fmt(c.population)}</span>
              </div>
              <div class="track mini mt-3" aria-hidden="true"><span class="truth" style="--x:${x(r.actual)}"></span>${said.map((e, k) => `<span class="dot" style="--x:${x(e.guess)};--c:${players[e.player].color};--i:${k}"></span>`).join('')}</div>
              <p class="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-dim">
                ${said.map((e) => `<span class="${e.won && !solo ? 'text-bone' : ''}"><span class="swatch" style="--c:${players[e.player].color}"></span>${solo ? 'You said' : esc(players[e.player].name)} <span class="num">${fmt(e.guess)}</span> · ${off(e, r.actual)}</span>`).join('')}
              </p>
            </li>`;
            }).join('')}
          </ol>
          <p class="mt-3 border-t border-line pt-3 text-xs text-dim">The line is the real figure${solo ? '' : '; the closest guess is listed first'}.</p>
        </section>
      </div>

      <div class="rise mt-8 flex flex-wrap items-center gap-3" style="--i:4">
        ${exits}
        <button class="btn ${g.mode === 'daily' && !g.past ? 'btn-primary order-first' : ''}" data-act="share">${icon('share-2')}<span>Share result</span></button>
      </div>
      <div id="shared" class="mt-3 max-w-xl text-sm" role="status"></div>
      ${g.online ? '<p id="err" role="alert" class="mt-2 text-sm text-accent"></p>' : ''}
    </div>`;
  }

  // After an online game: start a rematch, or follow whoever already did.
  function paintAgain() {
    const s = net.state;
    if (!$('again')) return;
    $('again').innerHTML = s.next ? `<button class="btn btn-primary" data-act="rejoin">${icon('rotate-ccw')}Join the rematch</button>`
      : s.you ? `<button class="btn btn-primary" data-act="again">${icon('rotate-ccw')}Rematch</button>` : '';
    finish(false);
  }

  // ---------- painting ----------
  function go(to) {
    screen = to;
    armed = '';
    view.classList.remove('quiet');
    clearInterval(net.ticker);
    view.innerHTML = to === 'setup' ? viewSetup() : to === 'lobby' ? viewLobby() : to === 'round' ? viewRound() : to === 'reveal' ? viewReveal() : viewFinal(to === 'past' ? past : game);
    window.scrollTo(0, 0);
    if (to === 'final') {
      if (game.rounds.length) remember(game);
      if (game.online) disk.del('room'); // nothing left to come back to
    }
    if (to === 'round') paintPanel();
    else if (to === 'lobby') { paintRoster(); view.querySelector('[data-focus]')?.focus({ preventScroll: true }); }
    else if (to === 'final' && game.online) { paintAgain(); view.querySelector('[data-focus]')?.focus({ preventScroll: true }); }
    else finish(to !== 'setup');
    if (to === 'reveal') { countUp($('answer'), game.rounds[game.idx].actual); tick(); }
  }

  function finish(focus) {
    const online = screen !== 'past' && game && game.online;
    $('top').innerHTML = screen === 'setup' ? '' : `
      ${online && net.fails >= 2 ? '<span class="text-xs text-accent" role="status">Reconnecting…</span>' : ''}
      ${online ? `<span class="num text-xs text-mute">Room ${net.code}</span>` : ''}
      <button class="btn btn-quiet" data-act="end">${screen === 'past' ? 'Back' : armed === 'end' ? `Tap again to ${online ? 'leave' : 'end'}` : online ? 'Leave' : 'End game'}</button>`;
    if (window.lucide) window.lucide.createIcons();
    if (focus) view.querySelector('[data-focus]')?.focus({ preventScroll: true });
  }

  function repaintSetup() {
    view.innerHTML = viewSetup();
    view.classList.add('quiet'); // a tweak to the form, not a new screen
    finish(false);
  }

  // Buttons that undo something ask for a second tap. True on the second.
  function confirmTap(what, repaint) {
    clearTimeout(armTimer);
    if (armed === what) { armed = ''; return true; }
    armed = what;
    armTimer = setTimeout(() => { armed = ''; repaint(); }, 3000);
    repaint();
    return false;
  }

  function countUp(el, to) {
    const done = () => { el.textContent = fmt(to); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 1300);
      el.textContent = fmt(Math.round(to * (1 - (1 - k) ** 4)));
      if (k < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    setTimeout(done, 1500);
  }

  // Group digits as they are typed, keeping the caret where it was.
  function tidy(input) {
    const raw = input.value;
    if (/^[\d,\s]*$/.test(raw)) {
      const before = raw.slice(0, input.selectionStart).replace(/\D/g, '').length;
      const out = raw.replace(/\D/g, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      if (out !== raw) {
        input.value = out;
        let at = 0;
        for (let digits = 0; at < out.length && digits < before; at++) if (/\d/.test(out[at])) digits++;
        input.setSelectionRange(at, at);
      }
    }
    const n = G.parseGuess(input.value);
    const digits = input.value.replace(/\D/g, '');
    $('echo').textContent = n !== null ? `${fmt(n)} people${n >= 1000 ? ` · ${short(n)}` : ''}`
      : !input.value.trim() ? 'Shorthand works: 850k, 2.5m.'
      : /^[\d,\s]+$/.test(input.value) && +digits > G.MAX_GUESS ? 'That is more people than there are. Try a smaller number.'
      : 'A whole number, please: 2,500,000 or 2.5m.';
    $('lock').disabled = n === null;
  }

  async function share(b) {
    const text = shareText(screen === 'past' ? past : game);
    const label = b.querySelector('span');
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); label.textContent = 'Copied'; }
    } catch (err) {
      if (err.name === 'AbortError') return; // they closed the share sheet
      $('shared').innerHTML = `<label class="sub block text-xs" for="sharebox">Copy it from here:</label><textarea id="sharebox" readonly rows="6" class="field mt-2 h-auto py-3 text-xs leading-5">${esc(text)}</textarea>`;
      $('sharebox').select();
    }
  }

  // ---------- events ----------
  const tweaks = { // changes to the setup form
    add() { setup.names.push(''); },
    drop(i) { setup.names.splice(+i, 1); },
    less() { setup.rounds = Math.max(1, setup.rounds - 1); },
    more() { setup.rounds = Math.min(MAX_ROUNDS, setup.rounds + 1); },
    pool(id) { setup.pool = id; },
    mode(id) { setup.mode = id; setup.error = ''; },
  };

  const clicks = {
    ready() { game.phase = 'guess'; paintPanel(); },
    reveal,
    next,
    daily,
    rejoin,
    rematch() { start(game.players); },
    home() { if (screen !== 'past' && game && game.online) leave(); else go('setup'); },
    past(b) { past = revive(recent()[+b.dataset.i]); go('past'); },
    forget() { if (confirmTap('forget', () => { if (screen === 'setup') repaintSetup(); })) { disk.del('history'); repaintSetup(); } },
    resume() { openRoom(setup.resume).catch(() => { setup.resume = ''; disk.del('room'); repaintSetup(); }); },
    share,
    begin() { act({ action: 'start', code: net.code }); },
    set(b) { b.disabled = true; act({ action: 'ready', code: net.code, round: net.state.idx }); },
    skip(b) { b.disabled = true; act({ action: 'drop', code: net.code, player: b.dataset.i }); },
    async again(b) { b.disabled = true; if (await act({ action: 'again', code: net.code }) && net.state.next) rejoin(); },
    find() {
      const code = setup.code.trim().toUpperCase();
      if (!/^[A-Z]{4}$/.test(code)) { $('err').textContent = 'A room code is four letters.'; return; }
      openRoom(code).catch((err) => { $('err').textContent = err.message; });
    },
    copy(b) {
      const done = (text) => { b.querySelector('span').textContent = text; };
      navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${net.code}`).then(() => done('Copied'), () => done('Copy it from below'));
    },
    end() {
      if (screen === 'past') return go('setup');
      if (confirmTap('end', () => finish(false))) return game.online ? leave() : go('setup');
      $('top').querySelector('button').focus();
    },
  };

  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const { act: what, i } = b.dataset;
    if (!tweaks[what]) return clicks[what](b);
    tweaks[what](i);
    repaintSetup();
    const again = view.querySelector(`[data-act="${what}"]${i === undefined ? '' : `[data-i="${i}"]`}`);
    if (what === 'add') view.querySelector(`[data-name="${setup.names.length - 1}"]`).focus();
    else if (again && !again.disabled) again.focus();
  });

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.id === 'g') tidy(t);
    else if (t.id === 'me') setup.me = t.value;
    else if (t.id === 'code') setup.code = t.value;
    else if (t.dataset.name !== undefined) {
      setup.names[+t.dataset.name] = t.value;
      t.previousElementSibling.textContent = (t.value.trim()[0] || String(+t.dataset.name + 1)).toUpperCase();
    }
  });

  document.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const { id } = ev.target;
    if (id === 'setup' && setup.mode === 'local') {
      start(setup.names.map((name, i) => ({ name: name.trim() || `Player ${i + 1}`, color: COLORS[i] })));
    } else if (id === 'setup') {
      act({ action: 'create', name: setup.me, rounds: setup.rounds, pool: setup.pool }, { fresh: true });
    } else if (id === 'join') {
      act({ action: 'join', code: net.code, name: setup.me });
    } else if (id === 'guess') {
      const n = G.parseGuess($('g').value);
      if (n === null) return;
      if (!game.online) return lockIn(n);
      $('lock').disabled = true;
      act({ action: 'guess', code: net.code, round: net.state.idx, n });
    }
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  // ---------- start ----------
  $('foot').textContent = `Figures: ${meta.short} (${meta.licence}), estimates for mid-${meta.year}. ${fmt(rows.length)} cities of 300,000 people or more in ${new Set(rows.map((r) => r[1])).size} countries and territories.`;
  go('setup');
  const invited = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  const last = disk.get('room', '');
  if (/^[A-Z]{4}$/.test(invited)) {
    openRoom(invited).catch((err) => {
      Object.assign(setup, { mode: 'online', error: err.message });
      history.replaceState(null, '', location.pathname);
      repaintSetup();
    });
  } else if (/^[A-Z]{4}$/.test(last)) {
    // the tab was closed mid-game: offer the way back if the seat still stands
    api('GET', null, last, disk.get(`seat:${last}`, '')).then((s) => {
      if (!s.you || s.status === 'final') return disk.del('room');
      setup.resume = last;
      if (screen === 'setup') repaintSetup();
    }, () => disk.del('room'));
  }
})();
