// Google AI answers: AI Mode (google.com/ai, or a search with udm=50) and the
// AI Overview at the top of ordinary search results.
//
// Both are rendered by the same component. One question and its answer form a
// turn ([data-scope-id="turn"]). The answer body is
// [data-container-id="main-col"] inside a [data-subtree] that includes "aimc".
// Google marks what its own Copy button leaves out with [data-ignore-copy]
// (action bars, the "AI Mode reply for ..." heading, video and image carousels).
//
// Nothing here depends on UI wording, so a Hebrew (or any other) Google UI
// works the same. Instead of re-implementing text extraction, prepare() marks
// UI chrome inside an answer with data-niv-ignore. The player's text map,
// range clones (attributes are copied), paragraph controls and click-to-seek
// already skip that attribute, so spoken text and highlighting stay aligned.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivGoogleAi = api;
})(globalThis, function () {
  "use strict";

  const IGNORE_ATTR = "data-niv-ignore";
  const IGNORE_VALUE = "google-ai";
  // Marks content hidden with display:none (an unopened feedback form). It
  // is re-checked on every prepare(), because it can be opened later.
  const HIDDEN_VALUE = "google-ai-hidden";
  // Marks footer text and follow-up chips. Re-decided on every prepare().
  const LAYOUT_VALUE = "google-ai-layout";
  const ANSWER = "[data-container-id='main-col']";
  const AI_SUBTREE = "[data-subtree*='aimc']";
  const TURN = "[data-scope-id='turn']";
  // Google's own copy exclusions, plus MathML annotations: an equation's
  // plain-text annotation ("6CO sub 2 plus ...") is never displayed but is in
  // the DOM next to the displayed MathML, so it would be read twice.
  const CHROME = "[data-ignore-copy], annotation, annotation-xml";
  const UNREADABLE = `[${IGNORE_ATTR}], [aria-hidden='true'], button, [role='button'], ` +
    "script, style, noscript, template, svg";
  // A disclaimer such as "AI can make mistakes" sits beside the action bar.
  // Never treat more than this much text as footer.
  const FOOTER_MAX_TEXT = 300;
  const checkedElements = new WeakSet();

  function pageKind(loc) {
    if (!loc || !/^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/i.test(loc.hostname || "")) return null;
    const udm = new URLSearchParams(loc.search || "").get("udm");
    if (loc.pathname === "/ai" || udm === "50") return "mode";
    if (loc.pathname === "/search") return "overview";
    return null;
  }

  function normalize(text) {
    return String(text || "").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  }

  // Text a listener would hear: skips everything the player's text map skips
  // for these answers. Used for decisions, not for playback itself.
  function readableText(element) {
    if (!element) return "";
    let text = "";
    const visit = node => {
      if (node.nodeType === 3) { text += node.nodeValue; return; }
      if (node.nodeType !== 1 || node.matches?.(UNREADABLE)) return;
      for (const child of node.childNodes) visit(child);
    };
    if (element.nodeType === 1 && element.closest?.(`[${IGNORE_ATTR}]`)) return "";
    for (const child of element.childNodes || []) visit(child);
    return normalize(text);
  }

  function mark(element, value = IGNORE_VALUE) {
    if (element && element.getAttribute(IGNORE_ATTR) === null) element.setAttribute(IGNORE_ATTR, value);
  }

  function styleOf(element) {
    try {
      const view = element.ownerDocument?.defaultView || globalThis;
      return view.getComputedStyle(element);
    } catch (error) {
      return null;
    }
  }

  // Screen-reader-only text, for example the "[Highlight start]" and
  // "[Highlight end]" markers (localized: "[תחילת ההדגשה]") around Google's
  // own highlighted phrase.
  function isVisuallyHidden(style) {
    if (!style || !/^(absolute|fixed)$/.test(style.position || "")) return false;
    if (/rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(style.clip || "")) return true;
    if (/inset\(\s*50%/.test(style.clipPath || "")) return true;
    const width = parseFloat(style.width), height = parseFloat(style.height);
    return width <= 1 && height <= 1 && /hidden|clip/.test(style.overflow || "");
  }

  function hasButton(element) {
    return !!element.querySelector?.("button, [role='button']");
  }

  // Climb from the action bar while the surrounding wrapper holds nothing but
  // footer content: at most one child with readable text. The answer's own
  // blocks are siblings at some level, which stops the climb.
  function findFooter(actionBar, answer) {
    let footer = actionBar;
    while (footer.parentElement && footer.parentElement !== answer && answer.contains(footer.parentElement)) {
      const parent = footer.parentElement;
      const withText = Array.from(parent.children).filter(child => readableText(child).length > 0);
      if (withText.length > 1) break;
      if (readableText(parent).length > FOOTER_MAX_TEXT) break;
      footer = parent;
    }
    return footer;
  }

  // Follow-up suggestions ("Why do leaves change colour in autumn?") are
  // clickable role=link chips. A chip on its own line is a prompt to ask
  // next, not part of the answer. A chip inside a sentence stays, or the
  // sentence would lose words.
  function markFollowUpChips(answer) {
    for (const chip of answer.querySelectorAll("[role='link']")) {
      if (chip.matches("a[href]") || chip.closest(`[${IGNORE_ATTR}]`)) continue;
      const text = readableText(chip);
      if (!text) continue;
      let line = chip;
      while (line.parentElement && line.parentElement !== answer &&
          readableText(line.parentElement) === text) line = line.parentElement;
      const display = styleOf(line)?.display || "inline";
      if (!/^(inline|contents)$/.test(display)) mark(line, LAYOUT_VALUE);
    }
  }

  // Simple LaTeX as Google writes chemistry and short formulas:
  // \text{H}_2\text{O} -> H2O.
  function latexToText(latex) {
    return normalize(String(latex || "")
      .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, "$1")
      .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1/$2")
      .replace(/\\(?:rightarrow|longrightarrow|to)(?![a-zA-Z])/g, " → ")
      .replace(/\\(?:leftarrow|longleftarrow)(?![a-zA-Z])/g, " ← ")
      .replace(/\\(?:rightleftharpoons|leftrightarrow)(?![a-zA-Z])/g, " ⇌ ")
      .replace(/\\times(?![a-zA-Z])/g, " × ")
      .replace(/\\cdot(?![a-zA-Z])/g, " · ")
      .replace(/\\[ ,;:!]/g, " ")
      .replace(/[_^]\{([^{}]*)\}/g, "$1")
      .replace(/[_^]([^\s\\])/g, "$1")
      .replace(/\\[a-zA-Z]+/g, " ")
      .replace(/[{}]/g, ""));
  }

  // Inline formulas are drawn as an aria-hidden picture; their only text is
  // the LaTeX in data-xpm-latex. Without this, "water (H2O)" is read as
  // "water ()". Block formulas carry readable MathML and are left alone.
  function addFormulaText(answer) {
    const doc = answer.ownerDocument;
    if (!doc?.createElement) return;
    for (const formula of answer.querySelectorAll("[data-xpm-copy-root]")) {
      if (formula.querySelector("[data-niv-formula]") || readableText(formula)) continue;
      const latex = formula.getAttribute("data-xpm-latex") ||
        formula.querySelector("[data-xpm-latex]")?.getAttribute("data-xpm-latex");
      const text = latexToText(latex);
      if (!text) continue;
      const spoken = doc.createElement("span");
      spoken.setAttribute("data-niv-formula", "");
      spoken.setAttribute("style",
        "display:inline-block;width:0;height:0;overflow:hidden;white-space:nowrap;vertical-align:bottom");
      spoken.textContent = text;
      formula.appendChild(spoken);
    }
  }

  function prepare(answer) {
    if (!answer?.querySelectorAll) return answer;
    for (const element of answer.querySelectorAll(`[${IGNORE_ATTR}='${HIDDEN_VALUE}']`)) {
      if (styleOf(element)?.display !== "none") element.removeAttribute(IGNORE_ATTR);
    }
    // Footer and follow-up-chip marks depend on how much text surrounds them.
    // While an answer streams in, its wrapper can hold only the action bar,
    // so the whole wrapper looks like footer. Decide them afresh every time.
    for (const element of answer.querySelectorAll(`[${IGNORE_ATTR}='${LAYOUT_VALUE}']`)) {
      element.removeAttribute(IGNORE_ATTR);
    }
    for (const element of answer.querySelectorAll(CHROME)) mark(element);
    for (const element of answer.querySelectorAll("*")) {
      if (checkedElements.has(element)) continue;
      checkedElements.add(element);
      const style = styleOf(element);
      if (style?.display === "none") mark(element, HIDDEN_VALUE);
      else if (isVisuallyHidden(style)) mark(element);
    }
    markFollowUpChips(answer);
    addFormulaText(answer);
    // In AI Mode the Copy/Share/feedback bar and the disclaimer above it are
    // inside the answer container, after the answer text.
    const actionBars = Array.from(answer.querySelectorAll("[data-ignore-copy]")).filter(hasButton);
    for (const bar of actionBars) {
      const footer = findFooter(bar, answer);
      if (footer !== bar && readableText(footer).length <= FOOTER_MAX_TEXT) mark(footer, LAYOUT_VALUE);
    }
    return answer;
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect?.();
    return !rect || (rect.width > 0 && rect.height > 0);
  }

  function outermost(elements) {
    const unique = Array.from(new Set(elements));
    return unique.filter(element => !unique.some(other => other !== element && other.contains(element)));
  }

  // Answers in document order. Only real answers: the main-col inside an AI
  // subtree. Older layouts without that subtree are recognised by a container
  // that has Google's copy-excluded action bar (language independent, unlike
  // the "Copy text" label).
  function responseRoots(doc = globalThis.document) {
    if (!doc?.querySelectorAll) return [];
    let roots = Array.from(doc.querySelectorAll(`${AI_SUBTREE} ${ANSWER}`));
    if (!roots.length) {
      roots = Array.from(doc.querySelectorAll("[data-container-id]"))
        .filter(container => Array.from(container.querySelectorAll("[data-ignore-copy]")).some(hasButton));
    }
    return outermost(roots)
      .filter(isVisible)
      .map(prepare)
      .filter(answer => readableText(answer).length >= 2);
  }

  // Cheap test for hover: is this element part of an AI answer block (its
  // heading, answer or sources)? Ordinary search results are not.
  function isInAiArea(element) {
    return !!element?.closest?.(`${TURN}, ${AI_SUBTREE}`);
  }

  function responseRootFor(element, doc = globalThis.document) {
    if (!element?.closest) return null;
    const answer = element.closest(ANSWER);
    if (answer && answer.closest(AI_SUBTREE)) return prepare(answer);
    return responseRoots(doc).find(root => root.contains(element)) || null;
  }

  // AI Mode: the latest answer in the conversation. Search results: the AI
  // Overview, which is the first answer on the page.
  function preferredRoot(roots, kind) {
    if (!roots?.length) return null;
    return kind === "overview" ? roots[0] : roots[roots.length - 1];
  }

  function isClipping(element) {
    const style = styleOf(element);
    if (!style) return false;
    const overflow = `${style.overflow || ""} ${style.overflowY || ""}`;
    return /hidden|clip/.test(overflow) && element.scrollHeight - element.clientHeight > 48;
  }

  // A collapsed AI Overview shows only its first lines and a "Show more"
  // control below them. Open it so highlighted text is visible while it is
  // read. The control is found by position and aria-expanded, not by label.
  const expandedAnswers = new WeakSet();

  function expandCollapsed(answer) {
    // Once per answer: a second click on the same control would collapse it.
    if (!answer?.closest || expandedAnswers.has(answer)) return false;
    const turn = answer.closest(TURN) || answer.parentElement;
    if (!turn) return false;
    let clipped = null;
    for (let element = answer; element && element !== turn.parentElement; element = element.parentElement) {
      if (isClipping(element)) { clipped = element; break; }
    }
    if (!clipped) return false;
    const box = clipped.getBoundingClientRect();
    const scope = turn.parentElement || turn;
    const candidates = Array.from(scope.querySelectorAll("[aria-expanded='false']"))
      .filter(control => !clipped.contains(control) && !control.closest("[data-ignore-copy]") &&
        !control.getAttribute("aria-haspopup") && control.matches("button, [role='button']"))
      .map(control => ({ control, rect: control.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0 &&
        rect.top >= box.bottom - 80 && rect.top <= box.bottom + 120 &&
        rect.left < box.right && rect.right > box.left)
      .sort((a, b) => a.rect.top - b.rect.top);
    if (!candidates.length) return false;
    expandedAnswers.add(answer);
    candidates[0].control.click();
    return true;
  }

  return { pageKind, responseRoots, responseRootFor, isInAiArea, prepare, preferredRoot, expandCollapsed,
    readableText, isVisuallyHidden, latexToText, IGNORE_ATTR };
});
