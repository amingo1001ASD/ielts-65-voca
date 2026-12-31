(() => {
  'use strict';

  const STORAGE_KEY = 'ielts65_voca_state_v1';
  const SRS_STEPS = [1, 3, 7, 14];
  const STOP_WORDS = new Set([
    'a', 'an', 'the', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
    'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
    'my', 'your', 'his', 'its', 'our', 'their', 'mine', 'yours',
    'to', 'of', 'in', 'on', 'at', 'for', 'with', 'about', 'into', 'by', 'from',
    'and', 'or', 'but', 'so', 'if', 'as', 'than', 'that', 'this', 'these', 'those',
    'do', 'does', 'did', 'have', 'has', 'had', 'can', 'could', 'will', 'would',
    'should', 'may', 'might', 'very', 'really', 'just', 'also', 'too', 'there', 'here'
  ]);

  const DEFAULT_STATE = {
    dailyGoal: 6,
    rate: 1.0,
    theme: 'ALL',
    streak: 0,
    lastStudyDate: null,
    mastery: {}
  };

  /* ---------- Date & String Utilities ---------- */
  function formatDateStr(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getTodayStr() {
    return formatDateStr(new Date());
  }

  function getYesterdayStr() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return formatDateStr(d);
  }

  function addDaysStr(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return formatDateStr(d);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeToken(token) {
    return String(token || '')
      .toLowerCase()
      .replace(/[\u2018\u2019']/g, '')
      .replace(/[^a-z0-9]/g, '');
  }

  function tokenizeSentence(sentence) {
    return String(sentence || '')
      .trim()
      .split(/\s+/)
      .map((raw) => ({ raw, norm: normalizeToken(raw) }))
      .filter((t) => t.norm.length > 0);
  }

  /* ---------- Persistent State & Anki-lite SRS (1 -> 3 -> 7 -> 14 days) ---------- */
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_STATE, mastery: {} };
      const parsed = JSON.parse(raw);
      return {
        dailyGoal: parsed.dailyGoal === 10 ? 10 : 6,
        rate: parsed.rate === 0.8 ? 0.8 : 1.0,
        theme: typeof parsed.theme === 'string' ? parsed.theme : 'ALL',
        streak: Number.isFinite(parsed.streak) ? Math.max(0, parsed.streak) : 0,
        lastStudyDate: typeof parsed.lastStudyDate === 'string' ? parsed.lastStudyDate : null,
        mastery: parsed.mastery && typeof parsed.mastery === 'object' ? parsed.mastery : {}
      };
    } catch {
      return { ...DEFAULT_STATE, mastery: {} };
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }

  function touchStreak() {
    const today = getTodayStr();
    if (state.lastStudyDate === today) return;
    if (state.lastStudyDate === getYesterdayStr()) {
      state.streak += 1;
    } else {
      state.streak = 1;
    }
    state.lastStudyDate = today;
    saveState();
    updateHeaderUI();
  }

  function nextSrsInterval(currentInterval) {
    if (!Number.isFinite(currentInterval) || currentInterval < SRS_STEPS[0]) {
      return SRS_STEPS[0];
    }
    for (const step of SRS_STEPS) {
      if (step > currentInterval) return step;
    }
    return SRS_STEPS[SRS_STEPS.length - 1];
  }

  function recordMastery(wordId, isSuccess) {
    const prev = state.mastery[wordId] || {
      score: 0,
      wrong: 0,
      lastSeen: 0,
      intervalDays: 0,
      dueDate: null
    };

    const intervalDays = isSuccess ? nextSrsInterval(prev.intervalDays) : SRS_STEPS[0];
    const dueDate = addDaysStr(intervalDays);

    const next = {
      score: isSuccess ? Math.min(5, (prev.score || 0) + 1) : 0,
      wrong: isSuccess ? (prev.wrong || 0) : (prev.wrong || 0) + 1,
      lastSeen: Date.now(),
      intervalDays,
      dueDate
    };
    state.mastery[wordId] = next;
    touchStreak();
    saveState();
    return next;
  }

  function getDueCount() {
    const today = getTodayStr();
    return vocabList.reduce((acc, item) => {
      const m = state.mastery[item.id];
      return acc + (m && m.dueDate && m.dueDate <= today ? 1 : 0);
    }, 0);
  }

  /* ---------- Real MP3 + Silent en-AU SpeechSynthesis Fallback Engine ---------- */
  const SpeechEngine = (() => {
    let voices = [];
    let activeBtn = null;
    let currentAudio = null;
    let speakTimer = null;
    let playToken = 0;

    function refreshVoices() {
      if (!('speechSynthesis' in window)) return;
      try {
        const list = window.speechSynthesis.getVoices();
        if (list && list.length > 0) voices = list;
      } catch {
        voices = [];
      }
    }

    if ('speechSynthesis' in window) {
      refreshVoices();
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
      } else {
        window.speechSynthesis.onvoiceschanged = refreshVoices;
      }
    }

    function pickAuVoice() {
      if (!voices.length) refreshVoices();
      const preferredNames = ['William', 'Gordon', 'Lee', 'Karen', 'Catherine', 'Google Australian'];
      const auVoices = voices.filter((v) =>
        (v.lang || '').replace('_', '-').toLowerCase().startsWith('en-au')
      );
      for (const name of preferredNames) {
        const found = auVoices.find((v) => (v.name || '').includes(name));
        if (found) return found;
      }
      if (auVoices.length > 0) return auVoices[0];
      return voices.find((v) => (v.lang || '').toLowerCase().startsWith('en')) || null;
    }

    function clearActive() {
      if (activeBtn) {
        activeBtn.classList.remove('is-speaking');
        activeBtn = null;
      }
    }

    function stop() {
      playToken += 1;
      if (speakTimer) {
        clearTimeout(speakTimer);
        speakTimer = null;
      }
      if (currentAudio) {
        try {
          currentAudio.onended = null;
          currentAudio.onerror = null;
          currentAudio.pause();
          currentAudio.currentTime = 0;
        } catch {
          // Ignore
        }
        currentAudio = null;
      }
      clearActive();
      if ('speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
      }
    }

    function speakWithTtsFallback(text, rate, buttonEl, token) {
      if (token !== playToken) return;
      if (!text || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        clearActive();
        return;
      }

      speakTimer = setTimeout(() => {
        if (token !== playToken) return;
        try {
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(text);
          utter.lang = 'en-AU';
          utter.rate = rate;
          utter.pitch = 1.0;

          const voice = pickAuVoice();
          if (voice) utter.voice = voice;

          if (buttonEl) {
            activeBtn = buttonEl;
            buttonEl.classList.add('is-speaking');
          }

          utter.onend = () => {
            if (token === playToken) clearActive();
          };
          utter.onerror = () => {
            if (token === playToken) clearActive();
          };

          window.speechSynthesis.speak(utter);
        } catch {
          if (token === playToken) clearActive();
        }
      }, 25);
    }

    function resolveAudioSrc(audioKey) {
      if (!audioKey) return null;
      if (window.IELTS_AUDIO_MAP && typeof window.IELTS_AUDIO_MAP[audioKey] === 'string') {
        return window.IELTS_AUDIO_MAP[audioKey];
      }
      return `./assets/audio/${audioKey}.mp3`;
    }

    function speak(text, audioKeyOrOptions = null, maybeOptions = {}) {
      let audioKey = null;
      let options = {};
      if (typeof audioKeyOrOptions === 'string') {
        audioKey = audioKeyOrOptions;
        options = maybeOptions || {};
      } else if (audioKeyOrOptions && typeof audioKeyOrOptions === 'object') {
        options = audioKeyOrOptions;
        audioKey = options.audioKey || null;
      }

      stop();
      const myToken = playToken;
      const rate = typeof options.rate === 'number' ? options.rate : state.rate;
      const buttonEl = options.buttonEl || null;
      const src = resolveAudioSrc(audioKey);

      if (!src) {
        speakWithTtsFallback(text, rate, buttonEl, myToken);
        return true;
      }

      try {
        const audio = new Audio(src);
        audio.preload = 'auto';
        audio.playbackRate = rate;
        if ('preservesPitch' in audio) audio.preservesPitch = true;
        if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;

        currentAudio = audio;
        if (buttonEl) {
          activeBtn = buttonEl;
          buttonEl.classList.add('is-speaking');
        }

        let fellBack = false;
        const triggerFallback = () => {
          if (fellBack || myToken !== playToken) return;
          fellBack = true;
          if (currentAudio === audio) currentAudio = null;
          speakWithTtsFallback(text, rate, buttonEl, myToken);
        };

        audio.onended = () => {
          if (myToken === playToken) {
            currentAudio = null;
            clearActive();
          }
        };
        audio.onerror = triggerFallback;

        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.catch(triggerFallback);
        }
      } catch {
        speakWithTtsFallback(text, rate, buttonEl, myToken);
      }

      return true;
    }

    return { speak, stop, resolveAudioSrc };
  })();

  /* ---------- Diff Algorithms ---------- */
  function diffLetters(expectedRaw, actualRaw) {
    const exp = expectedRaw.trim().toLowerCase();
    const act = actualRaw.trim().toLowerCase();
    const m = exp.length;
    const n = act.length;

    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (exp[i - 1] === act[j - 1]) {
          dp[i][j] = dp[i - 1][j - 1];
        } else {
          dp[i][j] = 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
        }
      }
    }

    const result = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && exp[i - 1] === act[j - 1]) {
        result.push({ type: 'ok', char: act[j - 1], expected: exp[i - 1] });
        i--;
        j--;
      } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
        result.push({ type: 'bad', char: act[j - 1], expected: exp[i - 1] });
        i--;
        j--;
      } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
        result.push({ type: 'miss', char: '_', expected: exp[i - 1] });
        i--;
      } else {
        result.push({ type: 'extra', char: act[j - 1], expected: '' });
        j--;
      }
    }

    result.reverse();
    return {
      exact: exp === act,
      tiles: result
    };
  }

  function diffWords(expectedSentence, actualSentence) {
    const exp = tokenizeSentence(expectedSentence);
    const act = tokenizeSentence(actualSentence);
    const m = exp.length;
    const n = act.length;

    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (exp[i - 1].norm === act[j - 1].norm) {
          dp[i][j] = dp[i - 1][j - 1];
        } else {
          dp[i][j] = 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
        }
      }
    }

    const ops = [];
    let i = m;
    let j = n;
    let correctCount = 0;

    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && exp[i - 1].norm === act[j - 1].norm) {
        ops.push({ type: 'ok', expected: exp[i - 1].raw, actual: act[j - 1].raw });
        correctCount++;
        i--;
        j--;
      } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
        ops.push({ type: 'sub', expected: exp[i - 1].raw, actual: act[j - 1].raw });
        i--;
        j--;
      } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
        ops.push({ type: 'miss', expected: exp[i - 1].raw, actual: '' });
        i--;
      } else {
        ops.push({ type: 'extra', expected: '', actual: act[j - 1].raw });
        j--;
      }
    }

    ops.reverse();
    const accuracy = m > 0 ? Math.round((correctCount / m) * 100) : 0;
    return { ops, accuracy, correctCount, totalExpected: m };
  }

  function evaluateSpeaking(item, transcript) {
    const userTokens = tokenizeSentence(transcript);
    const userSet = new Set(userTokens.map((t) => t.norm));
    const userJoined = userTokens.map((t) => t.norm).join(' ');

    const targetNorm = normalizeToken(item.word);
    const targetStem = targetNorm.length >= 5 ? targetNorm.slice(0, targetNorm.length - 1) : targetNorm;
    const usedTarget =
      userSet.has(targetNorm) ||
      userTokens.some((t) => t.norm.startsWith(targetStem) && targetStem.length >= 4) ||
      userJoined.includes(targetNorm);

    const sampleTokens = tokenizeSentence(item.speakingSample);
    const keywordMap = new Map();
    for (const tok of sampleTokens) {
      if (tok.norm.length >= 3 && !STOP_WORDS.has(tok.norm) && !keywordMap.has(tok.norm)) {
        keywordMap.set(tok.norm, tok.raw.replace(/[^a-zA-Z0-9'-]/g, ''));
      }
    }

    const keywords = [];
    let hitCount = 0;
    for (const [norm, label] of keywordMap.entries()) {
      const stem = norm.length >= 5 ? norm.slice(0, norm.length - 1) : norm;
      const hit =
        userSet.has(norm) ||
        userTokens.some((t) => t.norm.startsWith(stem) && stem.length >= 4);
      if (hit) hitCount++;
      keywords.push({ norm, label, hit });
    }

    const hitRate = keywords.length > 0 ? Math.round((hitCount / keywords.length) * 100) : 0;
    const wordDiff = diffWords(item.speakingSample, transcript);

    return {
      usedTarget,
      hitCount,
      totalKeywords: keywords.length,
      hitRate,
      keywords,
      wordDiff,
      userWordCount: userTokens.length
    };
  }

  /* ---------- Apple Calendar (.ics) Generator ---------- */
  function buildIcsContent() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const y = now.getFullYear();
    const m = pad(now.getMonth() + 1);
    const d = pad(now.getDate());
    const dtStamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
    const dtStart = `${y}${m}${d}T110000`;
    const dtEnd = `${y}${m}${d}T111500`;
    const uid = `ielts65-daily-11am-${y}${m}${d}@ielts65voca.local`;

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//IELTS 6.5 Voca//PWA//ZH-HANT',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      'RRULE:FREQ=DAILY',
      `SUMMARY:IELTS 6.5 每日護眼字卡（${state.dailyGoal} 張練習）`,
      'DESCRIPTION:每天 11:00 輕鬆完成單字、拼音、聽寫與口說，護眼大圖無壓力。',
      'BEGIN:VALARM',
      'TRIGGER:-PT0M',
      'ACTION:DISPLAY',
      'DESCRIPTION:該練今天的 IELTS 6.5 護眼字卡囉！',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ];
    return lines.join('\r\n') + '\r\n';
  }

  function downloadIcs() {
    const content = buildIcsContent();
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ielts-65-daily-11am.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('已下載每日 11:00 行事曆提醒 (.ics)');
  }

  /* ---------- Toast ---------- */
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  /* ---------- Audio Recorder State (Speaking Track A) ---------- */
  let mediaRecorder = null;
  let mediaStream = null;
  let recChunks = [];
  let recUrl = null;
  let recSeconds = 0;
  let recInterval = null;
  let isRecording = false;
  let recErrorMsg = '';

  function cleanupRecorder(clearPlayback = false) {
    if (recInterval) {
      clearInterval(recInterval);
      recInterval = null;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        mediaRecorder.stop();
      } catch {
        // Ignore
      }
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    mediaRecorder = null;
    isRecording = false;
    if (clearPlayback) {
      if (recUrl) {
        URL.revokeObjectURL(recUrl);
        recUrl = null;
      }
      recSeconds = 0;
      recErrorMsg = '';
    }
  }

  /* ---------- App Runtime State ---------- */
  const vocabList = Array.isArray(window.IELTS_VOCAB) ? window.IELTS_VOCAB : [];
  let state = loadState();
  let currentMode = 'vocab';
  let sessionDeck = [];
  let currentIndex = 0;
  let sessionDone = false;

  // Per-card transient UI states
  let vocabFlipped = false;
  let spellingFeedback = null;
  let spellingReveal = false;
  let spellingShowHint = false;
  let dictationFeedback = null;
  let dictationShowZh = false;
  let speakingShowSample = false;
  let speakingFeedback = null;

  function resetCardState() {
    SpeechEngine.stop();
    cleanupRecorder(true);
    vocabFlipped = false;
    spellingFeedback = null;
    spellingReveal = false;
    spellingShowHint = false;
    dictationFeedback = null;
    dictationShowZh = false;
    speakingShowSample = false;
    speakingFeedback = null;
  }

  function cardPriorityBucket(item, today) {
    const m = state.mastery[item.id];
    if (m && m.dueDate && m.dueDate <= today) return 0; // 今日到期複習
    if (m && ((m.wrong || 0) > 0 || (m.score || 0) === 0) && m.lastSeen) return 1; // 不熟
    if (!m || !m.lastSeen) return 2; // 新卡
    return 3; // 未來到期
  }

  function buildSessionDeck() {
    const today = getTodayStr();
    const pool = state.theme === 'ALL'
      ? [...vocabList]
      : vocabList.filter((item) => item.theme === state.theme);

    pool.sort((a, b) => {
      const ba = cardPriorityBucket(a, today);
      const bb = cardPriorityBucket(b, today);
      if (ba !== bb) return ba - bb;

      const ma = state.mastery[a.id] || { score: 0, wrong: 0, lastSeen: 0, dueDate: '9999-99-99' };
      const mb = state.mastery[b.id] || { score: 0, wrong: 0, lastSeen: 0, dueDate: '9999-99-99' };

      if (ba === 0) {
        const da = ma.dueDate || '';
        const db = mb.dueDate || '';
        if (da !== db) return da.localeCompare(db);
      }
      if ((ma.score || 0) !== (mb.score || 0)) return (ma.score || 0) - (mb.score || 0);
      if ((ma.wrong || 0) !== (mb.wrong || 0)) return (mb.wrong || 0) - (ma.wrong || 0);
      return (ma.lastSeen || 0) - (mb.lastSeen || 0);
    });

    sessionDeck = pool.slice(0, Math.min(state.dailyGoal, pool.length));
    currentIndex = 0;
    sessionDone = false;
    resetCardState();
  }

  function currentCard() {
    return sessionDeck[currentIndex] || null;
  }

  function advanceCard() {
    if (currentIndex + 1 < sessionDeck.length) {
      currentIndex += 1;
      resetCardState();
    } else {
      resetCardState();
      sessionDone = true;
      touchStreak();
    }
    render();
  }

  /* ---------- Media Image Helper (Graceful Fallback) ---------- */
  function createCardMediaElement(item) {
    const wrap = document.createElement('div');
    wrap.className = 'card-media';

    const showFallback = () => {
      wrap.innerHTML = '';
      wrap.classList.add('card-media--fallback');
      const initial = document.createElement('div');
      initial.className = 'fallback-initial';
      initial.textContent = (item.word || '?').slice(0, 1).toUpperCase();
      const cap = document.createElement('div');
      cap.className = 'fallback-caption';
      cap.textContent = `${item.theme || 'IELTS 6.5'} · ${item.zh || ''}`;
      wrap.append(initial, cap);
    };

    if (!item.image) {
      showFallback();
      return wrap;
    }

    const img = document.createElement('img');
    img.src = item.image;
    img.alt = `${item.word} (${item.zh})`;
    img.loading = 'eager';
    img.decoding = 'async';
    img.addEventListener('error', showFallback, { once: true });
    wrap.appendChild(img);
    return wrap;
  }

  /* ---------- UI Chrome Updates ---------- */
  function updateHeaderUI() {
    const streakEl = document.getElementById('streak-pill');
    if (streakEl) streakEl.textContent = `連續 ${state.streak} 天`;

    const rateBtn = document.getElementById('btn-toggle-rate');
    if (rateBtn) {
      rateBtn.textContent = state.rate === 0.8 ? '0.8x 慢速' : '1.0x';
      rateBtn.classList.toggle('is-slow', state.rate === 0.8);
    }

    const tabs = document.querySelectorAll('.mode-tab');
    tabs.forEach((btn) => {
      const active = btn.dataset.mode === currentMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const total = sessionDeck.length;
    const progressText = document.getElementById('progress-text');
    const progressFill = document.getElementById('progress-fill');
    const themeBadge = document.getElementById('theme-badge');

    if (themeBadge) {
      themeBadge.textContent = state.theme === 'ALL' ? `全部主題 · ${state.dailyGoal} 張` : state.theme;
    }

    if (total === 0) {
      if (progressText) progressText.textContent = '0 / 0 張';
      if (progressFill) progressFill.style.width = '0%';
    } else if (sessionDone) {
      if (progressText) progressText.textContent = `已完成 ${total} / ${total} 張`;
      if (progressFill) progressFill.style.width = '100%';
    } else {
      if (progressText) progressText.textContent = `第 ${currentIndex + 1} / ${total} 張`;
      const pct = Math.round(((currentIndex + 1) / total) * 100);
      if (progressFill) progressFill.style.width = `${pct}%`;
    }
  }

  function updateSettingsUI() {
    const g6 = document.getElementById('goal-6');
    const g10 = document.getElementById('goal-10');
    if (g6) g6.classList.toggle('is-active', state.dailyGoal === 6);
    if (g10) g10.classList.toggle('is-active', state.dailyGoal === 10);

    const themeSelect = document.getElementById('theme-select');
    if (themeSelect && themeSelect.options.length <= 1 && vocabList.length > 0) {
      const themes = [...new Set(vocabList.map((v) => v.theme).filter(Boolean))];
      for (const th of themes) {
        const opt = document.createElement('option');
        opt.value = th;
        opt.textContent = th;
        themeSelect.appendChild(opt);
      }
    }
    if (themeSelect) themeSelect.value = state.theme;

    const statDue = document.getElementById('stat-due');
    const statMastered = document.getElementById('stat-mastered');
    const statTotal = document.getElementById('stat-total');
    const masteredCount = Object.values(state.mastery).filter((m) => m && m.score >= 2).length;
    if (statDue) statDue.textContent = String(getDueCount());
    if (statMastered) statMastered.textContent = String(masteredCount);
    if (statTotal) statTotal.textContent = String(vocabList.length);
  }

  /* ---------- Renderers ---------- */
  function renderDoneView(stage) {
    const modeNames = {
      vocab: '單字字卡',
      spelling: '拼音關',
      dictation: '聽寫關',
      speaking: '說話關'
    };
    const nextOrder = ['vocab', 'spelling', 'dictation', 'speaking'];
    const idx = nextOrder.indexOf(currentMode);
    const nextMode = idx >= 0 && idx < nextOrder.length - 1 ? nextOrder[idx + 1] : null;

    const card = document.createElement('section');
    card.className = 'done-card';
    card.innerHTML = `
      <div class="done-badge" aria-hidden="true">✓</div>
      <h2>完成本輪${escapeHtml(modeNames[currentMode])}！</h2>
      <p>今天已完成 ${sessionDeck.length} 張核心字卡，目前連續練習 ${state.streak} 天。</p>
    `;

    if (nextMode) {
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'btn btn--primary btn--full';
      nextBtn.textContent = `直接進入下一關：${modeNames[nextMode]}`;
      nextBtn.addEventListener('click', () => {
        currentMode = nextMode;
        currentIndex = 0;
        sessionDone = false;
        resetCardState();
        render();
      });
      card.appendChild(nextBtn);
    }

    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'btn btn--secondary btn--full';
    restartBtn.textContent = '再抽一輪字卡（到期複習優先）';
    restartBtn.addEventListener('click', () => {
      buildSessionDeck();
      render();
    });
    card.appendChild(restartBtn);

    stage.appendChild(card);
  }

  /* --- Mode 1: Vocab --- */
  function renderVocabMode(stage, item) {
    const card = document.createElement('article');
    card.className = 'card';
    card.setAttribute('aria-label', '單字字卡');

    card.appendChild(createCardMediaElement(item));

    const head = document.createElement('div');
    head.className = 'word-head';

    const m = state.mastery[item.id];
    const today = getTodayStr();
    let srsBadgeHtml = '';
    if (m && m.dueDate && m.dueDate <= today) {
      srsBadgeHtml = '<span class="srs-pill srs-pill--due">今日複習</span>';
    } else if (m && m.intervalDays >= 3) {
      srsBadgeHtml = `<span class="srs-pill">${m.intervalDays} 天排程</span>`;
    }

    const left = document.createElement('div');
    left.innerHTML = `
      <h1 class="word-main">${escapeHtml(item.word)}</h1>
      <div class="word-meta">
        <span class="pos-pill">${escapeHtml(item.pos)}</span>
        <span class="phonetic">${escapeHtml(item.phonetic)}</span>
        ${srsBadgeHtml}
      </div>
    `;

    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'btn btn--audio';
    speakBtn.textContent = '發音';
    speakBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      SpeechEngine.speak(item.word, `${item.id}_word`, { buttonEl: speakBtn });
    });

    head.append(left, speakBtn);
    card.appendChild(head);

    const meaning = document.createElement('div');
    meaning.className = 'meaning-block';
    meaning.innerHTML = `
      <p class="zh-meaning">${escapeHtml(item.zh)}</p>
      <div class="memory-hook">記憶點：${escapeHtml(item.hint)}</div>
    `;

    if (Array.isArray(item.synonyms) && item.synonyms.length > 0) {
      const synRow = document.createElement('div');
      synRow.className = 'synonym-row';
      const synLabel = document.createElement('span');
      synLabel.className = 'synonym-label';
      synLabel.textContent = '雅思常考同義替換';
      const synChips = document.createElement('div');
      synChips.className = 'synonym-chips';
      for (const syn of item.synonyms) {
        const chip = document.createElement('span');
        chip.className = 'synonym-chip';
        chip.textContent = syn;
        synChips.appendChild(chip);
      }
      synRow.append(synLabel, synChips);
      meaning.appendChild(synRow);
    }

    card.appendChild(meaning);

    const exBox = document.createElement('div');
    exBox.className = 'example-box';
    exBox.innerHTML = `
      <p class="example-en">${escapeHtml(item.exampleEn)}</p>
      <p class="example-zh">${escapeHtml(item.exampleZh)}</p>
    `;

    const exSpeakBtn = document.createElement('button');
    exSpeakBtn.type = 'button';
    exSpeakBtn.className = 'btn btn--audio-soft';
    exSpeakBtn.textContent = '聽例句發音';
    exSpeakBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      SpeechEngine.speak(item.exampleEn, `${item.id}_example`, { buttonEl: exSpeakBtn });
    });
    exBox.appendChild(exSpeakBtn);
    card.appendChild(exBox);

    stage.appendChild(card);

    // Bottom Thumb Actions
    const actions = document.createElement('div');
    actions.className = 'btn-row';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn btn--retry';
    retryBtn.textContent = '再練一次';
    retryBtn.addEventListener('click', () => {
      recordMastery(item.id, false);
      if (currentIndex < sessionDeck.length - 1) {
        sessionDeck.push(item);
      }
      showToast('已重置為明天複習，稍後會再出現');
      advanceCard();
    });

    const knowBtn = document.createElement('button');
    knowBtn.type = 'button';
    knowBtn.className = 'btn btn--primary';
    knowBtn.textContent = '記住了';
    knowBtn.addEventListener('click', () => {
      const updated = recordMastery(item.id, true);
      showToast(`已排程：${updated.intervalDays} 天後複習`);
      advanceCard();
    });

    actions.append(retryBtn, knowBtn);
    stage.appendChild(actions);
  }

  /* --- Mode 2: Spelling --- */
  function renderSpellingMode(stage, item) {
    const card = document.createElement('section');
    card.className = 'card';

    card.appendChild(createCardMediaElement(item));

    const promptHeader = document.createElement('div');
    promptHeader.className = 'word-head';
    promptHeader.innerHTML = `
      <div>
        <p class="zh-meaning">${escapeHtml(item.zh)}</p>
        <div class="word-meta">
          <span class="pos-pill">${escapeHtml(item.pos)}</span>
          <span class="phonetic">${escapeHtml(item.phonetic)}</span>
        </div>
      </div>
    `;

    const audioBtn = document.createElement('button');
    audioBtn.type = 'button';
    audioBtn.className = 'btn btn--audio';
    audioBtn.textContent = '聽發音';
    audioBtn.addEventListener('click', () => {
      SpeechEngine.speak(item.word, `${item.id}_word`, { buttonEl: audioBtn });
    });
    promptHeader.appendChild(audioBtn);
    card.appendChild(promptHeader);

    const hintRow = document.createElement('div');
    hintRow.className = 'hint-toggle-row';
    const hintToggleBtn = document.createElement('button');
    hintToggleBtn.type = 'button';
    hintToggleBtn.className = 'chip-btn';
    hintToggleBtn.textContent = spellingShowHint ? '隱藏記憶提示' : '看記憶提示';
    hintToggleBtn.addEventListener('click', () => {
      spellingShowHint = !spellingShowHint;
      render();
    });
    hintRow.appendChild(hintToggleBtn);
    card.appendChild(hintRow);

    if (spellingShowHint) {
      const hook = document.createElement('div');
      hook.className = 'memory-hook';
      hook.textContent = `記憶點：${item.hint}`;
      card.appendChild(hook);
    }

    const form = document.createElement('form');
    form.style.display = 'flex';
    form.style.flexDirection = 'column';
    form.style.gap = '10px';

    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'spelling-input';
    input.className = 'text-input text-input--spelling';
    input.placeholder = '輸入英文單字拼寫...';
    input.autocapitalize = 'none';
    input.autocomplete = 'off';
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;
    if (spellingFeedback && spellingFeedback.rawInput) {
      input.value = spellingFeedback.rawInput;
    }

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn btn--primary btn--full';
    submitBtn.textContent = '檢查拼寫';

    form.append(input, submitBtn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) {
        showToast('先輸入單字再檢查喔');
        input.focus();
        return;
      }
      const diff = diffLetters(item.word, val);
      spellingFeedback = { ...diff, rawInput: val };
      spellingReveal = false;
      recordMastery(item.id, diff.exact);
      if (diff.exact) {
        SpeechEngine.speak(item.word, `${item.id}_word`);
      }
      render();
    });
    card.appendChild(form);

    if (spellingFeedback) {
      const fb = document.createElement('div');
      fb.className = `feedback-box ${spellingFeedback.exact ? 'feedback-box--pass' : 'feedback-box--error'}`;

      const title = document.createElement('p');
      title.className = `feedback-title ${spellingFeedback.exact ? 'feedback-title--pass' : 'feedback-title--error'}`;
      title.textContent = spellingFeedback.exact
        ? '全對！拼寫非常準確'
        : '有一點小誤差，看逐字母比對（綠＝對、紅＝錯或漏）';
      fb.appendChild(title);

      const tileRow = document.createElement('div');
      tileRow.className = 'letter-diff';
      for (const t of spellingFeedback.tiles) {
        const span = document.createElement('span');
        if (t.type === 'ok') {
          span.className = 'char-tile char-tile--ok';
          span.textContent = t.char;
        } else if (t.type === 'miss') {
          span.className = 'char-tile char-tile--miss';
          span.textContent = spellingReveal ? t.expected : '_';
          span.title = '漏掉字母';
        } else {
          span.className = 'char-tile char-tile--bad';
          span.textContent = t.char;
          span.title = '拼錯或多餘字母';
        }
        tileRow.appendChild(span);
      }
      fb.appendChild(tileRow);

      if (!spellingFeedback.exact && spellingReveal) {
        const ans = document.createElement('p');
        ans.className = 'muted-note';
        ans.innerHTML = `正確拼寫：<strong style="color: var(--pass); font-size: 1.15rem; letter-spacing: 0.04em;">${escapeHtml(item.word)}</strong>`;
        fb.appendChild(ans);
      }

      const btnRow = document.createElement('div');
      btnRow.className = 'btn-row';

      if (!spellingFeedback.exact) {
        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'btn btn--secondary';
        revealBtn.textContent = spellingReveal ? '隱藏正解' : '顯示正解';
        revealBtn.addEventListener('click', () => {
          spellingReveal = !spellingReveal;
          render();
        });

        const tryAgainBtn = document.createElement('button');
        tryAgainBtn.type = 'button';
        tryAgainBtn.className = 'btn btn--primary';
        tryAgainBtn.textContent = '再試一次';
        tryAgainBtn.addEventListener('click', () => {
          spellingFeedback = null;
          spellingReveal = false;
          render();
          const inp = document.getElementById('spelling-input');
          if (inp) inp.focus();
        });
        btnRow.append(revealBtn, tryAgainBtn);
      } else {
        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'btn btn--pass btn--full';
        nextBtn.style.gridColumn = '1 / -1';
        nextBtn.textContent = '下一題';
        nextBtn.addEventListener('click', advanceCard);
        btnRow.appendChild(nextBtn);
      }

      fb.appendChild(btnRow);

      if (!spellingFeedback.exact) {
        const skipBtn = document.createElement('button');
        skipBtn.type = 'button';
        skipBtn.className = 'btn btn--secondary btn--full';
        skipBtn.textContent = '先看下一題';
        skipBtn.addEventListener('click', advanceCard);
        fb.appendChild(skipBtn);
      }

      card.appendChild(fb);
    }

    stage.appendChild(card);
  }

  /* --- Mode 3: Dictation --- */
  function renderDictationMode(stage, item) {
    const card = document.createElement('section');
    card.className = 'card';

    const topNote = document.createElement('div');
    topNote.innerHTML = `
      <span class="prompt-kicker">聽寫關 · 別人說什麼我寫下來</span>
      <p class="muted-note" style="margin-top: 4px;">先聽完整句，再打下聽到的英文（自動忽略大小寫與標點）。</p>
    `;
    card.appendChild(topNote);

    const audioRow = document.createElement('div');
    audioRow.className = 'btn-row';

    const playNormalBtn = document.createElement('button');
    playNormalBtn.type = 'button';
    playNormalBtn.className = 'btn btn--primary';
    playNormalBtn.textContent = '播放句子';
    playNormalBtn.addEventListener('click', () => {
      SpeechEngine.speak(item.dictationEn, `${item.id}_dictation`, { buttonEl: playNormalBtn });
    });

    const playSlowBtn = document.createElement('button');
    playSlowBtn.type = 'button';
    playSlowBtn.className = 'btn btn--secondary';
    playSlowBtn.textContent = '0.8x 慢速重播';
    playSlowBtn.addEventListener('click', () => {
      SpeechEngine.speak(item.dictationEn, `${item.id}_dictation`, { rate: 0.8, buttonEl: playSlowBtn });
    });

    audioRow.append(playNormalBtn, playSlowBtn);
    card.appendChild(audioRow);

    const hintRow = document.createElement('div');
    hintRow.className = 'hint-toggle-row';
    const zhToggle = document.createElement('button');
    zhToggle.type = 'button';
    zhToggle.className = 'chip-btn';
    zhToggle.textContent = dictationShowZh ? '隱藏中文提示' : '顯示中文意思提示';
    zhToggle.addEventListener('click', () => {
      dictationShowZh = !dictationShowZh;
      render();
    });
    hintRow.appendChild(zhToggle);
    card.appendChild(hintRow);

    if (dictationShowZh) {
      const zhBox = document.createElement('div');
      zhBox.className = 'notice-box';
      zhBox.textContent = `中文意思：${item.dictationZh}`;
      card.appendChild(zhBox);
    }

    const form = document.createElement('form');
    form.style.display = 'flex';
    form.style.flexDirection = 'column';
    form.style.gap = '10px';

    const textarea = document.createElement('textarea');
    textarea.id = 'dictation-input';
    textarea.className = 'text-area';
    textarea.placeholder = '輸入你聽到的英文句子...';
    textarea.autocapitalize = 'none';
    textarea.setAttribute('autocorrect', 'off');
    textarea.spellcheck = false;
    if (dictationFeedback && dictationFeedback.rawInput) {
      textarea.value = dictationFeedback.rawInput;
    }

    const checkBtn = document.createElement('button');
    checkBtn.type = 'submit';
    checkBtn.className = 'btn btn--primary btn--full';
    checkBtn.textContent = '核對聽寫';

    form.append(textarea, checkBtn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = textarea.value.trim();
      if (!val) {
        showToast('請先輸入聽到的句子');
        textarea.focus();
        return;
      }
      const result = diffWords(item.dictationEn, val);
      dictationFeedback = { ...result, rawInput: val };
      recordMastery(item.id, result.accuracy >= 85);
      render();
    });
    card.appendChild(form);

    if (dictationFeedback) {
      const passed = dictationFeedback.accuracy >= 85;
      const fb = document.createElement('div');
      fb.className = `feedback-box ${passed ? 'feedback-box--pass' : 'feedback-box--error'}`;

      const head = document.createElement('p');
      head.className = `feedback-title ${passed ? 'feedback-title--pass' : 'feedback-title--error'}`;
      head.textContent = `聽寫準確率 ${dictationFeedback.accuracy}%（${dictationFeedback.correctCount} / ${dictationFeedback.totalExpected} 字）`;
      fb.appendChild(head);

      const legend = document.createElement('div');
      legend.className = 'diff-legend';
      legend.innerHTML = `
        <span class="legend-dot"><span class="legend-swatch" style="background: var(--pass-soft); border: 1px solid var(--pass);"></span>正確</span>
        <span class="legend-dot"><span class="legend-swatch" style="background: var(--miss-bg); border: 1px dashed var(--miss-text);"></span>漏聽</span>
        <span class="legend-dot"><span class="legend-swatch" style="background: var(--error-soft); border: 1px solid var(--error);"></span>拼錯／多字</span>
      `;
      fb.appendChild(legend);

      const diffWrap = document.createElement('div');
      diffWrap.className = 'word-diff';
      for (const op of dictationFeedback.ops) {
        if (op.type === 'ok') {
          const s = document.createElement('span');
          s.className = 'w-tok w-tok--ok';
          s.textContent = op.expected;
          diffWrap.appendChild(s);
        } else if (op.type === 'miss') {
          const s = document.createElement('span');
          s.className = 'w-tok w-tok--miss';
          s.textContent = `漏: ${op.expected}`;
          diffWrap.appendChild(s);
        } else if (op.type === 'sub') {
          const bad = document.createElement('span');
          bad.className = 'w-tok w-tok--bad';
          bad.textContent = op.actual;
          const fix = document.createElement('span');
          fix.className = 'w-tok w-tok--fix';
          fix.textContent = op.expected;
          diffWrap.append(bad, fix);
        } else if (op.type === 'extra') {
          const bad = document.createElement('span');
          bad.className = 'w-tok w-tok--bad';
          bad.textContent = op.actual;
          diffWrap.appendChild(bad);
        }
      }
      fb.appendChild(diffWrap);

      const ref = document.createElement('div');
      ref.className = 'notice-box';
      ref.innerHTML = `
        <strong>完整原句：</strong>${escapeHtml(item.dictationEn)}<br />
        <span>${escapeHtml(item.dictationZh)}</span>
      `;
      fb.appendChild(ref);

      const row = document.createElement('div');
      row.className = 'btn-row';
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn--secondary';
      retryBtn.textContent = '重聽再寫';
      retryBtn.addEventListener('click', () => {
        dictationFeedback = null;
        render();
        SpeechEngine.speak(item.dictationEn, `${item.id}_dictation`, { rate: 0.8 });
      });

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'btn btn--primary';
      nextBtn.textContent = '下一題';
      nextBtn.addEventListener('click', advanceCard);

      row.append(retryBtn, nextBtn);
      fb.appendChild(row);
      card.appendChild(fb);
    }

    stage.appendChild(card);
  }

  /* --- Mode 4: Speaking (Dual-Track iPhone Stable) --- */
  async function startRecording() {
    recErrorMsg = '';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      recErrorMsg = '目前瀏覽器環境不支援網頁錄音（iPhone 需使用 Safari 並透過 HTTPS 開啟），你可以直接使用下方「鍵盤麥克風即時核對框」。';
      render();
      return;
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recChunks = [];
      mediaRecorder = new MediaRecorder(mediaStream);

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recChunks.push(ev.data);
      };

      mediaRecorder.onstop = () => {
        if (recChunks.length > 0) {
          if (recUrl) URL.revokeObjectURL(recUrl);
          const mime = mediaRecorder && mediaRecorder.mimeType ? mediaRecorder.mimeType : 'audio/webm';
          const blob = new Blob(recChunks, { type: mime });
          recUrl = URL.createObjectURL(blob);
        }
        if (mediaStream) {
          mediaStream.getTracks().forEach((t) => t.stop());
          mediaStream = null;
        }
        isRecording = false;
        if (recInterval) {
          clearInterval(recInterval);
          recInterval = null;
        }
        render();
      };

      mediaRecorder.start();
      isRecording = true;
      recSeconds = 0;
      recInterval = setInterval(() => {
        recSeconds += 1;
        const timerEl = document.getElementById('rec-timer');
        if (timerEl) timerEl.textContent = formatTimer(recSeconds);
      }, 1000);
      render();
    } catch {
      cleanupRecorder(false);
      recErrorMsg = '尚未取得麥克風權限，或此裝置沒有可用麥克風。請在瀏覽器允許麥克風，或直接用下方鍵盤麥克風核對。';
      render();
    }
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        mediaRecorder.stop();
      } catch {
        cleanupRecorder(false);
        render();
      }
    }
  }

  function formatTimer(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function renderSpeakingMode(stage, item) {
    const card = document.createElement('section');
    card.className = 'card';

    card.appendChild(createCardMediaElement(item));

    const promptBox = document.createElement('div');
    promptBox.className = 'prompt-box';
    promptBox.innerHTML = `
      <span class="prompt-kicker">IELTS 口說題目</span>
      <p class="prompt-text">${escapeHtml(item.speakingPrompt)}</p>
      <span class="target-chip">目標單字：${escapeHtml(item.word)}（${escapeHtml(item.zh)}）</span>
    `;

    const sampleControls = document.createElement('div');
    sampleControls.className = 'btn-row';

    const playSampleBtn = document.createElement('button');
    playSampleBtn.type = 'button';
    playSampleBtn.className = 'btn btn--audio-soft';
    playSampleBtn.textContent = '聽示範發音';
    playSampleBtn.addEventListener('click', () => {
      SpeechEngine.speak(item.speakingSample, `${item.id}_speaking`, { buttonEl: playSampleBtn });
    });

    const toggleSampleBtn = document.createElement('button');
    toggleSampleBtn.type = 'button';
    toggleSampleBtn.className = 'btn btn--secondary';
    toggleSampleBtn.textContent = speakingShowSample ? '隱藏示範句' : '看 6.5 示範句';
    toggleSampleBtn.addEventListener('click', () => {
      speakingShowSample = !speakingShowSample;
      render();
    });

    sampleControls.append(playSampleBtn, toggleSampleBtn);
    promptBox.appendChild(sampleControls);

    if (speakingShowSample) {
      const sampleText = document.createElement('div');
      sampleText.className = 'notice-box';
      sampleText.textContent = item.speakingSample;
      promptBox.appendChild(sampleText);
    }

    card.appendChild(promptBox);

    // Track A: One-Tap Recording & Playback
    const trackA = document.createElement('div');
    trackA.className = 'track-panel';
    trackA.innerHTML = `
      <h3 class="track-title">A. 一鍵錄音與回放</h3>
      <p class="track-sub">錄下自己的回答，再按上方「聽示範發音」直接對照語氣與發音。</p>
    `;

    const recRow = document.createElement('div');
    recRow.className = 'rec-row';

    const recBtn = document.createElement('button');
    recBtn.type = 'button';
    recBtn.id = 'btn-record';
    recBtn.className = isRecording ? 'btn rec-btn--active' : 'btn btn--primary';
    recBtn.style.flex = '1';
    recBtn.textContent = isRecording ? '停止錄音' : (recUrl ? '重新錄音' : '開始錄音');
    recBtn.addEventListener('click', () => {
      if (isRecording) {
        stopRecording();
      } else {
        startRecording();
      }
    });
    recRow.appendChild(recBtn);

    if (isRecording) {
      const timer = document.createElement('span');
      timer.id = 'rec-timer';
      timer.className = 'rec-timer';
      timer.textContent = formatTimer(recSeconds);
      recRow.appendChild(timer);
    }
    trackA.appendChild(recRow);

    if (recUrl) {
      const audio = document.createElement('audio');
      audio.className = 'audio-player';
      audio.controls = true;
      audio.src = recUrl;
      trackA.appendChild(audio);
    }

    if (recErrorMsg) {
      const err = document.createElement('div');
      err.className = 'notice-box';
      err.textContent = recErrorMsg;
      trackA.appendChild(err);
    }
    card.appendChild(trackA);

    // Track B: iPhone Keyboard Dictation Check Box
    const trackB = document.createElement('div');
    trackB.className = 'track-panel';
    trackB.innerHTML = `
      <h3 class="track-title">B. iPhone 鍵盤麥克風即時核對框</h3>
      <p class="track-sub">點進下方文字框 → 按 iPhone 鍵盤右下角「麥克風」唸出回答 → 按核對（完全不靠易當機的網頁語音辨識）。</p>
    `;

    const speakInput = document.createElement('textarea');
    speakInput.id = 'speaking-input';
    speakInput.className = 'text-area';
    speakInput.placeholder = '點這裡用 iPhone 鍵盤麥克風唸出你的英文回答...';
    if (speakingFeedback && speakingFeedback.rawInput) {
      speakInput.value = speakingFeedback.rawInput;
    }

    const checkSpeakBtn = document.createElement('button');
    checkSpeakBtn.type = 'button';
    checkSpeakBtn.id = 'btn-check-speaking';
    checkSpeakBtn.className = 'btn btn--primary btn--full';
    checkSpeakBtn.textContent = '核對發音與用字';
    checkSpeakBtn.addEventListener('click', () => {
      const val = speakInput.value.trim();
      if (!val) {
        showToast('請先用鍵盤麥克風唸出或輸入回答');
        speakInput.focus();
        return;
      }
      const evalRes = evaluateSpeaking(item, val);
      speakingFeedback = { ...evalRes, rawInput: val };
      recordMastery(item.id, evalRes.usedTarget || evalRes.hitRate >= 50);
      render();
    });

    trackB.append(speakInput, checkSpeakBtn);

    if (speakingFeedback) {
      const fb = document.createElement('div');
      const good = speakingFeedback.usedTarget && speakingFeedback.hitRate >= 40;
      fb.className = `feedback-box ${good ? 'feedback-box--pass' : ''}`;

      const summary = document.createElement('p');
      summary.className = `feedback-title ${good ? 'feedback-title--pass' : ''}`;
      summary.textContent = `目標字「${item.word}」：${speakingFeedback.usedTarget ? '已成功用上 ✓' : '還沒偵測到'} ｜ 關鍵字命中率 ${speakingFeedback.hitRate}%`;
      fb.appendChild(summary);

      const kwWrap = document.createElement('div');
      kwWrap.className = 'word-diff';
      for (const kw of speakingFeedback.keywords) {
        const chip = document.createElement('span');
        chip.className = kw.hit ? 'w-tok w-tok--ok' : 'w-tok w-tok--miss';
        chip.textContent = kw.hit ? `✓ ${kw.label}` : kw.label;
        kwWrap.appendChild(chip);
      }
      fb.appendChild(kwWrap);

      const diffNote = document.createElement('p');
      diffNote.className = 'muted-note';
      diffNote.textContent = `已說出 ${speakingFeedback.userWordCount} 個英文單字（綠＝命中示範關鍵字、灰藍＝可補上的表達）。`;
      fb.appendChild(diffNote);

      trackB.appendChild(fb);
    }

    card.appendChild(trackB);

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn btn--secondary btn--full';
    nextBtn.textContent = '下一題';
    nextBtn.addEventListener('click', advanceCard);
    card.appendChild(nextBtn);

    stage.appendChild(card);
  }

  /* ---------- Main Render ---------- */
  function render() {
    updateHeaderUI();
    updateSettingsUI();

    const stage = document.getElementById('stage');
    if (!stage) return;
    stage.innerHTML = '';

    if (!vocabList.length) {
      stage.innerHTML = `
        <div class="loading-card">
          <p>找不到單字資料（window.IELTS_VOCAB），請確認 data/vocab.js 已就緒。</p>
        </div>
      `;
      return;
    }

    if (sessionDone || !currentCard()) {
      renderDoneView(stage);
      return;
    }

    const item = currentCard();
    if (currentMode === 'vocab') {
      renderVocabMode(stage, item);
    } else if (currentMode === 'spelling') {
      renderSpellingMode(stage, item);
    } else if (currentMode === 'dictation') {
      renderDictationMode(stage, item);
    } else if (currentMode === 'speaking') {
      renderSpeakingMode(stage, item);
    }
  }

  /* ---------- Modals & Global Listeners ---------- */
  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    updateSettingsUI();
    el.hidden = false;
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = true;
  }

  function bindGlobalEvents() {
    // Mode tabs
    document.querySelectorAll('.mode-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.mode;
        if (!nextMode || nextMode === currentMode) return;
        currentMode = nextMode;
        sessionDone = false;
        resetCardState();
        render();
      });
    });

    // Rate toggle (AU William voice fixed)
    document.getElementById('btn-toggle-rate')?.addEventListener('click', () => {
      state.rate = state.rate === 1.0 ? 0.8 : 1.0;
      saveState();
      updateHeaderUI();
      showToast(state.rate === 0.8 ? '語速：0.8x 慢速清晰' : '語速：1.0x 正常');
    });

    // Settings modal open/close
    document.getElementById('btn-open-settings')?.addEventListener('click', () => openModal('settings-modal'));

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.hidden = true;
      });
    });

    // Daily goal buttons
    document.querySelectorAll('[data-goal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const goal = Number(btn.dataset.goal) === 10 ? 10 : 6;
        state.dailyGoal = goal;
        saveState();
        buildSessionDeck();
        render();
        showToast(`已切換為每日 ${goal} 張`);
      });
    });

    // Theme filter
    document.getElementById('theme-select')?.addEventListener('change', (e) => {
      state.theme = e.target.value || 'ALL';
      saveState();
      buildSessionDeck();
      render();
      showToast(state.theme === 'ALL' ? '已切換：全部主題' : `已切換主題：${state.theme}`);
    });

    // Apple Calendar .ics
    document.getElementById('btn-download-ics')?.addEventListener('click', downloadIcs);

    // Export JSON
    document.getElementById('btn-export-json')?.addEventListener('click', () => {
      const payload = {
        app: 'ielts-65-voca',
        version: 2,
        exportedAt: new Date().toISOString(),
        state
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ielts-65-backup-${getTodayStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      showToast('已匯出進度備份 JSON');
    });

    // Import JSON
    document.getElementById('input-import-json')?.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || '{}'));
          const incoming = parsed.state || parsed;
          if (!incoming || typeof incoming !== 'object') throw new Error('Invalid');
          state = {
            dailyGoal: incoming.dailyGoal === 10 ? 10 : 6,
            rate: incoming.rate === 0.8 ? 0.8 : 1.0,
            theme: typeof incoming.theme === 'string' ? incoming.theme : 'ALL',
            streak: Number.isFinite(incoming.streak) ? Math.max(0, incoming.streak) : 0,
            lastStudyDate: typeof incoming.lastStudyDate === 'string' ? incoming.lastStudyDate : null,
            mastery: incoming.mastery && typeof incoming.mastery === 'object' ? incoming.mastery : {}
          };
          saveState();
          buildSessionDeck();
          render();
          showToast('進度匯入成功！');
        } catch {
          showToast('JSON 格式不正確，無法匯入');
        }
        e.target.value = '';
      };
      reader.readAsText(file);
    });

    // Reset progress
    document.getElementById('btn-reset-progress')?.addEventListener('click', () => {
      if (!window.confirm('確定要清除所有本機學習紀錄與複習排程嗎？')) return;
      state = { ...DEFAULT_STATE, mastery: {} };
      saveState();
      buildSessionDeck();
      render();
      showToast('已清除所有本機進度');
    });
  }

  /* ---------- Service Worker Registration ---------- */
  function registerSW() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  /* ---------- Expose Debug/Test Helpers ---------- */
  window.IELTS_APP = {
    buildIcsContent,
    diffLetters,
    diffWords,
    evaluateSpeaking,
    speak: SpeechEngine.speak,
    nextSrsInterval
  };

  /* ---------- Boot ---------- */
  function init() {
    bindGlobalEvents();
    buildSessionDeck();
    render();
    registerSW();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
