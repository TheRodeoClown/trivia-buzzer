/* Trivia Buzzer: host and players talk directly over WebRTC (PeerJS).
 * The host's peer id is PREFIX + join code, so players only need the 4-letter code.
 * The host is the single source of truth: it decides who buzzed first by arrival order. */
(() => {
  'use strict';

  const PREFIX = 'trivia-buzzer-v1-';
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion
  const COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#ffd43b', '#cc5de8', '#ff922b', '#22b8cf', '#f06595', '#94d82d', '#a9a9ff'];
  const MIN_TEAMS = 2, MAX_TEAMS = 10;

  const $ = (id) => document.getElementById(id);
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

  const HEARTBEAT_MS = 3000, STALE_MS = 12000;

  let teardown = () => {};
  function goHome() { teardown(); teardown = () => {}; Wake.off(); show('home'); }
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', goHome));
  $('btn-leave').addEventListener('click', goHome);

  /* ============================== HOST ============================== */
  $('btn-host').addEventListener('click', startHost);

  function startHost() {
    const saved = JSON.parse(sessionStorage.getItem('host') || 'null');
    const H = {
      peer: null,
      code: saved?.code || newCode(),
      teams: saved?.teams || defaultTeams(4),
      phase: 'lobby', // lobby | locked | open
      players: new Map(), // peerId -> { conn, name, team }
      buzzes: [], // [{ id, name, team }]
      out: [], // teams marked wrong for the current question
      triedSaved: !!saved,
    };
    function defaultTeams(n) {
      return Array.from({ length: n }, (_, i) => ({ name: 'Team ' + (i + 1), color: COLORS[i], score: 0 }));
    }
    function save() { sessionStorage.setItem('host', JSON.stringify({ code: H.code, teams: H.teams })); }

    show('host-lobby');
    Wake.on();
    $('btn-share').hidden = true;
    $('host-code').textContent = '····';
    $('host-status').textContent = 'Connecting…';
    $('btn-start').disabled = true;

    function openPeer() {
      H.peer = new Peer(PREFIX + H.code);
      H.peer.on('open', () => {
        $('host-code').textContent = H.code;
        $('host-code-small').textContent = H.code;
        $('host-status').textContent = 'Players open this page, tap Join, and enter this code. Keep this screen open during the game.';
        $('btn-share').hidden = false;
        $('btn-start').disabled = false;
        save();
      });
      H.peer.on('connection', onPlayerConnection);
      H.peer.on('disconnected', () => { if (!H.closed) setTimeout(reconnectHost, 1500); });
      H.peer.on('error', (err) => {
        if (err.type === 'unavailable-id') {
          // Code is taken (or our previous session hasn't expired yet): pick a fresh one.
          H.peer.destroy();
          H.code = newCode();
          openPeer();
        } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
          $('host-status').textContent = 'Lost connection to the matchmaking server. Retrying…';
        } else if (err.type === 'browser-incompatible') {
          $('host-status').textContent = 'This browser does not support WebRTC. Try Chrome, Safari or Firefox.';
        } else {
          console.warn('Host peer error', err);
        }
      });
    }
    openPeer();
    function reconnectHost() {
      if (!H.closed && H.peer && !H.peer.destroyed && H.peer.disconnected) H.peer.reconnect();
    }
    // Phones pause pages in the background; when the host comes back, re-register and resync.
    const onVisible = () => { if (document.visibilityState === 'visible') { reconnectHost(); broadcast(); } };
    document.addEventListener('visibilitychange', onVisible);
    // Ping players so they can tell the host is still there, and drop players who went silent.
    const beat = setInterval(() => {
      const now = Date.now();
      let changed = false;
      H.players.forEach((p, id) => {
        if (now - p.seen > STALE_MS) { H.players.delete(id); try { p.conn.close(); } catch (_) {} changed = true; }
        else if (p.conn.open) p.conn.send({ type: 'ping' });
      });
      if (changed) render();
    }, HEARTBEAT_MS);

    function shareLink() {
      const url = location.origin + location.pathname + '?code=' + H.code;
      if (navigator.share) {
        navigator.share({ title: 'Trivia Buzzer', text: 'Join my trivia game with code ' + H.code, url }).catch(() => {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => toast('Join link copied'), () => toast(url));
      } else toast(url);
    }

    function onPlayerConnection(conn) {
      conn.on('open', () => {
        const old = H.players.get(conn.peer);
        H.players.set(conn.peer, { conn, name: old ? old.name : '', team: old ? old.team : null, seen: Date.now() });
        sendState(conn.peer);
      });
      conn.on('data', (msg) => onPlayerMessage(conn.peer, msg));
      const drop = () => {
        if (!H.players.has(conn.peer)) return;
        const p = H.players.get(conn.peer);
        if (p.conn !== conn) return;
        H.players.delete(conn.peer);
        render();
      };
      conn.on('close', drop);
      conn.on('error', drop);
    }

    function validTeam(t) {
      return Number.isInteger(t) && t >= 0 && t < H.teams.length ? t : null;
    }

    function onPlayerMessage(id, msg) {
      const p = H.players.get(id);
      if (!p || !msg || typeof msg !== 'object') return;
      p.seen = Date.now();
      if (msg.type === 'ping') return;
      if (msg.type === 'hello') {
        p.name = String(msg.name || '').slice(0, 20).trim() || 'Player';
        p.team = validTeam(msg.team);
        render(); sendState(id);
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

    function stateFor(id) {
      const p = H.players.get(id);
      return {
        type: 'state',
        code: H.code,
        teams: H.teams.map((t) => ({ name: t.name, color: t.color, score: t.score || 0 })),
        phase: H.phase,
        out: H.out,
        buzzes: H.buzzes.map((b) => ({ team: b.team, name: b.name, me: b.id === id })),
        you: p ? { team: p.team } : null,
      };
    }
    function sendState(id) {
      const p = H.players.get(id);
      if (p && p.conn.open) p.conn.send(stateFor(id));
    }
    function broadcast() { H.players.forEach((_, id) => sendState(id)); }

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
        $('btn-award').textContent = '+1 point to ' + team.name;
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
        const minus = el('button', { className: 'btn', textContent: '−', ariaLabel: 'Take a point from ' + t.name });
        const plus = el('button', { className: 'btn', textContent: '+', ariaLabel: 'Give a point to ' + t.name });
        minus.onclick = () => addPoints(i, -1);
        plus.onclick = () => addPoints(i, 1);
        const row = el('div', { className: 'score-row' },
          el('div', { className: 'who' }, el('strong', { textContent: t.name }), el('small', { textContent: members.join(', ') || 'No players' })),
          minus, el('span', { className: 'pts', textContent: t.score || 0 }), plus);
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
    on('btn-share-small', shareLink);
    on('team-minus', () => setTeamCount(H.teams.length - 1));
    on('team-plus', () => setTeamCount(H.teams.length + 1));
    on('btn-start', () => { H.phase = 'locked'; H.buzzes = []; show('host-game'); render(); broadcast(); });
    on('btn-unlock', () => { H.phase = 'open'; H.buzzes = []; H.out = []; render(); broadcast(); });
    on('btn-lock', () => { H.phase = 'locked'; render(); broadcast(); });
    on('btn-back-lobby', () => { H.phase = 'lobby'; H.buzzes = []; H.out = []; show('host-lobby'); render(); broadcast(); });
    on('btn-award', () => {
      const first = H.buzzes[0];
      if (!first) return;
      H.teams[first.team].score = (H.teams[first.team].score || 0) + 1;
      H.phase = 'locked'; H.buzzes = []; H.out = [];
      save(); render(); broadcast();
      toast('+1 to ' + H.teams[first.team].name);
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
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('beforeunload', beforeUnload);
      sessionStorage.removeItem('host');
      if (H.peer) H.peer.destroy();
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
    const P = {
      peer: null, conn: null, state: null, closed: false, joined: false, retries: 0, lastHeard: 0, reconnecting: false,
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

    P.peer = new Peer();
    P.peer.on('open', connect);
    P.peer.on('disconnected', () => { if (!P.closed) setTimeout(() => !P.closed && !P.peer.destroyed && P.peer.disconnected && P.peer.reconnect(), 1500); });
    P.peer.on('error', (err) => {
      if (err.type === 'peer-unavailable') {
        if (P.joined) return retryLater();
        cleanup();
        failJoin('No game found with code ' + code + '. Check the code with your host.');
      } else if (err.type === 'browser-incompatible') {
        cleanup(); failJoin('This browser does not support WebRTC. Try Chrome, Safari or Firefox.');
      } else if (!P.joined && (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error')) {
        cleanup(); failJoin('Could not reach the matchmaking server. Check your internet and try again.');
      } else {
        console.warn('Player peer error', err);
      }
    });

    let joinTimer;
    function connect() {
      clearTimeout(joinTimer);
      if (P.conn) { const old = P.conn; P.conn = null; try { old.close(); } catch (_) {} }
      P.attemptAt = Date.now();
      const conn = P.peer.connect(PREFIX + code, { reliable: true });
      P.conn = conn;
      joinTimer = setTimeout(() => {
        if (conn.open || P.closed) return;
        if (P.joined) return retryLater();
        cleanup(); failJoin('Could not connect to the host. Make sure you are on a network that allows calls, then try again.');
      }, 15000);
      conn.on('open', () => {
        if (P.conn !== conn) return;
        clearTimeout(joinTimer);
        P.retries = 0; P.reconnecting = false; P.lastHeard = Date.now();
        conn.send({ type: 'hello', name, team: P.team });
      });
      conn.on('data', (msg) => {
        if (P.conn !== conn) return;
        P.lastHeard = Date.now();
        if (msg && msg.type === 'ping') { conn.send({ type: 'ping' }); return; }
        onState(msg);
      });
      conn.on('close', () => { if (P.conn === conn && !P.closed) retryLater(); });
    }

    function retryLater() {
      if (P.closed || P.reconnecting) return;
      P.reconnecting = true;
      P.retries++;
      // Keep trying while the host's phone may be asleep; the player can tap Leave at any time.
      $('player-status').textContent = P.retries > 5 ? 'Waiting for the host to come back…' : 'Reconnecting…';
      $('player-sub').textContent = '';
      $('buzzer').disabled = true;
      setTimeout(() => {
        P.reconnecting = false;
        if (P.closed || P.peer.destroyed) return;
        if (P.peer.disconnected) P.peer.reconnect(); // 'open' will call connect()
        else connect();
      }, P.retries === 1 ? 300 : Math.min(2000 * P.retries, 6000));
    }

    // Notice a silently dead link (common after a phone sleeps) and reconnect.
    const watch = setInterval(() => {
      if (!P.joined || P.closed) return;
      if (P.conn && !P.conn.open && Date.now() - P.attemptAt < 10000) return; // still dialing
      if (Date.now() - P.lastHeard > STALE_MS || !P.conn || !P.conn.open) retryLater();
    }, HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !P.joined || P.closed) return;
      if (P.conn && P.conn.open) P.conn.send({ type: 'ping' });
      setTimeout(() => { if (Date.now() - P.lastHeard > HEARTBEAT_MS * 2) retryLater(); }, 1500);
    };
    document.addEventListener('visibilitychange', onVisible);

    function onState(s) {
      if (!s || s.type !== 'state') return;
      if (!P.joined) { P.joined = true; Wake.on(); $('btn-connect').disabled = false; $('btn-connect').textContent = 'Connect'; }
      const prev = P.state;
      P.state = s;
      P.team = s.you ? s.you.team : null;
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
        b.onclick = () => { P.conn.send({ type: 'team', team: i }); };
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
        $('player-sub').textContent = first.me ? 'That was you.' : first.name + ' got it.';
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
      if (bz.disabled || !P.conn || !P.conn.open) return;
      P.conn.send({ type: 'buzz' });
      bz.disabled = true; // optimistic; host state will confirm
      vibrate(40);
    };
    // pointerdown fires faster than click on phones
    $('buzzer').onpointerdown = doBuzz;
    $('buzzer').onclick = (e) => e.preventDefault();
    $('btn-change-team').onclick = () => { if (P.state) { renderTeamPicker(); show('team'); } };

    function cleanup() {
      P.closed = true;
      clearTimeout(joinTimer);
      clearInterval(watch);
      document.removeEventListener('visibilitychange', onVisible);
      if (P.peer) P.peer.destroy();
    }
    teardown = cleanup;
  }

  // Deep link: index.html?code=ABCD jumps straight to the join form.
  if (new URLSearchParams(location.search).get('code')) $('btn-join').click();
})();
