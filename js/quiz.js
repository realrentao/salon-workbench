/* ==========================================================================
   Quiz — deterministic question generation for module / daily / wrongbook
   ========================================================================== */
(function () {
  const C = window.CURRICULUM;
  const MODULES = C.modules;
  const MOD_BY_ID = new Map(MODULES.map(m => [m.id, m]));
  const TYPE_LABEL = { listening: '听音选意', it2zh: '意译中', zh2it: '中译意' };

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  function itemPool(mid) {
    const m = MOD_BY_ID.get(Number(mid));
    return m.sections.flatMap(s => s.items.map(it => ({ ...it, sectionTitle: s.title })));
  }
  function allPool() {
    return MODULES.flatMap(m => itemPool(m.id).map(it => ({ ...it, mid: m.id, moduleTitle: m.title })));
  }

  function makeQuestion(item, type, mid, rng, qidPrefix) {
    const m = MOD_BY_ID.get(Number(mid));
    const own = itemPool(mid);
    const global = allPool();
    const otherKey = type === 'zh2it' ? 'it' : 'zh';
    const correctText = otherKey === 'it' ? item.it : item.zh;
    const seen = new Set([correctText]);
    const candidates = [];
    // Prefer same-module distractors, then global
    const mix = shuffle(own, rng).concat(shuffle(global, rng));
    for (const it of mix) {
      const t = otherKey === 'it' ? it.it : it.zh;
      if (!t || seen.has(t)) continue;
      seen.add(t); candidates.push(t);
      if (candidates.length >= 3) break;
    }
    const texts = shuffle([correctText, ...candidates], rng);
    const options = texts.map(t => ({ text: t, correct: t === correctText }));
    const typeLabel = TYPE_LABEL[type];
    const promptIt = item.it;
    const promptZh = item.zh;
    let explain = `${item.it} —— ${item.zh}`;
    if (item.note) explain += `。${item.note}`;
    return {
      qid: `${qidPrefix}:${type}:${item.id}`, mid: Number(mid), type, typeLabel,
      itemId: item.id, promptIt, promptZh, audio: item.audio, tts: item.tts || item.it,
      options, correctText, explain, note: item.note || '', sectionTitle: item.sectionTitle || '',
      moduleTitle: m ? m.title : (item.moduleTitle || ''),
    };
  }

  const PATTERN_6 = ['listening', 'it2zh', 'zh2it', 'listening', 'it2zh', 'zh2it'];
  const PATTERN_8 = ['listening', 'it2zh', 'zh2it', 'listening', 'it2zh', 'listening', 'zh2it', 'it2zh'];

  const Quiz = {
    TYPE_LABEL,
    state: { status: 'idle', mode: null, mid: null, title: '', questions: [], index: 0, selected: null, answered: false, details: [], startedAt: 0, duration: 0, score: 0, correct: 0, total: 0, attempt: 0, resultEntry: null },
    _lastWrong: null,

    moduleQuiz(mid, attempt = 0) {
      const m = MOD_BY_ID.get(Number(mid));
      const rng = mulberry32(hashString(`m:${mid}:${attempt}`));
      const pool = shuffle(itemPool(mid).filter(it => it.it && it.zh), rng);
      const picked = pool.slice(0, Math.min(6, pool.length));
      if (!picked.length) return [];
      const types = PATTERN_6.slice();
      const qs = [];
      for (let i = 0; i < 6; i++) {
        const it = picked[i % picked.length];
        const type = types[i % types.length];
        qs.push(makeQuestion(it, type, mid, rng, `m${mid}`));
      }
      return qs;
    },

    dailyQuiz(dateKey) {
      const rng = mulberry32(hashString(`daily:${dateKey}`));
      const pool = shuffle(allPool().filter(it => it.it && it.zh && it.it.length <= 70), rng);
      // diversify by module: no more than 2 per module
      const picked = []; const count = {};
      for (const it of pool) { const c = count[it.mid] || 0; if (c >= 2) continue; picked.push(it); count[it.mid] = c + 1; if (picked.length >= 8) break; }
      const qs = [];
      for (let i = 0; i < picked.length; i++) {
        const it = picked[i]; const type = PATTERN_8[i % PATTERN_8.length];
        qs.push(makeQuestion(it, type, it.mid, rng, `d${dateKey}`));
      }
      return qs;
    },

    wrongQuiz() {
      const wrong = window.Store.wrongList();
      if (!wrong.length) return [];
      const rng = mulberry32(hashString(`wrong:${wrong.map(w => w.qid).join('|')}`));
      return wrong.slice(0, 12).map(w => {
        const opts = Array.isArray(w.options) && w.options.length ? shuffle(w.options, rng) : [];
        return { ...w, options: opts, typeLabel: TYPE_LABEL[w.type] || '错题重练' };
      });
    },

    start(mode, mid, questions, opts = {}) {
      const list = questions || (mode === 'daily' ? this.dailyQuiz(window.DU.key()) : mode === 'wrong' ? this.wrongQuiz() : this.moduleQuiz(mid, opts.attempt || 0));
      if (!list.length) return false;
      const m = mid ? MOD_BY_ID.get(Number(mid)) : null;
      this.state = {
        status: 'active', mode, mid: mid ? Number(mid) : null,
        title: mode === 'daily' ? '每日一练' : mode === 'wrong' ? '错题重练' : `${m.title} · 小测`,
        questions: list, index: 0, selected: null, answered: false, details: [],
        startedAt: Date.now(), duration: 0, score: 0, correct: 0, total: list.length, attempt: opts.attempt || 0, resultEntry: null,
      };
      return true;
    },

    current() { const s = this.state; return s.status === 'active' ? s.questions[s.index] : null; },

    select(idx) {
      const s = this.state;
      if (s.status !== 'active' || s.answered) return null;
      const q = s.questions[s.index];
      if (idx < 0 || idx >= q.options.length) return null;
      s.selected = idx; s.answered = true;
      const correct = !!q.options[idx].correct;
      s.details.push({ qid: q.qid, correct, selectedText: q.options[idx].text, correctText: q.correctText, question: q });
      return correct;
    },

    next() {
      const s = this.state;
      if (s.status !== 'active') return;
      if (s.index < s.questions.length - 1) { s.index++; s.selected = null; s.answered = false; return; }
      this.finish();
    },

    finish() {
      const s = this.state;
      s.correct = s.details.filter(d => d.correct).length;
      s.total = s.questions.length;
      s.score = Math.round(s.correct / s.total * 100);
      s.duration = Math.round((Date.now() - s.startedAt) / 1000);
      s.status = 'result';
      s.resultEntry = window.Store.recordQuiz({ mode: s.mode, mid: s.mid, total: s.total, correct: s.correct, score: s.score, details: s.details });
    },

    reset() {
      this.state = { status: 'idle', mode: null, mid: null, title: '', questions: [], index: 0, selected: null, answered: false, details: [], startedAt: 0, duration: 0, score: 0, correct: 0, total: 0, attempt: 0, resultEntry: null };
    },
  };

  window.Quiz = Quiz;
})();
