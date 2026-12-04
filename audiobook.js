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
        <label class="book-row">
          <span>Speed</span>
          <select class="book-speed">
            <option value="0.85">0.85×</option>
            <option value="1" selected>1×</option>
            <option value="1.15">1.15×</option>
            <option value="1.3">1.3×</option>
            <option value="1.5">1.5×</option>
          </select>
        </label>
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
  const make = $(".book-make"), speedSelect = $(".book-speed"), length = $(".book-length");
  const progress = $(".book-progress"), bar = $(".book-bar span"), status = $(".book-status");
  const done = $(".book-done"), saved = $(".book-saved");
  let kind = "female", running = null, lastFile = null;

  const documentText = () => document.getElementById("niv-pdf-document")?.innerText || "";
  const bookName = () => (document.title || "Audiobook").replace(/\s+—\s+Niv.*$/, "").replace(/[\\/:*?"<>|]+/g, "-").trim() || "Audiobook";
  function minutes(seconds) {
    const total = Math.max(1, Math.round(seconds / 60));
    return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`;
  }

  function showLength() {
    const chars = documentText().replace(/\s+/g, " ").trim().length;
    length.textContent = chars ? `About ${minutes(chars * SECONDS_PER_CHAR / Number(speedSelect.value))} of audio.` : "Open a document first.";
    make.disabled = !chars || !!running;
  }

  function setKind(next) {
    kind = next === "male" ? "male" : "female";
    for (const button of pane.querySelectorAll(".book-seg button")) {
      button.setAttribute("aria-checked", String(button.dataset.kind === kind));
    }
  }
  pane.querySelectorAll(".book-seg button").forEach(button => button.addEventListener("click", () => {
    setKind(button.dataset.kind);
    chrome.storage.local.set({ [SETTINGS]: { kind, speed: Number(speedSelect.value) } });
  }));
  speedSelect.addEventListener("change", () => {
    showLength();
    chrome.storage.local.set({ [SETTINGS]: { kind, speed: Number(speedSelect.value) } });
  });
  chrome.storage.local.get(SETTINGS).then(value => {
    const saved = value[SETTINGS] || {};
    setKind(saved.kind);
    if (saved.speed) speedSelect.value = String(saved.speed);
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
    const text = documentText();
    if (!text.trim() || running) return;
    const chunks = Voice.planChunks(text, { maxBytes: 3000, fallbackLanguage: document.documentElement.lang === "he" ? "he-IL" : "en-US" });
    const controller = new AbortController();
    running = controller;
    make.hidden = true;
    done.hidden = true;
    progress.hidden = false;
    bar.style.width = "0%";
    status.textContent = "Starting…";
    addEventListener("beforeunload", holdPage);
    const started = Date.now();
    try {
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
      saved.textContent = `Saved “${lastFile.name}” · ${minutes(blob.size / 6000)} · ${(blob.size / 1048576).toFixed(1)} MB`;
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
})();
