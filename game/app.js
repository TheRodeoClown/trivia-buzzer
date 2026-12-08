/* Trivia Night: the full trivia game built on Trivia Buzzer.
 * The host prepares questions ahead of time (saved on their device). During the game the
 * host shows each question on every screen: players' phones and an optional TV display.
 * Teams buzz in and answer out loud. Each question has a points value: a right answer
 * adds it to the team's score, a wrong answer takes it away.
 *
 * Host and players exchange small JSON messages through free public MQTT brokers over
 * secure WebSockets. Every message goes through several brokers at once, so if one is down
 * the others carry the game; duplicates are dropped by message id. The host is the single
 * source of truth. Answers are never sent to players before the host reveals them. */
(() => {
  'use strict';

  // Free public brokers. shiftr.io uses port 443, which almost every network allows.
  let BROKERS = [
    { url: 'wss://public.cloud.shiftr.io', username: 'public', password: 'public' },
    { url: 'wss://broker.hivemq.com:8884/mqtt' },
    { url: 'wss://broker.emqx.io:8084/mqtt' },
  ];
  // For local testing only: ?broker=ws://localhost:9001 (ignored anywhere but localhost).
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    const b = new URLSearchParams(location.search).get('broker');
    if (b) BROKERS = [{ url: b }];
  }
  const NS = 'trivia-night-v1/'; // separate from the plain buzzer so the two never mix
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
    const seen = new Map(); // message id -> time, to drop the copy from the other brokers
    const clientId = 'tn_' + rid(12);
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
  const COLORS = ['#e63946', '#4dabf7', '#52c97a', '#f2c14e', '#c77dff', '#ff8c42', '#7fdbda', '#ff7aa2', '#b5e48c', '#e0e0e0'];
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
    document.body.classList.toggle('tv-mode', screen === 'tv');
    window.scrollTo(0, 0);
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
  function goHome() { teardown(); teardown = () => {}; Wake.off(); renderHome(); show('home'); }
  document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', goHome));
  $('btn-leave').addEventListener('click', goHome);
  $('tv-exit').addEventListener('click', goHome);

  /* ======================= SHARED QUESTION VIEWS ======================= */
  // Renders the question card (text, category, picture) into elements with the given prefix.
  function fillQuestion(prefix, q) {
    $(prefix + '-cat').textContent = q.category || '';
    $(prefix + '-cat').hidden = !q.category;
    $(prefix + '-qtext').textContent = q.text;
    const img = $(prefix + '-qimg');
    if (q.image) { if (img.getAttribute('src') !== q.image) img.src = q.image; img.hidden = false; img.onerror = () => { img.hidden = true; }; }
    else { img.removeAttribute('src'); img.hidden = true; }
  }
  // Countdown bar. `end` is a local timestamp; `total` is the full time in ms.
  function drawTimer(id, end, total) {
    const box = $(id);
    if (!end || !total) { box.hidden = true; return; }
    const left = Math.max(0, end - Date.now());
    box.hidden = false;
    box.classList.toggle('low', left <= 5000);
    box.querySelector('span').style.width = (100 * left / total) + '%';
    box.querySelector('b').textContent = left > 0 ? Math.ceil(left / 1000) + 's' : 'Time!';
  }
  function rankTeams(teams) {
    const ranked = teams.map((t, i) => ({ ...t, i })).sort((a, b) => (b.score || 0) - (a.score || 0) || a.i - b.i);
    let rank = 0, last = null;
    ranked.forEach((t, k) => { if (t.score !== last) { rank = k + 1; last = t.score; } t.rank = rank; });
    return ranked;
  }
  function renderRanked(list, teams, mine) {
    list.replaceChildren();
    rankTeams(teams).forEach((t) => {
      const li = el('li', { className: t.i === mine ? 'mine' : '' },
        el('span', { className: 'rank', textContent: t.rank }),
        el('span', { className: 'dot' }),
        el('span', { className: 'name', textContent: t.name }),
        el('span', { className: 'pts', textContent: t.score || 0 }));
      li.style.setProperty('--c', t.color);
      list.append(li);
    });
  }
  function signed(n) { return (n > 0 ? '+' : '−') + Math.abs(n); }
  function pointsText(n) { return n + (n === 1 ? ' point' : ' points'); }
  function awardSummary(awarded, teams) {
    const parts = Object.entries(awarded || {}).filter(([, p]) => p).map(([t, p]) => teams[t] && teams[t].name + ' ' + signed(p)).filter(Boolean);
    return parts.length ? parts.join(' · ') : 'No points this time';
  }

  /* ============================ QUESTIONS ============================ */
  const QKEY = 'tn-questions';
  const DEFAULT_TIME = 30; // seconds to buzz in, unless the question says otherwise
  function clampInt(v, lo, hi, dflt) { v = parseInt(v, 10); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt; }
  function safeUrl(u) {
    u = String(u || '').trim();
    try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href.slice(0, 500) : ''; } catch (_) { return ''; }
  }
  function cleanQ(q) {
    if (!q || typeof q !== 'object') return null;
    const text = String(q.text || '').trim().slice(0, 500);
    if (!text) return null;
    return {
      text,
      answer: String(q.answer || '').trim().slice(0, 200),
      points: clampInt(q.points, 0, 10000, 100),
      time: q.time === undefined || q.time === '' ? DEFAULT_TIME : clampInt(q.time, 0, 600, DEFAULT_TIME),
      category: String(q.category || '').trim().slice(0, 40),
      image: safeUrl(q.image),
    };
  }
  function loadQuestions() {
    try { const a = JSON.parse(localStorage.getItem(QKEY) || '[]'); return Array.isArray(a) ? a.map(cleanQ).filter(Boolean) : []; } catch (_) { return []; }
  }
  function saveQuestions(qs) {
    try { localStorage.setItem(QKEY, JSON.stringify(qs)); } catch (_) { toast('Could not save. Is private browsing on?'); }
  }
  // One-time update: questions saved before 30 seconds became the default had no time
  // limit; give them 30 seconds. Runs once per device. A "None" chosen after this stays.
  try {
    if (!localStorage.getItem('tn-time30')) {
      const raw = JSON.parse(localStorage.getItem(QKEY) || '[]');
      if (Array.isArray(raw) && raw.some((q) => q && !q.time)) {
        saveQuestions(raw.map((q) => (q && !q.time ? { ...q, time: DEFAULT_TIME } : q)));
      }
      localStorage.setItem('tn-time30', '1');
    }
  } catch (_) {}

  // Plain-text format, easy to type in Notes and paste in:
  //   Q: question   A: answer   Points: 200   Time: 30   Category: x   Image: https://…
  // A line with no label is part of the question.
  function parseText(txt) {
    const out = [];
    String(txt || '').replace(/\r/g, '').split(/\n[ \t]*\n/).forEach((block) => {
      const q = { text: '', answer: '', points: 100, time: DEFAULT_TIME, category: '', image: '' };
      block.split('\n').map((l) => l.trim()).filter(Boolean).forEach((line) => {
        const m = line.match(/^(q|question|a|answer|time|timer|category|cat|image|img|picture|points?|pts)\s*[:=]\s*(.*)$/i);
        if (!m) { q.text = q.text ? q.text + ' ' + line : line; return; }
        const k = m[1].toLowerCase(), v = m[2].trim();
        if (k === 'q' || k === 'question') q.text = q.text ? q.text + ' ' + v : v;
        else if (k === 'a' || k === 'answer') q.answer = v;
        else if (k.startsWith('time')) q.time = parseInt(v, 10) || 0; // "Time: none" or 0 = no limit
        else if (k.startsWith('cat')) q.category = v;
        else if (k.startsWith('point') || k === 'pts') q.points = v;
        else q.image = v;
      });
      const c = cleanQ(q);
      if (c) out.push(c);
    });
    return out;
  }
  function toText(qs) {
    return qs.map((q) => {
      const lines = [];
      if (q.category) lines.push('Category: ' + q.category);
      lines.push('Q: ' + q.text);
      if (q.image) lines.push('Image: ' + q.image);
      if (q.answer) lines.push('A: ' + q.answer);
      lines.push('Points: ' + q.points);
      lines.push('Time: ' + (q.time || 'none'));
      return lines.join('\n');
    }).join('\n\n') + '\n';
  }

  const SAMPLE = [
    { text: 'Which planet is known as the Red Planet?', answer: 'Mars', category: 'Space' },
    { text: 'What is the largest ocean on Earth?', answer: 'The Pacific Ocean', category: 'Geography' },
    { text: 'How many sides does a hexagon have?', answer: '6', category: 'Math', time: 15 },
    { text: 'Who painted the Mona Lisa?', answer: 'Leonardo da Vinci', category: 'Art' },
    { text: 'What is the chemical symbol for gold?', answer: 'Au', category: 'Science' },
    { text: 'Kangaroos are native to which country?', answer: 'Australia', category: 'Animals' },
    { text: 'What is the tallest mountain in the world above sea level?', answer: 'Mount Everest', category: 'Geography' },
    { text: 'In what year did people first walk on the Moon?', answer: '1969', category: 'History', time: 20 },
  ].map(cleanQ);

  function renderHome() {
    const n = loadQuestions().length;
    $('home-qcount').textContent = n ? '(' + n + ')' : '';
  }

  // Question editor. `onDone` runs when the host leaves the editor.
  const Editor = (() => {
    let qs = [], onDone = () => {}, editing = -1, clearArmed = 0, pasteBack = 'questions';
    function open(done) { qs = loadQuestions(); onDone = done || (() => { renderHome(); show('home'); }); renderList(); show('questions'); }
    function close() { onDone(); }
    function commit() { saveQuestions(qs); renderList(); }

    function renderList() {
      const list = $('q-list');
      list.replaceChildren();
      qs.forEach((q, i) => {
        const meta = [pointsText(q.points)];
        if (q.time) meta.push(q.time + 's to buzz');
        if (q.category) meta.push(q.category);
        if (q.image) meta.push('Picture');
        const up = el('button', { className: 'icon-btn', textContent: '↑', ariaLabel: 'Move up', disabled: i === 0 });
        const down = el('button', { className: 'icon-btn', textContent: '↓', ariaLabel: 'Move down', disabled: i === qs.length - 1 });
        up.onclick = (e) => { e.stopPropagation(); [qs[i - 1], qs[i]] = [qs[i], qs[i - 1]]; commit(); };
        down.onclick = (e) => { e.stopPropagation(); [qs[i + 1], qs[i]] = [qs[i], qs[i + 1]]; commit(); };
        const body = el('button', { className: 'q-body' },
          el('strong', { textContent: q.text }),
          el('small', { textContent: 'Answer: ' + (q.answer || '—') }),
          el('small', { className: 'meta', textContent: meta.join(' · ') }));
        body.onclick = () => edit(i);
        list.append(el('li', { className: 'q-item' }, el('span', { className: 'q-num', textContent: i + 1 }), body, el('span', { className: 'q-move' }, up, down)));
      });
      $('q-empty').hidden = qs.length > 0;
      $('q-download').disabled = !qs.length;
      $('q-clear').hidden = !qs.length;
    }

    function edit(i) {
      editing = i;
      const q = i >= 0 ? qs[i] : { text: '', answer: '', points: 100, time: DEFAULT_TIME, category: '', image: '' };
      $('qe-title').textContent = i >= 0 ? 'Question ' + (i + 1) : 'New question';
      $('qe-text').value = q.text;
      $('qe-answer').value = q.answer;
      setSelect('qe-points', q.points);
      setSelect('qe-time', q.time);
      $('qe-category').value = q.category;
      $('qe-image').value = q.image;
      previewImage();
      $('qe-error').textContent = '';
      $('qe-delete').hidden = i < 0;
      show('qedit');
      if (matchMedia('(hover: hover) and (pointer: fine)').matches) $('qe-text').focus();
    }
    function setSelect(id, v) {
      const s = $(id);
      if (![...s.options].some((o) => Number(o.value) === Number(v))) s.append(el('option', { value: v, textContent: id === 'qe-time' ? v + ' sec' : String(v) }));
      s.value = String(v);
    }
    function previewImage() {
      const u = safeUrl($('qe-image').value), img = $('qe-image-preview');
      if (u) { img.src = u; img.hidden = false; img.onerror = () => { img.hidden = true; }; } else { img.hidden = true; img.removeAttribute('src'); }
    }
    function saveDraft(e) {
      e.preventDefault();
      const raw = {
        text: $('qe-text').value, answer: $('qe-answer').value,
        points: $('qe-points').value, time: $('qe-time').value, category: $('qe-category').value, image: $('qe-image').value,
      };
      if (!raw.text.trim()) { $('qe-error').textContent = 'Type the question.'; return; }
      if (raw.image.trim() && !safeUrl(raw.image)) { $('qe-error').textContent = 'The picture link should start with https://'; return; }
      const q = cleanQ(raw);
      if (editing >= 0) qs[editing] = q; else qs.push(q);
      commit();
      show('questions');
      toast(editing >= 0 ? 'Question saved' : 'Question added');
    }
    let delArmed = 0;
    function del() {
      if (Date.now() - delArmed > 3000) { delArmed = Date.now(); $('qe-delete').textContent = 'Tap again to delete'; setTimeout(() => { $('qe-delete').textContent = 'Delete this question'; }, 3000); return; }
      delArmed = 0; $('qe-delete').textContent = 'Delete this question';
      qs.splice(editing, 1); commit(); show('questions'); toast('Question deleted');
    }
    function importText(replace) {
      const got = parseText($('qp-text').value);
      if (!got.length) { $('qp-status').textContent = 'No questions found. Check the format above.'; return; }
      qs = replace ? got : qs.concat(got);
      commit(); show(pasteBack);
      toast((replace ? 'Loaded ' : 'Added ') + got.length + (got.length === 1 ? ' question' : ' questions'));
    }
    function download() {
      const blob = new Blob([toText(qs)], { type: 'text/plain' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'trivia-questions.txt' });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    function openFile(file) {
      if (!file) return;
      file.text().then((txt) => {
        let got = [];
        try { const j = JSON.parse(txt); if (Array.isArray(j)) got = j.map(cleanQ).filter(Boolean); } catch (_) { got = parseText(txt); }
        if (!got.length) { toast('No questions found in that file'); return; }
        qs = qs.concat(got); commit();
        toast('Added ' + got.length + (got.length === 1 ? ' question' : ' questions'));
      });
    }

    $('q-back').onclick = close;
    $('q-add').onclick = () => edit(-1);
    $('qe-cancel').onclick = () => show('questions');
    $('qe-form').onsubmit = saveDraft;
    $('qe-delete').onclick = del;
    $('qe-image').oninput = previewImage;
    $('q-paste').onclick = () => { $('qp-text').value = ''; $('qp-status').textContent = ''; pasteBack = 'questions'; show('qpaste'); };
    $('qp-cancel').onclick = () => show(pasteBack);
    $('qp-add').onclick = () => importText(false);
    $('qp-replace').onclick = () => importText(true);
    $('q-download').onclick = download;
    $('q-file').onclick = () => $('q-file-input').click();
    $('q-file-input').onchange = (e) => { openFile(e.target.files[0]); e.target.value = ''; };
    $('q-sample').onclick = () => { qs = qs.concat(SAMPLE.map((q) => ({ ...q }))); commit(); toast('Added ' + SAMPLE.length + ' sample questions'); };
    $('q-clear').onclick = () => {
      const b = $('q-clear');
      if (Date.now() - clearArmed > 3000) { clearArmed = Date.now(); b.textContent = 'Tap again to delete all ' + qs.length; setTimeout(() => { b.textContent = 'Delete all questions'; }, 3000); return; }
      clearArmed = 0; b.textContent = 'Delete all questions';
      qs = []; commit();
    };
    return { open };
  })();
  $('btn-questions').addEventListener('click', () => Editor.open());

  /* ============================== MUSIC ============================== */
  // Plays on the host's device when the game starts, through YouTube's embedded player.
  // The player stays visible on the host's game screen (YouTube requires that).
  const MUSIC_VIDEO = 'fRzddwmE_to';
  const Music = (() => {
    let player = null, ready = false, want = false, loading = false, playing = false;
    const status = (t) => { $('music-status').textContent = t; };
    function label() { $('btn-music').textContent = playing || (want && !ready) ? 'Pause' : 'Play'; }
    function load() {
      if (loading) return;
      loading = true;
      window.onYouTubeIframeAPIReady = create;
      const s = el('script', { src: 'https://www.youtube.com/iframe_api' });
      s.onerror = () => status('Music could not load. Check the internet connection.');
      document.head.append(s);
    }
    function create() {
      player = new YT.Player('yt-player', {
        videoId: MUSIC_VIDEO, width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: () => { ready = true; if (want) player.playVideo(); label(); },
          onStateChange: (e) => { playing = e.data === YT.PlayerState.PLAYING; if (playing) status(''); label(); },
          onError: () => { status('This video can\'t be played here (its owner may block playing it on other sites).'); playing = false; label(); },
        },
      });
    }
    return {
      load,
      play() { want = true; load(); if (ready) player.playVideo(); label(); },
      pause() { want = false; if (ready) player.pauseVideo(); playing = false; label(); },
      toggle() { if (playing || (want && !ready)) this.pause(); else this.play(); },
    };
  })();
  $('btn-music').addEventListener('click', () => Music.toggle());

  /* ============================== HOST ============================== */
  $('btn-host').addEventListener('click', startHost);

  function startHost() {
    const saved = JSON.parse(sessionStorage.getItem('tn-host') || 'null');
    const H = {
      code: saved?.code || newCode(),
      teams: saved?.teams || defaultTeams(4),
      questions: saved?.questions || loadQuestions(),
      qi: saved?.qi || 0,
      phase: 'lobby', // lobby | ready | open | locked | reveal | final
      started: !!saved?.started,
      players: new Map(), // player id -> { name, team, seen }
      buzzes: [], // [{ id, name, team }]
      out: [], // teams marked wrong for the current question
      deadline: 0, // local time the timer runs out (0 = no timer)
      result: saved?.result || null, // { awarded: { team: points } } once revealed
      delta: saved?.delta || {}, // points won or lost by each team on this question
      ready: false,
    };
    function defaultTeams(n) {
      return Array.from({ length: n }, (_, i) => ({ name: 'Team ' + (i + 1), color: COLORS[i], score: 0 }));
    }
    const Q = () => H.questions[H.qi] || null;
    function save() {
      sessionStorage.setItem('tn-host', JSON.stringify({
        code: H.code, teams: H.teams, questions: H.questions, qi: H.qi, started: H.started,
        phase: H.phase === 'open' ? 'locked' : H.phase, result: H.result, delta: H.delta,
      }));
    }

    show('host-lobby');
    Wake.on();
    Music.load(); // get the player ready so it can start the moment the game does
    $('btn-share').hidden = true;
    $('host-qr').hidden = true;
    $('host-code').textContent = '····';
    $('btn-start').disabled = true;
    $('btn-resume').disabled = true;
    $('host-status').textContent = 'Connecting…';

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
          $('btn-resume').disabled = false;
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
    // Question timer.
    const tick = setInterval(() => {
      if (H.phase !== 'open' || !H.deadline) return;
      drawTimer('hg-timer', H.deadline, Q().time * 1000);
      if (Date.now() < H.deadline) return;
      if (!H.buzzes.length) { H.phase = 'locked'; render(); broadcast(); }
      // A pending buzz still gets judged; "Wrong" then locks because time is up.
    }, 200);

    function joinUrl() { return location.origin + location.pathname + '?code=' + H.code; }
    function renderQr(target) {
      $(target).innerHTML = qrSvg(joinUrl(), H.code) || '';
      $(target).hidden = !$(target).innerHTML;
    }
    function shareLink() {
      const url = joinUrl();
      if (navigator.share) {
        navigator.share({ title: 'Trivia Night', text: 'Join my trivia game with code ' + H.code, url }).catch(() => {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(() => toast('Join link copied'), () => toast(url));
      } else toast(url);
    }

    function validTeam(t) {
      return Number.isInteger(t) && t >= 0 && t < H.teams.length ? t : null;
    }

    function onPlayerMessage(id, msg) {
      if (msg.type === 'sync') { broadcast(); return; } // a TV display asking for the current state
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
        const q = Q();
        if (H.phase !== 'open' || !q || p.team === null) return;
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
        const q = Q();
        const showQ = q && ['open', 'locked', 'reveal'].includes(H.phase);
        relay.pub(T.all, {
          type: 'state',
          code: H.code,
          teams: H.teams.map((t, i) => ({ name: t.name, color: t.color, score: t.score || 0,
            players: [...H.players.values()].filter((p) => p.team === i && p.name).map((p) => p.name) })),
          phase: H.phase,
          qi: H.qi,
          qn: H.questions.length,
          // Never the answer here: players only get it in `reveal`.
          q: showQ ? { text: q.text, points: q.points, time: q.time, category: q.category, image: q.image } : null,
          left: H.phase === 'open' && H.deadline ? Math.max(0, H.deadline - Date.now()) : 0,
          out: H.out,
          buzzes: H.buzzes.map((b) => ({ team: b.team, name: b.name, pid: b.id })),
          delta: H.delta,
          reveal: H.phase === 'reveal' && q ? { answer: q.answer, awarded: H.result?.awarded || {} } : null,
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

    function renderLobbyQuestions() {
      const qs = H.questions, n = qs.length;
      if (!n) { $('lobby-qsummary').textContent = 'No questions yet. Add some before you start.'; return; }
      const timed = qs.filter((q) => q.time).length;
      $('lobby-qsummary').textContent = n + (n === 1 ? ' question' : ' questions') + ' ready' + (timed ? ' (' + timed + ' with a time limit)' : '') + '. They\'re asked in a random order each game.';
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
      renderLobbyQuestions();
      $('btn-start').textContent = H.started ? 'Start a new game' : 'Start game';
      $('btn-resume').hidden = !H.started || H.phase !== 'lobby';
      renderScoreboard();
      if (H.phase !== 'lobby') renderGame();
    }

    function renderGame() {
      const q = Q(), n = H.questions.length, p = H.phase;
      const box = $('host-result');
      box.className = 'result';
      box.style.removeProperty('--c');
      $('award').hidden = true;
      $('buzz-order').hidden = true;
      $('hg-second').hidden = true;
      $('hg-main').hidden = false;
      $('hg-prev').hidden = !(p === 'ready' && H.qi > 0);
      $('hg-skip').hidden = !(['ready', 'open', 'locked'].includes(p) && q);

      if (p === 'final' || !q) {
        $('hg-progress').textContent = 'Game over';
        $('hg-points').textContent = '';
        $('hg-qcard').hidden = true;
        $('hg-hint').textContent = '';
        const top = rankTeams(H.teams)[0];
        box.classList.add('buzzed');
        box.style.setProperty('--c', top.color);
        $('host-result-label').textContent = 'Winner';
        $('host-result-team').textContent = rankTeams(H.teams).filter((t) => t.rank === 1).map((t) => t.name).join(' & ');
        $('host-result-player').textContent = pointsText(top.score || 0);
        $('hg-main').textContent = 'Back to lobby';
        return;
      }

      $('hg-progress').textContent = 'Question ' + (H.qi + 1) + ' of ' + n;
      $('hg-points').textContent = pointsText(q.points) + (q.time ? ' · ' + q.time + 's' : '');
      $('hg-qcard').hidden = false;
      $('hg-qcard').classList.toggle('preview', p === 'ready');
      fillQuestion('hg', q);
      $('hg-answer').textContent = 'Answer: ' + (q.answer || '(none written)');
      if (p === 'open' && H.deadline) drawTimer('hg-timer', H.deadline, q.time * 1000); else $('hg-timer').hidden = true;

      if (p === 'ready') {
        $('hg-hint').textContent = 'Only you can see this. Read it out, then show it to everyone.';
        box.classList.add('idle');
        $('host-result-label').textContent = 'Next up';
        $('host-result-team').textContent = 'Buzzer locked';
        $('host-result-player').textContent = 'The buzzer opens when you show the question';
        $('hg-main').textContent = 'Show question & open buzzer';
        return;
      }
      $('hg-hint').textContent = '';

      if (p === 'reveal') {
        box.classList.add('reveal');
        $('host-result-label').textContent = 'Answer';
        $('host-result-team').textContent = q.answer || '—';
        $('host-result-player').textContent = awardSummary(H.result?.awarded, H.teams);
        $('hg-main').textContent = H.qi + 1 < n ? 'Next question' : 'See final scores';
        return;
      }

      // Buzz in
      const first = H.buzzes[0];
      if (first) {
        const team = H.teams[first.team];
        box.classList.add('buzzed');
        box.style.setProperty('--c', team.color);
        $('host-result-label').textContent = 'First to buzz';
        $('host-result-team').textContent = team.name;
        $('host-result-player').textContent = first.name;
        $('btn-correct').textContent = 'Correct  +' + q.points;
        $('btn-wrong').textContent = 'Wrong  −' + q.points;
        $('award').hidden = false;
        $('hg-main').hidden = true;
      } else if (p === 'open') {
        box.classList.add('open');
        $('host-result-label').textContent = H.out.length ? 'Buzzer open for the other teams' : 'Buzzer open';
        $('host-result-team').textContent = 'Waiting for a buzz…';
        $('host-result-player').textContent = '';
        $('hg-main').textContent = 'Nobody knows? Reveal answer';
        $('hg-second').textContent = 'Lock buzzer';
        $('hg-second').hidden = false;
      } else {
        box.classList.add('idle');
        $('host-result-label').textContent = 'Buzzer locked';
        $('host-result-team').textContent = H.deadline && Date.now() >= H.deadline ? 'Time is up' : 'Locked';
        $('host-result-player').textContent = H.out.length ? 'Out: ' + H.out.map((t) => H.teams[t].name).join(', ') : '';
        $('hg-main').textContent = 'Reveal answer';
        $('hg-second').textContent = 'Unlock buzzer again';
        $('hg-second').hidden = false;
      }
      const order = $('buzz-order');
      order.replaceChildren();
      H.buzzes.slice(1).forEach((b) => {
        order.append(el('li', {}, el('span', { textContent: H.teams[b.team].name }), ' · ' + b.name));
      });
      order.start = 2;
      order.hidden = H.buzzes.length < 2;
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

    /* ---- game flow ---- */
    function clearQuestion() { H.buzzes = []; H.out = []; H.deadline = 0; H.result = null; H.delta = {}; }
    // Points won or lost by each team on the current question.
    function score(team, pts) {
      H.teams[team].score = (H.teams[team].score || 0) + pts;
      H.delta[team] = (H.delta[team] || 0) + pts;
    }
    function goTo(qi) {
      H.qi = qi; clearQuestion();
      H.phase = qi < H.questions.length ? 'ready' : 'final';
      save(); render(); broadcast();
    }
    function showQuestion() {
      const q = Q();
      clearQuestion();
      H.phase = 'open';
      H.deadline = q.time ? Date.now() + q.time * 1000 : 0;
      save(); render(); broadcast();
    }
    function reveal() {
      H.result = { awarded: { ...H.delta } };
      H.phase = 'reveal'; H.buzzes = [];
      save(); render(); broadcast();
    }
    function startGame() {
      // A fresh random order every game (Fisher-Yates shuffle).
      const qs = loadQuestions();
      if (qs.length) H.questions = qs;
      if (!H.questions.length) { toast('Add some questions first'); return; }
      const r = crypto.getRandomValues(new Uint32Array(H.questions.length));
      for (let i = H.questions.length - 1; i > 0; i--) { const j = r[i] % (i + 1); [H.questions[i], H.questions[j]] = [H.questions[j], H.questions[i]]; }
      H.teams.forEach((t) => { t.score = 0; });
      H.started = true;
      show('host-game');
      Music.play();
      goTo(0);
    }

    // Wire host controls (replace handlers each time we host).
    const on = (id, fn) => { $(id).onclick = fn; };
    on('btn-share', shareLink);
    on('btn-share-overlay', shareLink);
    on('btn-show-qr', () => { renderQr('overlay-qr'); $('overlay-code').textContent = H.code; $('qr-overlay').hidden = false; });
    on('btn-close-qr', () => { $('qr-overlay').hidden = true; });
    on('btn-edit-questions', () => Editor.open(() => {
      H.questions = loadQuestions();
      if (H.qi >= H.questions.length) H.qi = 0;
      save(); show('host-lobby'); render(); broadcast();
    }));
    on('team-minus', () => setTeamCount(H.teams.length - 1));
    on('team-plus', () => setTeamCount(H.teams.length + 1));
    on('btn-start', startGame);
    on('btn-resume', () => { show('host-game'); goTo(Math.min(H.qi, H.questions.length)); });
    on('hg-main', () => {
      const q = Q(), p = H.phase;
      if (p === 'final' || !q) { H.phase = 'lobby'; clearQuestion(); save(); show('host-lobby'); render(); broadcast(); return; }
      if (p === 'ready') showQuestion();
      else if (p === 'reveal') goTo(H.qi + 1);
      else reveal();
    });
    on('hg-second', () => {
      if (H.phase === 'open') H.phase = 'locked';
      else if (H.phase === 'locked') { H.phase = 'open'; H.buzzes = []; H.deadline = 0; }
      save(); render(); broadcast();
    });
    on('hg-skip', () => goTo(H.qi + 1));
    on('hg-prev', () => { if (H.qi > 0) goTo(H.qi - 1); });
    on('btn-correct', () => {
      const first = H.buzzes[0], q = Q();
      if (!first || !q) return;
      score(first.team, q.points);
      reveal();
    });
    on('btn-wrong', () => {
      const first = H.buzzes.shift(), q = Q();
      if (!first || !q) return;
      score(first.team, -q.points);
      H.out.push(first.team);
      save();
      H.phase = H.deadline && Date.now() >= H.deadline && !H.buzzes.length ? 'locked' : 'open';
      render(); broadcast();
    });
    on('btn-back-lobby', () => { H.phase = 'lobby'; clearQuestion(); save(); show('host-lobby'); render(); broadcast(); });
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

    // A host who refreshed mid-game goes straight back to the game screen.
    if (saved && saved.phase && saved.phase !== 'lobby') {
      H.phase = saved.phase === 'open' ? 'locked' : saved.phase;
      show('host-game');
    }

    const beforeUnload = (e) => { if (H.players.size) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);

    teardown = () => {
      H.closed = true;
      Music.pause();
      $('qr-overlay').hidden = true;
      clearInterval(beat); clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('beforeunload', beforeUnload);
      sessionStorage.removeItem('tn-host');
      clearTimeout(connectTimer);
      relay.pub(T.all, { type: 'bye' });
      relay.pub(T.host, '', true); // clear the "game running" marker
      setTimeout(() => relay.end(), 300);
    };
    render();
  }

  function qrSvg(url, code) {
    if (typeof qrcode !== 'function') return null;
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: 'Join code ' + code });
  }

  /* ============================= PLAYER ============================= */
  $('btn-join').addEventListener('click', () => {
    const saved = JSON.parse(localStorage.getItem('tn-player') || '{}');
    $('join-code').value = new URLSearchParams(location.search).get('code') || '';
    $('join-name').value = saved.name || '';
    $('join-error').textContent = '';
    $('btn-connect').disabled = false;
    show('join');
    // Don't pop the keyboard over the screen on phones; only autofocus with a real keyboard.
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) ($('join-code').value ? $('join-name') : $('join-code')).focus();
  });

  ['join-code', 'tv-code'].forEach((id) => $(id).addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '');
  }));

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('join-code').value.trim().toUpperCase();
    const name = $('join-name').value.trim();
    if (code.length !== 4) { $('join-error').textContent = 'The code is 4 letters.'; return; }
    if (!name) { $('join-error').textContent = 'Enter your name so the host knows who buzzed.'; return; }
    localStorage.setItem('tn-player', JSON.stringify({ ...JSON.parse(localStorage.getItem('tn-player') || '{}'), name }));
    document.activeElement && document.activeElement.blur(); // close the phone keyboard
    startPlayer(code, name);
  });

  function startPlayer(code, name) {
    const T = topics(code);
    let pid = sessionStorage.getItem('tn-pid');
    if (!pid) { pid = rid(12); sessionStorage.setItem('tn-pid', pid); }
    const P = {
      state: null, closed: false, joined: false, found: false, lastHeard: 0, end: 0, total: 0,
      team: (() => { const s = JSON.parse(localStorage.getItem('tn-player') || '{}'); return s.code === code ? s.team : null; })(),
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
        if (!msg.roster || !(pid in msg.roster)) { if (P.found) hello(); return; } // host doesn't know us yet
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
    const tick = setInterval(() => { if (P.state && P.state.phase === 'open') drawTimer('pl-timer', P.end, P.total); }, 200);
    const onVisible = () => { if (document.visibilityState === 'visible' && P.joined && !P.closed) hello(); };
    document.addEventListener('visibilitychange', onVisible);

    function onState(s) {
      if (!P.joined) { P.joined = true; clearTimeout(stateTimer); Wake.on(); $('btn-connect').disabled = false; $('btn-connect').textContent = 'Connect'; }
      const prev = P.state;
      P.state = s;
      P.team = s.roster[pid];
      if (!Number.isInteger(P.team) || !s.teams[P.team]) P.team = null;
      P.end = s.left ? Date.now() + s.left : 0;
      P.total = s.q && s.q.time ? s.q.time * 1000 : 0;
      localStorage.setItem('tn-player', JSON.stringify({ name, code, team: P.team }));
      if (P.team === null) { renderTeamPicker(); show('team'); return; }
      renderPlay(prev);
      show('play');
    }

    function renderTeamPicker() {
      const wrap = $('team-buttons');
      wrap.replaceChildren();
      P.state.teams.forEach((t, i) => {
        const b = el('button', { className: 'btn big team-pick' }, t.name, el('small', { textContent: t.players && t.players.length ? t.players.join(', ') : '' }));
        b.style.setProperty('--c', t.color);
        b.onclick = () => { send({ type: 'team', team: i }); };
        wrap.append(b);
      });
    }

    function renderPlay(prev) {
      const s = P.state, team = s.teams[P.team], q = s.q;
      renderRanked($('leaderboard'), s.teams, P.team);
      $('leaderboard-card').hidden = s.phase === 'lobby' && s.teams.every((t) => !t.score);
      const tag = $('player-team-tag');
      tag.textContent = team.name;
      tag.style.setProperty('--c', team.color);
      $('btn-change-team').hidden = s.phase !== 'lobby' && s.phase !== 'final';

      const bz = $('buzzer'), status = $('player-status'), sub = $('player-sub');
      bz.classList.remove('won');
      sub.textContent = '';
      $('pl-progressbar').hidden = s.phase === 'lobby' || s.phase === 'final' || !s.qn;
      $('pl-progress').textContent = 'Question ' + (s.qi + 1) + ' of ' + s.qn + (q && q.points ? ' · ' + pointsText(q.points) : '');
      $('pl-qcard').hidden = !q;
      if (q) fillQuestion('pl', q);
      if (s.phase === 'open') drawTimer('pl-timer', P.end, P.total); else $('pl-timer').hidden = true;
      const isNewQ = q && (!prev || !prev.q || prev.qi !== s.qi || prev.phase === 'ready');
      if (isNewQ && s.phase === 'open') { vibrate(60); }

      bz.hidden = !q || s.phase === 'reveal';

      if (s.phase === 'lobby') {
        bz.hidden = false; bz.disabled = true;
        status.textContent = 'You\'re in! Waiting for the host to start…';
        return;
      }
      if (s.phase === 'final') {
        bz.hidden = true;
        const r = rankTeams(s.teams), me = r.find((t) => t.i === P.team);
        status.textContent = me.rank === 1 ? '🏆 Your team won!' : 'Game over. Your team came #' + me.rank + '.';
        sub.textContent = r.filter((t) => t.rank === 1).map((t) => t.name).join(' & ') + ' wins with ' + pointsText(r[0].score || 0) + '.';
        if (prev && prev.phase !== 'final') vibrate(me.rank === 1 ? [100, 60, 100, 60, 200] : 80);
        return;
      }
      if (s.phase === 'ready') {
        bz.hidden = true;
        status.textContent = 'Get ready for question ' + (s.qi + 1) + '…';
        return;
      }
      if (s.phase === 'reveal') {
        const got = s.reveal.awarded[P.team] || 0;
        status.textContent = got > 0 ? '✅ Your team got it! +' + got : got < 0 ? '❌ Your team lost ' + -got + ' points.' : 'Not this time.';
        sub.textContent = 'Answer: ' + (s.reveal.answer || '—');
        if (prev && prev.phase !== 'reveal') vibrate(got > 0 ? [80, 40, 80] : 40);
        return;
      }

      // Buzz in
      const myTeamBuzzed = s.buzzes.find((b) => b.team === P.team);
      const myTeamOut = (s.out || []).includes(P.team);
      const first = s.buzzes[0];
      if (myTeamOut) {
        bz.disabled = true;
        const lost = s.delta && s.delta[P.team];
        status.textContent = lost < 0 ? '❌ Wrong! Your team lost ' + -lost + ' points.' : 'Not quite! Your team is out for this question.';
        if (first) sub.textContent = s.teams[first.team].name + ' is answering now.';
      } else if (first && first.team === P.team) {
        bz.disabled = true; bz.classList.add('won');
        status.textContent = 'Your team buzzed first! Answer out loud.';
        sub.textContent = first.pid === pid ? 'That was you.' : first.name + ' got it.';
        if (!prev || !prev.buzzes.length) { vibrate([80, 40, 80]); }
      } else if (first) {
        bz.disabled = !!myTeamBuzzed || s.phase !== 'open';
        const pos = myTeamBuzzed ? s.buzzes.indexOf(myTeamBuzzed) + 1 : 0;
        status.textContent = s.teams[first.team].name + ' buzzed first';
        sub.textContent = pos ? 'Your team is #' + pos + ' in line.' : (s.phase === 'open' ? 'Buzz in to be next in line.' : '');
      } else if (s.phase === 'open') {
        bz.disabled = false;
        status.textContent = 'Buzzer is live!';
      } else {
        bz.disabled = true;
        status.textContent = 'Buzzer locked.';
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
      clearInterval(watch); clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
      relay.end();
    }
    teardown = cleanup;
  }

  /* ============================ TV DISPLAY ============================ */
  // Read-only big-screen view: shows the join QR in the lobby, then each question, timer,
  // who buzzed, the revealed answer, and the scores. It never joins a team.
  $('btn-tv').addEventListener('click', () => {
    $('tv-code').value = new URLSearchParams(location.search).get('tv') || '';
    $('tv-error').textContent = '';
    $('btn-tv-connect').disabled = false;
    $('btn-tv-connect').textContent = 'Show this game';
    show('tv-join');
  });
  $('tv-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('tv-code').value.trim().toUpperCase();
    if (code.length !== 4) { $('tv-error').textContent = 'The code is 4 letters.'; return; }
    document.activeElement && document.activeElement.blur();
    startDisplay(code);
  });

  function startDisplay(code) {
    const T = topics(code);
    const id = 'tv_' + rid(10);
    const D = { state: null, closed: false, found: false, lastHeard: 0, end: 0, total: 0 };
    $('btn-tv-connect').disabled = true;
    $('btn-tv-connect').textContent = 'Connecting…';
    const fail = (msg) => { cleanup(); $('btn-tv-connect').disabled = false; $('btn-tv-connect').textContent = 'Show this game'; $('tv-error').textContent = msg; show('tv-join'); };
    const sync = () => relay.pub(T.inbox, { type: 'sync', from: id });
    let foundTimer = null;
    const relay = Relay({
      onConnect: () => {
        if (D.found) { sync(); return; }
        if (!foundTimer) foundTimer = setTimeout(() => { if (!D.found && !D.closed) fail('No game found with code ' + code + '.'); }, 6000);
      },
    });
    relay.sub(T.host, (msg) => { if (msg && !D.found) { D.found = true; clearTimeout(foundTimer); sync(); } });
    relay.sub(T.all, (msg) => {
      if (!msg || D.closed) return;
      D.lastHeard = Date.now();
      if (msg.type === 'state') onState(msg);
      else if (msg.type === 'hostup') sync();
      else if (msg.type === 'bye') fail('The host ended the game.');
    });
    const watch = setInterval(() => { if (D.found && Date.now() - D.lastHeard > STALE_MS) sync(); }, HEARTBEAT_MS);
    const tick = setInterval(() => { if (D.state && D.state.phase === 'open') drawTimer('tv-timer', D.end, D.total); }, 200);

    function onState(s) {
      const prev = D.state;
      D.state = s;
      D.end = s.left ? Date.now() + s.left : 0;
      D.total = s.q && s.q.time ? s.q.time * 1000 : 0;
      if (!prev) { Wake.on(); show('tv'); }
      render(prev);
    }
    function render(prev) {
      const s = D.state, q = s.q;
      renderRanked($('tv-scores'), s.teams, -1);
      $('tv-codetag').textContent = '· code ' + code;
      const lobby = s.phase === 'lobby', fin = s.phase === 'final';
      $('tv-lobby').hidden = !(lobby || (s.phase === 'ready'));
      $('tv-question').hidden = !q;
      $('tv-final').hidden = !fin;
      if (lobby || s.phase === 'ready') {
        const url = location.origin + location.pathname + '?code=' + code;
        if (!$('tv-qr').innerHTML) $('tv-qr').innerHTML = qrSvg(url, code) || '';
        $('tv-code-big').textContent = code;
        $('tv-url').textContent = url.replace(/^https?:\/\//, '');
        const players = s.teams.reduce((n, t) => n + (t.players ? t.players.length : 0), 0);
        $('tv-lobby-status').textContent = s.phase === 'ready' ? 'Get ready for question ' + (s.qi + 1) + ' of ' + s.qn + '…'
          : players ? players + (players === 1 ? ' player is' : ' players are') + ' in. Waiting for the host to start…' : 'Waiting for players…';
      }
      if (fin) {
        const r = rankTeams(s.teams);
        $('tv-winner').textContent = '🏆 ' + r.filter((t) => t.rank === 1).map((t) => t.name).join(' & ');
        const pod = $('tv-podium');
        pod.replaceChildren();
        r.forEach((t) => {
          const li = el('li', {}, el('span', { className: 'rank', textContent: '#' + t.rank }), el('span', { className: 'name', textContent: t.name }),
            el('small', { textContent: (t.players || []).join(', ') }), el('span', { className: 'pts', textContent: t.score || 0 }));
          li.style.setProperty('--c', t.color);
          pod.append(li);
        });
      }
      if (!q) return;
      $('tv-progress').textContent = 'Question ' + (s.qi + 1) + ' of ' + s.qn + ' · ' + pointsText(q.points);
      fillQuestion('tv', q);
      if (s.phase === 'open') drawTimer('tv-timer', D.end, D.total); else $('tv-timer').hidden = true;

      const banner = $('tv-banner');
      banner.className = 'tv-banner';
      banner.style.removeProperty('--c');
      banner.hidden = false;
      const first = s.buzzes[0];
      if (s.reveal) {
        banner.classList.add('reveal');
        banner.replaceChildren(el('small', { textContent: 'Answer' }), el('strong', { textContent: s.reveal.answer || '—' }),
          el('span', { textContent: awardSummary(s.reveal.awarded, s.teams) }));
      } else if (first) {
        banner.classList.add('buzzed');
        banner.style.setProperty('--c', s.teams[first.team].color);
        banner.replaceChildren(el('small', { textContent: 'First to buzz' }), el('strong', { textContent: s.teams[first.team].name }), el('span', { textContent: first.name }));
        if (!prev || !prev.buzzes.length) { beep(660, 120); setTimeout(() => beep(990, 260), 120); }
      } else {
        banner.replaceChildren(el('small', { textContent: s.phase === 'open' ? 'Buzzer is open' : 'Buzzer locked' }),
          el('strong', { textContent: s.phase === 'open' ? 'Buzz in!' : 'Listen to the host' }),
          Object.keys(s.delta || {}).length ? el('span', { textContent: 'Wrong: ' + awardSummary(s.delta, s.teams) }) : '');
        if (s.phase === 'open') banner.classList.add('open');
      }
    }
    function cleanup() {
      D.closed = true;
      clearTimeout(foundTimer); clearInterval(watch); clearInterval(tick);
      relay.end();
    }
    teardown = cleanup;
  }

  renderHome();
  // Deep links: ?code=ABCD jumps to the join form; ?tv=ABCD to the TV screen.
  const params = new URLSearchParams(location.search);
  if (params.get('code')) $('btn-join').click();
  else if (params.get('tv')) $('btn-tv').click();
})();
