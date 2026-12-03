// Runs before Docs in MAIN world. Observe drawing calls; never change their
// arguments, return values, pixels, document contents, or the editor selection.
(() => {
  "use strict";
  if (!location.pathname.startsWith("/document/")) return;
  const records = new WeakMap();
  let nextId = 0;
  let changeTimer = null;
  const prototypes = [globalThis.CanvasRenderingContext2D?.prototype,
    globalThis.OffscreenCanvasRenderingContext2D?.prototype].filter(Boolean);

  function state(canvas) {
    let item = records.get(canvas);
    if (!item || item.width !== canvas.width || item.height !== canvas.height) {
      item = { id: `niv-canvas-${++nextId}`, width: canvas.width, height: canvas.height, runs: [], selections: [] };
      records.set(canvas, item);
    }
    return item;
  }
  function changed() {
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      window.postMessage({ source: "niv-docs-canvas", type: "changed" }, location.origin);
    }, 80);
  }
  function box(matrix, x, y, width, height) {
    const points = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
      .map(([px, py]) => ({ x: matrix.a * px + matrix.c * py + matrix.e,
        y: matrix.b * px + matrix.d * py + matrix.f }));
    return { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
      top: Math.min(...points.map(p => p.y)), bottom: Math.max(...points.map(p => p.y)) };
  }
  function overlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }
  function captureText(ctx, args) {
    const [value, x, y, maxWidth] = args;
    if (typeof value !== "string" || !value.trim() || value.length > 4000) return;
    const text = value;
    const metrics = ctx.measureText(text);
    if (!metrics.width) return;
    const scale = maxWidth > 0 ? Math.min(1, maxWidth / metrics.width) : 1;
    const width = metrics.width * scale;
    const matrix = ctx.getTransform();
    // Glyph order follows the run's own script: Hebrew glyphs run right to
    // left even when the canvas base direction is "ltr", and Latin glyphs
    // run left to right inside an "rtl" paragraph. The base direction only
    // decides what "start"/"end" alignment means.
    const rtl = /^[^\p{L}]*[\u0590-\u08FF]/u.test(text);
    const baseRtl = ctx.direction === "rtl" || (ctx.direction === "inherit" && rtl);
    const align = ctx.textAlign;
    let left = x;
    if (align === "center") left -= width / 2;
    else if (align === "right" || (align === "start" && baseRtl) || (align === "end" && !baseRtl)) left -= width;
    const size = Number(ctx.font.match(/([\d.]+)px/)?.[1]) || 16;
    const ascent = metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent || size * .8;
    const descent = metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent || size * .2;
    const height = Math.max(1, ascent + descent);
    const rect = box(matrix, left, y - ascent, width, height);
    const advances = [0];
    // Prefix widths respect proportional fonts, ligatures and script shaping.
    for (let i = 1; i <= text.length; i++) advances.push(ctx.measureText(text.slice(0, i)).width * scale);
    const chars = advances.slice(1).map((end, i) => box(matrix,
      left + (rtl ? width - end : advances[i]), y - ascent, Math.max(0, end - advances[i]), height));
    const item = state(ctx.canvas);
    item.runs = item.runs.filter(run => !(Math.abs(run.rect.top - rect.top) < .5 &&
      Math.abs(run.rect.left - rect.left) < .5 && Math.abs(run.rect.right - rect.right) < .5));
    item.runs.push({ text, rect, chars, rtl });
    if (item.runs.length > 5000) item.runs.splice(0, item.runs.length - 5000);
    changed();
  }
  function erase(ctx, args) {
    const item = records.get(ctx.canvas);
    if (!item) return;
    const area = box(ctx.getTransform(), ...args);
    item.runs = item.runs.filter(run => !overlap(run.rect, area));
    item.selections = item.selections.filter(rect => !overlap(rect, area));
    changed();
  }
  function hook(proto, name, after) {
    const original = proto[name];
    if (typeof original !== "function") return;
    proto[name] = function (...args) {
      const result = Reflect.apply(original, this, args);
      try { after(this, args); } catch (_) { /* observation must never break Docs */ }
      return result;
    };
  }
  for (const proto of prototypes) {
    hook(proto, "fillText", captureText);
    hook(proto, "strokeText", captureText);
    hook(proto, "clearRect", erase);
    hook(proto, "reset", ctx => { records.delete(ctx.canvas); changed(); });
    hook(proto, "fillRect", (ctx, args) => {
      const style = String(ctx.fillStyle);
      if (/rgba?\(118,\s*167,\s*250/.test(style) || /#76a7fa/i.test(style)) {
        const item = state(ctx.canvas);
        item.selections.push(box(ctx.getTransform(), ...args));
        if (item.selections.length > 2000) item.selections.shift();
        changed();
      } else if ((style === "#ffffff" || style === "#fff" || style === "#000000") && ctx.globalAlpha === 1) {
        erase(ctx, args);
      }
    });
    // Docs can render into an offscreen tile then copy it onto the page.
    hook(proto, "drawImage", (ctx, args) => {
      const source = records.get(args[0]);
      if (!source) return;
      let sx = 0, sy = 0, sw = source.width, sh = source.height;
      let dx = args[1], dy = args[2], dw = sw, dh = sh;
      if (args.length === 5) [dw, dh] = args.slice(3);
      if (args.length === 9) [sx, sy, sw, sh, dx, dy, dw, dh] = args.slice(1);
      if (!sw || !sh) return;
      const matrix = ctx.getTransform();
      const transform = rect => box(matrix, dx + (rect.left - sx) * dw / sw,
        dy + (rect.top - sy) * dh / sh, (rect.right - rect.left) * dw / sw, (rect.bottom - rect.top) * dh / sh);
      const crop = { left: sx, top: sy, right: sx + sw, bottom: sy + sh };
      const copies = source.runs.filter(run => overlap(run.rect, crop)).map(run => ({ ...run,
        rect: transform(run.rect), chars: run.chars.map(transform) }));
      const item = state(ctx.canvas);
      erase(ctx, [dx, dy, dw, dh]);
      item.runs.push(...copies);
      item.selections.push(...source.selections.filter(rect => overlap(rect, crop)).map(transform));
      changed();
    });
  }
  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "niv-docs-reader" ||
        event.data.type !== "snapshot" || typeof event.data.id !== "string") return;
    const canvases = [];
    for (const canvas of document.querySelectorAll(".kix-appview-editor canvas, .kix-page canvas")) {
      const item = records.get(canvas);
      if (!item || (!item.runs.length && !item.selections.length)) continue;
      canvas.dataset.nivCanvasId = item.id;
      canvases.push(item);
    }
    window.postMessage({ source: "niv-docs-canvas", type: "snapshot", id: event.data.id, canvases }, location.origin);
  });
})();
