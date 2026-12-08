// Following an AI answer that is still being written (ChatGPT, Claude, Gemini,
// Google AI Mode and any other AI answer Niv reads). tts-player.js asks this
// module three things while it reads an answer:
//   - is the site still writing it? (`signal`: each site's real markers, kept
//     in the one MARKERS table below)
//   - has it finished? (`isFinished`: markers cleared AND the text has been
//     still for a short grace period)
//   - what is ready to read next? (`planNext`: only complete sentences, found
//     again by text after the site re-renders, never repeating or skipping)
// Pure logic, no timers: the player owns the observer and the clock.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivAnswerStream = api;
})(globalThis, function () {
  "use strict";

  // Each site's real "still writing" markers, checked on the answer, the
  // elements inside it, and its turn (the nearest ancestor holding `turn`).
  //   writing: any match means the site is still writing this answer
  //   written: any match means the site says this answer is done
  //   state:   [attribute, value that means done]; any other value = writing
  //   stop:    the composer's stop button; counts for the latest answer only
  const MARKERS = {
    chatgpt: {
      turn: "[data-talvt-turn-state]",
      state: ["data-talvt-turn-state", "complete"],
      writing: [".result-streaming", ".streaming-animation", "[aria-busy='true']"],
      written: ["[aria-busy='false']"],
      stop: "[data-testid='stop-button'], button[aria-label='Stop streaming' i], form button[aria-label='Stop' i]"
    },
    claude: {
      turn: "[data-is-streaming]",
      state: ["data-is-streaming", "false"],
      writing: ["[aria-busy='true']"],
      written: [],
      stop: "button[aria-label='Stop response' i]"
    },
    gemini: {
      turn: "model-response",
      state: null,
      writing: ["[aria-busy='true']"],
      written: ["[aria-busy='false']"],
      stop: "button[aria-label='Stop response' i], button[aria-label='Stop generating' i]"
    },
    // Google AI Mode and anything else: the standard busy flag only.
    other: { turn: "", state: null, writing: ["[aria-busy='true']"], written: ["[aria-busy='false']"], stop: "" }
  };

  function siteFor(hostname) {
    hostname = String(hostname || "").toLowerCase();
    if (/(^|\.)(chatgpt\.com|chat\.openai\.com)$/.test(hostname)) return "chatgpt";
    if (/(^|\.)claude\.ai$/.test(hostname)) return "claude";
    if (hostname === "gemini.google.com") return "gemini";
    return "other";
  }

  // How long the text must stay still before the answer counts as finished.
  // SETTLE_MS: the site's own marker says done. One second lets the last
  //   words that are still being revealed land, and rides over a marker that
  //   flickers while the site re-renders, without making the final sentence
  //   feel late.
  // QUIET_MS: no marker says anything (unknown or changed markup), so only
  //   the text tells. Streams pause for a second or two between bursts; three
  //   seconds rides that out, and the cost is only a short silent wait after
  //   the last sentence of an answer that really has ended.
  // STALL_MS: the site still says "writing" but nothing changed for this
  //   long (a stuck marker); stop quietly. Long enough for a slow tool call.
  const SETTLE_MS = 1000;
  const QUIET_MS = 3000;
  const STALL_MS = 180000;

  function safe(fn) {
    try { return fn(); } catch (error) { return null; }
  }

  // Buttons don't count: ChatGPT puts aria-busy="false" on every copy/like
  // button under an answer, even while the answer is still being written.
  const notButton = el => !!el && String(el.tagName).toUpperCase() !== "BUTTON";
  function anyIn(scope, selectors) {
    for (const selector of selectors) {
      if (safe(() => (scope.matches?.(selector) && notButton(scope)) ||
        [...(scope.querySelectorAll?.(selector) || [])].some(notButton))) return true;
    }
    return false;
  }

  // "on" = still writing, "off" = the site says done, "unknown" = no marker.
  // `latest` (a boolean, or a function asked only when a stop button exists)
  // says whether this is the newest answer on the page.
  function signal(answer, { site = "other", latest = true, doc = answer?.ownerDocument } = {}) {
    if (!answer) return "unknown";
    const markers = MARKERS[site] || MARKERS.other;
    const turn = (markers.turn && safe(() => answer.closest?.(markers.turn))) || answer;
    // The composer's Stop button wins for the newest answer: ChatGPT flashes
    // its turn state "complete" before the writing starts (live, 2026-12-08).
    if (markers.stop && doc && safe(() => doc.querySelector(markers.stop)) &&
        (typeof latest === "function" ? latest() : latest)) return "on";
    if (markers.state) {
      const [name, doneValue] = markers.state;
      const holder = turn.hasAttribute?.(name) ? turn : safe(() => answer.querySelector?.(`[${name}]`));
      if (holder) return holder.getAttribute(name) === doneValue ? "off" : "on";
    }
    if (anyIn(turn, markers.writing)) return "on";
    if (anyIn(turn, markers.written)) return "off";
    return "unknown";
  }

  function isFinished(state, stillMs) {
    if (state === "on") return false;
    return stillMs >= (state === "off" ? SETTLE_MS : QUIET_MS);
  }

  // Milliseconds until isFinished turns true if nothing changes (Infinity
  // while the site is writing).
  function finishIn(state, stillMs) {
    if (state === "on") return Infinity;
    return Math.max(0, (state === "off" ? SETTLE_MS : QUIET_MS) - stillMs);
  }

  function isStalled(state, stillMs) {
    return state === "on" && stillMs >= STALL_MS;
  }

  // End of the last complete sentence: end punctuation (closing quotes or
  // brackets included) followed by a space. Until the space arrives the text
  // can still change ("3." may become "3.14"), so that part waits.
  function readyEnd(text) {
    text = String(text || "");
    let end = 0;
    for (const match of text.matchAll(/[.!?…。！？؟]["'”’)\]]*(?=\s)/gu)) end = match.index + match[0].length;
    return end;
  }

  function endsSentence(text) {
    return /[.!?…。！？؟]["'”’)\]]*$/u.test(String(text || "").trim());
  }

  // Where reading continues in `text` (the answer from where reading began)
  // after `read` was queued. -1 when the place cannot be found.
  function placeAfter(text, read) {
    if (!read) return 0;
    if (text.startsWith(read)) return read.length;
    // The site re-rendered: try shorter and shorter tails of what was read,
    // taking the copy nearest to where the place should be, so a change
    // earlier on or a repeated phrase does not move it.
    for (const size of [60, 40, 24, 12]) {
      const anchor = read.slice(-size).trim();
      if (anchor.length < 8) continue;
      let best = -1;
      for (let at = text.indexOf(anchor); at !== -1; at = text.indexOf(anchor, at + 1)) {
        const end = at + anchor.length;
        if (best === -1 || Math.abs(end - read.length) < Math.abs(best - read.length)) best = end;
      }
      if (best !== -1) return best;
    }
    return -1;
  }

  // fullText: the answer's whole text now. start: where reading began in it.
  // read: the text queued so far, from `start`. finished: isFinished(...).
  // Returns the new start and read text (re-anchored to the current text),
  // `next`, the part to queue now ("" when nothing new is ready), and `at`,
  // where `next` begins, counted from the new start.
  function planNext(fullText, start, read, finished) {
    fullText = String(fullText || "");
    read = String(read || "");
    start = Math.max(0, Math.min(start || 0, fullText.length));
    const lead = text => text.length - text.replace(/^\s+/u, "").length;
    let from = start + lead(fullText.slice(start));
    let at = fullText.startsWith(read, from) ? read.length : -1;
    if (at === -1) {
      // Text before the reading point changed length: find where reading
      // began by its first words, nearest to the old place.
      const head = read.slice(0, 60);
      if (head.length >= 8) {
        let best = -1;
        for (let i = fullText.indexOf(head); i !== -1; i = fullText.indexOf(head, i + 1)) {
          if (best === -1 || Math.abs(i - start) < Math.abs(best - start)) best = i;
        }
        if (best !== -1) {
          from = best;
          at = placeAfter(fullText.slice(from), read);
        }
      }
    }
    // The start of what was read was itself re-rendered: find the place by
    // the last words read instead.
    if (at === -1) at = placeAfter(fullText.slice(from), read);
    const suffix = fullText.slice(from);
    if (at === -1) {
      // Rewritten beyond recognition: continue after the same amount of
      // text, at the next word, rather than starting over.
      const boundary = suffix.slice(read.length).search(/\s/u);
      at = boundary === -1 ? suffix.length : Math.min(suffix.length, read.length + boundary);
    }
    const end = finished ? suffix.length : Math.max(at, readyEnd(suffix));
    const next = suffix.slice(at, end);
    return { start: from, read: suffix.slice(0, Math.max(at, end)), next: next.trim(), at: at + lead(next) };
  }

  // The site can replace the answer's element (Claude does while writing).
  // Find the element that now holds the text being read: the one where the
  // last words read occur, preferring the latest answer.
  function findMovedAnswer(answers, read, readText) {
    read = String(read || "");
    const probes = [read.slice(0, 80), read.slice(-40)].map(probe => probe.trim()).filter(probe => probe.length >= 8);
    if (!probes.length) return null;
    for (const candidate of Array.from(answers || []).reverse()) {
      const text = readText(candidate);
      for (const probe of probes) {
        const at = text.indexOf(probe);
        if (at === -1) continue;
        return { answer: candidate, start: probe === probes[0] && read.startsWith(probe) ? at : 0 };
      }
    }
    return null;
  }

  return {
    MARKERS, SETTLE_MS, QUIET_MS, STALL_MS,
    siteFor, signal, isFinished, finishIn, isStalled, readyEnd, endsSentence, placeAfter, planNext, findMovedAnswer
  };
});
