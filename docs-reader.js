(() => {
  "use strict";
  // The document can be embedded in another app (for example, a Claude chat).
  // Its reader still runs in that frame; the enclosing page owns the one
  // persistent player dock.
  if (location.hostname !== "docs.google.com" || !location.pathname.startsWith("/document/")) return;
  const G = NivGeometry;
  const TEXT_RECTS = ".kix-canvas-tile-content svg g[role='paragraph'] rect[aria-label]";
  const SELECTION_RECTS = ".kix-canvas-tile-selection svg rect, .kix-selection-overlay";
  const EDITOR = ".kix-appview-editor";

  window.NivDocsReader = function createDocsReader(options) {
    // source keeps paragraph breaks as "\n"; flat is the same text with each
    // "\n" as a space. Both share every offset.
    let enabled = false, source = "", flat = "", runs = [], selectionRects = [], anchor = null;
    let clickAnchor = null, blindSteps = 0, blindFrom = 0;
    let pendingLoad = null, loadedAt = 0, loadedKey = "", revision = 0;
    let snapshot = [], refreshJob = null, paintFrame = null, mouseFrame = null;
    let currentHighlight = null, gesture = null, lastPointer = null, lastReveal = 0;
    let following = true, currentFollowOffset = 0;
    let seekGeneration = 0, observedEditor = null;
    const requests = new Map();
    const runAnchors = new Map();
    const measure = document.createElement("canvas").getContext("2d");
    const host = document.createElement("div");
    host.id = "niv-docs-overlay";
    host.dataset.nivIgnore = "true";
    host.style.cssText = "position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483644!important";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `:host{all:initial}.layer{position:fixed;inset:0;pointer-events:none}
      .sentence,.word{position:fixed;pointer-events:none;border-radius:3px;box-sizing:border-box}
      .sentence{background:rgba(156,163,175,.3)}
      .word{background:rgba(55,65,81,.42);box-shadow:0 0 0 1px rgba(31,41,55,.65)}
      button{position:fixed;display:none;align-items:center;justify-content:center;width:36px;height:36px;
        padding:0;border:0;border-radius:50%;background:transparent;pointer-events:auto;cursor:pointer}
      button span{display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:50%;
        color:white;background:rgba(55,55,55,.72);font:11px Arial;box-shadow:0 1px 4px #0003}
      .notice{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);max-width:500px;
        background:#30343b;color:white;font:14px/1.4 Arial;padding:12px 16px;border-radius:8px;display:none}`;
    const sentenceLayer = document.createElement("div"), wordLayer = document.createElement("div");
    sentenceLayer.className = wordLayer.className = "layer";
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", "Read from this line onward");
    button.title = "Read from here onward";
    const glyph = document.createElement("span");
    glyph.textContent = "▶";
    button.append(glyph);
    const notice = document.createElement("div");
    notice.className = "notice";
    notice.setAttribute("role", "status");
    // Settings → Color: tts-player.js passes accent.js look() here.
    const lookStyle = document.createElement("style");
    shadow.append(style, sentenceLayer, wordLayer, button, notice, lookStyle);
    document.documentElement.append(host);

    function key() { return new URLSearchParams(location.search).get("tab") || ""; }
    function notify(message) {
      notice.textContent = message;
      notice.style.display = "block";
      clearTimeout(notify.timer);
      notify.timer = setTimeout(() => { notice.style.display = "none"; }, 6000);
    }
    function visibleRect(element) {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 ? rect : null;
    }
    function svgRun(element) {
      const text = element.getAttribute("aria-label");
      const rect = visibleRect(element);
      if (!text || !rect) return null;
      const rtl = G.isRtl(text);
      const font = element.getAttribute("data-font-css") || element.parentElement?.getAttribute("data-font-css") ||
        `${rect.height * .8}px Arial`;
      measure.font = font;
      const total = measure.measureText(text).width || 1;
      const advances = [0];
      for (let i = 1; i <= text.length; i++) advances.push(measure.measureText(text.slice(0, i)).width / total * rect.width);
      const chars = advances.slice(1).map((end, i) => ({
        left: rect.left + (rtl ? rect.width - end : advances[i]),
        right: rect.left + (rtl ? rect.width - advances[i] : end), top: rect.top, bottom: rect.bottom
      }));
      return { text, rect, chars, rtl, element };
    }
    function canvasRuns() {
      const output = [];
      for (const item of snapshot) {
        const element = document.querySelector(`canvas[data-niv-canvas-id="${item.id}"]`);
        if (!element || !item.width || !item.height) continue;
        const rect = visibleRect(element);
        if (!rect) continue;
        const transform = box => ({ left: rect.left + box.left * rect.width / item.width,
          right: rect.left + box.right * rect.width / item.width,
          top: rect.top + box.top * rect.height / item.height,
          bottom: rect.top + box.bottom * rect.height / item.height });
        for (const run of item.runs) output.push({ ...run, element, rect: transform(run.rect), chars: run.chars.map(transform) });
        selectionRects.push(...item.selections.map(transform));
      }
      return output;
    }
    function legacyRuns() {
      const output = [];
      for (const line of document.querySelectorAll(".kix-lineview-content")) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!G.normalize(node.nodeValue)) continue;
          const range = document.createRange();
          const chars = [];
          for (let i = 0; i < node.length; i++) {
            range.setStart(node, i); range.setEnd(node, i + 1);
            chars.push(range.getBoundingClientRect());
          }
          range.selectNodeContents(node);
          output.push({ text: node.nodeValue, chars, rect: range.getBoundingClientRect(), rtl: G.isRtl(node.nodeValue), element: line });
        }
      }
      return output;
    }
    function rebuild() {
      selectionRects = Array.from(document.querySelectorAll(SELECTION_RECTS)).map(visibleRect).filter(Boolean);
      const captured = canvasRuns();
      let next = Array.from(document.querySelectorAll(TEXT_RECTS)).map(svgRun).filter(Boolean);
      if (!next.length) next = legacyRuns();
      if (!next.length) next = captured;
      next = G.orderRuns(next);
      // Adjacent tiles may paint the same line twice. Keep distinct repeated
      // phrases at different positions, remove only geometric duplicates.
      const seen = new Set();
      next = next.filter(run => {
        const id = `${run.text}:${Math.round(run.rect.left)}:${Math.round(run.rect.top)}`;
        if (seen.has(id)) return false;
        seen.add(id); return true;
      });
      // Remember where a rendered tile matched to disambiguate later viewport
      // snapshots that start with a repeated short phrase.
      const firstKnown = next.find(run => runAnchors.has(run.element) && runAnchors.get(run.element).text === run.text);
      const base = firstKnown && next[0] === firstKnown ? runAnchors.get(firstKnown.element).start : 0;
      runs = G.alignRuns(source, next, base);
      for (const run of runs) if (Number.isInteger(run.start)) runAnchors.set(run.element, { text: run.text, start: run.start });
      if (runAnchors.size > 500) runAnchors.clear();
      schedulePaint();
      if (lastPointer && !gesture) updateAnchor(lastPointer.x, lastPointer.y);
    }
    async function refresh() {
      if (refreshJob) return refreshJob;
      refreshJob = new Promise(resolve => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => { requests.delete(id); resolve(); }, 220);
        requests.set(id, () => { clearTimeout(timer); resolve(); });
        window.postMessage({ source: "niv-docs-reader", type: "snapshot", id }, location.origin);
      }).then(rebuild).finally(() => { refreshJob = null; });
      return refreshJob;
    }
    window.addEventListener("message", event => {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== "niv-docs-canvas") return;
      if (event.data.type === "snapshot" && requests.has(event.data.id)) {
        const data = event.data.canvases;
        if (Array.isArray(data)) snapshot = data.filter(item => /^niv-canvas-\d+$/.test(item.id) &&
          Array.isArray(item.runs) && item.runs.length <= 5000 && Array.isArray(item.selections));
        requests.get(event.data.id)(); requests.delete(event.data.id);
      } else if (event.data.type === "changed" && enabled) refresh();
    });

    async function load(force = false) {
      if (key() !== loadedKey) { source = flat = ""; loadedAt = 0; runAnchors.clear(); }
      if (!force && source && Date.now() - loadedAt < 3000) { await refresh(); return source; }
      if (pendingLoad) return pendingLoad;
      const documentKey = key(), requestedRevision = revision;
      pendingLoad = (async () => {
        const text = G.normalizeLines(G.cleanDocsExport(await options.fetchText()));
        if (key() !== documentKey || revision !== requestedRevision) throw new Error("The document changed. Press Play again.");
        if (!text) throw new Error("This document has no text to read yet.");
        source = text; flat = text.replace(/\n/g, " ");
        loadedAt = Date.now(); loadedKey = documentKey; runAnchors.clear();
        await refresh(); return source;
      })().finally(() => { pendingLoad = null; });
      return pendingLoad;
    }
    function hit(x, y) {
      const viewport = document.querySelector(EDITOR)?.getBoundingClientRect();
      if (viewport && (y < viewport.top || y > viewport.bottom || x < viewport.left || x > viewport.right)) return null;
      let best = null, distance = Infinity;
      for (const run of runs) for (let i = 0; i < run.chars.length; i++) {
        const rect = run.chars[i], offset = run.sourceOffsets[i];
        if (!Number.isInteger(offset) || y < rect.top - 3 || y > rect.bottom + 3) continue;
        const d = Math.max(rect.left - x, 0, x - rect.right);
        if (d < distance && d < 30) { best = { offset, run, rect }; distance = d; }
      }
      return best;
    }
    function updateAnchor(x, y) {
      if (!enabled || gesture) return;
      const buttonRect = button.getBoundingClientRect();
      if (button.style.display === "flex" && x >= buttonRect.left - 8 && x <= buttonRect.right + 8 &&
          y >= buttonRect.top - 8 && y <= buttonRect.bottom + 8) return;
      const found = hit(x, y);
      if (!found) { button.style.display = "none"; return; }
      const line = runs.filter(run => Number.isInteger(run.start) && Math.abs(run.rect.top - found.run.rect.top) < 3);
      const rect = { left: Math.min(...line.map(run => run.rect.left)), right: Math.max(...line.map(run => run.rect.right)),
        top: found.run.rect.top, bottom: found.run.rect.bottom };
      const rtl = G.lineDirection(line);
      anchor = { offset: Math.min(...line.map(run => run.start)), text: source.slice(Math.min(...line.map(run => run.start)), found.run.end),
        rect, rtl };
      // Hebrew lines start on the right, so their play button sits there.
      const pos = G.buttonPosition(rect, rtl, 36, innerWidth, innerHeight);
      button.style.left = pos.left + "px"; button.style.top = pos.top + "px"; button.style.display = "flex";
    }
    function rangeForSelection() { return G.selectedRange(runs, selectionRects); }
    function editorViewport() {
      return document.querySelector(EDITOR)?.getBoundingClientRect() || { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
    }
    function onScreen(offset) {
      const viewport = editorViewport();
      return rectsFor(offset, offset + 1).some(box => box.bottom > viewport.top && box.top < viewport.bottom);
    }
    // The user's own text caret (collaborators' carets carry their name).
    function caretOffset() {
      for (const cursor of document.querySelectorAll(".kix-cursor")) {
        if (cursor.querySelector?.(".kix-cursor-name")?.textContent?.trim()) continue;
        const caret = cursor.querySelector?.(".kix-cursor-caret")?.getBoundingClientRect();
        if (!caret || caret.height <= 0) continue;
        const found = hit(caret.left + Math.max(1, caret.width) / 2 + 1, caret.top + caret.height / 2);
        if (found) return found.offset;
      }
      return null;
    }
    function firstVisibleOffset() {
      const viewport = editorViewport();
      const visible = runs.filter(run => Number.isInteger(run.start) && run.rect.top >= viewport.top - 4 &&
        run.rect.bottom <= viewport.bottom + 4);
      if (!visible.length) return null;
      const top = Math.min(...visible.map(run => run.rect.top));
      return Math.min(...visible.filter(run => Math.abs(run.rect.top - top) < 3).map(run => run.start));
    }
    // Back up to the start of the sentence (never past its paragraph), so
    // reading never begins mid-sentence. Very long unpunctuated paragraphs
    // start at the line itself instead of far above the screen.
    function sentenceStart(offset) {
      for (let i = offset; i > 0 && offset - i <= 400; i--) {
        if (source[i - 1] === "\n") return i;
        if (/\s/u.test(source[i - 1]) && /[.!?\u2026\u05C3]["'\u201D\u2019)\]]*$/u.test(source.slice(Math.max(0, i - 4), i - 1))) return i;
      }
      return offset <= 400 ? 0 : offset;
    }
    // Play without a selection reads from where the user is: their caret or
    // last click when still on screen, else the first line on screen. A
    // document opened at the top therefore still reads from the beginning.
    function readingStart() {
      const caret = caretOffset();
      if (Number.isInteger(caret)) return sentenceStart(caret);
      if (clickAnchor && source.slice(clickAnchor.offset, clickAnchor.offset + clickAnchor.text.length) === clickAnchor.text &&
          onScreen(clickAnchor.offset)) return sentenceStart(clickAnchor.offset);
      const visible = firstVisibleOffset();
      return Number.isInteger(visible) ? sentenceStart(visible) : 0;
    }
    function locateSelection(selectedText, selected) {
      const needle = G.normalize(selectedText);
      let found = flat.indexOf(needle);
      if (selected && found >= 0) {
        let covering = -1;
        for (let match = found; match >= 0; match = flat.indexOf(needle, match + 1)) {
          if (match <= selected.start && match + needle.length >= selected.end) { covering = match; break; }
        }
        // Text that does not cover the visible selection is not this
        // selection (for example an older clipboard). Ignore it.
        if (covering < 0) {
          for (let match = found; match >= 0; match = flat.indexOf(needle, match + 1)) {
            if (match < selected.end && match + needle.length > selected.start) { covering = match; break; }
          }
        }
        found = covering;
      }
      return found;
    }
    async function prepare(mode, savedAnchor, explicitSelection = "") {
      // Start native Copy while the Play click still has user activation. Its
      // payload includes text on virtualized pages that have no rendered boxes.
      rebuild();
      const copied = mode !== "from" && !explicitSelection && selectionRects.length
        ? Promise.resolve(options.copySelection()).catch(() => "") : Promise.resolve("");
      await load();
      if (mode === "from") {
        if (!savedAnchor || source.slice(savedAnchor.offset, savedAnchor.offset + savedAnchor.text.length) !== savedAnchor.text)
          throw new Error("This line changed. Point to it again, then press Play.");
        return { text: source.slice(savedAnchor.offset), start: savedAnchor.offset };
      }
      const selected = rangeForSelection();
      const selectedText = G.normalize(explicitSelection || await copied);
      if (selectedText) {
        // Use the visible part to choose the correct occurrence of repeated
        // text without restricting the selection to the rendered viewport.
        const found = locateSelection(selectedText, selected);
        if (found >= 0) return { text: source.slice(found, found + selectedText.length), start: found };
        if (explicitSelection || !selected) throw new Error("The selected text changed. Select it again and press Play.");
      }
      if (selectionRects.length) {
        const viewport = document.querySelector(EDITOR)?.getBoundingClientRect();
        const clipped = viewport && selectionRects.some(rect => rect.top <= viewport.top || rect.bottom >= viewport.bottom);
        if (!selected || clipped) throw new Error("Could not read the full selection. Select it again and press Play, or use Read selected text with Niv in the right-click menu.");
        return { text: source.slice(selected.start, selected.end), start: selected.start };
      }
      if (mode === "selection") throw new Error("Select text in the document first, then press Play.");
      const start = readingStart();
      return { text: source.slice(start), start };
    }
    button.addEventListener("pointerdown", event => { event.preventDefault(); event.stopPropagation(); });
    button.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      const saved = anchor;
      button.style.display = "none";
      options.start("from", saved);
    });
    document.addEventListener("pointermove", event => {
      if (!enabled || event.composedPath().includes(host)) return;
      lastPointer = { x: event.clientX, y: event.clientY };
      if (mouseFrame) return;
      mouseFrame = requestAnimationFrame(() => { mouseFrame = null; updateAnchor(lastPointer.x, lastPointer.y); });
    }, true);
    document.addEventListener("pointerdown", event => {
      if (!enabled || event.button !== 0 || event.composedPath().includes(host) || !event.target.closest?.(EDITOR)) return;
      gesture = { x: event.clientX, y: event.clientY, generation: seekGeneration };
    }, true);
    document.addEventListener("pointerup", async event => {
      const down = gesture; gesture = null;
      if (!down || event.button !== 0) return;
      await refresh();
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6 || selectionRects.length ||
          event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || down.generation !== seekGeneration) return;
      const found = hit(event.clientX, event.clientY);
      if (found && options.isPlaying()) options.seek(found.offset);
      else if (found) clickAnchor = { offset: found.offset, text: source.slice(found.offset, found.offset + 12) };
    }, true);
    document.addEventListener("pointercancel", () => { gesture = null; }, true);

    function rectsFor(start, end) {
      const boxes = [];
      for (const run of runs) {
        if (run.end <= start || run.start >= end) continue;
        for (let i = 0; i < run.chars.length; i++) {
          const offset = run.sourceOffsets[i];
          if (Number.isInteger(offset) && offset >= start && offset < end) boxes.push(run.chars[i]);
        }
      }
      boxes.sort((a,b) => Math.abs(a.top - b.top) > 3 ? a.top - b.top : a.left - b.left);
      const merged = [];
      for (const box of boxes) {
        const last = merged[merged.length - 1];
        if (last && Math.abs(last.top - box.top) < 3 && box.left <= last.right + 10) {
          last.right = Math.max(last.right, box.right); last.bottom = Math.max(last.bottom, box.bottom);
        } else merged.push({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
      }
      return merged;
    }
    function paintLayer(layer, boxes, className) {
      const viewport = document.querySelector(EDITOR)?.getBoundingClientRect();
      const fragment = document.createDocumentFragment();
      for (const rect of boxes) {
        const top = Math.max(rect.top, viewport?.top || 0), bottom = Math.min(rect.bottom, viewport?.bottom || innerHeight);
        if (bottom <= top) continue;
        const mark = document.createElement("div"); mark.className = className;
        mark.style.cssText = `left:${rect.left}px;top:${top}px;width:${rect.right-rect.left}px;height:${bottom-top}px`;
        fragment.append(mark);
      }
      layer.replaceChildren(fragment);
    }
    function paint() {
      if (!currentHighlight || !enabled) return;
      const { sentence, word } = currentHighlight;
      paintLayer(sentenceLayer, rectsFor(sentence.start, sentence.end), "sentence");
      paintLayer(wordLayer, word ? rectsFor(word.start, word.end) : [], "word");
    }
    function schedulePaint() {
      if (paintFrame) return;
      paintFrame = requestAnimationFrame(() => { paintFrame = null; paint(); });
    }
    function scrollOwner() {
      const editor = document.querySelector(EDITOR);
      if (!editor) return null;
      for (let element = editor; element; element = element.parentElement) {
        if (element.scrollHeight > element.clientHeight + 8 &&
            (typeof element.scrollBy === "function" || typeof element.scrollTo === "function")) return element;
      }
      return editor;
    }
    // Far jumps are instant: smooth-scrolling across many pages makes Docs
    // paint every page on the way and outlasts the programmatic-scroll window,
    // which then looked like the user scrolling and switched following off.
    function scrollBehavior(distance, viewport) { return Math.abs(distance) > viewport.height * 2 ? "auto" : "smooth"; }
    function reveal(offset, force = false) {
      if (!following || (!force && Date.now() - lastReveal < 500)) return false;
      const editor = document.querySelector(EDITOR);
      const owner = scrollOwner();
      if (!editor || !owner) return false;
      if (force) blindSteps = 0;
      const viewport = editor.getBoundingClientRect();
      const box = rectsFor(offset, offset + 1)[0];
      if (box) {
        blindSteps = 0;
        const upper = viewport.top + viewport.height * .16;
        // Keep enough runway for the next sentence instead of waiting until
        // the current line is almost at the bottom of the viewport.
        const lower = viewport.top + viewport.height * .68;
        if (force || box.top < upper || box.bottom > lower) {
          lastReveal = Date.now();
          options.markProgrammaticScroll?.();
          const top = box.top - (viewport.top + viewport.height * .35);
          owner.scrollBy?.({ top, left: 0, behavior: scrollBehavior(top, viewport) });
        }
        return true;
      }
      const mapped = runs.filter(run => Number.isInteger(run.start));
      const first = mapped.length ? Math.min(...mapped.map(run => run.start)) : 0;
      const last = mapped.length ? Math.max(...mapped.map(run => run.end)) : 0;
      if (!mapped.length || offset < first || offset >= last) {
        // Text Niv cannot place (images, drawings, unusual tables) must not
        // turn following into an endless scroll or a back-and-forth search.
        // Try again once reading has moved well past that spot.
        if (!blindSteps || offset - blindFrom > 600 || offset < blindFrom) { blindSteps = 0; blindFrom = offset; }
        if (!force && blindSteps >= 8) return false;
        blindSteps++;
        lastReveal = Date.now();
        const maxScroll = Math.max(0, (owner.scrollHeight || 0) - (owner.clientHeight || 0));
        if ((force || !mapped.length) && source.length && maxScroll > 0 && typeof owner.scrollTo === "function") {
          const top = maxScroll * Math.min(1, offset / source.length);
          options.markProgrammaticScroll?.();
          owner.scrollTo({ top, left: 0, behavior: scrollBehavior(top - (owner.scrollTop || 0), viewport) });
        } else {
          const direction = mapped.length && offset < first ? -1 : 1;
          options.markProgrammaticScroll?.();
          owner.scrollBy?.({ top: direction * viewport.height * .7, left: 0, behavior: "smooth" });
        }
        return true;
      }
      return false;
    }
    const observer = new MutationObserver(() => { if (enabled) refresh(); });
    function observeEditor() {
      const editor = document.querySelector(EDITOR);
      if (editor && editor !== observedEditor) {
        observer.disconnect(); observer.observe(editor, { childList: true, subtree: true, attributes: true,
          attributeFilter: ["aria-label", "x", "y", "width", "height", "transform"] }); observedEditor = editor;
      }
    }
    window.addEventListener("scroll", () => { button.style.display = "none"; if (enabled) refresh(); }, true);
    window.addEventListener("resize", () => { if (enabled) refresh(); });
    // Editing invalidates both the exported offsets and any queued speech.
    function edited() { revision++; loadedAt = 0; if (options.isPlaying()) options.stop(); }
    document.addEventListener("input", event => { if (event.target.closest?.(EDITOR)) edited(); }, true);
    function watchInputFrame() {
      const frame = document.querySelector(".docs-texteventtarget-iframe");
      try {
        const doc = frame?.contentDocument;
        if (doc && !watchInputFrame.docs.has(doc)) {
          watchInputFrame.docs.add(doc);
          doc.addEventListener("input", edited, true);
          const browse = () => { if (options.isPlaying()) options.suspendFollow?.(); };
          doc.addEventListener("wheel", browse, { capture: true, passive: true });
          doc.addEventListener("touchmove", browse, { capture: true, passive: true });
          doc.addEventListener("keydown", event => {
            const editable = ["INPUT", "TEXTAREA"].includes(event.target?.tagName) || event.target?.isContentEditable;
            if (NivFollowController.isScrollKey(event.key, editable)) browse();
          }, true);
        }
      } catch (_) {}
    }
    watchInputFrame.docs = new WeakSet();
    const maintenance = setInterval(() => {
      if (!host.isConnected) { clearInterval(maintenance); observer.disconnect(); return; }
      if (!enabled) return;
      observeEditor(); watchInputFrame();
      if (source && key() !== loadedKey) { options.stop(); source = ""; loadedAt = 0; load().catch(() => {}); }
      if (following && currentHighlight) reveal(currentFollowOffset);
    }, 600);
    return {
      prepare, refresh, notify,
      setEnabled(value) { enabled = value; if (value) { observeEditor(); watchInputFrame(); load().catch(() => {}); }
        else { this.clear(); button.style.display = "none"; } },
      highlight(sentence, word) {
        currentHighlight = { sentence, word };
        currentFollowOffset = word?.start ?? sentence.start;
        schedulePaint();
        if (following) reveal(currentFollowOffset);
      },
      setFollowing(value) { following = !!value; },
      setLook(look) {
        // Graphite at Subtle keeps the stylesheet's original colors.
        lookStyle.textContent = !look || (look.id === "graphite" && (look.strength || "subtle") === "subtle") ? "" :
          `.sentence{background:${look.docsChunk}}.word{background:${look.docsWord};box-shadow:0 0 0 1px ${look.docsWordEdge}}`;
      },
      returnToReading(offset = currentFollowOffset) {
        following = true;
        currentFollowOffset = Number.isFinite(offset) ? offset : currentFollowOffset;
        return reveal(currentFollowOffset, true);
      },
      clear() { seekGeneration++; currentHighlight = null; sentenceLayer.replaceChildren(); wordLayer.replaceChildren(); },
      getText() { return source; }
    };
  };
})();
