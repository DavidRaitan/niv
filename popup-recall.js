// "From your reading" in Niv's panel (v1.15): when a highlight with a note
// or a chapter summary is due (niv-highlights.js schedule: about 1 day, 3
// days, 1 week, 1 month, 3 months), one card shows it. At most
// nivReviewPerDay cards a day (default 1; Settings). A summary comes back
// as a question, the answer shown on a tap. Nothing leaves the computer.
(() => {
  const H = globalThis.NivHighlights;
  const store = globalThis.NivStore;
  const card = document.getElementById("recall");
  if (!H || !store || !card || !globalThis.chrome?.storage?.local) return;
  const $ = id => document.getElementById(id);
  const TODAY = "nivReviewToday";
  let shown = null;

  function openUrl(record, item) {
    const id = String(record.id);
    const path = id.slice(0, id.indexOf("|"));
    if (!/^\/(pdf|file)-viewer\.html\?./.test(path)) return "";
    return chrome.runtime.getURL(`${path.slice(1)}${item.kind === "highlight" ? `#niv-hl=${encodeURIComponent(item.id)}` : ""}`);
  }
  function render({ record, item }) {
    shown = { record, item };
    const quote = $("recall-quote"), note = $("recall-note"), reveal = $("recall-reveal");
    const book = H.clean(record.title || store.titleFromDocId(record.id));
    if (item.kind === "summary") {
      quote.textContent = H.summaryQuestion(item.chapter, book);
      quote.classList.add("question");
      note.textContent = item.text;
      note.hidden = true;
      reveal.hidden = false;
      $("recall-source").textContent = book;
    } else {
      quote.textContent = item.text;
      quote.classList.remove("question");
      note.textContent = item.note || "";
      note.hidden = !item.note;
      reveal.hidden = true;
      $("recall-source").textContent = [book, item.chapter, item.label || item.page ? `p. ${item.label || item.page}` : ""].filter(Boolean).join(" · ");
    }
    $("recall-open").hidden = !openUrl(record, item);
    card.hidden = false;
    document.documentElement.dataset.nivRecall = item.id;
  }
  async function answer(remembered) {
    if (!shown) return;
    const { record, item } = shown;
    shown = null;
    const fresh = await store.get("highlights", record.id) || record;
    const now = Date.now();
    const deviceId = await store.deviceId();
    const next = H.updateRecord(fresh, {}, items => {
      const current = items.find(other => other.id === item.id) || item;
      H.upsert(items, { id: item.id, review: H.nextReview(current.review, remembered, now), deviceId }, now);
      return items;
    }, now);
    await store.put("highlights", next);
    const log = (await chrome.storage.local.get(TODAY))[TODAY];
    if (log?.done && !log.done.includes(item.id)) log.done.push(item.id);
    await chrome.storage.local.set({ [TODAY]: log });
    card.classList.add("leaving");
    setTimeout(() => { card.hidden = true; card.classList.remove("leaving"); }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180);
    document.documentElement.dataset.nivRecall = `answered:${item.id}`;
  }
  $("recall-reveal").addEventListener("click", () => { $("recall-note").hidden = false; $("recall-reveal").hidden = true; });
  $("recall-ok").addEventListener("click", () => { answer(true).catch(() => {}); });
  $("recall-again").addEventListener("click", () => { answer(false).catch(() => {}); });
  $("recall-open").addEventListener("click", () => {
    if (!shown) return;
    const url = openUrl(shown.record, shown.item);
    if (url) chrome.tabs.create({ url });
    window.close();
  });

  (async () => {
    const settings = await chrome.storage.local.get([TODAY, "nivReviewPerDay"]);
    const perDay = settings.nivReviewPerDay == null ? 1 : Number(settings.nivReviewPerDay);
    const records = await store.list("highlights");
    const { card: due, today } = H.pickCard(records, settings[TODAY], { perDay });
    await chrome.storage.local.set({ [TODAY]: today });
    if (due) render(due);
  })().catch(() => {});
})();
