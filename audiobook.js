// "Audiobook" tab in the reader sidebar: saves the whole document as one MP3
// using Microsoft's online neural voices (edge-voice.js). Runs in this page, so
// the tab must stay open while it works. Off until the reader presses Make.
(function () {
  "use strict";
  const pane = document.querySelector('#niv-notes [data-pane="audio"]');
  const Voice = globalThis.NivEdgeVoice;
  if (!pane || !Voice) return;

  const SETTINGS = "nivAudiobook";
  const SECONDS_PER_CHAR = 0.054; // ~54 s of speech per 1,000 characters at 1×.

  pane.innerHTML = `
    <div class="book">
      <p class="book-lead">Save this document as an MP3 audiobook to listen anywhere.</p>
      <div class="book-group">
        <div class="book-row">
          <span>Voice</span>
          <div class="book-seg" role="radiogroup" aria-label="Voice">
            <button type="button" role="radio" data-kind="female" aria-checked="true">Female</button>
            <button type="button" role="radio" data-kind="male" aria-checked="false">Male</button>
          </div>
        </div>
        <div class="book-row">
          <span>Speed</span>
          <div class="book-seg book-speeds" role="radiogroup" aria-label="Speed">
            <button type="button" role="radio" data-speed="0.85" aria-checked="false">0.85</button>
            <button type="button" role="radio" data-speed="1" aria-checked="true">1×</button>
            <button type="button" role="radio" data-speed="1.25" aria-checked="false">1.25</button>
            <button type="button" role="radio" data-speed="1.5" aria-checked="false">1.5</button>
            <button type="button" role="radio" data-speed="2" aria-checked="false">2×</button>
          </div>
        </div>
      </div>
      <div class="book-sample">
        <button type="button" class="book-play" aria-label="Hear a sample">
          <svg class="icon-play" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M6 4.5v11l9-5.5z" fill="currentColor"/></svg>
          <svg class="icon-pause" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M6 4.5h3v11H6zM11 4.5h3v11h-3z" fill="currentColor"/></svg>
        </button>
        <div class="book-sample-text">
          <span class="book-sample-title">Hear a sample</span>
          <div class="book-scrub"><span></span></div>
        </div>
        <span class="book-sample-time"></span>
      </div>
      <p class="book-length"></p>
      <button type="button" class="book-make">Make audiobook</button>
      <div class="book-progress" hidden>
        <div class="book-bar"><span></span></div>
        <div class="book-progress-row">
          <span class="book-status" role="status"></span>
          <button type="button" class="book-cancel">Cancel</button>
        </div>
      </div>
      <div class="book-done" hidden>
        <p class="book-saved"></p>
        <button type="button" class="book-again">Download again</button>
      </div>
      <p class="book-note">Uses Microsoft's online voices for Hebrew, English and Spanish, so it sounds different from Niv's live reading. The text is sent to Microsoft. This is an unofficial service and may stop working. Keep this tab open while it works.</p>
    </div>`;

  const $ = selector => pane.querySelector(selector);
  const make = $(".book-make"), length = $(".book-length");
  // Speed: chips; the value also drives the sample's playbackRate live.
  const speedSelect = { value: "1" };
  const progress = $(".book-progress"), bar = $(".book-bar span"), status = $(".book-status");
  const done = $(".book-done"), saved = $(".book-saved");
  let kind = "female", running = null, lastFile = null;

  // The words Niv reads: page labels, running headers and other marked parts
  // (data-niv-ignore) are left out, one line per block.
  function documentText() {
    const root = document.getElementById("niv-pdf-document");
    if (!root) return "";
    const parts = [];
    let lastBlock = null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: node => (node.parentElement?.closest("[data-niv-ignore], script, style, [hidden]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const block = node.parentElement.closest("p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote, figcaption, div, section");
      if (block !== lastBlock && parts.length) parts.push("\n");
      parts.push(node.data);
      lastBlock = block;
    }
    return parts.join("");
  }
  const bookName = () => (document.title || "Audiobook").replace(/\s+—\s+Niv.*$/, "").replace(/[\\/:*?"<>|]+/g, "-").trim() || "Audiobook";
  function minutes(seconds) {
    const total = Math.max(1, Math.round(seconds / 60));
    return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`;
  }

  // The reader lays a long book out in steps: "partial" until the last page
  // is in. An audiobook is made from the whole text only.
  const documentState = () => document.documentElement.dataset.nivDocumentState || "";
  const stillLoading = () => documentState() === "loading" || documentState() === "partial";
  const readerStatus = () => (document.getElementById("pdf-status") || document.getElementById("file-status"))?.textContent.trim() || "";
  // A file too large to show whole: the reader says so in a notice.
  const cutShort = () => Boolean(document.querySelector("#niv-pdf-document .file-notice"));

  function showLength() {
    const chars = documentText().replace(/\s+/g, " ").trim().length;
    const loading = stillLoading();
    length.textContent = !chars ? (loading ? "The document is still loading." : "Open a document first.")
      : `About ${minutes(chars * SECONDS_PER_CHAR / Number(speedSelect.value))} of audio${loading ? " so far; the rest of the book is still loading" : ""}.`;
    make.disabled = (!chars && !loading) || !!running;
  }

  // Waits until the reader has the whole text, showing how far it got.
  function wholeText(signal) {
    return new Promise((resolve, reject) => {
      let timer = 0;
      const finish = () => {
        clearInterval(timer);
        document.removeEventListener("niv:document-ready", check);
        signal.removeEventListener("abort", stop);
      };
      const stop = () => { finish(); reject(new DOMException("Cancelled", "AbortError")); };
      function check() {
        const state = documentState();
        if (state === "error") { finish(); reject(new Error("The document could not be read to the end.")); return; }
        if (!stillLoading()) { finish(); resolve(); return; }
        const pages = readerStatus().match(/(\d[\d,]*) of (\d[\d,]*)/);
        if (pages) {
          const share = Number(pages[1].replace(/,/g, "")) / Math.max(1, Number(pages[2].replace(/,/g, "")));
          bar.style.width = `${Math.round(share * 100)}%`;
          status.textContent = `Loading the whole book first… page ${pages[1]} of ${pages[2]}`;
        } else status.textContent = "Loading the whole book first…";
      }
      document.addEventListener("niv:document-ready", check);
      signal.addEventListener("abort", stop);
      timer = setInterval(check, 400);
      check();
    });
  }

  function setKind(next) {
    kind = next === "male" ? "male" : "female";
    for (const button of pane.querySelectorAll(".book-seg button")) {
      button.setAttribute("aria-checked", String(button.dataset.kind === kind));
    }
  }
  pane.querySelectorAll(".book-seg button").forEach(button => button.addEventListener("click", () => {
    setKind(button.dataset.kind);
    if (!audio.paused) { audio.pause(); play.click(); }
    chrome.storage.local.set({ [SETTINGS]: { kind, speed: Number(speedSelect.value) } });
  }));
  function setSpeed(value) {
    speedSelect.value = String(Number(value) || 1);
    for (const button of pane.querySelectorAll(".book-speeds button")) {
      button.setAttribute("aria-checked", String(Number(button.dataset.speed) === Number(speedSelect.value)));
    }
    audio.playbackRate = Number(speedSelect.value);
  }
  pane.querySelectorAll(".book-speeds button").forEach(button => button.addEventListener("click", () => {
    setSpeed(button.dataset.speed);
    showLength();
    chrome.storage.local.set({ [SETTINGS]: { kind, speed: Number(speedSelect.value) } });
  }));

  // ---- Sample: a few sentences from where the reader is, same voice. Speed
  // changes apply mid-play (playbackRate keeps the pitch). ----
  const audio = new Audio();
  audio.preservesPitch = true;
  const play = $(".book-play"), scrub = $(".book-scrub span"), sampleTime = $(".book-sample-time"), sampleTitle = $(".book-sample-title");
  let sample = { key: "", url: "" };
  function sampleText() {
    const root = document.getElementById("niv-pdf-document");
    // A real paragraph near where the reader is: skip labels, codes, headings
    // and page furniture so the sample sounds like the book.
    const prose = globalThis.NivPdfText?.looksLikeProse || (text => text.split(/\s+/).length >= 10);
    const blocks = root ? [...root.querySelectorAll("p, li, blockquote")].filter(el => !el.closest("[data-niv-ignore]") && prose(el.textContent)) : [];
    const near = blocks.find(el => el.getBoundingClientRect().bottom > innerHeight * 0.25) || blocks[0];
    const text = (near?.textContent || documentText()).replace(/\s+/g, " ").trim();
    const cut = text.slice(0, 320);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    return (end > 80 ? cut.slice(0, end + 1) : cut).trim();
  }
  const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  audio.addEventListener("timeupdate", () => {
    if (audio.duration) scrub.style.width = `${(audio.currentTime / audio.duration) * 100}%`;
    sampleTime.textContent = audio.duration ? clock((audio.duration - audio.currentTime) / audio.playbackRate) : "";
  });
  const showPlaying = on => pane.querySelector(".book-sample").classList.toggle("playing", on);
  audio.addEventListener("play", () => showPlaying(true));
  audio.addEventListener("pause", () => showPlaying(false));
  audio.addEventListener("ended", () => { showPlaying(false); scrub.style.width = "0%"; });
  play.addEventListener("click", async () => {
    if (!audio.paused) { audio.pause(); return; }
    const text = sampleText();
    if (!text) return;
    const key = `${kind}|${text}`;
    if (sample.key !== key) {
      sampleTitle.textContent = "Getting the voice…";
      play.disabled = true;
      try {
        const chunk = Voice.planChunks(text)[0];
        const parts = await Voice.synthesize(chunk.text, { voice: Voice.voiceFor(chunk.language, kind), language: chunk.language })
          .catch(() => Voice.synthesize(chunk.text, { voice: Voice.voiceFor(chunk.language, kind), language: chunk.language }));
        if (sample.url) URL.revokeObjectURL(sample.url);
        sample = { key, url: URL.createObjectURL(new Blob(parts, { type: "audio/mpeg" })) };
        audio.src = sample.url;
      } catch (error) {
        sampleTitle.textContent = "Could not get a sample. Try again.";
        play.disabled = false;
        return;
      }
      play.disabled = false;
    }
    sampleTitle.textContent = `“${text.slice(0, 60)}${text.length > 60 ? "…" : ""}”`;
    audio.playbackRate = Number(speedSelect.value);
    audio.play().catch(() => {});
  });
  chrome.storage.local.get(SETTINGS).then(value => {
    const saved = value[SETTINGS] || {};
    setKind(saved.kind);
    if (saved.speed) setSpeed(saved.speed);
    showLength();
  }).catch(() => {});

  function download(file) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file.blob);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }

  // Leaving the page would throw the work away.
  const holdPage = event => { event.preventDefault(); event.returnValue = ""; };

  make.addEventListener("click", async () => {
    if (running || (!documentText().trim() && !stillLoading())) return;
    const controller = new AbortController();
    running = controller;
    make.hidden = true;
    done.hidden = true;
    progress.hidden = false;
    bar.style.width = "0%";
    status.textContent = "Starting…";
    addEventListener("beforeunload", holdPage);
    try {
      // Never from part of the book: wait for the last page first.
      if (stillLoading()) await wholeText(controller.signal);
      const text = documentText();
      if (!text.trim()) throw new Error("No readable text was found.");
      bar.style.width = "0%";
      status.textContent = "Starting…";
      const chunks = Voice.planChunks(text, { maxBytes: 3000, fallbackLanguage: document.documentElement.lang === "he" ? "he-IL" : "en-US" });
      const started = Date.now();
      const parts = await Voice.makeAudiobook(chunks, {
        kind, speed: Number(speedSelect.value), signal: controller.signal,
        onProgress: share => {
          bar.style.width = `${Math.round(share * 100)}%`;
          const elapsed = (Date.now() - started) / 1000;
          const left = share > 0.03 ? elapsed / share - elapsed : 0;
          status.textContent = `${Math.round(share * 100)}%` + (left ? ` · about ${minutes(left)} left` : "");
        }
      });
      const blob = new Blob(parts, { type: "audio/mpeg" });
      lastFile = { blob, name: `${bookName()}.mp3` };
      download(lastFile);
      // 48 kbit/s mono: 6,000 bytes per second.
      saved.textContent = `Saved “${lastFile.name}” · ${minutes(blob.size / 6000)} · ${(blob.size / 1048576).toFixed(1)} MB` +
        (cutShort() ? ". The file is too large to show whole, so only the part the reader shows is in it." : "");
      done.hidden = false;
    } catch (error) {
      if (error.name !== "AbortError") {
        saved.textContent = `Could not finish: ${error.message} Try again in a minute.`;
        done.hidden = false;
        $(".book-again").hidden = true;
      }
    } finally {
      removeEventListener("beforeunload", holdPage);
      running = null;
      progress.hidden = true;
      make.hidden = false;
      if (lastFile) $(".book-again").hidden = false;
      showLength();
    }
  });

  $(".book-cancel").addEventListener("click", () => running?.abort());
  $(".book-again").addEventListener("click", () => lastFile && download(lastFile));

  // A new file opened in the reader: new length, old result no longer applies.
  const title = document.querySelector("title");
  if (title) new MutationObserver(() => {
    if (running) return;
    lastFile = null;
    done.hidden = true;
    showLength();
  }).observe(title, { childList: true, characterData: true, subtree: true });
  pane.closest("#niv-notes")?.querySelector('[data-tab="audio"]')?.addEventListener("click", showLength);
  document.addEventListener("niv:document-ready", () => { if (!running) showLength(); });
})();
