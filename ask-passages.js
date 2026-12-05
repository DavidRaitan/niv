// Picks the parts of a long document that matter for one Ask question, so the
// model reads ~12,000 characters instead of the whole text. Fewer tokens means
// more free answers a day, and less noise often means better answers.
// Always kept: the opening (title, abstract), what the reader selected, and
// where they are reading. The rest is chosen by the question's words (rarer
// words count more). Questions with no matching words ("summarize this") get
// passages spread evenly through the document. Gaps show as [… left out …].
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivAskPassages = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const GAP = "[… left out …]";
  const STOP = new Set(("the and for are but not you all any can had her was one our out has his how its may new now old see two who did get let say she too use what when where which while with this that these those there their them they then than from into about would could should does have been were will your just like also more most some such only over very here it's i'm what's explain mean means tell give show summarize summary").split(" "));

  function words(text) {
    return (String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).filter(word => !STOP.has(word));
  }

  // Paragraphs merged into passages of ~600+ characters.
  function passages(text) {
    const out = [];
    let current = "";
    for (const block of text.split(/\n+/)) {
      const piece = block.trim();
      if (!piece) continue;
      current = current ? `${current}\n${piece}` : piece;
      if (current.length >= 600) { out.push(current); current = ""; }
    }
    if (current) out.push(current);
    return out;
  }

  function pick(context, query, limit = 12000) {
    const text = String(context || "");
    if (text.length <= limit) return text;
    const parts = passages(text);
    const terms = [...new Set(words(query))];
    const sets = parts.map(part => new Set(words(part)));
    const score = parts.map((part, i) => terms.reduce((sum, term) => {
      if (!sets[i].has(term)) return sum;
      const df = sets.filter(set => set.has(term)).length;
      return sum + Math.log(1 + parts.length / df);
    }, 0));

    const chosen = new Set([0]);
    parts.forEach((part, i) => {
      if (part.includes("[Selected by the reader]")) chosen.add(i);
      if (part.includes("[The reader is here]")) { chosen.add(i); if (i + 1 < parts.length) chosen.add(i + 1); }
    });
    let used = [...chosen].reduce((sum, i) => sum + parts[i].length, 0);
    const add = i => {
      if (chosen.has(i) || used + parts[i].length > limit) return;
      chosen.add(i);
      used += parts[i].length;
    };
    if (score.some(value => value > 0)) {
      parts.map((part, i) => i).sort((a, b) => score[b] - score[a] || a - b).filter(i => score[i] > 0).forEach(add);
    }
    // Room left (or nothing matched): spread evenly so the whole document is represented.
    const step = Math.max(1, Math.round(parts.length / Math.max(1, Math.floor(limit / 700))));
    for (let i = 0; i < parts.length && used < limit - 300; i += step) add(i);

    const order = [...chosen].sort((a, b) => a - b);
    return order.map((i, k) => (k && i !== order[k - 1] + 1 ? `${GAP}\n` : "") + parts[i]).join("\n") +
      (order.at(-1) < parts.length - 1 ? `\n${GAP}` : "");
  }

  return { pick, words, passages };
});
