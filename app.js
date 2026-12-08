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
  function vibrate(ms) { if (navigator.vibrate) navigator.vibrate(ms); }

  let teardown = () => {};
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
    teardown(); teardown = () => {}; show('home');
  }));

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
      triedSaved: !!saved,
    };
    function defaultTeams(n) {
      return Array.from({ length: n }, (_, i) => ({ name: 'Team ' + (i + 1), color: COLORS[i] }));
    }
    function save() { sessionStorage.setItem('host', JSON.stringify({ code: H.code, teams: H.teams })); }

    show('host-lobby');
    $('host-code').textContent = '····';
    $('host-status').textContent = 'Connecting…';
    $('btn-start').disabled = true;

    function openPeer() {
      H.peer = new Peer(PREFIX + H.code);
      H.peer.on('open', () => {
        $('host-code').textContent = H.code;
        $('host-code-small').textContent = H.code;
        $('host-status').textContent = 'Players open this page, tap Join, and enter this code.';
        $('btn-start').disabled = false;
        save();
      });
      H.peer.on('connection', onPlayerConnection);
      H.peer.on('disconnected', () => { if (!H.closed) setTimeout(() => H.peer && !H.peer.destroyed && H.peer.reconnect(), 1500); });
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

    function onPlayerConnection(conn) {
      conn.on('open', () => {
        H.players.set(conn.peer, { conn, name: '', team: null });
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
        teams: H.teams,
        phase: H.phase,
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
      teamBoxes($('game-teams'));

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
      } else if (H.phase === 'open') {
        box.classList.add('open');
        $('host-result-label').textContent = 'Buzzer open';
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

      $('btn-unlock').textContent = H.phase === 'open' ? 'Reset & unlock again' : 'Unlock buzzer';
      $('btn-lock').hidden = H.phase !== 'open';
    }

    function setTeamCount(n) {
      n = Math.max(MIN_TEAMS, Math.min(MAX_TEAMS, n));
      while (H.teams.length < n) H.teams.push({ name: 'Team ' + (H.teams.length + 1), color: COLORS[H.teams.length] });
      H.teams.length = n;
      H.players.forEach((p) => { if (p.team !== null && p.team >= n) p.team = null; });
      save(); render(); broadcast();
    }

    // Wire host controls (replace handlers each time we host).
    const on = (id, fn) => { $(id).onclick = fn; };
    on('team-minus', () => setTeamCount(H.teams.length - 1));
    on('team-plus', () => setTeamCount(H.teams.length + 1));
    on('btn-start', () => { H.phase = 'locked'; H.buzzes = []; show('host-game'); render(); broadcast(); });
    on('btn-unlock', () => { H.phase = 'open'; H.buzzes = []; render(); broadcast(); });
    on('btn-lock', () => { H.phase = 'locked'; render(); broadcast(); });
    on('btn-back-lobby', () => { H.phase = 'lobby'; H.buzzes = []; show('host-lobby'); render(); broadcast(); });

    const beforeUnload = (e) => { if (H.players.size) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);

    teardown = () => {
      H.closed = true;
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
    ($('join-code').value ? $('join-name') : $('join-code')).focus();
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
    startPlayer(code, name);
  });

  function startPlayer(code, name) {
    const P = {
      peer: null, conn: null, state: null, closed: false, joined: false, retries: 0,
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
    P.peer.on('disconnected', () => { if (!P.closed) setTimeout(() => !P.peer.destroyed && P.peer.reconnect(), 1500); });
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
      const conn = P.peer.connect(PREFIX + code, { reliable: true });
      P.conn = conn;
      joinTimer = setTimeout(() => {
        if (conn.open || P.closed) return;
        if (P.joined) return retryLater();
        cleanup(); failJoin('Could not connect to the host. Make sure you are on a network that allows calls, then try again.');
      }, 15000);
      conn.on('open', () => {
        clearTimeout(joinTimer);
        P.retries = 0;
        conn.send({ type: 'hello', name, team: P.team });
      });
      conn.on('data', onState);
      conn.on('close', () => { if (P.conn === conn && !P.closed) retryLater(); });
    }

    function retryLater() {
      if (P.closed) return;
      P.retries++;
      if (P.retries > 10) { cleanup(); failJoin('Lost connection to the host.'); return; }
      $('player-status').textContent = 'Reconnecting…';
      $('buzzer').disabled = true;
      setTimeout(() => { if (!P.closed && !P.peer.destroyed) connect(); }, 2000);
    }

    function onState(s) {
      if (!s || s.type !== 'state') return;
      if (!P.joined) { P.joined = true; $('btn-connect').disabled = false; $('btn-connect').textContent = 'Connect'; }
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

    function renderBuzzer(prev) {
      const s = P.state, team = s.teams[P.team];
      const tag = $('player-team-tag');
      tag.textContent = team.name;
      tag.style.setProperty('--c', team.color);
      const bz = $('buzzer');
      const myTeamBuzzed = s.buzzes.find((b) => b.team === P.team);
      const first = s.buzzes[0];
      bz.classList.remove('won');
      $('player-sub').textContent = '';
      $('btn-change-team').hidden = s.phase === 'open';

      if (s.phase === 'lobby') {
        bz.disabled = true;
        $('player-status').textContent = 'Waiting for the host to start…';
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
        if (prev && prev.phase !== 'open') vibrate(60);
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
      if (P.peer) P.peer.destroy();
    }
    teardown = cleanup;
  }

  // Deep link: index.html?code=ABCD jumps straight to the join form.
  if (new URLSearchParams(location.search).get('code')) $('btn-join').click();
})();
