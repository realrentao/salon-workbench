/* ==========================================================================
   唯意课堂 — application views, routing and interactions
   ========================================================================== */
(function () {
  const C = window.CURRICULUM;
  const MODULES = C.modules;
  const MOD_BY_ID = new Map(MODULES.map(m => [m.id, m]));
  const STAGE_BY_ID = new Map(C.stages.map(s => [s.id, s]));
  const DU = window.DU, Store = window.Store, Player = window.Player, Quiz = window.Quiz;

  const ICON = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

  const state = {
    route: { name: 'home' },
    prevRouteKey: '',
    filters: { q: '', stage: 'all', theme: 'all', diff: 'all', status: 'all' },
    hideZh: new Set(),
    expandedSections: new Set(),
    taskSteps: {},
    rec: { key: null, recorder: null, stream: null, chunks: [], startTs: 0, timer: null, discard: false, mime: '' },
    recordings: {},
    lastActivity: Date.now(),
    toastTimer: null,
    reminderTimer: null,
  };

  /* ==========================================================================
     small UI helpers
     ========================================================================== */
  function toast(msg, type = 'check') {
    const root = $('#toastRoot');
    const el = document.createElement('div');
    el.className = 'toast';
    const icon = type === 'alert' ? 'alert' : type === 'info' ? 'info' : type === 'flame' ? 'flame' : 'check';
    el.innerHTML = `${ICON(icon)}<span>${esc(msg)}</span>`;
    root.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 280); }, 2700);
  }

  function openModal(html) {
    const root = $('#modalRoot');
    root.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    root.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    const root = $('#modalRoot');
    root.hidden = true; root.innerHTML = '';
    document.body.style.overflow = '';
  }
  function confirmModal({ title, text, confirmText = '确认', danger = false, icon = 'alert', onConfirm }) {
    openModal(`
      <div class="modal-ic ${danger ? '' : 'warn'}">${ICON(icon)}</div>
      <h3>${esc(title)}</h3><p>${text}</p>
      <div class="modal-actions"><button class="btn btn-outline" data-action="close-modal">取消</button><button class="btn ${danger ? 'btn-primary' : 'btn-dark'}" id="modalConfirmBtn">${esc(confirmText)}</button></div>`);
    $('#modalConfirmBtn').addEventListener('click', () => { closeModal(); onConfirm && onConfirm(); });
  }

  /* Shown once when the host window (e.g. an embedded preview) refuses to start audio */
  let audioBlockedPrompted = false;
  function promptAudioBlocked() {
    if (audioBlockedPrompted) { toast('声音仍被当前窗口拦截：请在新窗口或用系统浏览器打开 index.html', 'alert'); return; }
    audioBlockedPrompted = true;
    openModal(`
      <div class="modal-ic warn">${ICON('volume')}</div>
      <h3>当前预览窗口拦截了声音播放</h3>
      <p>音频文件和播放代码本身是正常的，是内嵌预览窗口的安全策略不允许发声。可以在独立窗口打开，或直接用系统浏览器（Edge / Chrome）打开 <b>index.html</b>，就能正常听到配音。</p>
      <div class="modal-actions"><button class="btn btn-outline" data-action="close-modal">知道了</button><button class="btn btn-primary" id="audioOpenNew">${ICON('headphones')} 在新窗口打开</button></div>`);
    const btn = $('#audioOpenNew');
    if (btn) btn.addEventListener('click', () => {
      closeModal();
      let w = null;
      try { w = window.open(location.href, '_blank'); } catch (e) { /* popup blocked */ }
      if (!w) toast('新窗口被拦截了，请手动用系统浏览器打开 index.html', 'alert');
    });
  }

  function progressRing(pct, size = 104, stroke = 9, label = '完成') {
    const r = (size - stroke) / 2, c = 2 * Math.PI * r, off = c * (1 - clamp(pct, 0, 100) / 100);
    return `<div class="progress-ring" style="width:${size}px;height:${size}px">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"/><circle class="ring-fg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/></svg>
      <div class="ring-text"><strong>${Math.round(pct)}%</strong><span>${esc(label)}</span></div></div>`;
  }

  function allItems(m) { return m.sections.flatMap(s => s.items); }
  function itemById(m, id) { for (const s of m.sections) { const it = s.items.find(x => x.id === id); if (it) return { item: it, section: s }; } return null; }
  function phraseById(m, id) { return m.phrases.find(p => p.id === id); }
  function dialogueById(m, id) { return m.dialogues.find(d => d.id === id); }
  function lineById(m, id) { for (const d of m.dialogues) { const l = d.lines.find(x => x.id === id); if (l) return { line: l, dialogue: d }; } return null; }

  const STAGE_CHIP_STYLE = 'background:var(--stage-soft);color:var(--stage)';
  function playButtonHTML(kind, mid, id, opts = {}) {
    return `<button class="play-btn ${opts.cls || ''}" data-action="play" data-kind="${kind}" data-mid="${mid}" data-id="${esc(id)}" aria-label="播放" title="播放">${ICON('play')}</button>`;
  }

  /* ==========================================================================
     audio queue builders
     ========================================================================== */
  function vocabQueueItems(m, items, opts = {}) {
    const out = [];
    for (const it of items) {
      if (it.kind === 'qa') {
        out.push({ audio: it.audio, title: `问 · ${it.it}`, sub: it.zh, badge: '意语女声 · 提问', lang: 'it', tts: it.tts, moduleId: m.id, kind: 'qa' });
        out.push({ audio: it.answerAudio, title: `答 · ${it.answerIt}`, sub: it.answerZh, badge: '意语女声 · 回答', lang: 'it', tts: it.answerTts, moduleId: m.id, kind: 'qa-ans' });
      } else {
        out.push({ audio: it.audio, title: it.it, sub: it.zh, badge: opts.badge || '意语女声 · 词汇', lang: 'it', tts: it.tts, moduleId: m.id, kind: 'vocab' });
      }
    }
    return out;
  }
  function phraseQueueItems(m, phrases) {
    return phrases.map(p => ({ audio: p.audio, title: p.it, sub: p.zh, badge: '意语女声 · 核心句', lang: 'it', tts: p.tts, moduleId: m.id, kind: 'phrase' }));
  }
  function lineQueueItems(m, lines) {
    return lines.map(l => ({
      audio: l.audio, title: l.it, sub: `${l.speaker}：${l.zh}`, badge: l.role === 'staff' ? '意语女声 · 店员' : '意语男声 · 对方 / 同事',
      lang: 'it', tts: l.tts, moduleId: m.id, kind: 'line', role: l.role,
    }));
  }
  function singleVocabItem(m, it) {
    if (it.kind === 'qa') return { audio: it.audio, title: it.it, sub: it.zh, badge: '意语女声 · 提问', lang: 'it', tts: it.tts, moduleId: m.id, kind: 'qa' };
    return { audio: it.audio, title: it.it, sub: it.zh, badge: '意语女声 · 词汇', lang: 'it', tts: it.tts, moduleId: m.id, kind: 'vocab' };
  }
  function singleLineItem(m, l) {
    return { audio: l.audio, title: l.it, sub: `${l.speaker}：${l.zh}`, badge: l.role === 'staff' ? '意语女声 · 店员' : '意语男声 · 对方 / 同事', lang: 'it', tts: l.tts, moduleId: m.id, kind: 'line', role: l.role };
  }

  /* ==========================================================================
     routing
     ========================================================================== */
  const TAB_KEYS = ['vocab', 'dialogue', 'pron', 'grammar', 'task', 'quiz'];

  function parseHash() {
    const raw = (location.hash || '#/home').replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean);
    if (!parts.length || parts[0] === 'home') return { name: 'home' };
    if (parts[0] === 'modules') return { name: 'modules' };
    if (parts[0] === 'module' && parts[1]) {
      const mid = Number(parts[1]);
      if (!MOD_BY_ID.has(mid)) return { name: 'modules' };
      const tab = TAB_KEYS.includes(parts[2]) ? parts[2] : 'vocab';
      return { name: 'module', mid, tab };
    }
    if (['practice', 'progress', 'settings'].includes(parts[0])) return { name: parts[0] };
    return { name: 'home' };
  }
  function routeKey(r) { return r.name === 'module' ? `module:${r.mid}:${r.tab}` : r.name; }
  function navigate(hash) { if (location.hash === hash) { onRoute(); } else location.hash = hash; }

  function onRoute() {
    cancelRecording();
    if (state.rec.recorder && state.rec.recorder.state === 'recording') { /* handled by cancel */ }
    const prev = state.route;
    const next = parseHash();
    state.route = next;
    if (next.name === 'module') Store.setModuleVisited(next.mid);
    closeSearch();
    closeSidebar();
    Player.toggleQueue(false);
    const animate = routeKey(prev) !== routeKey(next);
    render({ animate });
    if (animate) window.scrollTo({ top: 0, behavior: 'auto' });
    else if (next.name === 'module' && prev.name === 'module' && prev.mid === next.mid) {
      const tabs = $('.tabs-wrap');
      if (tabs) window.scrollTo({ top: Math.max(0, tabs.getBoundingClientRect().top + window.scrollY - 78), behavior: 'smooth' });
    }
    state.prevRouteKey = routeKey(next);
  }

  /* ==========================================================================
     header / sidebar meta
     ========================================================================== */
  const PAGE_META = {
    home: ['今日学习', 'Dai il buongiorno giusto a ogni cliente.'],
    modules: ['课程中心', '28 个真实工作场景，按你的节奏学。'],
    practice: ['每日一练', 'Piccolo e spesso: 每天一点，记得更牢。'],
    progress: ['学习记录', 'Ogni giorno conta. 看见自己的积累。'],
    settings: ['学习设置', 'Voce, promemoria e obiettivi su di te.'],
  };

  function updateChrome() {
    const r = state.route;
    let title = PAGE_META[r.name]?.[0] || '今日学习', sub = PAGE_META[r.name]?.[1] || '';
    if (r.name === 'module') {
      const m = MOD_BY_ID.get(r.mid);
      title = `板块 ${String(m.id).padStart(2, '0')} · ${m.title}`;
      sub = `${m.titleIt} · ${STAGE_BY_ID.get(m.stage).name}`;
    }
    $('#pageTitle').textContent = title;
    $('#pageSubtitle').textContent = sub;
    const navKey = r.name === 'module' ? 'modules' : r.name;
    $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === navKey));
    $$('[data-mnav]').forEach(a => a.classList.toggle('active', a.dataset.mnav === navKey));
    const today = Store.today(), d = DU.parse(today);
    $('#dateChip').textContent = `${d.getMonth() + 1} 月 ${d.getDate()} 日 · 周${DU.weekdayShort(today)}`;
    // sidebar streak
    const st = Store.streak(), checked = Store.hasCheckedIn();
    const strip = Store.weekStrip();
    $('#sideStreak').innerHTML = `
      <div class="ss-top">${ICON('flame')}<span>连续学习</span></div>
      <div class="ss-num"><strong>${st.current}</strong><span>天 · 最长 ${st.longest} 天</span></div>
      <div class="ss-week">${strip.map(d => `<i class="${d.done ? 'on' : ''} ${d.today && !d.done ? 'today' : ''}"></i>`).join('')}</div>
      ${checked
        ? `<button class="ss-btn done" disabled>${ICON('check', 'ic-sm')} 今日已打卡</button>`
        : `<button class="ss-btn" data-action="checkin">${ICON('check', 'ic-sm')} 今日打卡</button>`}
      <div class="ss-hint">${checked ? `已连续 ${st.current} 天，明天见` : '打卡记录今天的学习'}</div>`;
    const wrongN = Store.wrongList().length;
    $('#sideWrongDot').hidden = wrongN === 0;
    $('#sideModuleCount').textContent = `${Store.overall().done}/28`;
    $('#topBell').classList.toggle('has-reminder', shouldShowReminderBanner());
    $('#bellDot').hidden = !shouldShowReminderBanner();
  }

  /* ==========================================================================
     reminder helpers
     ========================================================================== */
  function reminderDue() {
    const s = Store.state.settings;
    if (!s.reminderOn || Store.hasCheckedIn()) return false;
    if (Store.state.snoozeDate === Store.today()) return false;
    const now = new Date();
    const [h, m] = (s.reminderTime || '20:00').split(':').map(Number);
    return now.getHours() * 60 + now.getMinutes() >= h * 60 + (m || 0);
  }
  function shouldShowReminderBanner() { return reminderDue(); }
  function reminderBannerHTML() {
    if (!reminderDue()) return '';
    return `<div class="reminder-banner">${ICON('bell')}<span>今日学习提醒：还差一次打卡，花 10 分钟复习几个表达吧。</span><button class="btn btn-sm btn-soft" data-action="checkin">现在打卡</button><button class="btn btn-sm btn-ghost" data-action="dismiss-reminder">稍后</button></div>`;
  }
  function sendReminderNotification(test = false) {
    const title = '唯意课堂 · 今日学习提醒';
    const body = test ? '通知已开启，之后每天这个时间会提醒你学意大利语。' : '今天的职业意大利语还没打卡，花 10 分钟复习一组表达吧。';
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        const n = new Notification(title, { body, tag: 'yijiang-reminder' });
        n.onclick = () => { window.focus(); location.hash = '#/home'; };
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }
  function requestNotify() {
    if (!('Notification' in window)) { toast('当前浏览器不支持桌面通知，仍会显示站内提醒', 'info'); return Promise.resolve('unsupported'); }
    if (Notification.permission === 'granted') { toast('浏览器通知已开启', 'check'); return Promise.resolve('granted'); }
    if (Notification.permission === 'denied') { toast('浏览器已拒绝通知，请在地址栏权限设置中重新允许', 'alert'); return Promise.resolve('denied'); }
    return Notification.requestPermission().then(p => {
      if (p === 'granted') toast('浏览器通知已开启', 'check'); else toast('未开启桌面通知，站内提醒仍有效', 'info');
      return p;
    });
  }
  function startReminderLoop() {
    clearInterval(state.reminderTimer);
    state.reminderTimer = setInterval(() => {
      const s = Store.state.settings;
      if (!s.reminderOn || Store.hasCheckedIn()) return;
      if (Store.state.lastReminderDate === Store.today()) return;
      const now = new Date();
      const hm = `${DU.pad(now.getHours())}:${DU.pad(now.getMinutes())}`;
      if (hm === s.reminderTime) {
        Store.state.lastReminderDate = Store.today(); Store.save();
        const sent = sendReminderNotification(false);
        toast(sent ? '到学习时间啦，已发送提醒' : '到学习时间啦，今天还没打卡哦', 'flame');
        updateChrome();
        if (state.route.name === 'home') render({ animate: false });
      }
    }, 20000);
  }
  function downloadFile(filename, content, mime = 'application/json') {
    const blob = new Blob([content], { type: mime + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function downloadICS() {
    const time = (Store.state.settings.reminderTime || '20:00').replace(':', '');
    const d = new Date(); const pad = DU.pad;
    const dt = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${time}00`;
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Weiyi Salon Italiano//Study Reminder//CN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', `UID:yijiang-${Date.now()}@local`, `DTSTAMP:${dt}`, `DTSTART:${dt}`, 'RRULE:FREQ=DAILY', 'SUMMARY:唯意课堂 · 职业意大利语学习', 'DESCRIPTION:打开工作台，完成 10 分钟学习并打卡。', 'BEGIN:VALARM', 'TRIGGER:-PT0M', 'ACTION:DISPLAY', 'DESCRIPTION:唯意课堂学习提醒', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    downloadFile('weiyi-reminder.ics', ics, 'text/calendar');
    toast('已下载日历提醒，导入手机日历即可每天重复', 'check');
  }

  /* ==========================================================================
     recording helpers
     ========================================================================== */
  function cleanupRecording() {
    if (state.rec.stream) { try { state.rec.stream.getTracks().forEach(t => t.stop()); } catch (e) {} }
    clearInterval(state.rec.timer);
    state.rec.recorder = null; state.rec.stream = null; state.rec.chunks = []; state.rec.key = null; state.rec.timer = null; state.rec.discard = false;
  }
  function cancelRecording() {
    const r = state.rec;
    if (r.recorder && r.recorder.state === 'recording') {
      r.discard = true;
      try { r.recorder.stop(); } catch (e) { cleanupRecording(); }
    } else if (r.key) cleanupRecording();
  }
  async function toggleRecord(mid, pid) {
    const key = `${mid}:${pid}`;
    const r = state.rec;
    if (r.key === key && r.recorder && r.recorder.state === 'recording') { try { r.recorder.stop(); } catch (e) { cleanupRecording(); } return; }
    if (r.recorder && r.recorder.state === 'recording') { r.discard = true; try { r.recorder.stop(); } catch (e) {} }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('当前打开方式不支持录音，请用 Chrome / Edge 打开，或直接点「完成跟读」', 'alert'); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(t => { try { return MediaRecorder.isTypeSupported(t); } catch (e) { return false; } }) || '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      r.recorder = recorder; r.stream = stream; r.chunks = []; r.key = key; r.startTs = Date.now(); r.discard = false; r.mime = mime;
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) r.chunks.push(e.data); };
      recorder.onstop = () => {
        const discard = r.discard;
        const chunks = r.chunks.slice();
        const type = (r.recorder && r.recorder.mimeType) || r.mime || 'audio/webm';
        cleanupRecording();
        if (discard || !chunks.length) { if (state.route.name === 'module') render({ animate: false }); return; }
        const blob = new Blob(chunks, { type });
        if (state.recordings[key] && state.recordings[key].url) { try { URL.revokeObjectURL(state.recordings[key].url); } catch (e) {} }
        state.recordings[key] = { url: URL.createObjectURL(blob), ts: Date.now(), size: blob.size };
        const rec = Store.ensureModule(mid);
        if (!rec.pron.includes(pid)) Store.toggle('pron', mid, pid);
        toast('录音完成，已标记这句跟读', 'check');
        if (state.route.name === 'module') render({ animate: false });
      };
      recorder.start();
      r.timer = setInterval(() => {
        const el = $('#recTimer');
        const sec = Math.floor((Date.now() - r.startTs) / 1000);
        if (el) el.textContent = DU.mmss(sec);
        if (sec >= 60 && r.recorder && r.recorder.state === 'recording') { try { r.recorder.stop(); } catch (e) {} }
      }, 250);
      if (state.route.name === 'module') render({ animate: false });
      toast('开始录音，最长 60 秒', 'info');
    } catch (err) {
      cleanupRecording();
      toast('无法使用麦克风：请允许麦克风权限后重试（或直接点「完成跟读」）', 'alert');
    }
  }

  /* ==========================================================================
     Dashboard view
     ========================================================================== */
  const QUOTE_FINDS = [
    'Non Le prometto quello che poi non tengo',
    'Prima La ascolto fino in fondo',
    'Chiamo subito il 118',
    'Questa è la lista prezzi',
    'Verifico subito con il titolare',
    'La ringraziamo per la sua recensione',
    'Buongiorno, ha un appuntamento?',
    'Prima del primo colore',
  ];
  let DAILY_QUOTES = null;
  function getDailyQuote() {
    if (!DAILY_QUOTES) {
      DAILY_QUOTES = [];
      for (const sub of QUOTE_FINDS) {
        for (const m of MODULES) {
          const p = m.phrases.find(x => x.it.includes(sub));
          if (p) { DAILY_QUOTES.push({ m, p }); break; }
        }
      }
      if (!DAILY_QUOTES.length) DAILY_QUOTES.push({ m: MODULES[0], p: MODULES[0].phrases[0] });
    }
    const today = Store.today(); const d = DU.parse(today);
    const doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
    return DAILY_QUOTES[doy % DAILY_QUOTES.length];
  }

  function viewDashboard() {
    const act = Store.todayActivity();
    const todayMin = Math.floor((act.seconds || 0) / 60);
    const goal = Store.state.settings.dailyGoal || 20;
    const rec = Store.recommendedModule();
    const rp = Store.moduleProgress(rec.id);
    const sug = Store.nextSuggestion(rec.id);
    const recStarted = rp.pct > 0 || (Store.rec(rec.id)?.viewed);
    const ctaTab = sug.tab;
    const st = Store.streak();
    const o = Store.overall();
    const acc = Store.accuracy();
    const tasks = Store.dailyTasks();
    const tasksDone = tasks.filter(t => t.done).length;
    const week = Store.weekStrip();
    const totalSec = Store.totalSeconds();
    const checked = Store.hasCheckedIn();
    const stages = Store.stageStats();
    const quote = getDailyQuote();
    const wrongN = Store.wrongList().length;
    const streakNow = st.current;
    const greeting = DU.greeting();
    const uname = (Store.state.name || '').trim();
    const date = DU.parse(Store.today());
    const weeksCN = ['日', '一', '二', '三', '四', '五', '六'][date.getDay()];

    return `
    ${reminderBannerHTML()}
    <div class="greeting">
      <div>
        <h2><em>${greeting}${uname ? ',' : ''}</em>${uname ? esc(uname) + ' ' : ''}👋</h2>
        <p>${date.getMonth() + 1} 月 ${date.getDate()} 日，星期${weeksCN} · ${checked ? '今天已打卡，保持这个节奏。' : '今天也把意大利语说顺一点。'}</p>
      </div>
      <div class="greeting-meta">
        <span class="chip chip-line">${ICON('calendar', 'ic-sm')} 学习第 ${Math.max(1, DU.diff(Store.today(), DU.key(new Date(Store.state.createdAt || Date.now()))) + 1)} 天</span>
        <span class="chip chip-gold">${ICON('flame', 'ic-sm')} 连续 ${streakNow} 天</span>
      </div>
    </div>

    <div class="hero-grid">
      <section class="hero-card" data-stage="${rec.stage}">
        <div class="hero-ring"></div>
        <div class="hero-watermark">${String(rec.id).padStart(2, '0')}</div>
        <div class="hero-top">
          <span class="eyebrow on-dark">${ICON('sparkles')} Oggi · 今日推荐</span>
          <span class="hero-day">${recStarted ? '继续上次进度' : '从第 1 步开始'}</span>
        </div>
        <div class="hero-body">
          <div class="hero-route"><b>${String(rec.id).padStart(2, '0')}</b> 板块 ${String(rec.id).padStart(2, '0')} · ${STAGE_BY_ID.get(rec.stage).name} · ${rec.theme}</div>
          <h2>${esc(rec.title)}<span class="it">${esc(rec.titleIt)}</span></h2>
          <p class="hero-desc"><strong>下一步：</strong>${esc(sug.title)}。${esc(sug.text)}</p>
          <div class="hero-chips">
            <span>${ICON('book')} ${rec.difficulty} 难度</span>
            <span>${ICON('clock')} 约 ${rec.minutes} 分钟</span>
            <span>${ICON('target')} 当前进度 ${rp.pct}%</span>
            <span>${ICON('headphones')} 意语女声 + 男声角色配音</span>
          </div>
        </div>
        <div class="hero-actions">
          <a class="btn btn-primary btn-lg" href="#/module/${rec.id}/${ctaTab}">${recStarted ? '继续学习' : '开始学习'} ${ICON('arrow-right')}</a>
          <button class="btn btn-ghost" data-action="play-module-all" data-mid="${rec.id}">${ICON('headphones')} 全局播放本模块</button>
        </div>
        <div class="hero-foot">
          <div class="hero-steps">${tasks.map(t => `<i class="${t.done ? 'done' : ''}"></i>`).join('')}</div>
          <small>今日任务 ${tasksDone}/${tasks.length} · 打卡后进度会自动保存在本机</small>
        </div>
      </section>

      <section class="card checkin-card">
        <div class="ci-head">
          <div><h3>每日打卡</h3><p>${DU.weekdayIt(Store.today()).replace(/^./, c => c.toUpperCase())} · 小步快跑，比偶尔猛学更有效</p></div>
          <div class="ci-flame">${ICON('flame')}</div>
        </div>
        <div class="ci-week">
          ${week.map(d => `<div class="ci-day ${d.done ? 'done' : ''} ${d.today ? 'today' : ''}" title="${d.key}${d.done ? ' 已打卡' : ''}"><span>${d.label}</span><b>${d.done ? ICON('check') : (d.today && !d.done ? d.day : d.day)}</b></div>`).join('')}
        </div>
        <div class="ci-main">
          <div class="ci-big"><strong>${streakNow}</strong><span>天<br>连续学习</span></div>
          <div class="ci-goal">
            <div class="row"><span>今日学习 <b data-live-minutes>${todayMin}</b> 分钟</span><span>目标 ${goal} 分钟</span></div>
            <div class="progress gold"><i data-live-goal style="width:${clamp(todayMin / goal * 100, 0, 100)}%"></i></div>
          </div>
        </div>
        ${checked
          ? `<button class="ci-btn done" disabled>${ICON('check-circle')} 今日已打卡 · 连续 ${streakNow} 天</button>`
          : `<button class="ci-btn" data-action="checkin">${ICON('check-circle')} 今日打卡${streakNow > 0 ? ` · 延续第 ${streakNow + 1} 天` : ' · 从今天开始'}</button>`}
        <div class="ci-foot">${checked ? `打卡时间 ${Store.state.checkins[Store.today()] ? DU.clock(Store.state.checkins[Store.today()].ts) : ''} · 最长连续 ${st.longest} 天` : '打卡即记录今天的学习，哪怕只学了 5 分钟'}</div>
      </section>
    </div>

    <div class="stat-grid">
      <div class="card stat-card"><div class="stat-icon terra">${ICON('book')}</div><div class="stat-meta"><span>已学板块</span><strong>${o.done}<small>/ 28</small></strong><em>已开始 ${o.started} 个 · 总体 ${o.pct}%</em></div></div>
      <div class="card stat-card"><div class="stat-icon olive">${ICON('clock')}</div><div class="stat-meta"><span>累计学习</span><strong>${totalSec >= 3600 ? (totalSec / 3600).toFixed(1) + '<small>小时</small>' : Math.round(totalSec / 60) + '<small>分钟</small>'}</strong><em>今日 ${todayMin} 分钟</em></div></div>
      <div class="card stat-card"><div class="stat-icon gold">${ICON('target')}</div><div class="stat-meta"><span>小测正确率</span><strong>${acc.total ? acc.pct + '<small>%</small>' : '—'}</strong><em>${acc.total ? `共答对 ${acc.correct}/${acc.total} 题` : '还没有小测记录'}</em></div></div>
      <div class="card stat-card"><div class="stat-icon teal">${ICON('flame')}</div><div class="stat-meta"><span>连续打卡</span><strong>${streakNow}<small>天</small></strong><em>最长连续 ${st.longest} 天 · 累计 ${Store.totalCheckins()} 天</em></div></div>
    </div>

    <div class="dash-grid">
      <div>
        <section class="card today-panel">
          <div class="today-head"><h3>${ICON('check-circle')} 今日任务</h3><span class="count">${tasksDone}/${tasks.length} 已完成</span></div>
          <div class="today-progress"><div class="progress olive"><i style="width:${tasksDone / tasks.length * 100}%"></i></div><span>${tasksDone === tasks.length ? '全部完成，记得打卡' : `还差 ${tasks.length - tasksDone} 项`}</span></div>
          <div class="task-list">
            ${tasks.map(t => `<div class="task-row ${t.done ? 'done' : ''}">
              <span class="task-check">${ICON('check')}</span>
              <div class="task-main"><strong>${t.title}</strong><span>${t.desc}${t.total > 1 && !t.done ? `（${t.progress}/${t.total}）` : ''}</span></div>
              ${t.done ? `<span class="chip chip-success">${ICON('check', 'ic-sm')} 已完成</span>` : `<a class="btn btn-sm btn-soft" href="${t.href}">${t.cta} ${ICON('arrow-right')}</a>`}
            </div>`).join('')}
          </div>
        </section>

        <section class="card quote-card">
          <div class="quote-head"><span class="eyebrow">${ICON('message')} Frase del giorno · 每日一句</span><span class="chip chip-terra">${ICON('headphones', 'ic-sm')} 女声示范</span></div>
          <div class="quote-it">“${esc(quote.p.it)}”</div>
          <div class="quote-zh">${esc(quote.p.zh)}</div>
          <div class="quote-foot">
            ${playButtonHTML('phrase', quote.m.id, quote.p.id)}
            <span class="src">出自 <a href="#/module/${quote.m.id}/vocab" style="text-decoration:underline;text-underline-offset:3px">板块 ${String(quote.m.id).padStart(2, '0')} · ${esc(quote.m.title)}</a></span>
          </div>
        </section>
      </div>

      <div class="side-stack">
        <section class="card mini-panel">
          <h4>${ICON('bulb')} 今天怎么学最省力</h4>
          <p class="mp-sub" style="margin-top:8px;line-height:1.75">先听 1 遍词汇连播，把已经会说的点「掌握」；再打开一段情景对话跟读；最后用 6 道小测收尾。三步做完，打卡就稳了。</p>
          <div style="margin-top:13px;display:flex;gap:8px;flex-wrap:wrap">
            <a class="btn btn-sm btn-dark" href="#/module/${rec.id}/vocab">${ICON('book')} 去学板块 ${String(rec.id).padStart(2, '0')}</a>
            <a class="btn btn-sm btn-outline" href="#/practice">${ICON('target')} 每日一练</a>
          </div>
        </section>
        ${wrongN > 0 ? `<section class="card mini-panel">
          <h4>${ICON('alert')} 错题本待消化 <span class="chip chip-danger" style="margin-left:auto">${wrongN}</span></h4>
          <p class="mp-sub" style="margin-top:6px">小测答错的表达会收进错题本，重练答对后自动移除。</p>
          <div style="margin-top:11px"><a class="btn btn-sm btn-soft" href="#/practice">${ICON('target')} 去重练错题 ${ICON('arrow-right')}</a></div>
        </section>` : `<section class="card mini-panel">
          <h4>${ICON('headphones')} 配音阵容</h4>
          <p class="mp-sub" style="margin-top:6px;line-height:1.75">意大利女声 <b>Elsa</b> 负责店员与主讲，意大利男声 <b>Diego</b> 负责客人、同事与老板；中文导学配晓晓（女）与云希（男）。</p>
          <div style="margin-top:11px"><a class="btn btn-sm btn-outline" href="#/settings">${ICON('volume')} 试听音色</a></div>
        </section>`}
      </div>
    </div>

    <div class="section-title-row"><h3>${ICON('book')} 学习路径</h3><span class="link-more" data-action="go-stage" data-stage="all">查看全部 28 个板块 ${ICON('arrow-right')}</span></div>
    <div class="path-grid">
      ${stages.map((s, i) => `<div class="card path-card" data-stage="${s.id}" data-action="go-stage" data-stage-id="${s.id}" role="button" tabindex="0">
        <div class="path-top"><span class="path-num">0${i + 1}</span><span class="chip" style="${STAGE_CHIP_STYLE.replace('var(--stage-soft)', '#fff').replace('var(--stage)', 'var(--stage)')}">${s.done}/${s.total} 完成</span></div>
        <h4>${esc(s.name)}</h4><div class="p-it">${esc(s.it)}</div>
        <p>${esc(s.desc)}</p>
        <div class="path-dots">${s.modules.map(x => `<i class="${x.done ? 'done' : ''}" title="板块 ${x.id} · ${x.pct}%"></i>`).join('')}</div>
        <div class="path-prog"><div class="progress"><i style="width:${s.pct}%"></i></div><span>${s.pct}%</span></div>
      </div>`).join('')}
    </div>`;
  }

  /* ==========================================================================
     Modules list view
     ========================================================================== */
  function filteredModules() {
    const f = state.filters; const q = (f.q || '').trim().toLowerCase();
    return MODULES.filter(m => {
      if (f.stage !== 'all' && m.stage !== f.stage) return false;
      if (f.theme !== 'all' && m.theme !== f.theme) return false;
      if (f.diff !== 'all' && m.difficulty !== f.diff) return false;
      if (f.status !== 'all' && Store.moduleStatus(m.id).key !== f.status) return false;
      if (!q) return true;
      const hay = [m.title, m.titleIt, m.theme, STAGE_BY_ID.get(m.stage).name, m.summary, ...m.objectives, ...allItems(m).flatMap(i => [i.it, i.zh]), ...m.phrases.flatMap(p => [p.it, p.zh])].join(' ').toLowerCase();
      return q.split(/\s+/).every(w => hay.includes(w));
    });
  }
  function moduleCardHTML(m) {
    const p = Store.moduleProgress(m.id), st = Store.moduleStatus(m.id), sug = Store.nextSuggestion(m.id), stage = STAGE_BY_ID.get(m.stage);
    const chipCls = st.key === 'done' ? 'chip-success' : st.key === 'doing' ? 'chip-gold' : 'chip-line';
    return `<a class="mod-card" data-stage="${m.stage}" href="#/module/${m.id}/vocab">
      <div class="mod-top">
        <div class="mod-id"><span class="mod-num">${String(m.id).padStart(2, '0')}</span><span class="mod-stage">${esc(stage.name)}</span></div>
        <span class="chip ${chipCls}">${st.key === 'done' ? ICON('check', 'ic-sm') : ''}${st.label}</span>
      </div>
      <h3>${esc(m.title)}</h3>
      <div class="m-it">${esc(m.titleIt)}</div>
      <div class="mod-obj">${esc(m.objectives[0])}</div>
      <div class="mod-meta">
        <span class="chip">${ICON('book', 'ic-sm')} ${allItems(m).length} 表达</span>
        <span class="chip">${ICON('message', 'ic-sm')} ${m.dialogues.length} 对话</span>
        <span class="chip">${ICON('clock', 'ic-sm')} ${m.minutes} 分钟</span>
        <span class="chip chip-terra">${m.difficulty}</span>
        <span class="chip">${esc(m.theme)}</span>
      </div>
      <div class="mod-progress">
        <div class="row"><span>${p.counts.vocabDone}/${p.counts.vocabTotal} 表达 · ${p.counts.dlgDone}/${p.counts.dlgTotal} 对话 · 小测 ${p.counts.quizBest || '—'}</span><b>${p.pct}%</b></div>
        <div class="progress"><i style="width:${p.pct}%"></i></div>
      </div>
      <div class="mod-foot"><span class="next-hint">${p.complete ? '已通关，可随时复习' : esc(sug.title)}</span><span class="go">${st.key === 'new' ? '开始学习' : p.complete ? '复习' : '继续学习'} ${ICON('arrow-right')}</span></div>
    </a>`;
  }
  function moduleGridInner() {
    const list = filteredModules();
    if (!list.length) return `<div class="empty-state"><div class="big-ic">${ICON('search', 'ic-lg')}</div><h4>没有找到符合条件的板块</h4><p>换一个关键词，或清除筛选条件再看看。</p><div style="margin-top:14px"><button class="btn btn-sm btn-outline" data-action="reset-filters">清除全部筛选</button></div></div>`;
    return list.map(moduleCardHTML).join('');
  }
  function moduleResultMeta() {
    const list = filteredModules(); const f = state.filters;
    const active = [f.stage !== 'all' && STAGE_BY_ID.get(f.stage)?.name, f.theme !== 'all' && f.theme, f.diff !== 'all' && f.diff, f.status !== 'all' && ({ new: '未开始', doing: '学习中', done: '已完成' }[f.status]), f.q && `“${f.q}”`].filter(Boolean);
    return `<span>共找到 <b>${list.length}</b> 个板块${active.length ? ` · 筛选：${esc(active.join(' / '))}` : ''}</span><span>按板块编号排序</span>`;
  }
  function paintModuleGrid() {
    const grid = $('#moduleGrid'); if (!grid) return;
    grid.innerHTML = moduleGridInner();
    const meta = $('#moduleResultMeta'); if (meta) meta.innerHTML = moduleResultMeta();
    $$('.fchip[data-key]').forEach(c => c.classList.toggle('on', state.filters[c.dataset.key] === c.dataset.value));
    const reset = $('#filterResetBtn'); if (reset) reset.hidden = !hasActiveFilters();
    const search = $('#modFilterSearch'); if (search && search.value !== state.filters.q) search.value = state.filters.q;
  }
  function hasActiveFilters() { const f = state.filters; return f.q || f.stage !== 'all' || f.theme !== 'all' || f.diff !== 'all' || f.status !== 'all'; }

  function viewModules() {
    const f = state.filters;
    const stageCount = id => MODULES.filter(m => m.stage === id).length;
    return `
    <div class="page-head">
      <div><h2>课程中心 <span class="it-sub">· I 28 moduli</span></h2><p class="lead">按真实工作动线整理的 28 个板块。可以按学习阶段、主题、难度或完成状态筛选，找到今天最该学的那一块。</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn btn-outline" href="#/progress">${ICON('chart')} 查看学习记录</a></div>
    </div>
    <div class="card filter-panel">
      <div class="filter-row">
        <span class="filter-label">阶段</span>
        <button class="fchip ${f.stage === 'all' ? 'on terra' : ''}" data-action="filter" data-key="stage" data-value="all">全部 <small>28</small></button>
        ${C.stages.map(s => `<button class="fchip ${f.stage === s.id ? 'on terra' : ''}" data-action="filter" data-key="stage" data-value="${s.id}">${esc(s.name)} <small>${stageCount(s.id)}</small></button>`).join('')}
        <div class="filter-search">${ICON('search')}<input id="modFilterSearch" type="search" placeholder="搜索板块 / 表达 / 场景…" value="${esc(f.q)}" autocomplete="off" aria-label="筛选板块"></div>
      </div>
      <div class="filter-row">
        <span class="filter-label">筛选</span>
        <select class="filter-select" id="filterTheme" aria-label="按主题筛选">
          <option value="all">全部主题</option>${C.themes.map(t => `<option value="${esc(t)}" ${f.theme === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
        <span style="width:4px"></span>
        ${['all', 'A1', 'A2', 'B1'].map(d => `<button class="fchip ${f.diff === d ? 'on' : ''}" data-action="filter" data-key="diff" data-value="${d}">${d === 'all' ? '全部难度' : d}</button>`).join('')}
        <span style="width:4px"></span>
        ${[['all', '全部状态'], ['new', '未开始'], ['doing', '学习中'], ['done', '已完成']].map(([k, l]) => `<button class="fchip ${f.status === k ? 'on' : ''}" data-action="filter" data-key="status" data-value="${k}">${l}</button>`).join('')}
        <button class="filter-reset" id="filterResetBtn" data-action="reset-filters" ${hasActiveFilters() ? '' : 'hidden'}>清除筛选</button>
      </div>
    </div>
    <div class="result-meta" id="moduleResultMeta">${moduleResultMeta()}</div>
    <div class="module-grid" id="moduleGrid">${moduleGridInner()}</div>`;
  }

  /* ==========================================================================
     Module detail view
     ========================================================================== */
  function nextCardHTML(m) {
    const sug = Store.nextSuggestion(m.id);
    return `<div class="card next-card"><h4>${ICON('sparkles')} 下一步建议</h4><div class="next-text"><strong>${esc(sug.title)}。</strong>${esc(sug.text)}</div><a class="next-link" href="#/module/${m.id}/${sug.tab}">${esc(sug.cta)} ${ICON('arrow-right')}</a></div>`;
  }

  function tabsHTML(m, tab) {
    const p = Store.moduleProgress(m.id), c = p.counts;
    const tabs = [
      { k: 'vocab', label: '词汇表达', count: `${c.vocabDone}/${c.vocabTotal}`, done: p.parts.vocab >= 1 },
      { k: 'dialogue', label: '情景对话', count: `${c.dlgDone}/${c.dlgTotal}`, done: p.parts.dialogue >= 1 },
      { k: 'pron', label: '发音朗读', count: `${c.pronDone}/${c.pronTotal}`, done: p.parts.pron >= 1 },
      { k: 'grammar', label: '语法要点', count: `${c.gramDone}/${c.gramTotal}`, done: p.parts.grammar >= 1 },
      { k: 'task', label: '实战任务', count: `${c.taskDone}/${c.taskTotal}`, done: p.parts.task >= 1 },
      { k: 'quiz', label: '练习反馈', count: c.quizBest ? `${c.quizBest}分` : '未测', done: p.parts.quiz >= 1 },
    ];
    return `<div class="tabs-wrap" id="moduleTabs"><div class="tabs" role="tablist">${tabs.map(t => `<a class="tab ${tab === t.k ? 'active' : ''}" role="tab" aria-selected="${tab === t.k}" href="#/module/${m.id}/${t.k}">${t.label}<span class="tab-count">${t.count}</span>${t.done ? '<span class="tab-done" title="已完成"></span>' : ''}</a>`).join('')}</div></div>`;
  }

  function viewModule(m, tab) {
    const p = Store.moduleProgress(m.id), sug = Store.nextSuggestion(m.id), rec = Store.rec(m.id) || { seconds: 0 };
    const stage = STAGE_BY_ID.get(m.stage);
    const items = allItems(m);
    const doneCount = p.counts.vocabDone + p.counts.dlgDone + p.counts.pronDone + p.counts.gramDone + p.counts.taskDone;
    const totalCount = items.length + m.dialogues.length + p.counts.pronTotal + m.grammar.length + 1;
    let body = '';
    if (tab === 'vocab') body = vocabTabHTML(m, p);
    else if (tab === 'dialogue') body = dialogueTabHTML(m, p);
    else if (tab === 'pron') body = pronTabHTML(m, p);
    else if (tab === 'grammar') body = grammarTabHTML(m, p);
    else if (tab === 'task') body = taskTabHTML(m, p);
    else body = quizTabHTML(m, p);

    return `
    <a class="crumb" href="#/modules">${ICON('arrow-left')} 返回课程中心</a>
    <header class="card mod-header" data-stage="${m.stage}">
      <div class="mod-header-grid">
        <div>
          <div class="mod-chips">
            <span class="chip" style="${STAGE_CHIP_STYLE}">${esc(stage.name)}</span>
            <span class="chip">${esc(m.theme)}</span>
            <span class="chip chip-terra">${m.difficulty}</span>
            ${p.complete ? `<span class="chip chip-success">${ICON('check', 'ic-sm')} 已完成</span>` : p.pct > 0 ? `<span class="chip chip-gold">学习中</span>` : ''}
          </div>
          <h2 class="mod-title">${esc(m.title)}</h2>
          <div class="mod-title-it">${esc(m.titleIt)}</div>
          <p class="mod-desc">真实场景：${esc(m.dialogues[0]?.title || m.task.scene)}</p>
          <div class="mod-facts">
            <span>${ICON('clock')} 约 ${m.minutes} 分钟</span>
            <span>${ICON('book')} ${items.length} 个表达</span>
            <span>${ICON('message')} ${m.dialogues.length} 段对话 · ${p.counts.dlgTotal} 句</span>
            <span>${ICON('bulb')} ${m.grammar.length} 个语法点</span>
            <span>${ICON('target')} 1 个实战任务</span>
          </div>
          <div class="mod-actions">
            <button class="btn btn-primary" data-action="play-module-all" data-mid="${m.id}">${ICON('headphones')} 全局播放本模块</button>
            <button class="btn btn-outline" data-action="play-module-dialogue" data-mid="${m.id}">${ICON('message')} 对话连播</button>
            <a class="btn btn-soft" href="#/module/${m.id}/quiz">${ICON('target')} 开始小测</a>
          </div>
        </div>
        <div class="mod-side">
          <div class="ring-wrap">${progressRing(p.pct, 104, 9, '模块进度')}</div>
          <div class="side-mini">已完成 <b>${doneCount}</b> / ${totalCount} 项<br>累计学习 ${DU.minutesText((rec.seconds || 0) / 60)}</div>
        </div>
      </div>
    </header>

    <div class="obj-grid">
      <section class="card obj-card">
        <h4>${ICON('target')} 学完这一块，你能够</h4>
        <ol class="obj-list">${m.objectives.map((o, i) => `<li><b>${i + 1}</b><span>${esc(o)}</span></li>`).join('')}</ol>
      </section>
      ${nextCardHTML(m)}
    </div>

    ${tabsHTML(m, tab)}
    <div class="tab-pane" data-tab="${tab}">${body}</div>`;
  }

  /* ---------------- vocab tab ---------------- */
  function sectionAllMastered(m, s, rec) {
    return s.items.length > 0 && s.items.every(it => rec.vocab.includes(it.id));
  }

  function vocabTabHTML(m, p) {
    const rec = Store.rec(m.id) || { vocab: [] };
    const parts = [];
    for (const s of m.sections) {
      const phrases = m.phrases.filter(ph => ph.section === s.id);
      if (!s.items.length && !phrases.length && !s.intro.length) continue;
      const isAll = s.items.length > 0 && s.items.every(it => rec.vocab.includes(it.id));
      const isQA = s.items.length > 0 && s.items.every(it => it.kind === 'qa');
      const expanded = state.expandedSections.has(`${m.id}:${s.id}`);
      let shown = s.items;
      if (isQA && !expanded && s.items.length > 6) shown = s.items.slice(0, 6);
      let itemsHTML = '';
      if (isQA) {
        itemsHTML = shown.map((it, idx) => qaCardHTML(m, it, idx, rec)).join('') + (s.items.length > 6 ? `<div class="qa-more"><button class="btn btn-sm btn-outline" data-action="toggle-expand" data-mid="${m.id}" data-sec="${esc(s.id)}">${expanded ? '收起问答' : `展开全部 ${s.items.length} 条问答`} ${ICON('chevron-down')}</button></div>` : '');
      } else {
        itemsHTML = `<div class="vocab-list">${shown.map((it, idx) => vocabItemHTML(m, it, idx, rec)).join('')}</div>`;
      }
      const phrasesHTML = phrases.length ? `<div class="phrase-block">
        <div class="phrase-head">${ICON('sparkles')} 高频核心句 <span style="font-weight:500;letter-spacing:0;color:var(--faint)">· ${phrases.length} 句</span></div>
        <div class="phrase-list">${phrases.map((ph, pi) => `<div class="phrase-item" data-audio-row data-audio-path="${esc(ph.audio)}">
          <span class="p-num">${pi + 1}</span><div class="p-main"><div class="p-it">${esc(ph.it)}</div><div class="p-zh">${esc(ph.zh)}</div></div>
          ${playButtonHTML('phrase', m.id, ph.id, { cls: 'sm' })}
        </div>`).join('')}</div></div>` : '';
      const extraHTML = s.extraTables.map(t => `<div style="margin-top:12px;overflow-x:auto"><table class="ref-table"><thead><tr>${t.headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`).join('');
      const counts = [];
      if (s.items.length) counts.push(`${s.items.length} 个表达`);
      if (phrases.length) counts.push(`${phrases.length} 句核心句`);
      parts.push(`<section class="card sec-card" data-stage="${m.stage}" data-sec-id="${esc(s.id)}">
        <div class="sec-head">
          <div class="sec-head-left"><span class="sec-badge">${esc(s.id)}</span><div><h4>${esc(s.title)}</h4>${counts.length ? `<div class="sec-sub">${counts.join(' · ')}</div>` : ''}</div></div>
          <div class="sec-actions">
            ${s.items.length ? `<button class="btn btn-sm btn-outline" data-action="play-section" data-mid="${m.id}" data-sec="${esc(s.id)}">${ICON('headphones')} 连播本节</button>` : ''}
            ${!s.items.length && phrases.length ? `<button class="btn btn-sm btn-outline" data-action="play-sec-phrases" data-mid="${m.id}" data-sec="${esc(s.id)}">${ICON('headphones')} 连播核心句</button>` : ''}
            ${s.items.length ? `<button class="btn btn-sm ${isAll ? 'btn-soft' : 'btn-ghost'}" data-action="master-section" data-mid="${m.id}" data-sec="${esc(s.id)}">${ICON('check')} ${isAll ? '已全部掌握' : '全部掌握'}</button>` : ''}
          </div>
        </div>
        ${s.intro.length ? `<div class="sec-intro">${s.intro.map(t => `<p class="${/^⚠️|^⚠/.test(t) ? 'warn' : ''}">${esc(t)}</p>`).join('')}</div>` : ''}
        ${itemsHTML}${phrasesHTML}${extraHTML}
      </section>`);
    }
    const unmastered = p.counts.vocabTotal - p.counts.vocabDone;
    return `<div class="pane-bar">
      <div class="pane-title">共 <b>${p.counts.vocabTotal}</b> 个表达，已掌握 <b>${p.counts.vocabDone}</b> 个${unmastered ? `，还有 <b>${unmastered}</b> 个待掌握` : '，全部掌握啦 🎉'}</div>
      <div class="pane-actions">
        <button class="btn btn-sm btn-outline" data-action="play-vocab-all" data-mid="${m.id}">${ICON('headphones')} 连播全部表达</button>
      </div>
    </div>${parts.join('')}`;
  }

  function vocabItemHTML(m, it, idx, rec) {
    const mastered = rec.vocab.includes(it.id);
    return `<div class="vocab-item ${mastered ? 'mastered' : ''}" data-audio-row data-audio-path="${esc(it.audio)}">
      <span class="v-index">${String(idx + 1).padStart(2, '0')}</span>
      <div class="v-main">
        <div class="v-it">${esc(it.it)}</div>
        <div class="v-zh">${esc(it.zh)}</div>
        ${it.note ? `<div class="v-note">${ICON('bulb')}<span>${esc(it.note)}</span></div>` : ''}
      </div>
      <div class="v-ctrl">
        ${playButtonHTML('vocab', m.id, it.id, { cls: 'sm' })}
        <button class="master-btn ${mastered ? 'on' : ''}" data-action="toggle-vocab" data-mid="${m.id}" data-id="${esc(it.id)}">${ICON('check')}${mastered ? '已掌握' : '掌握'}</button>
      </div>
    </div>`;
  }
  function qaCardHTML(m, it, idx, rec) {
    const mastered = rec.vocab.includes(it.id);
    return `<div class="qa-card" data-audio-row data-audio-path="${esc(it.audio)}">
      <div class="qa-top"><span class="qa-topic">${esc(it.topic || '常见问题')}</span><span class="sec-sub">第 ${idx + 1} 问</span></div>
      <div class="qa-q">
        <div><div class="v-it">${esc(it.it)}</div><div class="v-zh">${esc(it.zh)}</div></div>
        <div class="v-ctrl">${playButtonHTML('vocab', m.id, it.id, { cls: 'sm' })}<button class="master-btn ${mastered ? 'on' : ''}" data-action="toggle-vocab" data-mid="${m.id}" data-id="${esc(it.id)}">${ICON('check')}${mastered ? '已掌握' : '掌握'}</button></div>
      </div>
      <div class="qa-answer" data-audio-row data-audio-path="${esc(it.answerAudio)}">
        <span class="qa-tag">答</span>
        <div class="a-main"><div class="a-it">${esc(it.answerIt)}</div><div class="a-zh">${esc(it.answerZh)}</div></div>
        <div class="v-ctrl">${playButtonHTML('qa-ans', m.id, it.id, { cls: 'sm' })}</div>
      </div>
    </div>`;
  }

  /* ---------------- dialogue tab ---------------- */
  function dialogueTabHTML(m, p) {
    const rec = Store.rec(m.id) || { dialogues: [] };
    const cards = m.dialogues.map((d, di) => {
      const done = rec.dialogues.includes(d.id);
      const hide = state.hideZh.has(d.id);
      return `<section class="card dialogue-card" data-dlg-id="${d.id}">
        <div class="dlg-head">
          <div class="dlg-title"><span class="dlg-badge">${String(di + 1).padStart(2, '0')}</span><div><h4>${esc(d.title)}</h4><p>${d.lines.length} 句 · 店员 / 主讲（女声） ↔ 客人 / 同事（男声）</p></div></div>
          <div class="dlg-actions">
            <button class="btn btn-sm btn-primary" data-action="play-dialogue" data-mid="${m.id}" data-dlg="${d.id}">${ICON('headphones')} 对话连播</button>
            <button class="btn btn-sm btn-outline" data-action="toggle-zh" data-dlg="${d.id}">${ICON(hide ? 'eye' : 'eye-off')} ${hide ? '显示中文' : '隐藏中文'}</button>
          </div>
        </div>
        <div class="dlg-lines ${hide ? 'hide-zh' : ''}">
          ${d.lines.map((l, li) => `<div class="dlg-line ${l.role === 'staff' ? 'staff' : 'other'} ${hide ? 'hide-zh' : ''}" data-audio-row data-audio-path="${esc(l.audio)}">
            <span class="dlg-avatar">${esc(l.speaker.slice(0, 1))}</span>
            <div class="dlg-main">
              <div class="dlg-speaker"><b>${esc(l.speaker)}</b><i>${l.role === 'staff' ? '店员 / 我方' : '对方 / 同事'}</i></div>
              <div class="dlg-it">${esc(l.it)}</div>
              <div class="dlg-zh">${esc(l.zh)}</div>
            </div>
            <div class="dlg-tools">${playButtonHTML('line', m.id, l.id, { cls: 'sm' })}</div>
          </div>`).join('')}
        </div>
        <div class="dlg-done-row">
          ${done ? `<span class="done-chip">${ICON('check-circle', 'ic-sm')} 已完成这段对话跟读</span><button class="btn btn-sm btn-ghost" data-action="toggle-dialogue" data-mid="${m.id}" data-dlg="${d.id}">取消完成</button>` : `<span class="hint">连播听两遍，再跟着读一遍；完成后计入模块进度 25%。</span><button class="btn btn-sm btn-olive" data-action="toggle-dialogue" data-mid="${m.id}" data-dlg="${d.id}">${ICON('check')} 完成跟读</button>`}
        </div>
      </section>`;
    }).join('');
    return `<div class="dlg-note">${ICON('volume')} <span><b>角色配音：</b>店员 / 主讲 = 意大利女声 Elsa，客人 / 同事 / 老板 = 意大利男声 Diego。对话连播会自动高亮并滚动到当前句。</span></div>${cards}`;
  }

  /* ---------------- pron tab ---------------- */
  function pronTabHTML(m, p) {
    const rec = Store.rec(m.id) || { pron: [] };
    const drills = Store.pronDrills(m);
    const cards = drills.map((ph, i) => {
      const key = `${m.id}:${ph.id}`;
      const done = rec.pron.includes(ph.id);
      const recording = state.rec.key === key && state.rec.recorder && state.rec.recorder.state === 'recording';
      const recItem = state.recordings[key];
      return `<section class="card drill-card ${done ? 'done' : ''}">
        <div class="drill-top">
          <span class="drill-num">${done ? ICON('check', 'ic-sm') : String(i + 1).padStart(2, '0')}</span>
          <div class="drill-main"><div class="drill-it">${esc(ph.it)}</div><div class="drill-zh">${esc(ph.zh)}</div></div>
        </div>
        <div class="drill-actions">
          <button class="btn btn-sm btn-primary" data-action="play-pron" data-mid="${m.id}" data-pid="${ph.id}" data-rate="1">${ICON('volume')} 常速示范</button>
          <button class="btn btn-sm btn-outline" data-action="play-pron" data-mid="${m.id}" data-pid="${ph.id}" data-rate="0.75">${ICON('volume')} 慢速 0.75×</button>
          <button class="btn btn-sm ${recording ? 'btn-primary rec-btn recording' : 'btn-outline rec-btn'}" data-action="toggle-record" data-mid="${m.id}" data-pid="${ph.id}">${ICON(recording ? 'stop' : 'mic')} ${recording ? '停止录音 <span id="recTimer">0:00</span>' : '录音跟读'}</button>
          ${recItem ? `<audio class="rec-audio" controls src="${recItem.url}" aria-label="我的录音"></audio><button class="btn btn-sm btn-ghost" data-action="delete-recording" data-key="${esc(key)}" title="删除录音">${ICON('trash')}</button>` : ''}
          <button class="btn btn-sm ${done ? 'btn-soft' : 'btn-outline'}" data-action="toggle-pron" data-mid="${m.id}" data-pid="${ph.id}">${ICON('check')} ${done ? '已完成跟读' : '完成跟读'}</button>
        </div>
      </section>`;
    }).join('');
    return `<div class="pane-bar"><div class="pane-title">跟读练习 <b>${p.counts.pronDone}/${p.counts.pronTotal}</b> 句 · 先听常速，再用慢速模仿，最后录一段对比</div></div>
    <section class="card pron-focus">
      <span class="eyebrow">${ICON('volume')} 本模块发音重点</span>
      <h4>${esc(m.pron.title)}</h4>
      <p>${esc(m.pron.text)}</p>
      <div class="pron-tags">${(m.pron.examples || []).map(e => `<span class="pron-tag">${esc(e)}</span>`).join('')}</div>
    </section>
    ${cards}
    <div class="rec-tip">${ICON('info')}<span>录音只保存在当前浏览器内存中，刷新页面即清除，不会上传到任何服务器。若无法使用麦克风，可直接点「完成跟读」自评。</span></div>`;
  }

  /* ---------------- grammar tab ---------------- */
  function grammarTabHTML(m, p) {
    const rec = Store.rec(m.id) || { grammar: [] };
    const cards = m.grammar.map((g, i) => {
      const read = rec.grammar.includes(i);
      return `<section class="card grammar-card ${read ? 'read' : ''}">
        <div class="grammar-head">
          <div class="grammar-title"><span class="g-num">${String(i + 1).padStart(2, '0')}</span><h4>${esc(g.title)}</h4></div>
          ${read ? `<span class="chip chip-success">${ICON('check', 'ic-sm')} 已读</span>` : `<span class="chip chip-line">未读</span>`}
        </div>
        <div class="grammar-formula">${esc(g.formula)}</div>
        <p class="grammar-explain">${esc(g.explain)}</p>
        <div class="g-examples">${g.examples.map(ex => `<div class="g-ex"><div class="it">${esc(ex[0])}</div><div class="zh">${esc(ex[1])}</div></div>`).join('')}</div>
        ${g.caution ? `<div class="g-caution">${ICON('alert')}<span><b>避坑提示：</b>${esc(g.caution)}</span></div>` : ''}
        <div class="grammar-foot"><button class="btn btn-sm ${read ? 'btn-soft' : 'btn-outline'}" data-action="toggle-grammar" data-mid="${m.id}" data-idx="${i}">${ICON('check')} ${read ? '已读 · 点击取消' : '标记已读'}</button></div>
      </section>`;
    }).join('');
    return `<div class="pane-bar"><div class="pane-title">共 <b>${m.grammar.length}</b> 个语法点，已读 <b>${p.counts.gramDone}</b> 个 · 每个语法点都配了工作场景例句</div></div>${cards}`;
  }

  /* ---------------- task tab ---------------- */
  function taskTabHTML(m, p) {
    const rec = Store.rec(m.id) || { tasks: [] };
    const t = m.task; const done = rec.tasks.includes(0);
    const steps = state.taskSteps[m.id] || [];
    const refs = (t.phraseIds || []).map(id => phraseById(m, id)).filter(Boolean);
    return `<div class="pane-bar"><div class="pane-title">把本模块的表达放进一次真实工作场景 · 已完成 <b>${p.counts.taskDone}/1</b></div></div>
    <section class="card task-card">
      <div class="task-head">
        <div><span class="task-tag">${ICON('target')} SCENARIO TASK · 职业场景任务</span><h4>${esc(t.title)}</h4></div>
        ${done ? `<span class="chip chip-success">${ICON('check-circle', 'ic-sm')} 已完成</span>` : `<span class="chip chip-gold">待完成</span>`}
      </div>
      <div class="task-scene">${ICON('message')}<span><b>场景：</b>${esc(t.scene)}</span></div>
      <div class="task-steps">
        ${t.steps.map((s, i) => `<button class="task-step ${(done || steps[i]) ? 'checked' : ''}" data-action="toggle-step" data-mid="${m.id}" data-idx="${i}"><span class="step-check">${ICON('check')}</span><span class="step-text">${esc(s)}</span></button>`).join('')}
      </div>
      ${refs.length ? `<div class="task-refs"><div class="task-refs-label">可用表达 · 点击试听</div><div class="phrase-list">${refs.map((ph, i) => `<div class="phrase-item" data-audio-row data-audio-path="${esc(ph.audio)}"><span class="p-num">${i + 1}</span><div class="p-main"><div class="p-it">${esc(ph.it)}</div><div class="p-zh">${esc(ph.zh)}</div></div>${playButtonHTML('phrase', m.id, ph.id, { cls: 'sm' })}</div>`).join('')}</div></div>` : ''}
      <div class="task-output">${ICON('award')}<span><b>完成标准：</b>${esc(t.output)}</span></div>
      <div class="task-foot">
        ${done ? `<div class="task-done-panel"><span class="td-ic">${ICON('check')}</span><div><strong>任务已完成</strong><span>进度已计入 · 建议再去做一次小测巩固</span></div></div>` : `<span class="hint" style="font-size:12.5px;color:var(--muted)">可以先勾选步骤自检，再点右侧按钮完成任务。</span>`}
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${done ? `<a class="btn btn-sm btn-soft" href="#/module/${m.id}/quiz">${ICON('target')} 去练习反馈</a><button class="btn btn-sm btn-outline" data-action="toggle-task" data-mid="${m.id}">取消完成</button>` : `<button class="btn btn-olive" data-action="toggle-task" data-mid="${m.id}">${ICON('check')} 完成任务 · 计入进度</button>`}
        </div>
      </div>
    </section>`;
  }

  /* ==========================================================================
     Quiz rendering & flow
     ========================================================================== */
  function isQuizVisible() {
    const r = state.route;
    if (r.name === 'practice') return Quiz.state.status === 'active' && ['daily', 'wrong'].includes(Quiz.state.mode);
    if (r.name === 'module' && r.tab === 'quiz') return Quiz.state.status === 'active' && Quiz.state.mode === 'module' && Quiz.state.mid === r.mid;
    return false;
  }

  function quizIntroHTML(m, p) {
    const rec = Store.rec(m.id) || { quizBest: 0, quizAttempts: 0 };
    const last = Store.state.history.find(h => h.mode === 'module' && h.mid === m.id);
    return `<div class="quiz-shell"><section class="card quiz-card">
      <div class="quiz-intro">
        <div class="quiz-badge"><strong>${m.quizCount || 6}</strong><span>题 · 约 5 分钟</span></div>
        <div>
          <span class="eyebrow">${ICON('target')} Verifica · 模块小测</span>
          <h3 style="margin-top:7px">测一测，这一块真的会了吗？</h3>
          <p>题目全部来自本模块的表达与例句。答错不会扣分，会带着正确答案和用法提示进错题本；60 分即算过关，计入模块进度。</p>
          <div class="quiz-type-chips"><span class="chip chip-terra">听音选意</span><span class="chip chip-olive">意译中</span><span class="chip chip-gold">中译意</span><span class="chip">4 选 1</span></div>
          <div class="quiz-stats">
            <div>最好成绩<b>${rec.quizBest ? rec.quizBest + ' 分' : '—'}</b></div>
            <div>已测次数<b>${rec.quizAttempts || 0} 次</b></div>
            <div>最近一次<b>${last ? last.score + ' 分' : '—'}</b></div>
          </div>
          <div class="quiz-start-row"><button class="btn btn-primary btn-lg" data-action="start-quiz" data-mid="${m.id}">${ICON('play')} ${rec.quizAttempts ? '再测一次' : '开始小测'}</button><span style="font-size:12px;color:var(--faint)">按 1–4 选答案，Enter 下一题</span></div>
        </div>
      </div>
    </section></div>`;
  }

  function quizQuestionHTML() {
    const s = Quiz.state, q = Quiz.current(); if (!q) return '';
    const answered = s.answered;
    const letters = ['A', 'B', 'C', 'D', 'E'];
    const isItOption = q.type === 'zh2it';
    let promptHTML = '';
    if (q.type === 'listening') {
      promptHTML = `<div class="quiz-prompt"><div class="q-hint">听录音，选出你听到的意思</div><div class="quiz-listen"><button class="play-btn lg" data-action="play-quiz-audio" aria-label="播放题目音频">${ICON('volume')}</button><div class="ql-text">点击左侧按钮播放。可以反复听，再作答。<br>${answered ? `原句：<span class="it" style="font-size:14px;color:var(--ink)">${esc(q.promptIt || '')}</span>` : '（作答后会显示原句与用法）'}</div></div></div>`;
    } else if (q.type === 'it2zh') {
      promptHTML = `<div class="quiz-prompt"><div class="q-it">${esc(q.promptIt)}</div><div class="q-hint">这句话是什么意思？</div></div>`;
    } else {
      promptHTML = `<div class="quiz-prompt"><div class="q-it" style="font-family:var(--font-sans);font-size:21px;font-weight:700">${esc(q.promptZh)}</div><div class="q-hint">选出最合适的意大利语说法</div></div>`;
    }
    const opts = q.options.map((o, i) => {
      let cls = 'quiz-opt';
      if (answered) {
        cls += ' disabled';
        if (o.correct) cls += ' correct';
        else if (i === s.selected) cls += ' wrong';
        else cls += ' dim';
      }
      return `<button class="${cls}" data-action="answer-quiz" data-idx="${i}" ${answered ? 'disabled' : ''}><span class="opt-key">${o.correct && answered ? ICON('check', 'ic-sm') : letters[i]}</span><span class="${isItOption ? 'opt-it' : ''}">${esc(o.text)}</span></button>`;
    }).join('');
    let feedback = '';
    if (answered) {
      const ok = s.details[s.details.length - 1]?.correct;
      feedback = `<div class="quiz-feedback ${ok ? 'ok' : 'no'}"><strong>${ICON(ok ? 'check-circle' : 'alert')} ${ok ? '回答正确 · Bravo!' : '再记一下 · 正确答案是「' + esc(q.correctText) + '」'}</strong><div class="fb-exp">${esc(q.explain)}</div></div>`;
    }
    const isLast = s.index === s.questions.length - 1;
    return `<div class="quiz-shell"><section class="card quiz-card">
      <div class="quiz-progress-row"><span>第 ${s.index + 1} / ${s.questions.length} 题</span><div class="progress"><i style="width:${(s.index + (answered ? 1 : 0.5)) / s.questions.length * 100}%"></i></div><span>${s.title}</span></div>
      <span class="quiz-qtype">${ICON(q.type === 'listening' ? 'volume' : 'edit')} ${q.typeLabel}</span>
      ${promptHTML}
      <div class="quiz-options">${opts}</div>
      ${feedback}
      <div class="quiz-foot"><span class="kbd-tip">按 1–4 选答案 · Enter ${isLast ? '查看结果' : '下一题'}</span><button class="btn ${answered ? 'btn-primary' : 'btn-outline'}" data-action="next-quiz" ${answered ? '' : 'disabled'}>${isLast ? '查看结果' : '下一题'} ${ICON('arrow-right')}</button></div>
    </section></div>`;
  }

  function quizResultHTML(opts = {}) {
    const s = Quiz.state; const score = s.score;
    const wrong = s.details.filter(d => !d.correct);
    const ring = progressRing(score, 132, 10, '得分');
    const headline = score >= 90 ? 'Bravissimo! 几乎全对' : score >= 75 ? 'Molto bene! 掌握得不错' : score >= 60 ? 'Bene! 已经过关' : 'Ripassa e riprova · 再巩固一下';
    const sub = score >= 60 ? '小测已过关，成绩已计入模块进度；错题已收进错题本，随时可以重练。' : '还没到 60 分，别急：先看下面的错题解析，再测一次通常就能过。';
    let actions = '';
    if (s.mode === 'module') {
      const m = MOD_BY_ID.get(s.mid);
      actions = `<button class="btn btn-primary" data-action="start-quiz" data-mid="${s.mid}">${ICON('reset')} 再测一次</button><a class="btn btn-outline" href="#/module/${s.mid}/vocab">${ICON('book')} 回去复习词汇</a><a class="btn btn-soft" href="#/practice">${ICON('target')} 去错题本</a>`;
    } else if (s.mode === 'daily') {
      actions = `<button class="btn btn-primary" data-action="start-daily">${ICON('reset')} 再练一次</button><a class="btn btn-outline" href="#/progress">${ICON('chart')} 查看学习记录</a>`;
    } else {
      actions = `<button class="btn btn-primary" data-action="start-wrong">${ICON('reset')} 重练剩余错题</button><a class="btn btn-outline" href="#/practice">${ICON('arrow-left')} 返回练习中心</a>`;
    }
    const review = wrong.length ? `<div class="res-review"><h5>${ICON('alert')} 错题回顾（${wrong.length} 题）</h5>${wrong.map(d => {
      const q = d.question || {};
      const prompt = q.type === 'listening' ? `听音题：${q.promptIt || ''}` : q.type === 'it2zh' ? q.promptIt : q.promptZh;
      return `<div class="res-wrong-item"><div class="rw-q">${esc(prompt || '')}</div><div class="rw-a">正确答案：${esc(d.correctText || '')}</div><div class="rw-exp">${esc(q.explain || '')}</div></div>`;
    }).join('')}</div>` : `<div class="res-review"><div class="task-done-panel" style="justify-content:center"><span class="td-ic">${ICON('trophy')}</span><div style="text-align:left"><strong>全部答对，太棒了！</strong><span>可以挑战更高分，或去学下一个板块。</span></div></div></div>`;
    return `<div class="quiz-shell"><section class="card quiz-card"><div class="quiz-result">
      <div class="res-ring">${ring}</div>
      <h3>${headline}</h3>
      <p>${sub}</p>
      <div class="quiz-stats" style="justify-content:center"><div>答对<b>${s.correct} / ${s.total}</b></div><div>用时<b>${DU.mmss(s.duration)}</b></div><div>得分<b>${score} 分</b></div>${s.mode === 'module' ? `<div>模块最好<b>${(Store.rec(s.mid)?.quizBest) || score} 分</b></div>` : ''}</div>
      <div class="res-actions">${actions}</div>
      ${review}
    </div></section></div>`;
  }

  function quizTabHTML(m, p) {
    const s = Quiz.state;
    if (s.mode === 'module' && s.mid === m.id && s.status === 'active') return quizQuestionHTML();
    if (s.mode === 'module' && s.mid === m.id && s.status === 'result') return quizResultHTML();
    return quizIntroHTML(m, p);
  }

  /* ==========================================================================
     Practice view
     ========================================================================== */
  function dailyIntroHTML() {
    const today = Store.today(), d = DU.parse(today);
    const daily = Store.state.daily && Store.state.daily.date === today ? Store.state.daily : null;
    return `<section class="card daily-card">
      <div class="d-top">
        <div>
          <span class="eyebrow">${ICON('target')} Oggi · 今日一练</span>
          <h3>8 道题，把学过的都用上</h3>
          <p>每天从 28 个板块里抽 8 道题，覆盖听音选意、意译中和中译意。同一天题目固定，适合查漏补缺；隔天再来会换一批。</p>
          <div class="daily-meta"><span class="chip chip-terra">听音选意</span><span class="chip chip-olive">意译中</span><span class="chip chip-gold">中译意</span><span class="chip">${daily ? `今日最佳 ${daily.best} 分 · 已练 ${daily.attempts} 次` : '今日尚未练习'}</span></div>
          <div class="daily-actions"><button class="btn btn-primary btn-lg" data-action="start-daily">${ICON('play')} ${daily ? '再练一次' : '开始今日练习'}</button><a class="btn btn-outline" href="#/modules">${ICON('book')} 先去学板块</a></div>
        </div>
        <div class="daily-date"><strong>${d.getDate()}</strong><span>${['GEN', 'FEB', 'MAR', 'APR', 'MAG', 'GIU', 'LUG', 'AGO', 'SET', 'OTT', 'NOV', 'DIC'][d.getMonth()]}</span></div>
      </div>
    </section>`;
  }

  function viewPractice() {
    const s = Quiz.state;
    const wrong = Store.wrongList();
    const history = Store.state.history.slice(0, 5);
    const wrongHTML = wrong.length ? wrong.slice(0, 5).map(w => `<div class="wrong-row"><div class="wrong-main"><div class="w-it">${esc(w.promptIt || '')}</div><div class="w-zh">${esc(w.explain || '')}</div><div class="w-meta">来自 板块 ${String(w.mid).padStart(2, '0')} · ${esc(w.moduleTitle || '')} · 错 ${w.times || 1} 次</div></div><button class="wrong-remove" data-action="remove-wrong" data-qid="${esc(w.qid)}" title="移出错题本" aria-label="移出错题本">${ICON('x')}</button></div>`).join('') : `<p class="mp-sub" style="margin-top:9px;line-height:1.7">还没有错题。做完小测或每日一练，答错的题会自动出现在这里；重练答对后自动移除。</p>`;
    const attemptsHTML = history.length ? history.map(h => `<div class="attempt-row"><span class="a-name">${esc(h.moduleTitle)}${h.mode === 'daily' ? '' : h.mode === 'wrong' ? ' · 错题重练' : ' · 小测'}</span><span class="score-pill ${h.score >= 80 ? 'good' : h.score >= 60 ? 'mid' : 'bad'}">${h.score} 分</span><span class="a-time">${DU.monthDay(DU.key(new Date(h.ts)))}</span></div>`).join('') : `<p class="mp-sub" style="margin-top:9px">还没有练习记录。</p>`;

    let mainCard = dailyIntroHTML();
    let mainClass = '';
    if ((s.mode === 'daily' || s.mode === 'wrong') && (s.status === 'active' || s.status === 'result')) {
      mainCard = s.status === 'active' ? quizQuestionHTML() : quizResultHTML();
      mainClass = 'prac-quiz';
    }
    return `
    <div class="page-head">
      <div><h2>每日一练 <span class="it-sub">· Pratica quotidiana</span></h2><p class="lead">用每天 8 道小题保持手感；错题本会自动收集答错的表达，重练答对就移除。</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><span class="chip chip-gold">${ICON('flame', 'ic-sm')} 连续 ${Store.streak().current} 天</span><span class="chip chip-line">${ICON('clock', 'ic-sm')} 今日 ${Math.floor((Store.todayActivity().seconds || 0) / 60)} 分钟</span></div>
    </div>
    <div class="prac-top ${mainClass === 'prac-quiz' ? 'prac-has-quiz' : ''}">
      <div>${mainCard}</div>
      <div class="side-stack">
        <section class="card mini-panel">
          <h4>${ICON('alert')} 错题本 <span class="chip ${wrong.length ? 'chip-danger' : 'chip-line'}" style="margin-left:auto">${wrong.length} 题</span></h4>
          <div class="wrong-list">${wrongHTML}</div>
          ${wrong.length ? `<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-sm btn-primary" data-action="start-wrong">${ICON('reset')} 重练全部错题 (${wrong.length})</button>${wrong.length > 5 ? `<span class="chip chip-line" style="align-self:center">仅显示最近 5 题</span>` : ''}</div>` : ''}
        </section>
        <section class="card mini-panel">
          <h4>${ICON('clock')} 最近练习</h4>
          <div style="margin-top:8px">${attemptsHTML}</div>
        </section>
      </div>
    </div>`;
  }

  /* ==========================================================================
     Progress view
     ========================================================================== */
  function viewProgress() {
    const o = Store.overall(), totalSec = Store.totalSeconds(), st = Store.streak(), acc = Store.accuracy();
    const todayMin = Math.floor((Store.todayActivity().seconds || 0) / 60), goal = Store.state.settings.dailyGoal || 20;
    const last7 = Store.last7(); const maxMin = Math.max(goal, ...last7.map(d => d.minutes), 10);
    const heat = Store.heatmap(12);
    const stages = Store.stageStats();
    const ach = Store.achievements();
    const earned = ach.filter(a => a.earned).length;
    const learnedDays = heat.cells.filter(c => c.level > 0).length;
    const monthKey = Store.today().slice(0, 7);
    const monthCheckins = Object.keys(Store.state.checkins).filter(k => k.startsWith(monthKey)).length;
    const rec = Store.recommendedModule(), sug = Store.nextSuggestion(rec.id);

    const bars = last7.map((d, i) => {
      const h = d.minutes > 0 ? Math.max(4, Math.round(d.minutes / maxMin * 118)) : 3;
      return `<div class="bar-col ${i === 6 ? 'today' : ''} ${d.minutes === 0 ? 'empty' : ''}" title="${d.key} · ${d.minutes} 分钟${d.checked ? ' · 已打卡' : ''}"><span class="bar-val">${d.minutes ? d.minutes + '′' : '—'}</span><div class="bar" style="height:${h}px"></div><span class="bar-label">${d.label}</span></div>`;
    }).join('');
    const goalBottom = 20 + Math.round(goal / maxMin * 118);

    const pl = stages.map(s => `<div class="pl-stage" data-stage="${s.id}"><div class="pl-stage-head"><span class="dot"></span>${esc(s.name)} · ${s.done}/${s.total} 完成 <span style="margin-left:auto;color:var(--muted);font-weight:500">阶段进度 ${s.pct}%</span></div>${MODULES.filter(m => m.stage === s.id).map(m => { const p = Store.moduleProgress(m.id); return `<a class="pl-row ${p.complete ? 'done' : ''}" href="#/module/${m.id}/vocab"><span class="pl-num">${String(m.id).padStart(2, '0')}</span><span class="pl-name">${esc(m.title)}</span><div class="progress"><i style="width:${p.pct}%"></i></div><span class="pl-pct">${p.pct}%</span></a>`; }).join('')}</div>`).join('');

    return `
    <div class="page-head">
      <div><h2>学习记录 <span class="it-sub">· I tuoi progressi</span></h2><p class="lead">每一次打卡、每一段跟读、每一道错题都在这里留下痕迹。数据保存在本机浏览器，不会上传。</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn btn-primary" href="#/module/${rec.id}/${sug.tab}">${ICON('play')} 继续学板块 ${String(rec.id).padStart(2, '0')}</a></div>
    </div>
    <div class="prog-stats">
      <div class="card prog-stat"><div class="ps-label">${ICON('chart')} 总体进度</div><div class="ps-value">${o.pct}<small>%</small></div><div class="ps-sub">已完成 ${o.done}/28 板块 · 已开始 ${o.started} 个</div></div>
      <div class="card prog-stat"><div class="ps-label">${ICON('clock')} 累计学习</div><div class="ps-value">${(totalSec / 3600).toFixed(1)}<small>小时</small></div><div class="ps-sub">今日 ${todayMin} 分钟 / 目标 ${goal} 分钟</div></div>
      <div class="card prog-stat"><div class="ps-label">${ICON('flame')} 连续打卡</div><div class="ps-value">${st.current}<small>天</small></div><div class="ps-sub">最长 ${st.longest} 天 · 累计 ${Store.totalCheckins()} 天</div></div>
      <div class="card prog-stat"><div class="ps-label">${ICON('target')} 小测正确率</div><div class="ps-value">${acc.total ? acc.pct : 0}<small>%</small></div><div class="ps-sub">共 ${Store.totalQuizzes()} 次 · 答对 ${acc.correct}/${acc.total} 题</div></div>
    </div>

    <div class="prog-grid">
      <section class="card chart-card">
        <div class="chart-head"><div><h3>最近 7 天学习时长</h3><p>每天的目标是 ${goal} 分钟；金色柱代表今天</p></div><span class="chip chip-gold">${ICON('clock', 'ic-sm')} 本周 ${last7.reduce((s, d) => s + d.minutes, 0)} 分钟</span></div>
        <div class="bar-chart"><div class="goal-line" style="bottom:${goalBottom}px"><span>目标 ${goal}′</span></div>${bars}</div>
      </section>
      <section class="card heat-card">
        <div class="chart-head"><div><h3>打卡热力图</h3><p>最近 12 周 · 颜色越深，当天学得越久</p></div><span class="chip chip-success">${ICON('check', 'ic-sm')} 共 ${learnedDays} 天有学习</span></div>
        <div class="heat-wrap"><div class="heat-months">${heat.months.map(m => `<span>${m}</span>`).join('')}</div><div class="heat-grid">${heat.cells.map(c => `<div class="heat-cell ${c.level ? 'l' + c.level : ''} ${c.today ? 'today' : ''}" title="${c.key}${c.checked ? ' · 已打卡' : ''}${c.minutes ? ' · ' + c.minutes + ' 分钟' : ' · 未学习'}" style="${c.future ? 'opacity:.35' : ''}"></div>`).join('')}</div></div>
        <div class="heat-legend"><span>少</span><i></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>多</span></div>
        <div class="heat-summary"><div><b>${Store.totalCheckins()}</b>累计打卡</div><div><b>${monthCheckins}</b>本月打卡</div><div><b>${st.longest}</b>最长连续</div><div><b>${learnedDays}</b>近 12 周学习天数</div></div>
      </section>
    </div>

    <div class="section-title-row"><h3>${ICON('book')} 28 板块进度</h3><span class="link-more" data-action="go-stage" data-stage="all">去课程中心 ${ICON('arrow-right')}</span></div>
    <section class="card prog-list-card">${pl}</section>

    <div class="section-title-row"><h3>${ICON('trophy')} 成就徽章 <span class="chip chip-gold" style="margin-left:4px">${earned}/${ach.length}</span></h3><span class="link-more">坚持学习，逐枚点亮</span></div>
    <div class="ach-grid">${ach.map(a => `<div class="ach-card ${a.earned ? 'earned' : 'locked'}"><span class="ach-ic">${ICON(a.icon)}</span><div><strong>${esc(a.title)}</strong><span>${esc(a.desc)}</span></div></div>`).join('')}</div>`;
  }

  /* ==========================================================================
     Settings view
     ========================================================================== */
  function viewSettings() {
    const s = Store.state.settings;
    const notifyState = ('Notification' in window) ? Notification.permission : 'unsupported';
    const notifyLabel = notifyState === 'granted' ? '已开启' : notifyState === 'denied' ? '已被浏览器拒绝' : notifyState === 'unsupported' ? '浏览器不支持' : '未开启';
    const voices = C.meta.voices;
    const voiceCard = (key, flag, cls, sample) => `<div class="voice-card"><span class="vc-flag ${cls}">${flag}</span><div class="vc-main"><strong>${esc(voices[key].label)}</strong><span>${esc(voices[key].role)}</span></div><button class="play-btn sm" data-action="play-sample" data-url="${sample.url}" data-badge="${esc(sample.badge)}" data-title="${esc(sample.title)}" data-sub="${esc(sample.sub)}" data-lang="${sample.lang}" aria-label="试听 ${esc(voices[key].label)}">${ICON('play')}</button></div>`;
    return `
    <div class="page-head"><div><h2>学习设置 <span class="it-sub">· Preferenze</span></h2><p class="lead">调整每日目标、打卡提醒、配音角色与播放习惯。所有设置与进度都只保存在这台设备的浏览器里。</p></div></div>
    <div class="settings-grid">
      <div style="display:flex;flex-direction:column;gap:18px">
        <section class="card set-card">
          <h3>${ICON('target')} 学习目标与打卡提醒</h3>
          <p class="set-desc">目标不是用来制造焦虑的，而是给你一个清楚的“今天可以收工了”的信号。</p>
          <div class="set-row"><div><div class="sr-label">怎么称呼你</div><div class="sr-sub">显示在首页问候语里，留空则不显示</div></div><input class="set-input" id="nameInput" type="text" maxlength="16" value="${esc(Store.state.name)}" placeholder="可留空" style="width:130px" aria-label="你的称呼"></div>
          <div class="set-row"><div><div class="sr-label">每日学习目标</div><div class="sr-sub">首页与学习记录里的分钟目标</div></div><select class="set-select" data-setting="dailyGoal" aria-label="每日学习目标">${[10, 15, 20, 30, 45, 60].map(n => `<option value="${n}" ${s.dailyGoal === n ? 'selected' : ''}>${n} 分钟</option>`).join('')}</select></div>
          <div class="set-row"><div><div class="sr-label">每日打卡提醒</div><div class="sr-sub">到点后站内横幅提醒；浏览器允许时也可发桌面通知</div></div><label class="switch"><input type="checkbox" data-setting="reminderOn" ${s.reminderOn ? 'checked' : ''} aria-label="开启每日提醒"><span class="slider"></span></label></div>
          <div class="set-row"><div><div class="sr-label">提醒时间</div><div class="sr-sub">建议设在固定下班后或睡前</div></div><input class="set-input" type="time" data-setting="reminderTime" value="${esc(s.reminderTime || '20:00')}" aria-label="提醒时间"></div>
          <div class="set-row"><div><div class="sr-label">浏览器桌面通知</div><div class="sr-sub">当前状态：${notifyLabel}。需要保持页面打开才会触发。</div></div><button class="btn btn-sm btn-outline" data-action="request-notify">${ICON('bell')} 开启通知</button></div>
          <div class="set-actions"><button class="btn btn-sm btn-soft" data-action="test-reminder">${ICON('bell')} 发送测试提醒</button><button class="btn btn-sm btn-outline" data-action="download-ics">${ICON('calendar')} 下载日历提醒 (.ics)</button></div>
          <div class="about-box">网页提醒依赖页面处于打开状态；下载 <b>.ics</b> 文件导入手机日历后，即使不开页面也能每天按点收到系统日历提醒。</div>
        </section>
        <section class="card set-card">
          <h3>${ICON('download')} 数据管理</h3>
          <p class="set-desc">换设备或清理浏览器前，建议先导出学习数据；导入后会覆盖当前设备的进度。</p>
          <div class="set-actions"><button class="btn btn-sm btn-outline" data-action="export-data">${ICON('download')} 导出学习数据</button><button class="btn btn-sm btn-outline" data-action="import-data">${ICON('upload')} 导入学习数据</button><button class="btn btn-sm btn-danger-soft" data-action="reset-data">${ICON('trash')} 重置全部进度</button><input type="file" id="importFile" accept=".json,application/json" hidden></div>
          <div class="about-box">数据保存在浏览器 localStorage 的 <b>yijiang_salon_it_v1</b> 键中。录音文件仅存在当前页面内存，刷新即清除。</div>
        </section>
      </div>
      <div style="display:flex;flex-direction:column;gap:18px">
        <section class="card set-card">
          <h3>${ICON('headphones')} 配音阵容与播放</h3>
          <p class="set-desc">全部语音由 edge-tts 合成。按场景角色分配音色：意大利女声负责店员、词汇与核心句，意大利男声负责客人、同事与老板；中文导学可选女声或男声。</p>
          <div class="voice-grid">
            ${voiceCard('itF', 'IT ♀', 'itf', { url: 'audio/p/1-1.mp3', badge: '意语女声 · 试听', title: 'Buongiorno, ha un appuntamento?', sub: '您好，有预约吗？', lang: 'it' })}
            ${voiceCard('itM', 'IT ♂', 'itm', { url: 'audio/d/1-1-1.mp3', badge: '意语男声 · 试听', title: 'Buongiorno, avete posto?', sub: '您好，有位子吗？', lang: 'it' })}
            ${voiceCard('zhF', '中 ♀', 'zhf', { url: 'audio/s/1-f.mp3', badge: '中文女声 · 导学', title: '中文要点讲解 · 板块 01', sub: '迎客与接待 · 要点讲解', lang: 'zh' })}
            ${voiceCard('zhM', '中 ♂', 'zhm', { url: 'audio/s/1-m.mp3', badge: '中文男声 · 导学', title: '中文要点讲解 · 板块 01', sub: '迎客与接待 · 要点讲解', lang: 'zh' })}
          </div>
          <div class="set-row"><div><div class="sr-label">中文导学音色</div><div class="sr-sub">用于各模块“中文要点讲解”</div></div><select class="set-select" data-setting="zhVoice" aria-label="中文导学音色"><option value="f" ${s.zhVoice !== 'm' ? 'selected' : ''}>女声 · 晓晓</option><option value="m" ${s.zhVoice === 'm' ? 'selected' : ''}>男声 · 云希</option></select></div>
          <div class="set-row"><div><div class="sr-label">自动连播下一句</div><div class="sr-sub">词汇 / 核心句 / 对话连播时自动进入下一条</div></div><label class="switch"><input type="checkbox" data-setting="autoNext" ${s.autoNext !== false ? 'checked' : ''} aria-label="自动连播"><span class="slider"></span></label></div>
          <div class="set-row"><div><div class="sr-label">播放列表循环</div><div class="sr-sub">最后一条播完后再从第一条开始</div></div><label class="switch"><input type="checkbox" data-setting="loop" ${s.loop ? 'checked' : ''} aria-label="循环播放"><span class="slider"></span></label></div>
          <div class="set-row"><div><div class="sr-label">默认播放速度</div><div class="sr-sub">播放器里也可以随时切换</div></div><select class="set-select" data-setting="rate" aria-label="默认播放速度">${[[0.75, '0.75× 慢速'], [1, '1.0× 正常'], [1.25, '1.25× 稍快']].map(([v, l]) => `<option value="${v}" ${Number(s.rate) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        </section>
        <section class="card set-card">
          <h3>${ICON('info')} 关于本工作台</h3>
          <div class="about-box" style="margin-top:12px">内容依据《意大利美发沙龙从业意大利语手册（28 板块 · 上岗即用版）》整理，面向刚到意大利、在华人美发沙龙工作的中国同胞。28 个板块共 <b>610</b> 个表达（含 33 条高频问答）、<b>231</b> 句情景对话、<b>150</b> 句高频核心句、<b>56</b> 个语法点与 <b>28</b> 个实战任务。语言难度 A1–B1；对客一律 Lei，对同事用 tu。</div>
          <div class="about-box">学习路径建议：第一周先学板块 1、2、7、16；第二周学 3、4、5、9；第三周攻 17、18、19。遇事直接查：客诉看 8，头皮看 13，卫生检查看 22，设备坏了看 26，差评看 28。</div>
        </section>
      </div>
    </div>`;
  }

  /* ==========================================================================
     main render
     ========================================================================== */
  function render(opts = {}) {
    const { animate = true } = opts;
    const r = state.route; const view = $('#view');
    let html = '';
    if (r.name === 'home') html = viewDashboard();
    else if (r.name === 'modules') html = viewModules();
    else if (r.name === 'module') html = viewModule(MOD_BY_ID.get(r.mid), r.tab);
    else if (r.name === 'practice') html = viewPractice();
    else if (r.name === 'progress') html = viewProgress();
    else if (r.name === 'settings') html = viewSettings();
    else html = viewDashboard();
    view.innerHTML = html;
    if (animate) {
      view.classList.remove('view-enter'); void view.offsetWidth; view.classList.add('view-enter');
    } else view.classList.remove('view-enter');
    updateChrome();
    // update module all-play buttons for recommended states etc.
    if (Player.current) { Player.syncBar(); }
  }

  /* ==========================================================================
     playback actions
     ========================================================================== */
  function handlePlayButton(el) {
    const kind = el.dataset.kind, mid = Number(el.dataset.mid), id = el.dataset.id;
    const m = MOD_BY_ID.get(mid); if (!m) return;
    if (kind === 'vocab') {
      const found = itemById(m, id); if (!found) return;
      Player.playSingle(singleVocabItem(m, found.item));
    } else if (kind === 'qa-ans') {
      const found = itemById(m, id); if (!found) return;
      Player.playSingle({ audio: found.item.answerAudio, title: `答 · ${found.item.answerIt}`, sub: found.item.answerZh, badge: '意语女声 · 回答', lang: 'it', tts: found.item.answerTts, moduleId: m.id, kind: 'qa-ans' });
    } else if (kind === 'phrase') {
      const ph = phraseById(m, id); if (!ph) return;
      Player.playSingle({ audio: ph.audio, title: ph.it, sub: ph.zh, badge: '意语女声 · 核心句', lang: 'it', tts: ph.tts, moduleId: m.id, kind: 'phrase' });
    } else if (kind === 'line') {
      const found = lineById(m, id); if (!found) return;
      Player.playSingle(singleLineItem(m, found.line));
    }
  }

  function playSection(m, secId) {
    const s = m.sections.find(x => x.id === secId); if (!s) return;
    const phrases = m.phrases.filter(p => p.section === secId);
    const items = [...vocabQueueItems(m, s.items, { badge: '意语女声 · 词汇' }), ...phraseQueueItems(m, phrases)];
    if (items.length) Player.playQueue(items, 0);
  }
  function playModuleAll(m) {
    const items = [
      ...vocabQueueItems(m, allItems(m), { badge: '意语女声 · 词汇' }),
      ...phraseQueueItems(m, m.phrases),
      ...m.dialogues.flatMap(d => lineQueueItems(m, d.lines)),
    ];
    if (items.length) Player.playQueue(items, 0);
  }
  function playModuleDialogue(m) {
    const lines = m.dialogues.flatMap(d => d.lines);
    if (lines.length) Player.playQueue(lineQueueItems(m, lines), 0, { autoScroll: true });
  }

  /* ==========================================================================
     quiz actions
     ========================================================================== */
  function scrollToQuizTop() {
    requestAnimationFrame(() => {
      const el = document.querySelector('.tabs-wrap') || document.querySelector('.prac-top');
      if (el) window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - 80), behavior: 'smooth' });
    });
  }
  function startModuleQuiz(mid) {
    const rec = Store.ensureModule(mid);
    Quiz.start('module', mid, null, { attempt: rec.quizAttempts || 0 });
    render({ animate: false });
    scrollToQuizTop();
  }
  function startDailyQuiz() { Quiz.start('daily', null); render({ animate: false }); scrollToQuizTop(); }
  function startWrongQuiz() {
    if (!Store.wrongList().length) { toast('错题本是空的，先去做一次小测吧', 'info'); return; }
    Quiz.start('wrong', null); render({ animate: false }); scrollToQuizTop();
  }
  function answerQuiz(idx) {
    if (!isQuizVisible() || Quiz.state.answered) return;
    const q = Quiz.current(); if (!q || idx < 0 || idx >= q.options.length) return;
    Quiz.select(idx);
    render({ animate: false });
  }
  function nextQuiz() {
    if (!Quiz.state.answered) return;
    Quiz.next();
    render({ animate: false });
    if (Quiz.state.status === 'result') scrollToQuizTop();
  }
  function playQuizAudio() {
    const q = Quiz.current(); if (!q) return;
    Player.playSingle({ audio: q.audio, title: q.tts || q.promptIt || '听力题', sub: '听录音，选出你听到的意思', badge: '意语女声 · 听力题', lang: 'it', tts: q.tts || q.promptIt, kind: 'quiz' });
  }

  /* ==========================================================================
     check-in & misc actions
     ========================================================================== */
  function doCheckin() {
    const res = Store.checkIn();
    if (res.created) {
      const allTasks = Store.dailyTasks().every(t => t.done);
      toast(allTasks ? `打卡成功！今日任务全部完成，已连续学习 ${res.streak} 天` : `打卡成功！已连续学习 ${res.streak} 天`, 'flame');
      render({ animate: false });
    } else {
      toast('今天已经打过卡啦', 'info');
    }
  }

  function closeSidebar() { $('#sidebar').classList.remove('open'); $('#sidebarBackdrop').classList.remove('show'); }
  function openSidebar() { $('#sidebar').classList.add('open'); $('#sidebarBackdrop').classList.add('show'); }

  function closeSearch() { const r = $('#searchResults'); if (r) { r.hidden = true; r.innerHTML = ''; } }
  function runGlobalSearch(q) {
    const box = $('#searchResults');
    q = (q || '').trim().toLowerCase();
    if (!q) { closeSearch(); return; }
    const words = q.split(/\s+/);
    const match = (text) => words.every(w => String(text).toLowerCase().includes(w));
    const modHits = MODULES.filter(m => match([m.title, m.titleIt, m.theme, m.summary, ...m.objectives].join(' '))).slice(0, 5);
    const exprHits = [];
    if (exprHits.length < 6) {
      for (const m of MODULES) {
        for (const s of m.sections) {
          for (const it of s.items) {
            if (match(it.it + ' ' + it.zh + ' ' + (it.note || ''))) { exprHits.push({ m, it }); if (exprHits.length >= 6) break; }
          }
          if (exprHits.length >= 6) break;
        }
        if (exprHits.length >= 6) break;
      }
    }
    let html = '';
    if (modHits.length) html += `<div class="sr-group">板块</div>` + modHits.map(m => `<div class="sr-item" data-action="search-module" data-mid="${m.id}"><span class="sr-num">${String(m.id).padStart(2, '0')}</span><div class="sr-main"><strong>${esc(m.title)}</strong><span>${esc(m.titleIt)} · ${esc(STAGE_BY_ID.get(m.stage).name)} · ${m.difficulty}</span></div></div>`).join('');
    if (exprHits.length) html += `<div class="sr-group">表达与例句</div>` + exprHits.map(({ m, it }) => `<div class="sr-item" data-action="search-expr" data-mid="${m.id}" data-id="${esc(it.id)}"><span class="sr-num">${String(m.id).padStart(2, '0')}</span><div class="sr-main"><strong class="it" style="font-weight:600">${esc(it.it)}</strong><span>${esc(it.zh)} · 板块 ${esc(m.title)}</span></div></div>`).join('');
    if (!html) html = `<div class="sr-empty">没有找到“${esc(q)}”。试试搜「洗头」「预约」「小费」或意大利语单词。</div>`;
    box.innerHTML = html; box.hidden = false;
  }

  function handleAction(action, el) {
    switch (action) {
      case 'checkin': doCheckin(); break;
      case 'dismiss-reminder': Store.state.snoozeDate = Store.today(); Store.save(); render({ animate: false }); toast('已推迟今天的提醒，打卡后会自动消失', 'info'); break;
      case 'filter': {
        const key = el.dataset.key, val = el.dataset.value;
        state.filters[key] = val; paintModuleGrid(); break;
      }
      case 'reset-filters': state.filters = { q: '', stage: 'all', theme: 'all', diff: 'all', status: 'all' }; paintModuleGrid(); break;
      case 'go-stage': {
        const sid = el.dataset.stage || el.dataset.stageId;
        state.filters = { q: '', stage: sid === 'all' ? 'all' : sid, theme: 'all', diff: 'all', status: 'all' };
        navigate('#/modules'); break;
      }
      case 'play': handlePlayButton(el); break;
      case 'play-vocab-all': { const m = MOD_BY_ID.get(Number(el.dataset.mid)); if (m) { const items = vocabQueueItems(m, allItems(m), { badge: '意语女声 · 词汇' }); Player.playQueue(items, 0); } break; }
      case 'play-section': { const m = MOD_BY_ID.get(Number(el.dataset.mid)); if (m) playSection(m, el.dataset.sec); break; }
      case 'play-sec-phrases': { const m = MOD_BY_ID.get(Number(el.dataset.mid)); if (m) { const ps = m.phrases.filter(p => p.section === el.dataset.sec); Player.playQueue(phraseQueueItems(m, ps), 0); } break; }
      case 'play-module-all': { const m = MOD_BY_ID.get(Number(el.dataset.mid)); if (m) { playModuleAll(m); toast('已开始全局播放本模块：词汇 → 核心句 → 对话', 'headphones'); } break; }
      case 'play-module-dialogue': { const m = MOD_BY_ID.get(Number(el.dataset.mid)); if (m) playModuleDialogue(m); break; }
      case 'play-dialogue': { const m = MOD_BY_ID.get(Number(el.dataset.mid)); const d = dialogueById(m, el.dataset.dlg); if (d) Player.playQueue(lineQueueItems(m, d.lines), 0, { autoScroll: true }); break; }
      case 'play-pron': {
        const m = MOD_BY_ID.get(Number(el.dataset.mid)); const ph = phraseById(m, el.dataset.pid); if (ph) { const rate = parseFloat(el.dataset.rate) || 1; Player.playSingle({ audio: ph.audio, title: ph.it, sub: ph.zh, badge: rate < 1 ? '意语女声 · 慢速 0.75×' : '意语女声 · 常速示范', lang: 'it', tts: ph.tts, moduleId: m.id, kind: 'phrase' }, { rate }); } break;
      }
      case 'toggle-record': toggleRecord(Number(el.dataset.mid), el.dataset.pid); break;
      case 'delete-recording': { const key = el.dataset.key; if (state.recordings[key]) { try { URL.revokeObjectURL(state.recordings[key].url); } catch (e) {} delete state.recordings[key]; render({ animate: false }); toast('已删除录音', 'info'); } break; }
      case 'toggle-zh': { const id = el.dataset.dlg; if (state.hideZh.has(id)) state.hideZh.delete(id); else state.hideZh.add(id); render({ animate: false }); break; }
      case 'toggle-expand': { const key = `${el.dataset.mid}:${el.dataset.sec}`; if (state.expandedSections.has(key)) state.expandedSections.delete(key); else state.expandedSections.add(key); render({ animate: false }); break; }
      case 'toggle-vocab': { const mid = Number(el.dataset.mid), id = el.dataset.id; Store.toggle('vocab', mid, id); render({ animate: false }); break; }
      case 'master-section': {
        const mid = Number(el.dataset.mid), secId = el.dataset.sec; const m = MOD_BY_ID.get(mid); const s = m.sections.find(x => x.id === secId); if (!s) break;
        const rec = Store.ensureModule(mid); const isAll = s.items.every(it => rec.vocab.includes(it.id));
        Store.setVocabMany(mid, s.items.map(it => it.id), !isAll);
        toast(isAll ? '已取消本节的“已掌握”标记' : '本节表达已全部标记为掌握', 'check');
        render({ animate: false }); break;
      }
      case 'toggle-dialogue': { const mid = Number(el.dataset.mid), dlg = el.dataset.dlg; const on = Store.toggle('dialogue', mid, dlg); render({ animate: false }); if (on) toast('这段对话已完成跟读，计入模块进度', 'check'); break; }
      case 'toggle-pron': { const mid = Number(el.dataset.mid), pid = el.dataset.pid; Store.toggle('pron', mid, pid); render({ animate: false }); break; }
      case 'toggle-grammar': { const mid = Number(el.dataset.mid), idx = Number(el.dataset.idx); Store.toggle('grammar', mid, idx); render({ animate: false }); break; }
      case 'toggle-step': { const mid = Number(el.dataset.mid), idx = Number(el.dataset.idx); if (!state.taskSteps[mid]) state.taskSteps[mid] = []; state.taskSteps[mid][idx] = !state.taskSteps[mid][idx]; render({ animate: false }); break; }
      case 'toggle-task': {
        const mid = Number(el.dataset.mid); const on = Store.toggle('task', mid, 0); if (on) { const m = MOD_BY_ID.get(mid); state.taskSteps[mid] = m.task.steps.map(() => true); } render({ animate: false }); toast(on ? '实战任务完成！进度已更新' : '已取消任务完成标记', on ? 'check' : 'info'); break;
      }
      case 'start-quiz': startModuleQuiz(Number(el.dataset.mid)); break;
      case 'start-daily': startDailyQuiz(); break;
      case 'start-wrong': startWrongQuiz(); break;
      case 'answer-quiz': answerQuiz(Number(el.dataset.idx)); break;
      case 'next-quiz': nextQuiz(); break;
      case 'play-quiz-audio': playQuizAudio(); break;
      case 'remove-wrong': { const qid = el.dataset.qid; Store.resolveWrong(qid); Store.save(); render({ animate: false }); toast('已从错题本移除', 'info'); break; }
      case 'play-sample': {
        Player.playSingle({ audio: el.dataset.url, title: el.dataset.title || '试听', sub: el.dataset.sub || '', badge: el.dataset.badge || '试听', lang: el.dataset.lang || 'it', tts: el.dataset.title || '' });
        break;
      }
      case 'request-notify': requestNotify().then(() => { if (state.route.name === 'settings') render({ animate: false }); }); break;
      case 'test-reminder': { const ok = sendReminderNotification(true); toast(ok ? '已发送桌面测试通知' : '测试提醒：到点啦，今天还没打卡哦（站内提醒无需权限）', 'flame'); break; }
      case 'download-ics': downloadICS(); break;
      case 'export-data': { downloadFile(`唯意课堂-学习数据-${Store.today()}.json`, Store.exportData()); toast('学习数据已导出', 'check'); break; }
      case 'import-data': { const f = $('#importFile'); if (f) { f.value = ''; f.click(); } break; }
      case 'reset-data': {
        confirmModal({ title: '重置全部学习进度？', text: '这会清空打卡记录、词汇掌握、对话跟读、小测成绩、错题本和所有设置，且无法恢复。建议先导出备份。', confirmText: '确认重置', danger: true, icon: 'trash', onConfirm: () => { cancelRecording(); state.recordings = {}; state.hideZh.clear(); state.expandedSections.clear(); state.taskSteps = {}; Quiz.reset(); Player.stop(); Store.resetAll(); toast('已重置，一切从今天重新开始', 'info'); navigate('#/home'); render({ animate: true }); } });
        break;
      }
      case 'close-modal': closeModal(); break;
      case 'search-module': { closeSearch(); const inp = $('#globalSearch'); if (inp) inp.value = ''; navigate(`#/module/${el.dataset.mid}/vocab`); break; }
      case 'search-expr': { closeSearch(); const inp = $('#globalSearch'); if (inp) inp.value = ''; navigate(`#/module/${el.dataset.mid}/vocab`); break; }
      default: break;
    }
  }

  /* ==========================================================================
     event wiring
     ========================================================================== */
  function initEvents() {
    // delegated clicks
    document.addEventListener('click', (e) => {
      const modalRoot = $('#modalRoot');
      if (!modalRoot.hidden && e.target === modalRoot) { closeModal(); return; }
      const el = e.target.closest('[data-action]');
      if (el) {
        if (el.tagName === 'A' && el.getAttribute('href')) { /* allow anchor actions like course links? none with both */ }
        if (el.dataset.action === 'filter' || el.dataset.action === 'reset-filters') e.preventDefault();
        handleAction(el.dataset.action, el);
        return;
      }
      const goStage = e.target.closest('.path-card');
      if (goStage) { /* handled by data-action */ }
      // close sidebar when clicking a link inside it
      if (e.target.closest('.side-link, .brand')) closeSidebar();
      // close search when clicking outside
      if (!e.target.closest('#globalSearchWrap')) closeSearch();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('#modalRoot').hidden) { closeModal(); return; }
        closeSearch(); closeSidebar();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); const inp = $('#globalSearch'); if (inp) { inp.focus(); inp.select(); } return; }
      // path card keyboard activation
      const active = document.activeElement;
      if (active && active.classList && active.classList.contains('path-card') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); active.click(); return; }
      // quiz keyboard shortcuts
      if (!isQuizVisible() || $('#modalRoot').hidden === false) return;
      if (e.target && e.target.matches && e.target.matches('input, textarea, select')) return;
      const s = Quiz.state;
      const k = e.key.toLowerCase();
      if (!s.answered) {
        let idx = -1;
        if (['1', '2', '3', '4'].includes(k)) idx = Number(k) - 1;
        if (['a', 'b', 'c', 'd'].includes(k)) idx = ['a', 'b', 'c', 'd'].indexOf(k);
        if (idx >= 0) { e.preventDefault(); answerQuiz(idx); }
      } else if (k === 'enter' || k === ' ') { e.preventDefault(); nextQuiz(); }
    });
    document.addEventListener('input', (e) => {
      if (e.target.id === 'modFilterSearch') { state.filters.q = e.target.value; paintModuleGridKeepFocus(); }
      if (e.target.id === 'globalSearch') runGlobalSearch(e.target.value);
      if (e.target.id === 'nameInput') { Store.setName(e.target.value); return; }
    });
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (t.id === 'filterTheme') { state.filters.theme = t.value; paintModuleGrid(); return; }
      if (t.id === 'importFile') {
        const file = t.files && t.files[0]; if (!file) return;
        const reader = new FileReader();
        reader.onload = () => { try { Store.importData(String(reader.result)); toast('学习数据已导入', 'check'); navigate('#/home'); render({ animate: true }); } catch (err) { toast('导入失败：' + (err.message || '文件格式不正确'), 'alert'); } };
        reader.readAsText(file); return;
      }
      if (t.dataset.setting) {
        const key = t.dataset.setting;
        let val;
        if (t.type === 'checkbox') val = t.checked;
        else if (['dailyGoal', 'rate'].includes(key)) val = Number(t.value);
        else val = t.value;
        Store.updateSettings({ [key]: val });
        if (key === 'reminderOn') {
          if (val) { requestNotify().then(() => { if (state.route.name === 'settings') render({ animate: false }); updateChrome(); }); }
          toast(val ? `已开启每日提醒（${Store.state.settings.reminderTime}）` : '已关闭每日提醒', val ? 'bell' : 'info');
        } else if (key === 'reminderTime') { toast(`提醒时间已改为 ${val}`, 'bell'); }
        else if (key === 'zhVoice') { toast(val === 'm' ? '中文导学已切换为男声（云希）' : '中文导学已切换为女声（晓晓）', 'check'); }
        else if (key === 'rate') { if (Player.rate) Player.setRate(val); toast(`默认语速已改为 ${val}×`, 'check'); }
        updateChrome(); if (state.route.name === 'settings') render({ animate: false });
        return;
      }
    });
    $('#menuBtn').addEventListener('click', openSidebar);
    $('#sidebarBackdrop').addEventListener('click', closeSidebar);
    $('#topBell').addEventListener('click', () => {
      if (state.route.name !== 'settings') navigate('#/settings');
      toast(Store.state.settings.reminderOn ? `每日提醒时间：${Store.state.settings.reminderTime}` : '提醒尚未开启，去设置里打开每日打卡提醒', 'bell');
    });
    window.addEventListener('hashchange', onRoute);
    // study timer
    ['click', 'keydown', 'scroll', 'touchstart'].forEach(ev => window.addEventListener(ev, () => { state.lastActivity = Date.now(); }, { passive: true }));
    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - state.lastActivity > 4 * 60 * 1000) return; // idle > 4 min
      const mid = state.route.name === 'module' ? state.route.mid : null;
      Store.addSeconds(10, mid);
      // live update dashboard numbers
      const act = Store.todayActivity(); const mins = Math.floor((act.seconds || 0) / 60);
      const goal = Store.state.settings.dailyGoal || 20;
      $$('[data-live-minutes]').forEach(el => { el.textContent = mins; });
      $$('[data-live-goal]').forEach(el => { el.style.width = clamp(mins / goal * 100, 0, 100) + '%'; });
    }, 10000);
    Player.init();
  }

  // avoid re-rendering full view on module search typing (keeps focus & caret)
  function paintModuleGridKeepFocus() {
    const grid = $('#moduleGrid'); if (!grid) return;
    const list = filteredModules();
    grid.innerHTML = moduleGridInner();
    const meta = $('#moduleResultMeta'); if (meta) meta.innerHTML = moduleResultMeta();
    const reset = $('#filterResetBtn'); if (reset) reset.hidden = !hasActiveFilters();
  }

  /* ==========================================================================
     boot
     ========================================================================== */
  function boot() {
    Store.load();
    initEvents();
    Player.init();
    startReminderLoop();
    if (!location.hash) location.hash = '#/home';
    onRoute();
    // if reminder due on load, chrome already shows dot/banner; notify once after short delay if permission granted
    setTimeout(() => {
      if (reminderDue() && Store.state.lastReminderDate !== Store.today() && 'Notification' in window && Notification.permission === 'granted') {
        Store.state.lastReminderDate = Store.today(); Store.save(); sendReminderNotification(false);
      }
    }, 1200);
  }

  // expose some helpers for debugging / other scripts
  window.App = { esc, toast, openModal, closeModal, render, navigate, state, getDailyQuote, promptAudioBlocked };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
