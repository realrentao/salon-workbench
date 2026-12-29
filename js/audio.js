/* ==========================================================================
   Player — global audio queue (vocab / phrases / dialogues / summaries)
   ========================================================================== */
(function () {
  const DU = window.DU;
  let seq = 0;

  const Player = {
    queue: [], index: -1, current: null, playing: false, rate: 1, loop: false, autoNext: true, autoScroll: false,
    audio: null, queueOpen: false, _fallback: false, _speaking: false, _token: 0, inited: false, _blocked: false, _blockedAt: 0,

    init() {
      if (this.inited) return;
      this.inited = true;
      this.audio = document.getElementById('playerAudio') || new Audio();
      this.audio.preload = 'auto';
      this.audio.setAttribute('playsinline', '');
      this.el = {
        bar: document.getElementById('playerBar'),
        badge: document.getElementById('playerBadge'),
        title: document.getElementById('playerTitle'),
        sub: document.getElementById('playerSub'),
        toggle: document.getElementById('playerToggle'),
        prev: document.getElementById('playerPrev'),
        next: document.getElementById('playerNext'),
        cur: document.getElementById('playerCur'),
        dur: document.getElementById('playerDur'),
        progress: document.getElementById('playerProgress'),
        fill: document.getElementById('playerProgressFill'),
        rate: document.getElementById('playerRate'),
        loop: document.getElementById('playerLoop'),
        close: document.getElementById('playerClose'),
        queueBtn: document.getElementById('playerQueueBtn'),
        queuePos: document.getElementById('playerQueuePos'),
        queue: document.getElementById('playerQueue'),
      };
      const a = this.audio;
      a.addEventListener('loadedmetadata', () => { this.syncTime(); });
      a.addEventListener('durationchange', () => this.syncTime());
      a.addEventListener('timeupdate', () => { if (!this._fallback) this.syncTime(); });
      a.addEventListener('play', () => { this.playing = true; this._fallback = false; this.syncBar(); this.syncActive(); this.emit('play'); });
      a.addEventListener('pause', () => {
        if (this._fallback) return;
        this.playing = false; this.syncBar(); this.syncActive(); this.emit('pause');
      });
      a.addEventListener('ended', () => { if (!this._fallback) this.handleEnded(); });
      a.addEventListener('error', () => { if (this.current) this.fallbackSpeak(); });

      this.el.toggle.addEventListener('click', () => this.toggle());
      const nowEl = this.el.bar.querySelector('.player-now');
      if (nowEl) nowEl.addEventListener('click', () => this.toggle());
      this.el.prev.addEventListener('click', () => this.prev());
      this.el.next.addEventListener('click', () => this.next(true));
      this.el.close.addEventListener('click', () => this.stop());
      this.el.rate.addEventListener('change', () => this.setRate(parseFloat(this.el.rate.value)));
      this.el.loop.addEventListener('click', () => this.setLoop(!this.loop));
      this.el.queueBtn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleQueue(); });
      this.el.progress.addEventListener('click', (e) => this.seekFromEvent(e));
      this.el.progress.addEventListener('keydown', (e) => {
        if (!this.current || !isFinite(this.audio.duration)) return;
        if (e.key === 'ArrowRight') { this.audio.currentTime = Math.min(this.audio.duration, this.audio.currentTime + 5); e.preventDefault(); }
        if (e.key === 'ArrowLeft') { this.audio.currentTime = Math.max(0, this.audio.currentTime - 5); e.preventDefault(); }
      });
      document.addEventListener('click', (e) => {
        if (this.queueOpen && !e.target.closest('#playerQueue') && !e.target.closest('#playerQueueBtn')) this.toggleQueue(false);
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.queueOpen) this.toggleQueue(false);
      });
      // if an earlier play() was blocked (autoplay policy / embedded preview), retry on the next user gesture
      document.addEventListener('pointerdown', () => {
        if (!this._blocked || !this.current) return;
        const mr = document.getElementById('modalRoot');
        if (mr && !mr.hidden) return; // a dialog is open — don't fight the user's click
        this._blocked = false; this._start();
      }, true);
    },

    /* Start/resume playback and surface any rejection (autoplay blocked, unsupported source…) */
    _start() {
      const a = this.audio;
      a.muted = false;
      if (!(a.volume > 0)) a.volume = 1;
      let p;
      try { p = a.play(); } catch (e) { this._playFailed(e); return; }
      if (p && p.then) p.then(() => { this._blocked = false; }).catch((err) => this._playFailed(err));
    },

    _playFailed(err) {
      const name = (err && err.name) || 'Error';
      if (name === 'AbortError') return; // superseded by a newer load — not a real failure
      this.playing = false; this._blocked = true; this.syncBar(); this.syncActive();
      const now = Date.now();
      if (now - this._blockedAt < 6000) return;
      this._blockedAt = now;
      if (name === 'NotAllowedError' && window.App && window.App.promptAudioBlocked) {
        window.App.promptAudioBlocked();
      } else if (window.App && window.App.toast) {
        if (name === 'NotAllowedError') window.App.toast('这个窗口拦截了声音播放：请在新窗口或用系统浏览器（Edge / Chrome）打开 index.html', 'alert');
        else window.App.toast('播放没能启动（' + name + '），请再点一次播放键', 'alert');
      }
      this.emit('blocked', { error: name });
    },

    emit(type, detail) {
      document.dispatchEvent(new CustomEvent('player:' + type, { detail: detail || { current: this.current, index: this.index } }));
    },

    makeItem(item) {
      return {
        uid: 'q' + (++seq), audio: item.audio || '', title: item.title || '', sub: item.sub || '', badge: item.badge || '意语女声',
        lang: item.lang || 'it', tts: item.tts || item.title || '', moduleId: item.moduleId || null, kind: item.kind || ''
      };
    },

    /**
     * items: [{audio,title,sub,badge,lang,tts,moduleId,kind}]
     * opts: {rate, loop, autoNext, autoScroll, keepRate}
     */
    playQueue(items, start = 0, opts = {}) {
      this.init();
      if (!items || !items.length) return;
      const s = window.Store ? window.Store.state.settings : {};
      this.queue = items.map(x => x.uid && x._player ? x : Object.assign(this.makeItem(x), { _player: true }));
      this.index = Math.max(0, Math.min(start, this.queue.length - 1));
      this.rate = opts.rate != null ? opts.rate : (s.rate || 1);
      this.loop = opts.loop != null ? opts.loop : !!s.loop;
      this.autoNext = opts.autoNext != null ? opts.autoNext : s.autoNext !== false;
      this.autoScroll = !!opts.autoScroll;
      this.single = !!opts.single;
      this._token++;
      this.stopSpeech();
      this.loadCurrent(true);
    },

    playSingle(item, opts = {}) {
      this.init();
      this.playQueue([item], 0, { ...opts, loop: false, autoNext: false, single: true });
    },

    loadCurrent(autoplay) {
      if (this.index < 0 || this.index >= this.queue.length) return;
      this.current = this.queue[this.index];
      this._fallback = false;
      this.autoScroll = this.autoScroll || false;
      const a = this.audio;
      try { a.pause(); } catch (e) {}
      this._blocked = false;
      a.src = this.current.audio;
      a.playbackRate = this.rate;
      try { a.currentTime = 0; } catch (e) {}
      try { a.load(); } catch (e) {}
      this._time = { cur: 0, dur: 0 };
      this.syncBar(true);
      if (autoplay) this._start();
      this.emit('track', { current: this.current, index: this.index, queue: this.queue });
    },

    toggle() {
      if (!this.current) return;
      if (this._fallback || this._speaking) { this.stopSpeech(); this.playing = false; this._fallback = false; this.syncBar(); this.syncActive(); return; }
      if (this.audio.paused || this.audio.ended) {
        if (this.audio.ended) this.audio.currentTime = 0;
        this._start();
      } else {
        this.audio.pause();
      }
    },

    next(manual = false) {
      if (!this.queue.length) return;
      if (this.index < this.queue.length - 1) {
        this.index++; this.stopSpeech(); this.loadCurrent(true);
      } else if (this.loop || manual) {
        this.index = 0; this.stopSpeech(); this.loadCurrent(true);
      } else {
        this.playing = false; this.syncBar(); this.syncActive();
      }
    },

    prev() {
      if (!this.queue.length) return;
      if (this.audio && !this._fallback && this.audio.currentTime > 3 && this.index >= 0) {
        this.audio.currentTime = 0; return;
      }
      if (this.index > 0) { this.index--; this.stopSpeech(); this.loadCurrent(true); }
      else if (this.loop || this.queue.length > 1) { this.index = this.queue.length - 1; this.stopSpeech(); this.loadCurrent(true); }
    },

    jump(i) {
      if (i < 0 || i >= this.queue.length) return;
      this.index = i; this.stopSpeech(); this.toggleQueue(false); this.loadCurrent(true);
    },

    handleEnded() {
      if (this.single) {
        this.playing = false; this.syncBar(); this.syncActive(); this.emit('ended'); return;
      }
      const last = this.index >= this.queue.length - 1;
      if (!last) {
        if (this.autoNext) { this.index++; this.stopSpeech(); this.loadCurrent(true); }
        else { this.playing = false; this.syncBar(); this.syncActive(); }
        return;
      }
      if (this.loop) { this.index = 0; this.stopSpeech(); this.loadCurrent(true); return; }
      this.playing = false; this.syncBar(); this.syncActive(); this.emit('ended');
    },

    /* Fallback via browser speechSynthesis if an mp3 cannot be loaded */
    fallbackSpeak() {
      if (!this.current) return;
      const myToken = ++this._token;
      this._fallback = true;
      this.playing = false;
      const finish = () => { if (myToken !== this._token) return; this._fallback = false; this.playing = false; this.syncBar(); this.syncActive(); };
      if (!('speechSynthesis' in window)) { finish(); window.App && window.App.toast && window.App.toast('音频加载失败，请检查 audio 文件夹是否完整', 'alert'); return; }
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(this.current.tts || this.current.title);
        u.lang = this.current.lang === 'zh' ? 'zh-CN' : 'it-IT';
        u.rate = this.rate;
        u.onend = () => { if (myToken !== this._token) return; finish(); if (!this.single) { if (this.index < this.queue.length - 1 && this.autoNext) this.next(); else if (this.loop && this.index === this.queue.length - 1) this.next(); } };
        u.onerror = () => finish();
        this._speaking = true; this.playing = true; this.syncBar(); this.syncActive();
        window.speechSynthesis.speak(u);
        if (window.App && window.App.toast) window.App.toast('该条音频改用浏览器朗读（请确认 audio 文件已生成）', 'info');
      } catch (e) { finish(); }
    },

    stopSpeech() {
      this._speaking = false;
      try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) {}
    },

    stop() {
      this._token++;
      this.stopSpeech();
      try { this.audio.pause(); } catch (e) {}
      this.queue = []; this.index = -1; this.current = null; this.playing = false; this._fallback = false; this.autoScroll = false;
      this.toggleQueue(false);
      this.syncBar(); this.syncActive(); this.emit('stop');
    },

    seekFromEvent(e) {
      if (!this.current || this._fallback) return;
      const dur = this.audio.duration;
      if (!isFinite(dur) || dur <= 0) return;
      const r = this.el.progress.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      this.audio.currentTime = ratio * dur;
      this.syncTime();
    },

    setRate(rate) {
      this.rate = rate || 1;
      if (this.audio) this.audio.playbackRate = this.rate;
      if (this.el && this.el.rate) this.el.rate.value = String(this.rate);
      if (this.current && this._fallback) { this.stopSpeech(); this._fallback = false; this.fallbackSpeak(); }
      this.emit('rate', { rate: this.rate });
    },

    setLoop(v) {
      this.loop = !!v;
      if (this.el) this.el.loop.classList.toggle('on', this.loop);
      this.emit('loop', { loop: this.loop });
    },

    toggleQueue(force) {
      this.queueOpen = force != null ? !!force : !this.queueOpen;
      if (!this.el) return;
      this.el.queue.hidden = !this.queueOpen;
      if (this.queueOpen) this.renderQueue();
    },

    renderQueue() {
      const q = this.queue;
      if (!q.length) { this.el.queue.innerHTML = '<div class="pq-head">播放列表为空</div>'; return; }
      const rows = q.map((it, i) => `<div class="pq-item ${i === this.index ? 'current' : ''}" data-pq-index="${i}"><span class="pq-pos">${i + 1}</span><div class="pq-main"><strong>${window.App ? App.esc(it.title) : it.title}</strong><span>${window.App ? App.esc(it.sub || '') : (it.sub || '')}</span></div></div>`).join('');
      this.el.queue.innerHTML = `<div class="pq-head"><span>播放列表 · 共 ${q.length} 条</span><span>${this.loop ? '列表循环' : (this.single ? '单条播放' : (this.autoNext ? '顺序连播' : '播完暂停'))}</span></div>${rows}`;
      this.el.queue.querySelectorAll('.pq-item').forEach(el => el.addEventListener('click', () => this.jump(Number(el.dataset.pqIndex))));
    },

    syncTime() {
      const a = this.audio;
      const dur = isFinite(a.duration) ? a.duration : 0;
      const cur = isFinite(a.currentTime) ? a.currentTime : 0;
      this.el.cur.textContent = DU.mmss(cur);
      this.el.dur.textContent = dur ? DU.mmss(dur) : '0:00';
      const pct = dur ? Math.max(0, Math.min(100, cur / dur * 100)) : 0;
      this.el.fill.style.width = pct + '%';
      this.el.progress.setAttribute('aria-valuenow', Math.round(pct));
    },

    syncBar(forceShow) {
      if (!this.el) return;
      const has = !!this.current;
      this.el.bar.hidden = !has;
      document.body.classList.toggle('has-player', has);
      if (!has) return;
      const c = this.current;
      this.el.badge.textContent = c.badge || (c.lang === 'zh' ? '中文导学' : '意语女声');
      this.el.title.textContent = c.title || '—';
      this.el.sub.textContent = c.sub || '—';
      this.el.queuePos.textContent = `${this.index + 1}/${this.queue.length}`;
      this.el.rate.value = String(this.rate);
      this.el.loop.classList.toggle('on', this.loop);
      this.el.bar.classList.toggle('playing', this.playing);
      this.el.toggle.innerHTML = `<svg class="ic"><use href="#i-${this.playing ? 'pause' : 'play'}"></use></svg>`;
      this.el.toggle.setAttribute('aria-label', this.playing ? '暂停' : '播放');
      if (this.queueOpen) this.renderQueue();
      if (!this._fallback) this.syncTime();
      this.syncActive();
    },

    syncActive() {
      document.querySelectorAll('[data-audio-row]').forEach(el => {
        el.classList.toggle('is-audio-active', !!(this.current && !this._fallback && el.dataset.audioPath === this.current.audio && this.playing));
      });
      if (this.autoScroll && this.current && this.playing && !this._fallback) {
        const el = document.querySelector(`[data-audio-row][data-audio-path="${cssEscape(this.current.audio)}"]`);
        if (el) {
          const r = el.getBoundingClientRect();
          if (r.top < 90 || r.bottom > window.innerHeight - 190) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    },

    /* convenience for UI icons */
    setButtonIcon(btn, playing) { if (btn) btn.innerHTML = `<svg class="ic"><use href="#i-${playing ? 'pause' : 'play'}"></use></svg>`; }
  };

  function cssEscape(s) { return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }
  window.Player = Player;
})();
