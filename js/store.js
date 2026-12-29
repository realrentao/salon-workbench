/* ==========================================================================
   Store — localStorage persistence, progress model, streaks and daily tasks
   ========================================================================== */
(function () {
  const KEY = 'yijiang_salon_it_v1';
  const C = window.CURRICULUM;
  const MODULES = C.modules;
  const MOD_BY_ID = new Map(MODULES.map(m => [m.id, m]));
  const RECOMMEND_ORDER = [1, 2, 7, 16, 3, 4, 5, 9, 6, 10, 15, 27, 8, 14, 17, 20, 11, 13, 18, 19, 12, 21, 22, 23, 24, 25, 26, 28];
  const STAGE_NAMES = Object.fromEntries(C.stages.map(s => [s.id, s.name]));

  /* ---------------- date helpers ---------------- */
  const DU = {
    pad(n) { return String(n).padStart(2, '0'); },
    key(d = new Date()) { return `${d.getFullYear()}-${this.pad(d.getMonth() + 1)}-${this.pad(d.getDate())}`; },
    parse(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); },
    add(k, n) { const d = this.parse(k); d.setDate(d.getDate() + n); return this.key(d); },
    diff(a, b) { return Math.round((this.parse(a) - this.parse(b)) / 86400000); },
    weekStart(k) { const d = this.parse(k); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return this.key(d); },
    weekdayShort(k) { return ['一', '二', '三', '四', '五', '六', '日'][(this.parse(k).getDay() + 6) % 7]; },
    weekdayIt(k) { return ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'][(this.parse(k).getDay() + 6) % 7]; },
    cn(k) { const d = this.parse(k); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; },
    cnFull(k) { const d = this.parse(k); return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 · 星期${this.weekdayShort(k)}`; },
    greeting(d = new Date()) { const h = d.getHours(); if (h < 5) return 'Buonanotte'; if (h < 13) return 'Buongiorno'; if (h < 18) return 'Buon pomeriggio'; return 'Buonasera'; },
    clock(ts) { const d = new Date(ts); return `${this.pad(d.getHours())}:${this.pad(d.getMinutes())}`; },
    mmss(sec) { sec = Math.max(0, Math.floor(sec || 0)); const m = Math.floor(sec / 60), s = sec % 60; return `${m}:${this.pad(s)}`; },
    minutesText(mins) { if (mins < 60) return `${Math.round(mins)} 分钟`; const h = Math.floor(mins / 60), m = Math.round(mins % 60); return m ? `${h} 小时 ${m} 分` : `${h} 小时`; },
    monthDay(k) { const d = this.parse(k); return `${d.getMonth() + 1}/${d.getDate()}`; },
  };

  function defaultModule() {
    return { vocab: [], dialogues: [], pron: [], grammar: [], tasks: [], quizBest: 0, quizAttempts: 0, seconds: 0, lastVisited: 0, viewed: false, completedAt: 0 };
  }
  function defaultActivity() {
    return { seconds: 0, vocab: 0, dialogues: 0, phrases: 0, tasks: 0, quizzes: 0, quizPass: 0, correct: 0, total: 0 };
  }
  function defaultState() {
    return {
      version: 2, name: '', createdAt: Date.now(),
      settings: { dailyGoal: 20, reminderOn: false, reminderTime: '20:00', autoNext: true, rate: 1, loop: false, zhVoice: 'f' },
      checkins: {}, activity: {}, modules: {}, wrong: {}, history: [],
      daily: { date: '', best: 0, attempts: 0 },
      lastModule: null, lastReminderDate: '',
    };
  }

  function normalize(raw) {
    const base = defaultState();
    if (!raw || typeof raw !== 'object') return base;
    const st = { ...base, ...raw };
    // v1 → v2：称呼默认留白。旧版默认值「涛哥」、空输入兜底的「同学」都视为未填写，升级时清空
    if ((Number(raw.version) || 1) < 2) {
      if (st.name === '涛哥' || st.name === '同学') st.name = '';
      st.version = 2;
    }
    st.name = typeof st.name === 'string' ? st.name.trim().slice(0, 16) : '';
    st.settings = { ...base.settings, ...(raw.settings || {}) };
    st.checkins = raw.checkins || {};
    st.activity = raw.activity || {};
    st.modules = raw.modules || {};
    st.wrong = raw.wrong || {};
    st.history = Array.isArray(raw.history) ? raw.history : [];
    st.daily = { ...base.daily, ...(raw.daily || {}) };
    return st;
  }

  const Store = {
    DU, KEY, MODULES, MOD_BY_ID, RECOMMEND_ORDER, STAGE_NAMES,
    state: defaultState(),

    load() {
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
      const params = new URLSearchParams(location.search);
      if (params.get('demo') === '1' || params.get('demo') === 'reset') {
        this.state = this.buildDemo();
        this.save();
        return;
      }
      this.state = normalize(raw);
    },
    save() {
      try { localStorage.setItem(KEY, JSON.stringify(this.state)); } catch (e) { /* private mode */ }
    },
    resetAll() { this.state = defaultState(); this.save(); },

    ensureModule(mid) {
      const k = String(mid);
      if (!this.state.modules[k]) this.state.modules[k] = defaultModule();
      const rec = this.state.modules[k];
      for (const f of ['vocab', 'dialogues', 'pron', 'grammar', 'tasks']) if (!Array.isArray(rec[f])) rec[f] = [];
      return rec;
    },
    rec(mid) { return this.state.modules[String(mid)] || null; },
    today() { return DU.key(); },
    todayActivity() {
      const k = this.today();
      if (!this.state.activity[k]) this.state.activity[k] = defaultActivity();
      return this.state.activity[k];
    },
    activity(k) { return this.state.activity[k] || defaultActivity(); },

    /* ---------------- module progress ---------------- */
    vocabItems(m) { return m.sections.flatMap(s => s.items); },
    pronDrills(m) { return m.phrases.slice(0, Math.min(3, m.phrases.length)); },

    moduleProgress(mid) {
      const m = MOD_BY_ID.get(Number(mid));
      if (!m) return { pct: 0, raw: 0, complete: false, parts: {}, counts: {} };
      const rec = this.rec(mid) || defaultModule();
      const vocabItems = this.vocabItems(m);
      const vocabTotal = vocabItems.length;
      const pronIds = new Set(this.pronDrills(m).map(p => p.id));
      const vocabDone = rec.vocab.filter(id => vocabItems.some(v => v.id === id)).length;
      const dlgDone = rec.dialogues.filter(id => m.dialogues.some(d => d.id === id)).length;
      const pronDone = rec.pron.filter(id => pronIds.has(id)).length;
      const gramDone = rec.grammar.filter(i => Number.isInteger(i) && i >= 0 && i < m.grammar.length).length;
      const taskDone = rec.tasks.filter(i => i === 0).length;
      const total = m.dialogues.length;
      const ratios = {
        vocab: vocabTotal ? vocabDone / vocabTotal : 1,
        dialogue: total ? dlgDone / total : 1,
        pron: pronIds.size ? pronDone / pronIds.size : 1,
        grammar: m.grammar.length ? gramDone / m.grammar.length : 1,
        task: 1 ? taskDone / 1 : 1,
        quiz: Math.min(1, (rec.quizBest || 0) / 60),
      };
      const raw = ratios.vocab * .30 + ratios.dialogue * .25 + ratios.pron * .10 + ratios.grammar * .15 + ratios.task * .10 + ratios.quiz * .10;
      const pct = Math.round(raw * 100);
      return {
        pct, raw, complete: raw >= 0.995,
        parts: ratios,
        counts: { vocabDone, vocabTotal, dlgDone, dlgTotal: total, pronDone, pronTotal: pronIds.size, gramDone, gramTotal: m.grammar.length, taskDone, taskTotal: 1, quizBest: rec.quizBest || 0, quizAttempts: rec.quizAttempts || 0 },
        remaining: { vocab: vocabTotal - vocabDone, dialogue: total - dlgDone, pron: pronIds.size - pronDone, grammar: m.grammar.length - gramDone, task: 1 - taskDone },
      };
    },

    moduleStatus(mid) {
      const p = this.moduleProgress(mid);
      if (p.complete) return { key: 'done', label: '已完成' };
      const rec = this.rec(mid);
      if (!rec || (!rec.viewed && p.pct === 0 && !rec.quizAttempts)) return { key: 'new', label: '未开始' };
      return { key: 'doing', label: '学习中' };
    },

    refreshCompletion(mid) {
      const rec = this.ensureModule(mid);
      const p = this.moduleProgress(mid);
      if (p.complete && !rec.completedAt) rec.completedAt = Date.now();
      if (!p.complete && rec.completedAt) rec.completedAt = 0;
    },

    /* ---------------- toggles / activities ---------------- */
    toggle(kind, mid, id) {
      const keyMap = { vocab: 'vocab', dialogue: 'dialogues', pron: 'pron', grammar: 'grammar', task: 'tasks' };
      const field = keyMap[kind];
      const rec = this.ensureModule(mid);
      const arr = rec[field];
      const idx = arr.findIndex(x => x === id);
      const on = idx < 0;
      if (on) arr.push(id); else arr.splice(idx, 1);
      const act = this.todayActivity();
      if (on) {
        if (kind === 'vocab') act.vocab += 1;
        if (kind === 'dialogue') act.dialogues += 1;
        if (kind === 'task') act.tasks += 1;
      } else {
        if (kind === 'vocab') act.vocab = Math.max(0, act.vocab - 1);
        if (kind === 'dialogue') act.dialogues = Math.max(0, act.dialogues - 1);
        if (kind === 'task') act.tasks = Math.max(0, act.tasks - 1);
      }
      this.refreshCompletion(mid);
      this.save();
      return on;
    },

    setVocabMany(mid, ids, on) {
      const rec = this.ensureModule(mid);
      const set = new Set(rec.vocab);
      const before = set.size;
      ids.forEach(id => on ? set.add(id) : set.delete(id));
      rec.vocab = [...set];
      const delta = set.size - before;
      if (delta > 0) this.todayActivity().vocab += delta;
      this.refreshCompletion(mid);
      this.save();
    },

    setModuleVisited(mid) {
      const rec = this.ensureModule(mid);
      rec.viewed = true; rec.lastVisited = Date.now();
      this.state.lastModule = Number(mid);
      this.save();
    },

    addSeconds(sec, mid) {
      if (!(sec > 0)) return;
      const act = this.todayActivity();
      act.seconds += sec;
      if (mid) { const rec = this.ensureModule(mid); rec.seconds += sec; }
      this.save();
    },

    /* ---------------- recommendations ---------------- */
    recommendedModule() {
      const last = this.state.lastModule;
      if (last) {
        const p = this.moduleProgress(last);
        if (!p.complete) return MOD_BY_ID.get(last);
      }
      for (const id of RECOMMEND_ORDER) {
        const p = this.moduleProgress(id);
        if (!p.complete) {
          const rec = this.rec(id);
          if (!rec || !rec.viewed) return MOD_BY_ID.get(id);
        }
      }
      for (const id of RECOMMEND_ORDER) {
        const p = this.moduleProgress(id);
        if (!p.complete) return MOD_BY_ID.get(id);
      }
      // all complete: pick weakest for review
      let worst = MODULES[0], wp = 101;
      for (const m of MODULES) { const p = this.moduleProgress(m.id); if (p.pct < wp) { wp = p.pct; worst = m; } }
      return worst;
    },

    nextSuggestion(mid) {
      const m = MOD_BY_ID.get(Number(mid));
      const p = this.moduleProgress(mid);
      const w = { vocab: .30, dialogue: .25, grammar: .15, pron: .10, task: .10, quiz: .10 };
      const left = {};
      for (const k in w) left[k] = (1 - p.parts[k]) * w[k];
      if (p.complete) return { tab: 'quiz', tabLabel: '练习反馈', title: '本模块已全部完成', text: '词汇、对话、语法、任务和小测都已过关。建议隔两天做一次「每日一练」巩固，或进入下一个板块。', cta: '做一次综合练习' };
      const order = ['vocab', 'dialogue', 'grammar', 'pron', 'task', 'quiz'];
      let best = order[0];
      for (const k of order) if (left[k] > left[best] + 1e-9) best = k;
      const tabLabel = { vocab: '词汇表达', dialogue: '情景对话', grammar: '语法要点', pron: '发音朗读', task: '实战任务', quiz: '练习反馈' }[best];
      const c = p.counts;
      const map = {
        vocab: { title: `还有 ${c.vocabTotal - c.vocabDone} 个表达没掌握`, text: '先点「连播词汇」听一遍，把已经会说的标记为「掌握」，不会的留到明天复习。', cta: '去学词汇' },
        dialogue: { title: `还有 ${c.dlgTotal - c.dlgDone} 段对话没完成`, text: '打开情景对话，用「对话连播」跟读两遍，再点「完成跟读」打卡。', cta: '去练对话' },
        grammar: { title: `还有 ${c.gramTotal - c.gramDone} 个语法点没读`, text: '语法卡片配有公式、例句和避坑提醒，读完后点「已读」即可计入进度。', cta: '去看语法' },
        pron: { title: `还有 ${c.pronTotal - c.pronDone} 句跟读没练`, text: '先听常速、再听慢速，录一段自己的声音对比，三句练完就过关。', cta: '去练发音' },
        task: { title: '实战任务还没完成', text: '用本模块的表达完成一次工作场景模拟，按步骤自检并点「完成任务」。', cta: '去做任务' },
        quiz: { title: c.quizBest >= 60 ? '小测已过关，可以再刷高分' : '小测还没到 60 分', text: '小测含听音选意、意译中、中译意三种题型；答错的题会自动进错题本。', cta: '去开始小测' },
      };
      return { tab: best, tabLabel, ...map[best] };
    },

    /* ---------------- daily check-in & streak ---------------- */
    hasCheckedIn(k = this.today()) { return !!this.state.checkins[k]; },
    checkIn() {
      const k = this.today();
      if (this.state.checkins[k]) return { created: false, streak: this.streak().current };
      this.state.checkins[k] = { ts: Date.now(), minutes: Math.round((this.activity(k).seconds || 0) / 60) };
      this.save();
      return { created: true, streak: this.streak().current };
    },
    streak() {
      const keys = Object.keys(this.state.checkins).sort();
      const set = new Set(keys);
      const today = this.today();
      let cur = 0, anchor = set.has(today) ? today : DU.add(today, -1);
      while (set.has(anchor)) { cur++; anchor = DU.add(anchor, -1); }
      let longest = 0, run = 0, prev = null;
      for (const k of keys) {
        if (prev && DU.diff(k, prev) === 1) run++; else run = 1;
        longest = Math.max(longest, run); prev = k;
      }
      const checkedToday = set.has(today);
      return { current: cur, longest: Math.max(longest, cur), checkedToday, effective: checkedToday ? cur : Math.max(0, cur) };
    },
    weekStrip() {
      const start = DU.weekStart(this.today());
      return Array.from({ length: 7 }, (_, i) => {
        const k = DU.add(start, i);
        return { key: k, label: DU.weekdayShort(k), day: DU.parse(k).getDate(), done: this.hasCheckedIn(k), today: k === this.today(), future: DU.diff(k, this.today()) > 0 };
      });
    },
    dailyTasks() {
      const act = this.todayActivity();
      const target = this.recommendedModule().id;
      return [
        { key: 'vocab', title: '掌握 6 个核心表达', desc: '在词汇表里把已经会说的表达标记为「掌握」', done: act.vocab >= 6, progress: Math.min(6, act.vocab), total: 6, cta: '去学词汇', href: `#/module/${target}/vocab` },
        { key: 'dialogue', title: '完成 1 段对话跟读', desc: '听对话连播，再点「完成跟读」或录一段自己的声音', done: act.dialogues >= 1, progress: Math.min(1, act.dialogues), total: 1, cta: '去练对话', href: `#/module/${target}/dialogue` },
        { key: 'quiz', title: '完成 1 次小测并达到 60 分', desc: '听音选意、意译中、中译意各来几题，错题自动收录', done: act.quizPass >= 1, progress: Math.min(1, act.quizPass), total: 1, cta: '去小测', href: `#/module/${target}/quiz` },
      ];
    },

    /* ---------------- quizzes ---------------- */
    addWrong(q) {
      const cur = this.state.wrong[q.qid];
      this.state.wrong[q.qid] = { ...q, times: cur ? cur.times + 1 : 1, lastWrong: Date.now() };
    },
    resolveWrong(qid) { if (this.state.wrong[qid]) delete this.state.wrong[qid]; },
    wrongList() { return Object.values(this.state.wrong).sort((a, b) => b.lastWrong - a.lastWrong); },
    recordQuiz(result) {
      const act = this.todayActivity();
      const { mode, mid, total, correct, score, details } = result;
      act.quizzes += 1; act.total += total; act.correct += correct;
      if (score >= 60) act.quizPass += 1;
      (details || []).forEach(d => { if (d.correct) this.resolveWrong(d.qid); else if (d.question) this.addWrong(d.question); });
      if (mid) {
        const rec = this.ensureModule(mid);
        rec.quizBest = Math.max(rec.quizBest || 0, score);
        rec.quizAttempts = (rec.quizAttempts || 0) + 1;
        this.refreshCompletion(mid);
      }
      if (mode === 'daily') {
        if (this.state.daily.date !== this.today()) this.state.daily = { date: this.today(), best: 0, attempts: 0 };
        this.state.daily.best = Math.max(this.state.daily.best, score);
        this.state.daily.attempts += 1;
      }
      const entry = { ts: Date.now(), mode, mid: mid || null, moduleTitle: mid ? MOD_BY_ID.get(mid).title : '每日一练', total, correct, score };
      this.state.history.unshift(entry);
      this.state.history = this.state.history.slice(0, 40);
      this.save();
      return entry;
    },

    /* ---------------- stats ---------------- */
    overall() {
      let sum = 0, done = 0, started = 0;
      for (const m of MODULES) {
        const p = this.moduleProgress(m.id);
        sum += p.pct;
        if (p.complete) done++;
        const st = this.moduleStatus(m.id);
        if (st.key !== 'new') started++;
      }
      return { pct: Math.round(sum / MODULES.length), done, started, total: MODULES.length };
    },
    totalSeconds() {
      return Object.values(this.state.activity).reduce((s, a) => s + (a.seconds || 0), 0);
    },
    accuracy() {
      let c = 0, t = 0;
      Object.values(this.state.activity).forEach(a => { c += a.correct || 0; t += a.total || 0; });
      return { correct: c, total: t, pct: t ? Math.round(c / t * 100) : 0 };
    },
    totalQuizzes() {
      return Object.values(this.state.activity).reduce((s, a) => s + (a.quizzes || 0), 0);
    },
    completedDialogues() {
      return MODULES.reduce((s, m) => s + (this.rec(m.id)?.dialogues?.length || 0), 0);
    },
    totalCheckins() { return Object.keys(this.state.checkins).length; },
    last7() {
      const today = this.today();
      return Array.from({ length: 7 }, (_, i) => {
        const k = DU.add(today, i - 6);
        const act = this.activity(k);
        return { key: k, label: i === 6 ? '今天' : '周' + DU.weekdayShort(k), minutes: Math.round((act.seconds || 0) / 60), checked: this.hasCheckedIn(k) };
      });
    },
    heatmap(weeks = 12) {
      const today = this.today();
      const thisMonday = DU.weekStart(today);
      const start = DU.add(thisMonday, -(weeks - 1) * 7);
      const end = DU.add(thisMonday, 6);
      const cells = [];
      for (let k = start; DU.diff(k, end) <= 0; k = DU.add(k, 1)) {
        const act = this.activity(k);
        const mins = (act.seconds || 0) / 60;
        let lv = 0;
        if (this.hasCheckedIn(k) || mins > 0) lv = mins >= 45 ? 4 : mins >= 25 ? 3 : mins >= 10 ? 2 : 1;
        cells.push({ key: k, level: lv, minutes: Math.round(mins), checked: this.hasCheckedIn(k), today: k === today, future: DU.diff(k, today) > 0 });
      }
      const months = [];
      for (let w = 0; w < weeks; w++) {
        const k = DU.add(start, w * 7);
        const d = DU.parse(k);
        const prev = w > 0 ? DU.parse(DU.add(start, (w - 1) * 7)) : null;
        months.push(!prev || prev.getMonth() !== d.getMonth() ? `${d.getMonth() + 1} 月` : '');
      }
      return { cells, months, weeks };
    },
    stageStats() {
      return C.stages.map(s => {
        const mods = MODULES.filter(m => m.stage === s.id);
        const total = mods.length;
        const done = mods.filter(m => this.moduleProgress(m.id).complete).length;
        const sum = mods.reduce((a, m) => a + this.moduleProgress(m.id).pct, 0);
        return { ...s, total, done, pct: Math.round(sum / total), modules: mods.map(m => ({ id: m.id, pct: this.moduleProgress(m.id).pct, done: this.moduleProgress(m.id).complete })) };
      });
    },
    achievements() {
      const o = this.overall();
      const st = this.streak();
      const acc = this.accuracy();
      const dlg = this.completedDialogues();
      const bestQuiz = Object.values(this.state.modules).reduce((m, r) => Math.max(m, r.quizBest || 0), 0);
      const list = [
        { id: 'first', icon: 'sparkles', title: '第一次打卡', desc: '完成首次每日打卡', earned: this.totalCheckins() >= 1, progress: `${Math.min(1, this.totalCheckins())}/1` },
        { id: 'streak3', icon: 'flame', title: '连续 3 天', desc: `当前最长 ${st.longest} 天`, earned: st.longest >= 3, progress: `${Math.min(3, st.longest)}/3` },
        { id: 'streak7', icon: 'flame', title: '一周不断档', desc: `当前最长 ${st.longest} 天`, earned: st.longest >= 7, progress: `${Math.min(7, st.longest)}/7` },
        { id: 'firstmod', icon: 'check-circle', title: '首个板块通关', desc: `已完成 ${o.done}/1`, earned: o.done >= 1, progress: `${Math.min(1, o.done)}/1` },
        { id: 'five', icon: 'book', title: '五个板块通关', desc: `已完成 ${o.done}/5`, earned: o.done >= 5, progress: `${Math.min(5, o.done)}/5` },
        { id: 'half', icon: 'award', title: '半程达人', desc: `已完成 ${o.done}/14`, earned: o.done >= 14, progress: `${Math.min(14, o.done)}/14` },
        { id: 'all', icon: 'trophy', title: '28 板块全通关', desc: `已完成 ${o.done}/28`, earned: o.done >= 28, progress: `${Math.min(28, o.done)}/28` },
        { id: 'dlg10', icon: 'message', title: '对话达人', desc: `已完成 ${dlg}/10 段对话`, earned: dlg >= 10, progress: `${Math.min(10, dlg)}/10` },
        { id: 'quiz100', icon: 'target', title: '小测满分', desc: `最高 ${bestQuiz} 分`, earned: bestQuiz >= 100, progress: `${Math.min(100, bestQuiz)}/100` },
        { id: 'quiz20', icon: 'target', title: '刷题 20 次', desc: `已完成 ${this.totalQuizzes()}/20 次`, earned: this.totalQuizzes() >= 20, progress: `${Math.min(20, this.totalQuizzes())}/20` },
        { id: 'acc80', icon: 'star', title: '正确率 80%', desc: acc.total ? `当前 ${acc.pct}%（至少 20 题）` : '还没有小测记录', earned: acc.total >= 20 && acc.pct >= 80, progress: acc.total ? `${acc.pct}%` : '—' },
        { id: 'hours5', icon: 'clock', title: '累计学习 5 小时', desc: `当前 ${Math.floor(this.totalSeconds() / 360) / 10} 小时`, earned: this.totalSeconds() >= 18000, progress: `${Math.floor(this.totalSeconds() / 360) / 10}/5h` },
      ];
      return list;
    },

    /* ---------------- settings / export / import ---------------- */
    updateSettings(patch) { Object.assign(this.state.settings, patch); this.save(); },
    setName(name) { this.state.name = (name || '').trim().slice(0, 16); this.save(); },
    exportData() {
      return JSON.stringify({ app: 'yijiang-salon-it', exportedAt: new Date().toISOString(), state: this.state }, null, 2);
    },
    importData(text) {
      const obj = JSON.parse(text);
      const raw = obj && obj.state ? obj.state : obj;
      if (!raw || typeof raw !== 'object' || !('modules' in raw) || !('settings' in raw)) throw new Error('数据结构不正确');
      this.state = normalize(raw);
      this.state.modules = this.state.modules || {};
      for (const k in this.state.modules) {
        const r = this.state.modules[k];
        for (const f of ['vocab', 'dialogues', 'pron', 'grammar', 'tasks']) if (!Array.isArray(r[f])) r[f] = [];
      }
      this.save();
    },

    /* ---------------- demo seed (preview only) ---------------- */
    buildDemo() {
      const st = defaultState();
      const today = DU.key();
      st.settings.reminderOn = true; st.settings.reminderTime = '20:00';
      st.daily = { date: today, best: 88, attempts: 1 };
      const dayPlan = [
        [-6, 32, true], [-5, 18, true], [-4, 41, true], [-3, 24, true], [-2, 36, true], [-1, 28, true], [0, 24, true],
      ];
      for (const [off, mins, chk] of dayPlan) {
        const k = DU.add(today, off);
        st.activity[k] = { ...defaultActivity(), seconds: mins * 60, vocab: off % 2 ? 8 : 5, dialogues: 1, quizzes: 1, quizPass: 1, correct: 7 + (off % 3), total: 10, tasks: 1 };
        if (chk) st.checkins[k] = { ts: Date.now() + off * 86400000, minutes: mins };
      }
      const completeModule = (id, best, secs) => {
        const m = MOD_BY_ID.get(id);
        const items = m.sections.flatMap(s => s.items).map(i => i.id);
        st.modules[String(id)] = {
          ...defaultModule(), vocab: items, dialogues: m.dialogues.map(d => d.id),
          pron: this.pronDrills(m).map(p => p.id), grammar: m.grammar.map((_, i) => i), tasks: [0],
          quizBest: best, quizAttempts: 2, seconds: secs, lastVisited: Date.now() - (28 - id) * 3600000, viewed: true, completedAt: Date.now() - 86400000,
        };
      };
      completeModule(1, 92, 1900); completeModule(2, 100, 1700); completeModule(7, 83, 1600); completeModule(16, 75, 1400);
      const m3 = MOD_BY_ID.get(3); const i3 = m3.sections.flatMap(s => s.items);
      st.modules['3'] = { ...defaultModule(), vocab: i3.slice(0, 14).map(i => i.id), dialogues: m3.dialogues.map(d => d.id), pron: this.pronDrills(m3).slice(0, 2).map(p => p.id), grammar: [0], tasks: [0], quizBest: 67, quizAttempts: 1, seconds: 900, lastVisited: Date.now() - 3600000, viewed: true, completedAt: 0 };
      const m4 = MOD_BY_ID.get(4); const i4 = m4.sections.flatMap(s => s.items);
      st.modules['4'] = { ...defaultModule(), vocab: i4.slice(0, 9).map(i => i.id), grammar: [0], quizBest: 0, quizAttempts: 0, seconds: 380, lastVisited: Date.now() - 7200000, viewed: true };
      const m9 = MOD_BY_ID.get(9); const i9 = m9.sections.flatMap(s => s.items);
      st.modules['9'] = { ...defaultModule(), vocab: i9.slice(0, 6).map(i => i.id), quizBest: 0, quizAttempts: 0, seconds: 240, viewed: true };
      st.lastModule = 3;
      // demo wrong book
      const m3items = i3.filter(x => x.kind === 'vocab');
      [m3items[3], m3items[9], m3items[17]].forEach((it, idx) => {
        const q = { qid: `demo:${it.id}`, mid: 3, type: idx === 0 ? 'listening' : idx === 1 ? 'zh2it' : 'it2zh', itemId: it.id, promptIt: it.it, promptZh: it.zh, audio: it.audio, options: [], explain: `${it.it} —— ${it.zh}` };
        st.wrong[q.qid] = { ...q, times: idx + 1, lastWrong: Date.now() - idx * 3600000 };
      });
      st.history = [
        { ts: Date.now() - 1500000, mode: 'module', mid: 3, moduleTitle: '价目表与套餐', total: 6, correct: 4, score: 67 },
        { ts: Date.now() - 86400000, mode: 'module', mid: 16, moduleTitle: '男士专项', total: 6, correct: 5, score: 83 },
        { ts: Date.now() - 2 * 86400000, mode: 'module', mid: 7, moduleTitle: '洗发与护理', total: 6, correct: 5, score: 83 },
        { ts: Date.now() - 3 * 86400000, mode: 'daily', mid: null, moduleTitle: '每日一练', total: 8, correct: 7, score: 88 },
        { ts: Date.now() - 4 * 86400000, mode: 'module', mid: 2, moduleTitle: '需求咨询', total: 6, correct: 6, score: 100 },
      ];
      return st;
    },
  };

  window.DU = DU;
  window.Store = Store;
})();
