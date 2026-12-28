// Niv for iPhone: the reader page. Opens /read?url=<link> as a clean article,
// splits it into sentences and reads it aloud through ONE <audio> element:
// MP3 per chunk (a few sentences) from /api/tts, the next chunks fetched ahead,
// played one after another on 'ended' so it keeps going with the screen locked.
// Falls back to the iPhone's own voices (speechSynthesis) when /api/tts fails.
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const audio = $("audio");
  const SPEEDS = [0.8, 1, 1.25, 1.5, 1.75, 2];
  const CHUNK_CHARS = 360;     // a chunk = a few sentences
  const CHUNK_MAX_SENTENCES = 4;
  const PREFETCH = 3;
  const WAIT_LIMIT_MS = 10000;
  const SILENT = "SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYyLjEyLjEwMQAAAAAAAAAAAAAA//OEwAAAAAAAAAAAAEluZm8AAAAPAAAADQAABaAAMzMzMzMzM0REREREREREVVVVVVVVVVVmZmZmZmZmd3d3d3d3d3eIiIiIiIiIiJmZmZmZmZmqqqqqqqqqqru7u7u7u7u7zMzMzMzMzN3d3d3d3d3d7u7u7u7u7u7/////////AAAAAExhdmM2Mi4yOAAAAAAAAAAAAAAAACQDkAAAAAAAAAWgUwWkcQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//NExAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExFMAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKYAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NExKwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NExKwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV";

  const store = {
    get(key, fallback) { try { const v = localStorage.getItem(`niv.${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(`niv.${key}`, JSON.stringify(value)); } catch { /* private mode */ } }
  };

  const state = {
    article: null,
    sentences: [],           // {text, el, lang, read}
    cur: 0,
    playing: false,
    speed: SPEEDS.includes(store.get("speed", 1)) ? store.get("speed", 1) : 1,
    voice: store.get("voice", "female") === "male" ? "male" : "female",
    mode: "edge",            // "edge" (Microsoft voices) or "speech" (iPhone voices)
    failures: 0,
    chunk: null,             // the chunk now in the audio element
    cache: new Map(),        // start index -> chunk
    token: 0,                // bumps on every jump, so stale work stops
    unlocked: false,
    lastUserScroll: 0,
    ownPauseAt: 0            // our own pauses/src swaps, not the lock screen's
  };

  // ---------- Link from the address ----------
  function linkFromLocation() {
    const raw = location.search.match(/[?&]url=(.*)$/s)?.[1] || "";
    if (/^https?:\/\//i.test(raw)) return raw;
    // The Share menu may send a whole message: keep its first link (same rule as the server).
    const text = new URLSearchParams(location.search).get("url") || "";
    const found = text.match(/https?:\/\/[^\s<>"'“”‘’]+/i)?.[0];
    return found ? found.replace(/[).,!?;:]+$/, "") : text.trim();
  }

  // ---------- Home ----------
  function showHome() {
    $("home").hidden = false;
    $("recipe-url").textContent = `${location.origin}/read?url=`;
    $("form").addEventListener("submit", (event) => {
      event.preventDefault();
      let value = $("link").value.trim();
      if (!value) return;
      if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
      location.href = `/read?url=${encodeURIComponent(value)}`;
    });
    // Paste a link that is on the clipboard? Only on tap (iOS asks first), so nothing here.
  }

  // ---------- Reader ----------
  async function openArticle(link) {
    $("reader").hidden = false;
    $("loading").hidden = false;
    $("original").href = link;
    $("original").hidden = false;
    let data, status = 0;
    try {
      const response = await fetch(`/api/article?url=${encodeURIComponent(link)}`);
      status = response.status;
      data = await response.json();
    } catch {
      data = { error: "network" };
    }
    $("loading").hidden = true;
    if (!data || data.error) return showError(link, data?.error, data?.message, status);
    state.article = data;
    renderArticle(data);
    setupPlayer();
  }

  function showError(link, code, message) {
    $("error").hidden = false;
    $("error-original").href = link;
    const titles = {
      "no-article": "This page has no article to read",
      "bad-url": "That link can't be opened",
      "blocked": "That link can't be opened",
      "not-html": "That link is not a web page",
      "too-big": "That page is too big to open",
      "timeout": "The page took too long to load",
      "site-refused": "This site doesn't let Niv open its pages",
      "not-found": "That page doesn't exist",
      "network": "No connection"
    };
    $("error-title").textContent = titles[code] || "Couldn't open this page";
    $("error-text").textContent = code === "no-article"
      ? "Niv looks for the main text of a page, like a news story or a blog post. This page doesn't seem to have one."
      : code === "network" ? "Check your connection and try again."
      : code === "site-refused" ? "Some sites block reading apps. Open the original page instead." : (message || "");
    document.title = "Niv";
  }

  // Sentence splitting: Intl.Segmenter where there is one, else punctuation.
  function splitSentences(text, lang) {
    let parts;
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      try {
        parts = [...new Intl.Segmenter(lang, { granularity: "sentence" }).segment(text)].map((s) => s.segment);
      } catch { parts = null; }
    }
    if (!parts) parts = text.match(/[^.!?…׃]+(?:[.!?…׃]+["'”’)\]]*\s*|$)/g) || [text];
    // Glue tiny bits ("Dr.", "1.") to the sentence before; split very long ones at commas.
    const out = [];
    for (const part of parts) {
      if (!part.trim()) { if (out.length) out[out.length - 1] += part; continue; }
      if (out.length && part.trim().length < 4) { out[out.length - 1] += part; continue; }
      out.push(part);
    }
    const final = [];
    const limit = /^he/.test(lang) ? 220 : 420;
    for (const s of out) {
      if (s.length <= limit) { final.push(s); continue; }
      let rest = s;
      while (rest.length > limit) {
        const head = rest.slice(0, limit);
        let cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "), head.lastIndexOf(": "), head.lastIndexOf(" – "), head.lastIndexOf(" — "));
        if (cut < limit * 0.3) cut = head.lastIndexOf(" ");
        if (cut < limit * 0.15) cut = limit - 1;
        final.push(rest.slice(0, cut + 1));
        rest = rest.slice(cut + 1);
      }
      if (rest) final.push(rest);
    }
    return final;
  }

  const langTag = (lang) => (lang === "he" ? "he-IL" : lang === "es" ? "es-ES" : "en-US");

  function addSentences(parent, text, lang, read = true) {
    for (const piece of splitSentences(text, langTag(lang))) {
      const span = document.createElement("span");
      span.className = "s";
      span.textContent = piece;
      const clean = piece.replace(/\s+/g, " ").trim();
      if (read && clean && /[\p{L}\p{N}]/u.test(clean)) {
        span.dataset.i = String(state.sentences.length);
        state.sentences.push({ text: clean, el: span, lang });
      }
      parent.append(span);
    }
  }

  function renderArticle(article) {
    const lang = article.lang || "en";
    document.documentElement.lang = lang;
    document.title = `${article.title} · Niv`;
    const el = $("article");
    el.dir = article.dir || "ltr";
    el.lang = lang;
    $("site").textContent = article.siteName || "";
    $("byline").textContent = article.byline || "";
    addSentences($("title"), article.title, lang);
    const body = $("body");
    let list = null;
    for (const block of article.blocks || []) {
      if (block.type !== "li") list = null;
      if (block.type === "img") {
        const fig = document.createElement("figure");
        const img = document.createElement("img");
        img.src = block.src; img.alt = block.alt || ""; img.loading = "lazy"; img.decoding = "async"; img.referrerPolicy = "no-referrer";
        img.onerror = () => fig.remove();
        fig.append(img);
        body.append(fig);
        continue;
      }
      let node;
      if (block.type === "h") node = document.createElement("h2");
      else if (block.type === "quote") node = document.createElement("blockquote");
      else if (block.type === "li") {
        if (!list) { list = document.createElement("ul"); body.append(list); }
        node = document.createElement("li");
      } else node = document.createElement("p");
      if (block.type === "caption") node.className = "caption";
      node.dir = "auto";
      addSentences(node, block.text, lang, block.type !== "caption");
      (block.type === "li" ? list : body).append(node);
    }
    el.hidden = false;
    body.addEventListener("click", onTapSentence);
    $("title").addEventListener("click", onTapSentence);
  }

  function onTapSentence(event) {
    if (event.target.closest("a")) return;
    const span = event.target.closest(".s[data-i]");
    if (!span) return;
    // Don't hijack a text selection.
    const sel = window.getSelection?.();
    if (sel && !sel.isCollapsed) return;
    unlockAudio();
    jumpTo(Number(span.dataset.i), true);
  }

  // ---------- Highlight and scroll ----------
  function highlight(index) {
    const prev = state.sentences[state.cur];
    if (prev) prev.el.classList.remove("now");
    state.cur = Math.max(0, Math.min(index, state.sentences.length - 1));
    const s = state.sentences[state.cur];
    if (!s) return;
    s.el.classList.add("now");
    $("progress").style.width = `${(100 * state.cur) / Math.max(1, state.sentences.length - 1)}%`;
    store.set(`pos:${state.article.url}`, state.cur);
    // Follow the reading, unless the reader scrolled by hand a moment ago.
    if (Date.now() - state.lastUserScroll < 5000) return;
    const rect = s.el.getBoundingClientRect();
    const playerTop = $("player").getBoundingClientRect().top || window.innerHeight;
    if (rect.top < 70 || rect.bottom > playerTop - 30) {
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const y = window.scrollY + rect.top - (playerTop - rect.height) / 2.6;
      window.scrollTo({ top: Math.max(0, y), behavior: reduce ? "auto" : "smooth" });
    }
  }
  ["touchmove", "wheel"].forEach((type) => window.addEventListener(type, () => { state.lastUserScroll = Date.now(); }, { passive: true }));

  // ---------- Player UI ----------
  function setPlayButton(mode) { // "paused" | "playing" | "waiting"
    const button = $("play");
    button.classList.toggle("playing", mode === "playing");
    button.classList.toggle("waiting", mode === "waiting");
    button.setAttribute("aria-label", mode === "playing" ? "Pause" : "Play");
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = mode === "paused" ? "paused" : "playing";
  }
  function note(text) {
    $("note").textContent = text || "";
    $("note").hidden = !text;
  }

  function setupPlayer() {
    if (!state.sentences.length) return;
    $("player").hidden = false;
    $("speed").textContent = `${state.speed}×`;
    $("voice").textContent = state.voice === "male" ? "Male" : "Female";
    const saved = Number(store.get(`pos:${state.article.url}`, 0)) || 0;
    if (saved > 0 && saved < state.sentences.length - 1) {
      state.cur = saved;
      state.sentences[saved].el.classList.add("now");
      $("progress").style.width = `${(100 * saved) / Math.max(1, state.sentences.length - 1)}%`;
    }

    $("play").addEventListener("click", () => { unlockAudio(); togglePlay(); });
    $("prev").addEventListener("click", () => { unlockAudio(); jumpTo(state.cur - 1, true); });
    $("next").addEventListener("click", () => { unlockAudio(); jumpTo(state.cur + 1, true); });
    $("speed").addEventListener("click", () => {
      state.speed = SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length];
      store.set("speed", state.speed);
      $("speed").textContent = `${state.speed}×`;
      applySpeed();
      if (state.mode === "speech" && state.playing) jumpTo(state.cur, true);
    });
    $("voice").addEventListener("click", () => {
      state.voice = state.voice === "male" ? "female" : "male";
      store.set("voice", state.voice);
      $("voice").textContent = state.voice === "male" ? "Male" : "Female";
      dropCache();
      if (state.playing) jumpTo(state.cur, true);
    });

    audio.addEventListener("timeupdate", followAudio);
    audio.addEventListener("ended", onChunkEnded);
    audio.addEventListener("playing", () => { if (state.playing && state.chunk && audio.src === state.chunk.url) setPlayButton("playing"); });
    audio.addEventListener("waiting", () => { if (state.playing) setPlayButton("waiting"); });
    audio.addEventListener("pause", () => {
      // Paused from outside (lock screen, headphones, a call): keep our state in step.
      if (Date.now() - state.ownPauseAt < 800) return;
      if (state.playing && !audio.ended && audio.src && !audio.src.startsWith("data:") && audio.currentTime < (audio.duration || Infinity) - 0.05) {
        state.playing = false;
        setPlayButton("paused");
      }
    });

    setupMediaSession();
    // Warm up the first chunk so the first tap starts fast.
    getChunk(state.cur);
  }

  function applySpeed() {
    audio.defaultPlaybackRate = state.speed;
    audio.playbackRate = state.speed;
    if ("preservesPitch" in audio) audio.preservesPitch = true;
    else if ("webkitPreservesPitch" in audio) audio.webkitPreservesPitch = true;
  }

  // iOS lets an <audio> element play from code only after it played once
  // inside a tap. Play a tiny silent clip on the first tap.
  function unlockAudio() {
    if (state.unlocked) return;
    state.unlocked = true;
    try {
      audio.src = `data:audio/mpeg;base64,${SILENT}`;
      const p = audio.play();
      if (p && p.catch) p.catch(() => {});
    } catch { /* ignore */ }
    // speechSynthesis also needs a first call inside a tap on iOS.
    try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } } catch { /* ignore */ }
  }

  function togglePlay() {
    if (state.playing) return pause();
    state.playing = true;
    if (state.mode === "speech") return speakFrom(state.cur);
    // Resume the same chunk where it stopped, or start the current sentence.
    if (state.chunk && audio.src === state.chunk.url && state.cur >= state.chunk.start && state.cur <= state.chunk.end && !audio.ended) {
      applySpeed();
      setPlayButton("playing");
      audio.play().catch(() => playFrom(state.cur));
    } else {
      playFrom(state.cur);
    }
  }

  function pause() {
    state.playing = false;
    state.token++;
    audio.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    setPlayButton("paused");
  }

  function jumpTo(index, start) {
    if (index < 0 || index >= state.sentences.length) return;
    state.token++;
    highlight(index);
    if (start) state.playing = true;
    if (!state.playing) return;
    if (state.mode === "speech") speakFrom(index);
    else playFrom(index);
  }

  // ---------- Chunks: a few sentences per MP3 ----------
  // Hebrew: one short sentence per request (Microsoft's Hebrew voices fail
  // more often on longer text, and their wait is the same for short text).
  const isHebrew = () => state.article?.lang === "he";
  function chunkEnd(start) {
    let end = start, chars = state.sentences[start].text.length;
    const maxChars = isHebrew() ? 150 : CHUNK_CHARS;
    while (end + 1 < state.sentences.length && end - start + 1 < CHUNK_MAX_SENTENCES) {
      const next = state.sentences[end + 1];
      if (chars + next.text.length + 1 > maxChars) break;
      // A heading or the title stands alone, so it gets its own pause.
      if (state.sentences[end].el.closest("h1,h2") || next.el.closest("h1,h2")) break;
      chars += next.text.length + 1;
      end++;
    }
    return end;
  }

  function getChunk(start) {
    if (start >= state.sentences.length) return null;
    const key = `${start}`;
    const cached = state.cache.get(key);
    if (cached && !cached.failed) return cached;
    const end = chunkEnd(start);
    const text = state.sentences.slice(start, end + 1).map((s) => s.text).join(" ");
    const weights = state.sentences.slice(start, end + 1).map((s) => s.text.length + 8);
    const chunk = { start, end, text, weights, url: null, failed: false };
    chunk.ready = fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice: state.voice, rate: 1 })
    }).then(async (response) => {
      if (!response.ok || !(response.headers.get("content-type") || "").includes("audio")) {
        let code = `http-${response.status}`;
        try { code = (await response.json()).error || code; } catch { /* not JSON */ }
        throw new Error(code);
      }
      const blob = await response.blob();
      if (blob.size < 500) throw new Error("voice-empty");
      chunk.url = URL.createObjectURL(blob);
      return chunk;
    }).catch((error) => { chunk.failed = true; chunk.error = String(error?.message || error); return chunk; });
    state.cache.set(key, chunk);
    // Keep memory small: forget chunks far behind.
    if (state.cache.size > 24) {
      for (const [k, c] of state.cache) {
        if (c.end < state.cur - 4 && c !== state.chunk) { if (c.url) URL.revokeObjectURL(c.url); state.cache.delete(k); }
        if (state.cache.size <= 16) break;
      }
    }
    return chunk;
  }

  function dropCache() {
    for (const c of state.cache.values()) if (c.url && c !== state.chunk) URL.revokeObjectURL(c.url);
    state.cache.clear();
  }

  function prefetchAfter(chunk) {
    let next = chunk.end + 1;
    const ahead = isHebrew() ? PREFETCH + 2 : PREFETCH;
    for (let n = 0; n < ahead && next < state.sentences.length; n++) {
      const c = getChunk(next);
      next = c.end + 1;
    }
  }

  async function playFrom(index) {
    const token = ++state.token;
    // Stop what is sounding now, so the old chunk can't move the highlight back.
    if (!audio.paused) { state.ownPauseAt = Date.now(); audio.pause(); }
    state.chunk = null;
    highlight(index);
    const chunk = getChunk(index);
    if (!chunk) return finish();
    if (!chunk.url && !chunk.failed) setPlayButton("waiting");
    // Microsoft's voices are sometimes slow (Hebrew most of all): after a
    // while, read this part with the iPhone's voice and keep fetching ahead.
    // Hebrew voices answer in 6-18 s and the iPhone's Hebrew voice is weak, so
    // wait longer there; with no working device voice, just wait.
    const limit = state.noDevice ? 60000 : isHebrew() ? 25000 : WAIT_LIMIT_MS;
    const ready = await Promise.race([chunk.ready, new Promise((r) => setTimeout(() => r(null), limit))]);
    if (token !== state.token || !state.playing) return;
    if (!ready || chunk.failed) {
      if (chunk.failed) state.cache.delete(`${chunk.start}`);
      state.failures++;
      if (state.noDevice) {
        if (state.failures < 4) return playFrom(index);
        pause();
        return note("The online voices aren't answering right now. Try again in a minute.");
      }
      if (state.failures >= 3 || chunk.error === "too-long") {
        state.mode = "speech";
        note("Using your iPhone's voice: the online voices aren't answering right now.");
      } else {
        note("The online voice is slow; using your iPhone's voice for a moment.");
        prefetchAfter(chunk);
      }
      return speakRange(index, chunk.end, () => { if (state.mode === "edge") playFrom(chunk.end + 1); else speakFrom(chunk.end + 1); });
    }
    state.failures = 0;
    if (state.mode === "edge" && /^(The online voice|Waiting)/.test($("note").textContent)) note("");
    if (window.speechSynthesis) speechSynthesis.cancel();
    state.chunk = chunk;
    state.ownPauseAt = Date.now();
    audio.src = chunk.url;
    applySpeed();
    try {
      await audio.play();
      if (token !== state.token) return;
      setPlayButton("playing");
    } catch (error) {
      // Not allowed to play (no tap yet): wait for the user.
      state.playing = false;
      setPlayButton("paused");
      return;
    }
    prefetchAfter(chunk);
    updateMediaMetadata();
  }

  function followAudio() {
    const chunk = state.chunk;
    if (!chunk || !audio.duration || !isFinite(audio.duration) || audio.src !== chunk.url) return;
    // Which sentence of the chunk: by its share of the characters.
    const total = chunk.weights.reduce((a, b) => a + b, 0);
    const at = (audio.currentTime / audio.duration) * total;
    let sum = 0, i = 0;
    for (; i < chunk.weights.length - 1; i++) { sum += chunk.weights[i]; if (at < sum) break; }
    const index = chunk.start + i;
    if (index !== state.cur) highlight(index);
  }

  function onChunkEnded() {
    if (!state.chunk || audio.src !== state.chunk.url) return;
    const next = state.chunk.end + 1;
    if (!state.playing) return;
    if (next >= state.sentences.length) return finish();
    playFrom(next);
  }

  function finish() {
    state.playing = false;
    setPlayButton("paused");
    store.set(`pos:${state.article.url}`, 0);
  }

  // ---------- Fallback: the iPhone's own voices ----------
  function pickDeviceVoice(lang) {
    const voices = window.speechSynthesis ? speechSynthesis.getVoices() : [];
    const tag = langTag(lang).toLowerCase();
    const short = tag.slice(0, 2);
    const same = voices.filter((v) => v.lang.toLowerCase().replace("_", "-") === tag);
    const near = same.length ? same : voices.filter((v) => v.lang.toLowerCase().startsWith(short));
    const good = near.filter((v) => /enhanced|premium|siri/i.test(`${v.name} ${v.voiceURI}`));
    const male = /aaron|arthur|daniel|fred|gordon|rishi|alex|tom|reed|eddy|jorge|diego|carlos|juan/i;
    const list = good.length ? good : near;
    if (state.voice === "male") return list.find((v) => male.test(v.name)) || list[0] || null;
    return list.find((v) => !male.test(v.name)) || list[0] || null;
  }

  function speakRange(from, to, done) {
    const token = state.token;
    const step = (i) => {
      if (token !== state.token || !state.playing) return;
      if (i > to || i >= state.sentences.length) return done ? done() : finish();
      highlight(i);
      speakOne(i, () => step(i + 1));
    };
    step(from);
  }
  function speakFrom(index) { state.token++; speakRange(index, state.sentences.length - 1, finish); }

  function speakOne(index, next) {
    if (!window.speechSynthesis) { note("This browser can't read aloud."); return pause(); }
    const s = state.sentences[index];
    const u = new SpeechSynthesisUtterance(s.text);
    u.lang = langTag(s.lang);
    const v = pickDeviceVoice(s.lang);
    if (v) u.voice = v;
    u.rate = Math.min(2, Math.max(0.5, state.speed));
    const began = Date.now();
    // A voice that "finishes" a long sentence at once is not really speaking:
    // stop instead of racing through the article.
    const broken = () => {
      if (state.mode === "edge" && !state.noDevice) {
        state.noDevice = true;
        note("Waiting for the online voice…");
        return playFrom(index);
      }
      pause();
      note("This browser can't read aloud with its own voices, and the online voices aren't answering. Try again in a minute.");
    };
    u.onend = () => { if (Date.now() - began < 150 && s.text.length > 25) broken(); else next(); };
    u.onerror = (e) => { if (e.error !== "interrupted" && e.error !== "canceled") broken(); };
    state.ownPauseAt = Date.now();
    audio.pause();
    speechSynthesis.cancel();
    setPlayButton("playing");
    speechSynthesis.speak(u);
  }

  // ---------- Lock screen / Control Center ----------
  function setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    updateMediaMetadata();
    const ms = navigator.mediaSession;
    const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch { /* unsupported */ } };
    set("play", () => { if (!state.playing) togglePlay(); });
    set("pause", () => { if (state.playing) pause(); });
    set("previoustrack", () => jumpTo(state.cur - 1, true));
    set("nexttrack", () => jumpTo(state.cur + 1, true));
    set("stop", () => pause());
  }
  function updateMediaMetadata() {
    if (!("mediaSession" in navigator) || !window.MediaMetadata || !state.article) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: state.article.title,
      artist: state.article.siteName || "Niv",
      album: "Niv",
      artwork: [
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }
      ]
    });
  }

  // ---------- Start ----------
  const link = linkFromLocation();
  if (location.pathname.startsWith("/read") && link) openArticle(link);
  else showHome();

  // For tests in a desktop browser.
  window.__niv = { state, jumpTo, togglePlay };
})();
