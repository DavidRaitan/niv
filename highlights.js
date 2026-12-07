// Niv's Highlights page (v1.15): every highlight, its note, colour, book,
// page and date, and every chapter summary, from Niv's store "highlights".
// Group by book, collection, language, month, year or colour; filter by a
// colour or by clicking a group's name; search text and notes; export what
// is shown as Markdown. Clicking a highlight opens its book there, lit.
// Fast with thousands: the model is flat rows (niv-highlights.js), the list
// is built a few ms at a time and off-screen rows skip layout.
(() => {
  const H = globalThis.NivHighlights;
  const $ = id => document.getElementById(id);
  const root = document.documentElement;
  const SLICE_MS = 8;
  const SLICE_ROWS = 120;
  // The next slice after the browser has drawn this one.
  const nextFrame = fn => requestAnimationFrame(() => setTimeout(fn, 0));
  const PAGE = 3000; // rows built before "Show more"

  const state = { by: "book", query: "", filter: {}, rows: [], groups: [], shown: PAGE };
  const store = globalThis.NivStore;
  const records = new Map(); // docId -> record

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  // The reader page and file of a document id ("<path>?<query>|<title>"),
  // with the highlight to light. A file picked by hand has no address to
  // open again (Chrome gives no path): those rows are not links.
  function openUrl(row) {
    const path = String(row.docId).slice(0, String(row.docId).indexOf("|"));
    if (!/^\/(pdf|file)-viewer\.html\?./.test(path)) return "";
    return `${path}#niv-hl=${encodeURIComponent(row.id)}`;
  }
  const FILTER_NAMES = { book: "Book", collection: "Collection", lang: "Language", month: "Month", year: "Year", color: "Colour" };
  const filterLabel = (key, value) => key === "collection" && value === H.NO_COLLECTION ? "Not in a collection"
    : key === "lang" ? H.LANGUAGE_NAMES[value] || value
    : key === "color" ? H.COLOR_NAMES[value] || value
    : key === "month" ? (() => { const [y, m] = value.split("-"); return new Date(Number(y), Number(m) - 1, 1).toLocaleString("en", { month: "long", year: "numeric" }); })()
    : value;

  async function load() {
    await store.ready().catch(() => {});
    const [list, docs] = await Promise.all([store.list("highlights"), store.list("docs").catch(() => [])]);
    records.clear();
    for (const record of list) records.set(record.id, record);
    state.docs = new Map(docs.map(doc => [doc.id, doc]));
    rebuild();
  }
  function rebuild() {
    state.rows = H.flatten([...records.values()], state.docs);
    const books = new Set(state.rows.map(row => row.book));
    const highlights = state.rows.filter(row => row.kind === "highlight").length;
    const summaries = state.rows.length - highlights;
    $("hl-count").textContent = state.rows.length
      ? `${highlights.toLocaleString()} highlight${highlights === 1 ? "" : "s"}${summaries ? ` · ${summaries.toLocaleString()} chapter summar${summaries === 1 ? "y" : "ies"}` : ""} · ${books.size.toLocaleString()} book${books.size === 1 ? "" : "s"}` : "";
    $("hl-empty").hidden = !!state.rows.length;
    $("hl-tools").hidden = $("hl-filters").hidden = !state.rows.length;
    $("hl-export").disabled = !state.rows.length;
    const names = new Set();
    for (const row of state.rows) for (const name of row.collections) names.add(name);
    $("hl-collection-names").replaceChildren(...[...names].sort().map(name => { const option = el("option"); option.value = name; return option; }));
    render();
  }

  // ---- The list, built in slices ----
  let renderRun = 0;
  function render() {
    const run = ++renderRun;
    const rows = H.filterRows(state.rows, { ...state.filter, query: state.query });
    state.groups = H.groupRows(rows, state.by);
    state.visible = rows.length;
    renderChips();
    const list = $("hl-list");
    list.replaceChildren();
    $("hl-status").textContent = state.rows.length && !rows.length ? "Nothing matches." :
      (state.query || Object.keys(state.filter).length) && rows.length ? `${rows.length.toLocaleString()} shown` : "";
    // One flat queue: a group's head, then its rows; built SLICE_MS at a time.
    const queue = [];
    let budget = state.shown;
    for (const group of state.groups) {
      if (budget <= 0) break;
      queue.push(group);
      for (const row of group.rows.slice(0, budget)) queue.push(row);
      budget -= group.rows.length;
    }
    let at = 0, box = null;
    const step = () => {
      if (run !== renderRun) return;
      const started = performance.now();
      // Rows per frame are capped too: their style and layout come after
      // this task, in the same frame.
      let made = 0;
      while (at < queue.length && made < SLICE_ROWS && performance.now() - started < SLICE_MS) {
        made++;
        const next = queue[at++];
        if (next.rows) {
          const section = el("section", "hl-group");
          box = el("div", "group");
          box.setAttribute("role", "list");
          section.append(groupHead(next), box);
          list.append(section);
        } else box.append(rowFor(next));
      }
      if (at < queue.length) { nextFrame(step); return; }
      if (rows.length > state.shown) {
        const button = el("button", "pill hl-more", `Show ${Math.min(PAGE, rows.length - state.shown).toLocaleString()} more`);
        button.type = "button";
        button.addEventListener("click", () => { state.shown += PAGE; render(); });
        list.append(button);
      }
      root.dataset.nivHighlightsState = "ready";
      root.dataset.nivHighlightsShown = String(list.querySelectorAll(".hl-row").length);
    };
    step();
  }

  function groupHead(group) {
    const head = el("div", "hl-group-head");
    const title = el("h2");
    const filterKey = { book: "book", collection: "collection", lang: "lang", month: "month", year: "year", color: "color" }[state.by];
    const value = state.by === "book" ? group.label : state.by === "collection" ? (group.key === H.NO_COLLECTION ? H.NO_COLLECTION : group.label) : group.key;
    if (state.filter[filterKey] === value) title.textContent = group.label;
    else {
      const button = el("button", "", group.label);
      button.type = "button";
      button.title = `Only ${group.label}`;
      button.addEventListener("click", () => setFilter(filterKey, value));
      title.append(button);
    }
    head.append(title, el("span", "hl-n", group.rows.length.toLocaleString()));
    if (state.by === "book") {
      const docId = group.rows[0]?.docId;
      const cols = group.rows[0]?.collections || [];
      if (cols.length) head.append(el("span", "hl-cols", cols.join(", ")));
      const edit = el("button", "link", cols.length ? "Edit" : "Add to a collection");
      edit.type = "button";
      edit.style.marginLeft = cols.length ? "0" : "auto";
      edit.addEventListener("click", () => editCollections(head, docId, cols));
      head.append(edit);
    }
    return head;
  }

  function rowFor(row) {
    const url = openUrl(row);
    const item = el(url ? "a" : "div", url ? "hl-row" : "hl-row no-open");
    item.setAttribute("role", "listitem");
    item.dataset.color = row.color;
    if (url) item.href = url;
    else item.title = "Open this file in Niv again to see it in the book";
    const main = el("div", "hl-main");
    if (row.kind === "summary") {
      const quote = el("p", "hl-quote");
      quote.append(el("span", "hl-kind", "Chapter summary · "), document.createTextNode(row.text));
      main.append(quote);
    } else {
      main.append(el("p", "hl-quote", row.text));
      if (row.note) main.append(el("p", "hl-note", row.note));
      for (const text of main.children) text.dir = "auto";
    }
    const meta = [];
    if (state.by !== "book") meta.push(row.book);
    if (row.chapter) meta.push(row.chapter);
    if (row.page) meta.push(`p. ${row.page}`);
    meta.push(H.dateLabel(row.createdAt));
    main.append(el("span", "hl-meta", meta.join(" · ")));
    item.append(el("span", "hl-bar"), main);
    return item;
  }

  // ---- Filters ----
  function setFilter(key, value) {
    if (value == null || value === "") delete state.filter[key];
    else state.filter[key] = value;
    state.shown = PAGE;
    for (const button of $("hl-colors").children) button.setAttribute("aria-pressed", String(state.filter.color === button.dataset.color));
    render();
  }
  function renderChips() {
    const chips = Object.entries(state.filter).filter(([key]) => key !== "color").map(([key, value]) => {
      const chip = el("button", "hl-chip", `${FILTER_NAMES[key]}: ${filterLabel(key, value)}`);
      chip.type = "button";
      chip.title = "Show all again";
      chip.append(el("span", "", "×"));
      chip.addEventListener("click", () => setFilter(key, ""));
      return chip;
    });
    $("hl-chips").replaceChildren(...chips);
  }
  $("hl-colors").append(...H.COLORS.map(color => {
    const button = el("button");
    button.type = "button";
    button.dataset.color = color;
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-label", `Only ${H.COLOR_NAMES[color]}`);
    button.title = `Only ${H.COLOR_NAMES[color]}`;
    button.addEventListener("click", () => setFilter("color", state.filter.color === color ? "" : color));
    return button;
  }));
  $("hl-group").addEventListener("click", event => {
    const button = event.target.closest("button[data-by]");
    if (!button) return;
    state.by = button.dataset.by;
    state.shown = PAGE;
    for (const other of $("hl-group").children) other.setAttribute("aria-checked", String(other === button));
    render();
  });
  let searchTimer = 0;
  $("hl-search").addEventListener("input", event => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = event.target.value; state.shown = PAGE; render(); }, 120);
  });

  // ---- Collections: folders the user makes; a book can be in several ----
  function editCollections(head, docId, current) {
    if (head.nextElementSibling?.classList.contains("hl-col-form")) { head.nextElementSibling.querySelector("input").focus(); return; }
    const form = el("form", "hl-col-form");
    const input = el("input");
    input.value = current.join(", ");
    input.placeholder = "Collections, separated by commas";
    input.setAttribute("aria-label", "Collections for this book");
    input.setAttribute("list", "hl-collection-names");
    const save = el("button", "pill primary", "Save");
    save.type = "submit";
    form.append(input, save);
    head.after(form);
    input.focus();
    input.addEventListener("keydown", event => { if (event.key === "Escape") form.remove(); });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const names = [...new Set(input.value.split(",").map(name => name.replace(/\s+/g, " ").trim()).filter(Boolean))];
      await setCollections(docId, names);
      form.remove();
    });
  }
  async function setCollections(docId, names) {
    const record = records.get(docId);
    if (!record) return;
    const deviceId = await store.deviceId();
    const next = H.updateRecord(record, {}, list => {
      const now = Date.now();
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (item.kind === "collection" && !item.deleted && !names.includes(item.name)) list[i] = { ...H.tombstone(item, now), deviceId };
      }
      for (const name of names) {
        const live = list.find(item => item.id === `col:${name}` && !item.deleted);
        if (!live) H.upsert(list, { id: `col:${name}`, kind: "collection", name, deviceId }, now);
      }
      return list;
    });
    const saved = await store.put("highlights", next);
    records.set(docId, saved);
    rebuild();
  }

  // ---- Export: what is shown, grouped as shown ----
  function markdown() {
    const title = `Highlights${state.by === "book" ? "" : ` by ${FILTER_NAMES[state.by].toLowerCase()}`}`;
    return H.toMarkdown(state.groups, { title, by: state.by });
  }
  $("hl-export").addEventListener("click", () => {
    const blob = new Blob([markdown()], { type: "text/markdown" });
    const link = el("a");
    link.href = URL.createObjectURL(blob);
    link.download = `Niv highlights ${H.dayOf()}.md`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
  });

  // Back from a book: show what changed there.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load().catch(() => {}); });
  globalThis.NivHighlightsPage = { markdown, state, reload: load };
  load().catch(error => {
    $("hl-status").textContent = `Could not read your highlights: ${error.message}`;
    root.dataset.nivHighlightsState = "error";
  });
})();
