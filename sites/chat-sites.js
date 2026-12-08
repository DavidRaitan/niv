// Chat-site knowledge for Niv: which elements on ChatGPT and Claude are the
// assistant's answers, which parts of an answer are interface chrome that must
// not be spoken, and which answer the dock's Play reads. Answers still being
// written are followed by sites/answer-stream.js. tts-player.js stays generic
// and asks this module through `NivChatSites`.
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

  return {
    site, isChatGPT, isClaude, ignoreSelector,
    responseRoots, responseRootFor, isUserMessage, isIgnored, pickDefaultRoot
  };
});
