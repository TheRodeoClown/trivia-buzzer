/* Trivia Buzzer: host and players exchange small JSON messages through free public
 * MQTT brokers over secure WebSockets. That works on any Wi-Fi or cellular network
 * (no peer-to-peer connection needed). Every message goes through several brokers at once,
 * so if one is down or blocked the others carry the game; duplicates are dropped by message id.
 * The host is the single source of truth: it decides who buzzed first by arrival order. */
(() => {
  'use strict';

  // Free public brokers. shiftr.io uses port 443, which almost every network allows.
  const BROKERS = [
    { url: 'wss://public.cloud.shiftr.io', username: 'public', password: 'public' },
    { url: 'wss://broker.hivemq.com:8884/mqtt' },
    { url: 'wss://broker.emqx.io:8084/mqtt' },
  ];
  const NS = 'trivia-buzzer-v2/';
  const topics = (code) => ({
    host: NS + code + '/host', // retained "a game is running" marker
    inbox: NS + code + '/h', // players -> host
    all: NS + code + '/all', // host -> players
  });
  function rid(n = 10) {
    const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    const r = crypto.getRandomValues(new Uint8Array(n));
    for (let i = 0; i < n; i++) s += a[r[i] % a.length];
    return s;
  }

  // Thin wrapper around one MQTT client per broker.
  function Relay({ will, onConnect, onStatus } = {}) {
    const handlers = new Map(); // topic -> fn(msg|null)
    const seen = new Map(); // message id -> time, to drop the copy from the second broker
    const clientId = 'tb_' + rid(12);
    if (typeof mqtt === 'undefined') { toast('Could not load the connection library. Check your internet and reload.'); }
    const clients = BROKERS.map(({ url, username, password }) => {
      let c;
      try {
        c = mqtt.connect(url, {
        username, password,
        clientId, keepalive: 20, reconnectPeriod: 2000, connectTimeout: 8000, clean: true, resubscribe: true,
        will: will ? { topic: will, payload: '', retain: true, qos: 0 } : undefined,
        });
      } catch (e) { console.warn('relay', url, e); return null; }
      c.on('connect', () => {
        handlers.forEach((_, t) => c.subscribe(t, { qos: 0 }));
        onStatus && onStatus(api.connected());
        onConnect && onConnect(c);
      });
      ['close', 'offline', 'reconnect'].forEach((ev) => c.on(ev, () => onStatus && onStatus(api.connected())));
      c.on('error', (e) => console.warn('relay', url, e && e.message));
      c.on('message', (topic, buf) => {
        const fn = handlers.get(topic);
        if (!fn) return;
        const text = buf.toString();
        if (!text) return fn(null);
        let msg;
        try { msg = JSON.parse(text); } catch (_) { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg._i) {
          if (seen.has(msg._i)) return;
          seen.set(msg._i, Date.now());
          if (seen.size > 500) { const cutoff = Date.now() - 60000; seen.forEach((t, k) => { if (t < cutoff) seen.delete(k); }); }
        }
        fn(msg);
      });
      return c;
    }).filter(Boolean);
    const api = {
      connected: () => clients.filter((c) => c.connected).length,
      sub(topic, fn) { handlers.set(topic, fn); clients.forEach((c) => { if (c.connected) c.subscribe(topic, { qos: 0 }); }); },
      pub(topic, msg, retain = false, client) {
        const payload = msg === '' ? '' : JSON.stringify({ ...msg, _i: rid() });
        (client ? [client] : clients).forEach((c) => { if (c.connected) c.publish(topic, payload, { qos: 0, retain }); });
      },
      end() { clients.forEach((c) => { try { c.end(false); } catch (_) {} }); },
    };
    return api;
  }

  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion
  const COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#ffd43b', '#cc5de8', '#ff922b', '#22b8cf', '#f06595', '#94d82d', '#a9a9ff'];
  const MIN_TEAMS = 2, MAX_TEAMS = 10;
  const POINTS_ROW = [-50, 50, 100, 200]; // scoreboard buttons; −50 is for fixing mistakes

  // Missing elements (e.g. a stale cached page) get a throwaway stand-in instead of crashing the app.
  const $ = (id) => document.getElementById(id) || document.createElement('div');
  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    kids.forEach((k) => n.append(k));
    return n;
  };

  function show(screen) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + screen));
  }
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function newCode() {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    return c;
  }
  function beep(freq = 880, ms = 180) {
    try {
      const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq; o.type = 'square';
      g.gain.setValueAtTime(0.15, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + ms / 1000);
      o.connect(g).connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + ms / 1000);
    } catch (_) { /* audio is optional */ }
  }
  function vibrate(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_) {} }
  // iOS only allows audio that was started from a tap, so warm it up on the first touch.
  function unlockAudio() {
    try {
      const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
      if (ctx.state === 'suspended') ctx.resume();
    } catch (_) {}
  }
  document.addEventListener('pointerdown', unlockAudio, { passive: true });

  // Keep the screen awake during a game so phones don't lock and drop the connection.
  const Wake = {
    want: false, lock: null,
    async on() {
      this.want = true;
      try { if ('wakeLock' in navigator && !this.lock) { this.lock = await navigator.wakeLock.request('screen'); this.lock.addEventListener('release', () => { this.lock = null; }); } } catch (_) {}
    },
    off() { this.want = false; if (this.lock) { this.lock.release().catch(() => {}); this.lock = null; } },
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Wake.want) Wake.on(); });

  const HEARTBEAT_MS = 4000, STALE_MS = 15000;

  window.addEventListener('error', (e) => toast('Something went wrong: ' + (e.message || 'script error') + '. Try reloading.'));

  let teardown = () => {};
  function goHome() { teardown(); teardown = () => {}; Wake.off(); show('home'); }
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', goHome));
  $('btn-leave').addEventListener('click', goHome);

  /* ============================== HOST ============================== */
  $('btn-host').addEventListener('click', startHost);

  function startHost() {
    const saved = JSON.parse(sessionStorage.getItem('host') || 'null');
    const H = {
      code: saved?.code || newCode(),
      teams: saved?.teams || defaultTeams(4),
      phase: 'lobby', // lobby | locked | open
      players: new Map(), // player id -> { name, team, seen }
      buzzes: [], // [{ id, name, team }]
      out: [], // teams marked wrong for the current question
      ready: false,
    };
    function defaultTeams(n) {
      return Array.from({ length: n }, (_, i) => ({ name: 'Team ' + (i + 1), color: COLORS[i], score: 0 }));
    }
    function save() { sessionStorage.setItem('host', JSON.stringify({ code: H.code, teams: H.teams, started: H.phase !== 'lobby' })); }

    show('host-lobby');
    Wake.on();
    $('btn-share').hidden = true;
    $('host-qr').hidden = true;
    $('host-code').textContent = '····';
    $('btn-start').disabled = true;
    $('host-status').textContent = 'Connecting…';
    $('btn-start').disabled = true;

    const T = topics(H.code);
    const relay = Relay({
      will: T.host,
      onStatus: (n) => { if (!H.closed && H.ready && !n) toast('Connection lost. Reconnecting…'); },
      onConnect: (client) => {
        // Mark the game as running (cleared automatically by the broker if we vanish),
        // and ask any players who were already in to say hello again.
        relay.pub(T.host, { game: true }, true, client);
        relay.pub(T.all, { type: 'hostup' }, false, client);
        if (!H.ready) {
          H.ready = true;
          $('host-code').textContent = H.code;
          $('host-code-small').textContent = H.code;
          $('host-status').textContent = 'Players scan the QR code, or open this page, tap Join and enter the code. Keep this screen open during the game.';
          $('btn-share').hidden = false;
          renderQr('host-qr');
          $('btn-start').disabled = false;
          save();
        }
        broadcast();
      },
    });
    relay.sub(T.inbox, (msg) => { if (msg && typeof msg.from === 'string') onPlayerMessage(msg.from.slice(0, 32), msg); });
    const connectTimer = setTimeout(() => {
      if (!H.ready && !H.closed) $('host-status').textContent = 'Still connecting… check that this phone is online.';
    }, 8000);

    // Phones pause pages in the background; when the host comes back, resync everyone.
    const onVisible = () => { if (document.visibilityState === 'visible') broadcast(); };
    document.addEventListener('visibilitychange', onVisible);
    // Ping players so they can tell the host is still there, and drop players who went silent.
    const beat = setInterval(() => {
      const now = Date.now();
      let changed = false;
      H.players.forEach((p, id) => { if (now - p.seen > STALE_MS) { H.players.delete(id); changed = true; } });
      if (changed) { render(); broadcast(); } else relay.pub(T.all, { type: 'ping' });
    }, HEARTBEAT_MS);

    function joinUrl() { return location.origin + location.pathname + '?code=' + H.code; }
    function renderQr(target) {
      let svg = null;
      if (typeof qrcode === 'function') {
        const qr = qrcode(0, 'M');
        qr.addData(joinUrl());
        qr.make();
        svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: 'Join code ' + H.code });
      }
      $(target).innerHTML = svg || '';
      $(target).hidden = !svg;
    }
    function shareLink() {
      const url = joinUrl();
      if (navigator.share) {
        navigator.share({ title: 'Trivia Buzzer', text: 'Join my trivia game with code ' + H.code, url }).catch(() => {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => toast('Join link copied'), () => toast(url));
      } else toast(url);
    }

    function validTeam(t) {
      return Number.isInteger(t) && t >= 0 && t < H.teams.length ? t : null;
    }

    function onPlayerMessage(id, msg) {
      let p = H.players.get(id);
      if (!p) {
        if (msg.type !== 'hello') { relay.pub(T.all, { type: 'who', to: id }); return; } // we forgot them (e.g. host refreshed)
        p = { name: '', team: null, seen: 0 };
        H.players.set(id, p);
      }
      p.seen = Date.now();
      if (msg.type === 'ping') return;
      if (msg.type === 'hello') {
        p.name = String(msg.name || '').slice(0, 20).trim() || 'Player';
        p.team = validTeam(msg.team);
        render(); broadcast();
      } else if (msg.type === 'team') {
        p.team = validTeam(msg.team);
        render(); broadcast();
      } else if (msg.type === 'buzz') {
        if (H.phase !== 'open' || p.team === null) return;
        if (H.buzzes.some((b) => b.team === p.team)) return; // one buzz per team
        if (H.out.includes(p.team)) return; // already answered wrong this question
        H.buzzes.push({ id, name: p.name, team: p.team });
        if (H.buzzes.length === 1) { beep(660, 120); setTimeout(() => beep(990, 260), 120); vibrate(200); }
        render(); broadcast();
      }
    }

    // One state message for everyone; each player finds itself in the roster.
    let bcastTimer = null;
    function broadcast() {
      if (bcastTimer) return;
      bcastTimer = setTimeout(() => {
        bcastTimer = null;
        if (H.closed) return;
        const roster = {};
        H.players.forEach((p, id) => { roster[id] = p.team; });
        relay.pub(T.all, {
          type: 'state',
          teams: H.teams.map((t) => ({ name: t.name, color: t.color, score: t.score || 0 })),
          phase: H.phase,
          out: H.out,
          buzzes: H.buzzes.map((b) => ({ team: b.team, name: b.name, pid: b.id })),
          roster,
        });
      }, 0);
    }

    function teamBoxes(container) {
      container.replaceChildren();
      H.teams.forEach((t, i) => {
        const members = [...H.players.values()].filter((p) => p.team === i && p.name);
        const ul = el('ul');
        if (!members.length) ul.append(el('li', { className: 'empty', textContent: 'No players yet' }));
        members.forEach((m) => ul.append(el('li', { textContent: m.name })));
        const box = el('div', { className: 'team-box' }, el('h4', { textContent: t.name }), ul);
        box.style.setProperty('--c', t.color);
        container.append(box);
      });
      const unassigned = [...H.players.values()].filter((p) => p.team === null && p.name);
      if (unassigned.length) {
        const ul = el('ul');
        unassigned.forEach((m) => ul.append(el('li', { textContent: m.name })));
        const box = el('div', { className: 'team-box' }, el('h4', { textContent: 'Choosing a team…' }), ul);
        box.style.setProperty('--c', '#555');
        container.append(box);
      }
    }

    function renderTeamNames() {
      const wrap = $('team-names');
      wrap.replaceChildren();
      H.teams.forEach((t, i) => {
        const inp = el('input', { className: 'input', value: t.name, maxLength: 24, ariaLabel: 'Team ' + (i + 1) + ' name' });
        inp.style.setProperty('--c', t.color);
        inp.addEventListener('input', () => {
          t.name = inp.value.trim() || 'Team ' + (i + 1);
          save(); render(false); broadcast();
        });
        wrap.append(inp);
      });
    }

    function render(rebuildNames = true) {
      const named = [...H.players.values()].filter((p) => p.name);
      $('team-count').textContent = H.teams.length;
      $('team-minus').disabled = H.teams.length <= MIN_TEAMS;
      $('team-plus').disabled = H.teams.length >= MAX_TEAMS;
      if (rebuildNames) renderTeamNames();
      $('player-count').textContent = named.length;
      $('host-player-count').textContent = named.length + (named.length === 1 ? ' player' : ' players');
      teamBoxes($('lobby-teams'));
      renderScoreboard();

      const box = $('host-result');
      const first = H.buzzes[0];
      box.className = 'result';
      box.style.removeProperty('--c');
      if (first) {
        const team = H.teams[first.team];
        box.classList.add('buzzed');
        box.style.setProperty('--c', team.color);
        $('host-result-label').textContent = 'First to buzz';
        $('host-result-team').textContent = team.name;
        $('host-result-player').textContent = first.name;
        $('award-label').textContent = 'Correct? Give ' + team.name + ':';
      } else if (H.phase === 'open') {
        box.classList.add('open');
        $('host-result-label').textContent = H.out.length ? 'Buzzer open for the other teams' : 'Buzzer open';
        $('host-result-team').textContent = 'Waiting for a buzz…';
        $('host-result-player').textContent = '';
      } else {
        box.classList.add('idle');
        $('host-result-label').textContent = 'Buzzer locked';
        $('host-result-team').textContent = 'Unlock when the question is read';
        $('host-result-player').textContent = '';
      }
      const order = $('buzz-order');
      order.replaceChildren();
      H.buzzes.slice(1).forEach((b) => {
        order.append(el('li', {}, el('span', { textContent: H.teams[b.team].name }), ' · ' + b.name));
      });
      order.start = 2;
      order.hidden = H.buzzes.length < 2;

      $('award').hidden = !first;
      $('btn-unlock').textContent = H.phase === 'open' ? 'Reset & unlock again' : 'Unlock buzzer';
      $('btn-lock').hidden = H.phase !== 'open';
    }

    function renderScoreboard() {
      const wrap = $('scoreboard');
      wrap.replaceChildren();
      H.teams.forEach((t, i) => {
        const members = [...H.players.values()].filter((p) => p.team === i && p.name).map((p) => p.name);
        const btns = el('div', { className: 'score-btns' });
        POINTS_ROW.forEach((n) => {
          const b = el('button', { className: 'btn' + (n < 0 ? ' minus' : ''), textContent: (n > 0 ? '+' : '−') + Math.abs(n),
            ariaLabel: (n > 0 ? 'Give ' : 'Take ') + Math.abs(n) + ' points ' + (n > 0 ? 'to ' : 'from ') + t.name });
          b.onclick = () => addPoints(i, n);
          btns.append(b);
        });
        const row = el('div', { className: 'score-row' },
          el('div', { className: 'who' }, el('strong', { textContent: t.name }), el('small', { textContent: members.join(', ') || 'No players' })),
          el('span', { className: 'pts', textContent: t.score || 0 }), btns);
        row.style.setProperty('--c', t.color);
        wrap.append(row);
      });
    }
    function addPoints(i, n) {
      H.teams[i].score = (H.teams[i].score || 0) + n;
      save(); render(); broadcast();
    }
    let resetArmed = 0;

    function setTeamCount(n) {
      n = Math.max(MIN_TEAMS, Math.min(MAX_TEAMS, n));
      while (H.teams.length < n) H.teams.push({ name: 'Team ' + (H.teams.length + 1), color: COLORS[H.teams.length], score: 0 });
      H.teams.length = n;
      H.players.forEach((p) => { if (p.team !== null && p.team >= n) p.team = null; });
      save(); render(); broadcast();
    }

    // Wire host controls (replace handlers each time we host).
    const on = (id, fn) => { $(id).onclick = fn; };
    on('btn-share', shareLink);
    on('btn-share-overlay', shareLink);
    on('btn-show-qr', () => { renderQr('overlay-qr'); $('overlay-code').textContent = H.code; $('qr-overlay').hidden = false; });
    on('btn-close-qr', () => { $('qr-overlay').hidden = true; });
    // A host who refreshed mid-game goes straight back to the game screen.
    if (saved && saved.started) { H.phase = 'locked'; show('host-game'); }
    on('team-minus', () => setTeamCount(H.teams.length - 1));
    on('team-plus', () => setTeamCount(H.teams.length + 1));
    on('btn-start', () => { H.phase = 'locked'; H.buzzes = []; save(); show('host-game'); render(); broadcast(); });
    on('btn-unlock', () => { H.phase = 'open'; H.buzzes = []; H.out = []; render(); broadcast(); });
    on('btn-lock', () => { H.phase = 'locked'; render(); broadcast(); });
    on('btn-back-lobby', () => { H.phase = 'lobby'; H.buzzes = []; H.out = []; save(); show('host-lobby'); render(); broadcast(); });
    document.querySelectorAll('.award-btn').forEach((b) => {
      b.onclick = () => {
        const first = H.buzzes[0];
        const pts = Number(b.dataset.points);
        if (!first || !pts) return;
        H.teams[first.team].score = (H.teams[first.team].score || 0) + pts;
        H.phase = 'locked'; H.buzzes = []; H.out = [];
        save(); render(); broadcast();
        toast('+' + pts + ' to ' + H.teams[first.team].name);
      };
    });
    on('btn-wrong', () => {
      const first = H.buzzes.shift();
      if (!first) return;
      H.out.push(first.team);
      H.phase = 'open'; // let the remaining teams buzz (anyone who already buzzed moves up)
      render(); broadcast();
    });
    on('btn-reset-scores', () => {
      const b = $('btn-reset-scores');
      if (Date.now() - resetArmed > 3000) {
        resetArmed = Date.now(); b.textContent = 'Tap again to reset all scores';
        setTimeout(() => { b.textContent = 'Reset scores'; }, 3000);
        return;
      }
      resetArmed = 0; b.textContent = 'Reset scores';
      H.teams.forEach((t) => { t.score = 0; });
      save(); render(); broadcast();
    });

    const beforeUnload = (e) => { if (H.players.size) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);

    teardown = () => {
      H.closed = true;
      $('qr-overlay').hidden = true;
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('beforeunload', beforeUnload);
      sessionStorage.removeItem('host');
      clearTimeout(connectTimer);
      relay.pub(T.all, { type: 'bye' });
      relay.pub(T.host, '', true); // clear the "game running" marker
      setTimeout(() => relay.end(), 300);
    };
    render();
  }

  /* ============================= PLAYER ============================= */
  $('btn-join').addEventListener('click', () => {
    const saved = JSON.parse(localStorage.getItem('player') || '{}');
    $('join-code').value = new URLSearchParams(location.search).get('code') || '';
    $('join-name').value = saved.name || '';
    $('join-error').textContent = '';
    $('btn-connect').disabled = false;
    show('join');
    // Don't pop the keyboard over the screen on phones; only autofocus with a real keyboard.
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) ($('join-code').value ? $('join-name') : $('join-code')).focus();
  });

  $('join-code').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
  });

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('join-code').value.trim().toUpperCase();
    const name = $('join-name').value.trim();
    if (code.length !== 4) { $('join-error').textContent = 'The code is 4 letters.'; return; }
    if (!name) { $('join-error').textContent = 'Enter your name so the host knows who buzzed.'; return; }
    localStorage.setItem('player', JSON.stringify({ ...JSON.parse(localStorage.getItem('player') || '{}'), name }));
    document.activeElement && document.activeElement.blur(); // close the phone keyboard
    startPlayer(code, name);
  });

  function startPlayer(code, name) {
    const T = topics(code);
    let pid = sessionStorage.getItem('pid');
    if (!pid) { pid = rid(12); sessionStorage.setItem('pid', pid); }
    const P = {
      state: null, closed: false, joined: false, found: false, lastHeard: 0,
      team: (() => { const s = JSON.parse(localStorage.getItem('player') || '{}'); return s.code === code ? s.team : null; })(),
    };
    $('btn-connect').disabled = true;
    $('join-error').textContent = '';
    $('btn-connect').textContent = 'Connecting…';

    const failJoin = (msg) => {
      $('btn-connect').disabled = false;
      $('btn-connect').textContent = 'Connect';
      $('join-error').textContent = msg;
      show('join');
    };
    const send = (msg) => relay.pub(T.inbox, { ...msg, from: pid });
    const hello = () => send({ type: 'hello', name, team: P.team });

    let foundTimer = null, stateTimer = null;
    const relay = Relay({
      onConnect: () => {
        if (P.joined) { hello(); return; } // reconnected: re-announce ourselves
        if (!foundTimer) foundTimer = setTimeout(() => {
          if (P.closed || P.found) return;
          cleanup(); failJoin('No game found with code ' + code + '. Check the code with your host.');
        }, 5000);
      },
      onStatus: (n) => {
        if (P.joined && !P.closed && !n) { $('player-status').textContent = 'Reconnecting…'; $('buzzer').disabled = true; }
      },
    });
    const netTimer = setTimeout(() => {
      if (P.closed || relay.connected()) return;
      cleanup(); failJoin('Could not get online. Check your Wi-Fi or mobile data and try again.');
    }, 12000);

    relay.sub(T.host, (msg) => {
      if (!msg || P.found || P.closed) return;
      P.found = true;
      clearTimeout(foundTimer);
      hello();
      stateTimer = setTimeout(() => {
        if (P.closed || P.joined) return;
        cleanup(); failJoin('Found the game, but the host is not responding. Ask the host to keep their screen open, then try again.');
      }, 10000);
    });
    relay.sub(T.all, (msg) => {
      if (!msg || P.closed) return;
      P.lastHeard = Date.now();
      if (msg.type === 'state') {
        if (!(pid in msg.roster)) { if (P.found) hello(); return; } // host doesn't know us yet
        onState(msg);
      } else if (msg.type === 'hostup') { if (P.found) hello(); }
      else if (msg.type === 'who' && msg.to === pid) hello();
      else if (msg.type === 'bye' && P.joined) { cleanup(); failJoin('The host ended the game.'); }
    });

    // Heartbeat: tell the host we're here, and notice when the host has gone quiet.
    const watch = setInterval(() => {
      if (!P.joined || P.closed) return;
      send({ type: 'ping' });
      if (Date.now() - P.lastHeard > STALE_MS) {
        $('player-status').textContent = 'Waiting for the host…';
        $('player-sub').textContent = 'The host\'s screen may be off. You\'ll reconnect automatically.';
        $('buzzer').disabled = true;
        hello();
      }
    }, HEARTBEAT_MS);
    const onVisible = () => { if (document.visibilityState === 'visible' && P.joined && !P.closed) hello(); };
    document.addEventListener('visibilitychange', onVisible);

    function onState(s) {
      if (!s || s.type !== 'state') return;
      if (!P.joined) { P.joined = true; clearTimeout(stateTimer); Wake.on(); $('btn-connect').disabled = false; $('btn-connect').textContent = 'Connect'; }
      const prev = P.state;
      P.state = s;
      P.team = s.roster[pid];
      if (!Number.isInteger(P.team)) P.team = null;
      localStorage.setItem('player', JSON.stringify({ name, code, team: P.team }));
      if (P.team === null || P.team === undefined) { renderTeamPicker(); show('team'); return; }
      renderBuzzer(prev);
      show('buzzer');
    }

    function renderTeamPicker() {
      const wrap = $('team-buttons');
      wrap.replaceChildren();
      P.state.teams.forEach((t, i) => {
        const b = el('button', { className: 'btn big team-pick', textContent: t.name });
        b.style.setProperty('--c', t.color);
        b.onclick = () => { send({ type: 'team', team: i }); };
        wrap.append(b);
      });
    }

    function renderLeaderboard() {
      const s = P.state;
      const list = $('leaderboard');
      list.replaceChildren();
      const ranked = s.teams.map((t, i) => ({ ...t, i })).sort((a, b) => b.score - a.score || a.i - b.i);
      let rank = 0, last = null;
      ranked.forEach((t, k) => {
        if (t.score !== last) { rank = k + 1; last = t.score; }
        const li = el('li', { className: t.i === P.team ? 'mine' : '' },
          el('span', { className: 'rank', textContent: rank }),
          el('span', { className: 'dot' }),
          el('span', { className: 'name', textContent: t.name }),
          el('span', { className: 'pts', textContent: t.score }));
        li.style.setProperty('--c', t.color);
        list.append(li);
      });
      $('leaderboard-card').hidden = s.phase === 'lobby' && s.teams.every((t) => !t.score);
    }

    function renderBuzzer(prev) {
      renderLeaderboard();
      const s = P.state, team = s.teams[P.team];
      const tag = $('player-team-tag');
      tag.textContent = team.name;
      tag.style.setProperty('--c', team.color);
      const bz = $('buzzer');
      const myTeamBuzzed = s.buzzes.find((b) => b.team === P.team);
      const myTeamOut = (s.out || []).includes(P.team);
      const first = s.buzzes[0];
      bz.classList.remove('won');
      $('player-sub').textContent = '';
      $('btn-change-team').hidden = s.phase === 'open';

      if (s.phase === 'lobby') {
        bz.disabled = true;
        $('player-status').textContent = 'Waiting for the host to start…';
      } else if (myTeamOut && s.phase === 'open') {
        bz.disabled = true;
        $('player-status').textContent = 'Not quite! Your team is out for this question.';
        if (first) $('player-sub').textContent = s.teams[first.team].name + ' is answering now.';
      } else if (first && first.team === P.team) {
        bz.disabled = true; bz.classList.add('won');
        $('player-status').textContent = 'Your team buzzed first!';
        $('player-sub').textContent = first.pid === pid ? 'That was you.' : first.name + ' got it.';
        if (!prev || !prev.buzzes.length) { vibrate([80, 40, 80]); }
      } else if (first) {
        bz.disabled = true;
        const pos = myTeamBuzzed ? s.buzzes.indexOf(myTeamBuzzed) + 1 : 0;
        $('player-status').textContent = s.teams[first.team].name + ' buzzed first';
        $('player-sub').textContent = pos ? 'Your team was #' + pos + '.' : (s.phase === 'open' ? 'Too slow? You can still buzz in for second.' : '');
        if (!myTeamBuzzed && s.phase === 'open') bz.disabled = false;
      } else if (s.phase === 'open') {
        bz.disabled = false;
        $('player-status').textContent = 'Buzzer is live!';
        if (prev && prev.phase !== 'open') { vibrate(60); beep(1200, 70); }
      } else {
        bz.disabled = true;
        $('player-status').textContent = 'Buzzer locked. Listen to the question…';
      }
    }

    const doBuzz = (e) => {
      e.preventDefault();
      const bz = $('buzzer');
      if (bz.disabled) return;
      send({ type: 'buzz' });
      bz.disabled = true; // optimistic; host state will confirm
      vibrate(40);
    };
    // pointerdown fires faster than click on phones
    $('buzzer').onpointerdown = doBuzz;
    $('buzzer').onclick = (e) => e.preventDefault();
    $('btn-change-team').onclick = () => { if (P.state) { renderTeamPicker(); show('team'); } };

    function cleanup() {
      P.closed = true;
      clearTimeout(foundTimer); clearTimeout(stateTimer); clearTimeout(netTimer);
      clearInterval(watch);
      document.removeEventListener('visibilitychange', onVisible);
      relay.end();
    }
    teardown = cleanup;
  }

  // Deep link: index.html?code=ABCD jumps straight to the join form.
  if (new URLSearchParams(location.search).get('code')) $('btn-join').click();
})();
