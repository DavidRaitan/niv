// "Bring your notes over" (the Chrome Web Store copy, opened once when the
// GitHub copy of Niv offers its notes; see niv-handoff.js).
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const list = counts => [
    counts.notes && plural(counts.notes, "note", "notes"),
    counts.highlights && plural(counts.highlights, "highlight", "highlights"),
    counts.positions && plural(counts.positions, "reading spot", "reading spots"),
    counts.chats && plural(counts.chats, "Ask chat", "Ask chats")
  ].filter(Boolean);
  const showCounts = counts => { $("counts").replaceChildren(...list(counts || {}).map(text => Object.assign(document.createElement("li"), { textContent: text }))); };
  const tell = (text, error = false) => { $("message").textContent = text; $("message").classList.toggle("error", error); };

  chrome.runtime.sendMessage({ type: "NIV_HANDOFF_STATUS" }).then(state => {
    if (state?.broughtAt) return done(state.counts);
    showCounts(state?.offeredCounts);
    if (!state?.oldId) { $("bring").disabled = true; tell("Open the old Niv's panel and choose “Bring my notes over”."); }
  }).catch(() => {});

  function done(counts) {
    $("title").textContent = "Your notes are here";
    $("intro").textContent = "The old copy of Niv is paused. Open its panel to remove it.";
    showCounts(counts);
    tell("");
    $("bring").hidden = true;
    $("later").textContent = "Close";
  }

  $("bring").onclick = async () => {
    $("bring").disabled = true;
    tell("Bringing your notes over…");
    const result = await chrome.runtime.sendMessage({ type: "NIV_HANDOFF_BRING" }).catch(error => ({ error: String(error?.message || error) }));
    if (result?.error) { tell(result.error, true); $("bring").disabled = false; return; }
    done(result.counts);
  };
  $("later").onclick = () => window.close();
})();
