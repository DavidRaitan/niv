// Text size for Niv's PDF and file readers. One CSS variable,
// --niv-text-scale on <html>, sizes the book text and everything that follows
// it (titles, headings, contents, notes, page numbers). The choice is kept in
// chrome.storage.local (nivReaderTextSize) and mirrored in localStorage so it
// is applied before the first paint. The control is "Aa" in the floating tool
// column (the reader's side menu). Cmd/Ctrl +/- stay Chrome's zoom.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.NivTextSize = api;
    if (typeof document !== "undefined") api.start();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const KEY = "nivReaderTextSize";
  const DEFAULT = 1;
  // 1 = 17px book text. One step up (1.12) is the old 19px.
  const STEPS = [0.82, 0.9, 1, 1.12, 1.25, 1.4];

  function normalize(value) {
    const number = Number(value);
    if (value === null || value === undefined || value === "" || !Number.isFinite(number)) return DEFAULT;
    return STEPS.reduce((best, step) => (Math.abs(step - number) < Math.abs(best - number) ? step : best), DEFAULT);
  }
  function step(value, direction) {
    const index = STEPS.indexOf(normalize(value));
    return STEPS[Math.max(0, Math.min(STEPS.length - 1, index + Math.sign(direction)))];
  }
  const label = value => `${Math.round(normalize(value) * 100)}%`;

  // The block at the top of the reading area, and how far into it the reader
  // is, so the same paragraph is still at the top after the text resizes.
  const BLOCKS = "p, h1, h2, h3, h4, h5, h6, li, figure, pre, blockquote, tr, .pdf-toc a";
  function readingTop() {
    const bar = document.querySelector(".pdf-toolbar");
    return Math.max(0, Math.round(bar?.getBoundingClientRect().bottom || 0)) + 2;
  }
  function findAnchor(top) {
    const documentRoot = document.getElementById("niv-pdf-document");
    if (!documentRoot || window.scrollY < 1) return null;
    const box = documentRoot.getBoundingClientRect();
    const page = documentRoot.querySelector(".pdf-page");
    const pageBox = page?.getBoundingClientRect();
    const x = pageBox && pageBox.width ? pageBox.left + pageBox.width / 2 : box.left + box.width / 2;
    // Between paragraphs or in a margin: look a little lower, then settle
    // for the page itself.
    let fallback = null;
    for (const dy of [2, 16, 32, 56, 90]) {
      const hit = document.elementFromPoint(x, top + dy);
      if (!hit || !documentRoot.contains(hit)) continue;
      const block = hit.closest(BLOCKS);
      if (block && documentRoot.contains(block)) return block;
      fallback ||= hit.closest(".pdf-page");
    }
    return fallback;
  }
  function keepPlace(change) {
    const top = readingTop();
    const anchor = findAnchor(top);
    if (!anchor) { change(); return; }
    const before = anchor.getBoundingClientRect();
    const fraction = before.top < top && before.height ? (top - before.top) / before.height : 0;
    const offset = before.top < top ? 0 : before.top - top;
    const correct = () => {
      if (!anchor.isConnected) return;
      const after = anchor.getBoundingClientRect();
      const delta = after.top + fraction * after.height - offset - top;
      if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: "instant" });
    };
    change();
    correct();
    // Pages above come back into layout as the view moves: check once more.
    requestAnimationFrame(correct);
  }

  function start() {
    const html = document.documentElement;
    let scale = DEFAULT;
    const setVariable = value => {
      if (value === DEFAULT) html.style.removeProperty("--niv-text-scale");
      else html.style.setProperty("--niv-text-scale", String(value));
    };
    const remember = value => { try { localStorage.setItem(KEY, String(value)); } catch {} };
    try { scale = normalize(localStorage.getItem(KEY)); } catch {}
    setVariable(scale);

    let ui = null;
    function apply(value, save) {
      value = normalize(value);
      if (value !== scale) {
        keepPlace(() => { scale = value; setVariable(value); });
        remember(value);
        document.dispatchEvent(new CustomEvent("niv:text-size", { detail: { scale: value } }));
      }
      ui?.update();
      if (save && globalThis.chrome?.storage?.local) {
        (value === DEFAULT ? chrome.storage.local.remove(KEY) : chrome.storage.local.set({ [KEY]: value })).catch?.(() => {});
      }
    }

    if (globalThis.chrome?.storage?.local) {
      chrome.storage.local.get(KEY).then(stored => {
        const value = normalize(stored?.[KEY]);
        remember(value);
        apply(value, false);
      }).catch(() => {});
      chrome.storage.onChanged?.addListener((changes, area) => {
        if (area === "local" && changes[KEY]) apply(changes[KEY].newValue, false);
      });
    }

    function build() {
      const dock = document.querySelector(".niv-dock");
      if (!dock || ui) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dock-text-size";
      button.setAttribute("aria-label", "Text size");
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "niv-text-size");
      button.title = "Text size";
      button.innerHTML = '<span class="dock-aa" aria-hidden="true">A<span>a</span></span>';
      dock.prepend(button);

      const panel = document.createElement("div");
      panel.id = "niv-text-size";
      panel.className = "niv-text-size";
      panel.hidden = true;
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", "Text size");
      panel.setAttribute("data-niv-ignore", "");
      panel.innerHTML = `
        <button type="button" class="ts-smaller" aria-label="Smaller text" title="Smaller text">A<span aria-hidden="true">−</span></button>
        <output class="ts-value" aria-live="polite">100%</output>
        <button type="button" class="ts-bigger" aria-label="Bigger text" title="Bigger text">A<span aria-hidden="true">+</span></button>
        <button type="button" class="ts-reset" title="Back to the normal size">Reset</button>`;
      document.body.append(panel);
      const smaller = panel.querySelector(".ts-smaller"), bigger = panel.querySelector(".ts-bigger");
      const value = panel.querySelector(".ts-value"), reset = panel.querySelector(".ts-reset");

      const place = () => {
        const dockBox = dock.getBoundingClientRect(), buttonBox = button.getBoundingClientRect();
        panel.style.right = `${Math.round(window.innerWidth - dockBox.left + 10)}px`;
        panel.style.top = `${Math.round(buttonBox.top + buttonBox.height / 2 - panel.offsetHeight / 2)}px`;
      };
      const open = show => {
        panel.hidden = !show;
        button.setAttribute("aria-expanded", String(show));
        button.classList.toggle("is-on", show);
        if (show) place();
      };
      button.addEventListener("click", event => { event.stopPropagation(); open(panel.hidden); });
      smaller.addEventListener("click", () => apply(step(scale, -1), true));
      bigger.addEventListener("click", () => apply(step(scale, 1), true));
      reset.addEventListener("click", () => apply(DEFAULT, true));
      document.addEventListener("pointerdown", event => {
        if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) open(false);
      }, true);
      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !panel.hidden) { open(false); button.focus(); }
      });
      // The tool column hides while the sidebar is open; so does this.
      new MutationObserver(() => { if (document.body.classList.contains("notes-open")) open(false); })
        .observe(document.body, { attributes: true, attributeFilter: ["class"] });
      window.addEventListener("resize", () => { if (!panel.hidden) place(); }, { passive: true });

      ui = {
        update() {
          value.textContent = label(scale);
          smaller.disabled = scale === STEPS[0];
          bigger.disabled = scale === STEPS[STEPS.length - 1];
          reset.disabled = scale === DEFAULT;
        }
      };
      ui.update();
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build, { once: true });
    else build();
  }

  return { KEY, DEFAULT, STEPS, normalize, step, label, start };
});
