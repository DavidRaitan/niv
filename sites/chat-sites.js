// Chat-site knowledge for Niv: which elements on ChatGPT and Claude are the
// assistant's answers, which parts of an answer are interface chrome that must
// not be spoken, and how far a still-streaming answer can safely be read.
// tts-player.js stays generic and asks this module through `NivChatSites`.
(function (root, factory) {
  const api = factory(root.location || {});
  if (typeof module === "object" && module.exports) module.exports = { create: factory, api };
  root.NivChatSites = api;
})(globalThis, function (loc) {
  "use strict";

  const hostname = String(loc.hostname || "").toLowerCase();
  const isChatGPT = /(^|\.)(chatgpt\.com|chat\.openai\.com)$/.test(hostname);
  // Artifacts are served from their own hosts and keep their own reader.
  const isClaude = /(^|\.)claude\.ai$/.test(hostname) && !/(^|\.)artifacts\.claude\.ai$/.test(hostname);
  const site = isChatGPT ? "chatgpt" : isClaude ? "claude" : "";

  /* ---------------- ChatGPT ---------------- */

  // ChatGPT has shipped three message markups; all are supported:
  //  - signed-in app (Dec 2026): [data-chatgpt-assistant-response]
  //  - share pages (Dec 2026):   li[data-message-role='assistant'] in
  //                              ol[data-conversation-transcript]
  //  - older app:                article[data-turn] > [data-message-author-role]
  const CHATGPT_ASSISTANT = [
    "[data-chatgpt-assistant-response]",
    "[data-message-role='assistant']",
    "[data-message-author-role='assistant']"
  ].join(",");
  const CHATGPT_USER = [
    "[data-message-role='user']",
    "[data-message-author-role='user']",
    "article[data-turn='user']"
  ].join(",");
  // The turn that owns one answer, so multi-part answers read as one unit.
  const CHATGPT_TURN = [
    "[data-chatgpt-assistant-response]",
    "[data-message-role='assistant']",
    "article[data-turn='assistant']"
  ].join(",");
  const CHATGPT_IGNORE = [
    // "Thought for 1m 17s" and the expandable reasoning summary.
    "[data-assistant-reasoning-summary]",
    "[data-cot]",
    "[data-assistant-placeholder-slot]",
    // Per-answer action bars (copy, like, share, read aloud).
    "[data-message-actions]",
    "[data-assistant-message-actions]",
    "[data-message-attribution]",
    // Code blocks: the <pre>, plus the wrapper that holds the language label
    // and the "Copy code" control next to it.
    "pre",
    "div:has(> [data-message-content-controls])",
    "div:has(> button[aria-label='Copy code' i])",
    "[data-message-content-controls]"
  ];

  /* ---------------- Claude ---------------- */

  const CLAUDE_ASSISTANT = "[data-testid='assistant-message']";
  const CLAUDE_USER = "[data-testid='user-message']";
  const CLAUDE_IGNORE = [
    // Claude marks its non-content parts with data-find-omitted: the hidden
    // "Claude responded: <first sentence>" heading (read twice before this
    // fix), tool/thinking status pills, and artifact cards.
    "[data-find-omitted]",
    // Inline citation chips ("Wikipedia") and code blocks.
    "[data-not-prose]",
    "[role='group'][aria-label='Code' i]",
    "pre",
    "[data-testid='message-actions']",
    "[data-testid='action-bar-copy']"
  ];

  // Text that exists only for screen readers is never shown, so never spoken.
  const COMMON_IGNORE = [".sr-only"];

  const ignoreSelector = site
    ? [...COMMON_IGNORE, ...(isChatGPT ? CHATGPT_IGNORE : CLAUDE_IGNORE)].join(",")
    : "";

  function closest(element, selector) {
    try { return element?.closest?.(selector) || null; } catch (error) { return null; }
  }

  function matches(element, selector) {
    try { return !!element?.matches?.(selector); } catch (error) { return false; }
  }

  function outermost(elements) {
    const unique = Array.from(new Set(elements.filter(Boolean)));
    return unique.filter(element => !unique.some(other => other !== element && other.contains(element)));
  }

  function chatGptRootFor(element) {
    if (!element || closest(element, CHATGPT_USER)) return null;
    const turn = closest(element, CHATGPT_TURN);
    if (turn) {
      // An old-style article turn is an answer only if it holds the assistant
      // message; prefer the outermost answer container for nested markups.
      if (matches(turn, "article") && !turn.querySelector?.(CHATGPT_ASSISTANT)) return null;
      return closest(turn.parentElement, CHATGPT_TURN) || turn;
    }
    return closest(element, CHATGPT_ASSISTANT);
  }

  function responseRoots(doc = globalThis.document) {
    if (!site || !doc?.querySelectorAll) return [];
    if (isClaude) return Array.from(doc.querySelectorAll(CLAUDE_ASSISTANT));
    return outermost(Array.from(doc.querySelectorAll(CHATGPT_ASSISTANT)).map(chatGptRootFor));
  }

  // Returns the answer that contains `element`, null when the element belongs
  // to the user's own message (never read as an answer), and undefined when
  // this module cannot tell (Claude's legacy heuristics then decide).
  function responseRootFor(element) {
    if (!site || !element) return undefined;
    if (isChatGPT) return chatGptRootFor(element);
    if (closest(element, CLAUDE_USER)) return null;
    return closest(element, CLAUDE_ASSISTANT) || undefined;
  }

  function isUserMessage(element) {
    return !!closest(element, isChatGPT ? CHATGPT_USER : isClaude ? CLAUDE_USER : "");
  }

  function isIgnored(element) {
    return !!(ignoreSelector && closest(element, ignoreSelector));
  }

  // True while the site is still writing this answer.
  function isStreaming(rootElement) {
    if (!rootElement || !site) return false;
    if (isClaude) {
      return rootElement.getAttribute?.("data-is-streaming") === "true" ||
        !!rootElement.querySelector?.("[data-is-streaming='true']");
    }
    const turnState = closest(rootElement, "[data-talvt-turn-state]") ||
      rootElement.querySelector?.("[data-talvt-turn-state]");
    if (turnState) return turnState.getAttribute("data-talvt-turn-state") !== "complete";
    if (rootElement.querySelector?.("[aria-busy='true'], .result-streaming, .streaming-animation")) return true;
    const cot = rootElement.querySelector?.("[data-cot-status]");
    return !!cot && !/^(complete|done|finished)$/i.test(cot.getAttribute("data-cot-status") || "");
  }

  // Pick the answer for the dock's Play button: the latest answer when it is
  // on screen (including one that is still being written), otherwise the
  // answer the user has scrolled to.
  function pickDefaultRoot(roots, viewportHeight = globalThis.innerHeight || 0) {
    roots = Array.from(roots || []).filter(Boolean);
    if (!roots.length) return null;
    const visibleHeight = element => {
      const rect = element.getBoundingClientRect?.();
      if (!rect) return 0;
      return Math.max(0, Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0));
    };
    const last = roots[roots.length - 1];
    if (!viewportHeight || visibleHeight(last) > 0) return last;
    let best = null, bestHeight = 0;
    for (const element of roots) {
      const height = visibleHeight(element);
      if (height > 0 && height >= bestHeight) { best = element; bestHeight = height; }
    }
    return best || last;
  }

  /* ---------------- Streaming answers ---------------- */

  // End of the last complete sentence. While an answer streams, the text after
  // this point can still change ("3." may become "3.14"), so it waits.
  function stableEnd(text) {
    text = String(text || "");
    let end = 0;
    for (const match of text.matchAll(/[.!?…。！？؟]["'”’)\]]*(?=\s)/gu)) end = match.index + match[0].length;
    return end;
  }

  function stablePrefix(text) {
    const end = stableEnd(text);
    return end ? String(text).slice(0, end) : String(text || "");
  }

  // Where reading resumes in `suffix` after `spoken` has been read. Markdown
  // can re-render while streaming, so fall back to the last spoken words.
  function continuationOffset(suffix, spoken) {
    if (!spoken) return 0;
    if (suffix.startsWith(spoken)) return spoken.length;
    // Try shorter and shorter tails of what was read, so a change in an
    // earlier sentence (bold markers, a fixed typo) does not lose the place.
    for (const size of [40, 24, 12]) {
      const anchor = spoken.slice(-size).trim();
      if (anchor.length < 6) continue;
      const at = suffix.indexOf(anchor, Math.max(0, spoken.length - 400));
      if (at !== -1) return at + anchor.length;
    }
    // Last resort: the same length, moved to the next word boundary.
    const boundary = suffix.slice(spoken.length).search(/\s/u);
    return boundary === -1 ? suffix.length : Math.min(suffix.length, spoken.length + boundary);
  }

  // Given the answer's full text now, where playback started in it and what
  // has already been queued, return the new source text and the part still to
  // read. `text` is empty when nothing new is ready yet.
  function planContinuation(fullText, sourceStart, spokenText, streaming) {
    const suffix = String(fullText || "").slice(Math.max(0, sourceStart || 0)).replace(/^\s+/u, "");
    const from = continuationOffset(suffix, String(spokenText || ""));
    const end = streaming ? Math.max(from, stableEnd(suffix)) : suffix.length;
    return { sourceText: suffix.slice(0, Math.max(from, end)), text: suffix.slice(from, end).trim() };
  }

  // A site can replace a streaming answer's element when it completes. Find
  // the current element holding the text that was being read.
  function findReplacementRoot(roots, sourceText, readText) {
    const probe = String(sourceText || "").slice(0, 80);
    if (!probe) return null;
    for (const candidate of Array.from(roots || []).reverse()) {
      const text = readText(candidate);
      const start = text.indexOf(probe);
      if (start !== -1) return { root: candidate, start };
    }
    return null;
  }

  return {
    site, isChatGPT, isClaude, ignoreSelector,
    responseRoots, responseRootFor, isUserMessage, isIgnored, isStreaming, pickDefaultRoot,
    stableEnd, stablePrefix, continuationOffset, planContinuation, findReplacementRoot
  };
});
