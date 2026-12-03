const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { parseHTML, NodeFilter, NodeConstants } = require("./helpers/mini-dom");
const GoogleAi = require("../sites/google-ai.js");

const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");

// Evaluate several production functions from tts-player.js in one shared
// context, so they call each other as they do in the extension.
function productionFunctions(names, globals) {
  const bodies = names.map(name => {
    const start = source.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `missing ${name}`);
    const end = source.indexOf("\n  function ", start + 1);
    return source.slice(start, end).trim();
  });
  const constants = [
    source.match(/const INTERACTIVE_SELECTOR = \[[\s\S]*?\]\.join\(","\);/)[0],
    source.match(/const HOVER_EXCLUDED = \[[\s\S]*?\]\.join\(","\);/)[0],
    source.match(/const READABLE = "[^"]*";/)[0]
  ].join("\n");
  return vm.runInNewContext(`${constants}\n${bodies.join("\n")}\n({ ${names.join(", ")} })`, globals);
}

// The player's real text map: what is spoken and what highlighting maps to.
function spokenText(doc, root) {
  const { buildTextMap } = productionFunctions(["buildTextMap"], {
    document: doc, NodeFilter, player: { contains: () => false }, chatSiteIgnoreSelector: ""
  });
  return buildTextMap(root, false).normText.trim();
}

const hidden = "position:absolute;clip:rect(0px, 0px, 0px, 0px);width:1px;height:1px;overflow:hidden";

function aiModeTurn({ question, answerHtml, actions = true, ui = "en" }) {
  const label = ui === "he" ? "העתקת הטקסט" : "Copy text";
  const disclaimer = ui === "he" ? "ה-AI יכול לטעות, לכן חשוב לבדוק את התשובות" :
    "AI can make mistakes, so double-check responses";
  const footer = actions ? `<div data-xid="Gd7Hsc"><div class="DBd2Wb" style="display:flex">` +
    `<div><div style="display:contents"><div class="v4bSkd">${disclaimer}</div></div></div>` +
    `<div class="zkL70c"><div class="RkJvxe" data-ignore-copy="">` +
    `<div role="status"><span>Copied to clipboard</span></div>` +
    `<div class="YHsVn"><button aria-label="${label}"></button><div aria-hidden="true">Copy</div></div>` +
    `</div></div>` +
    `<div style="display:none"><div role="region">A copy of this conversation will be attached. Thanks for letting us know.</div></div>` +
    `</div></div>` : "";
  return `<div class="CKgc1d" data-scope-id="turn"><div data-subtree="aimc">` +
    `<h3 data-ignore-copy=""><span>AI Mode reply for ${question}</span></h3>` +
    `<div class="mZJni" data-container-id="main-col"><div data-container-id="6" style="display:contents">` +
    `${answerHtml}${footer}</div></div>` +
    `<div data-container-id="rhs-col" data-ignore-copy=""><span>Sources</span></div>` +
    `</div></div>`;
}

const firstAnswer =
  `<div class="n6owBd"><span>Photosynthesis is how plants </span>` +
  `<mark><span style="${hidden}"><span>[Highlight start]</span></span>` +
  `<strong>turn light into sugar</strong>` +
  `<span style="${hidden}"><span>[Highlight end]</span></span></mark><span>.</span>` +
  `<span class="DHPVt"><span aria-hidden="true">&#8288;</span>` +
  `<button aria-label="Related results">Wikipedia +3</button></span></div>` +
  `<div class="yhAwj"></div>` +
  `<div class="n6owBd"><span>Water </span>` +
  `<span data-xpm-copy-root="" data-xpm-math-type="inline" data-xpm-latex="\\text{H}_2\\text{O}">` +
  `<div style="display:inline-block"><img aria-hidden="true" data-xpm-latex="\\text{H}_2">` +
  `<svg aria-hidden="true"><text>H</text><text>2</text></svg></div></span>` +
  `<span> is split into oxygen.</span></div>` +
  `<div class="n6owBd"><span>The overall equation is:</span></div>` +
  `<div data-xpm-copy-root="" data-xpm-math-type="block"><img aria-hidden="true">` +
  `<div style="position:absolute;opacity:0.001"><math><semantics><mrow>` +
  `<mtext>CO</mtext><mn>2</mn><mo>+</mo><mtext>light</mtext></mrow>` +
  `<annotation encoding="text/plain">CO sub 2 plus light</annotation></semantics></math></div>` +
  `<svg aria-hidden="true"><text>CO2 + light</text></svg></div>` +
  `<div class="AHmQrc"><div class="n6owBd"><span>If you're curious, I can also explain:</span></div>` +
  `<div class="n6owBd"><span class="m4h4ff" style="display:block"><span>` +
  `<span role="link" tabindex="0" style="display:flex"><svg aria-hidden="true"></svg>` +
  `<span>Why leaves change colour in autumn</span></span></span></span>` +
  `<span class="m4h4ff" style="display:block"><span>` +
  `<span role="link" tabindex="0" style="display:flex"><span>Why some plants have red leaves</span></span>` +
  `</span></span></div></div>`;

const secondAnswer =
  `<div class="n6owBd"><span>Leaves look green because chlorophyll reflects green light.</span></div>`;

test("recognises AI Mode and AI Overview pages on any Google domain", () => {
  const at = url => GoogleAi.pageKind(new URL(url));
  assert.equal(at("https://www.google.com/search?q=x&udm=50"), "mode");
  assert.equal(at("https://www.google.co.il/ai?q=x"), "mode");
  assert.equal(at("https://www.google.com/search?q=x&hl=iw"), "overview");
  assert.equal(at("https://www.google.com/search?q=x&udm=2"), "overview");
  assert.equal(at("https://www.google.com/maps"), null);
  assert.equal(at("https://docs.google.com/search"), null);
  assert.equal(at("https://gemini.google.com/app"), null);
  assert.equal(at("https://example.com/search?q=x&udm=50"), null);
});

test("AI Mode reads only the answer, without screen-reader markers, chips, math duplicates or footer", () => {
  const doc = parseHTML(aiModeTurn({ question: "how does photosynthesis work", answerHtml: firstAnswer }));
  const roots = GoogleAi.responseRoots(doc);
  assert.equal(roots.length, 1, "the nested display:contents container is not a second answer");
  assert.equal(roots[0].getAttribute("data-container-id"), "main-col");
  assert.equal(spokenText(doc, roots[0]),
    "Photosynthesis is how plants turn light into sugar. Water H2O is split into oxygen. " +
    "The overall equation is: CO2+light If you're curious, I can also explain:");
});

test("multi-turn AI Mode reads the latest answer, even while it is still streaming", () => {
  const doc = parseHTML(
    aiModeTurn({ question: "how does photosynthesis work", answerHtml: firstAnswer }) +
    // Google adds the Copy/feedback bar only when the answer is complete.
    aiModeTurn({ question: "why are leaves green", answerHtml: secondAnswer, actions: false }));
  const roots = GoogleAi.responseRoots(doc);
  assert.equal(roots.length, 2);
  const latest = GoogleAi.preferredRoot(roots, "mode");
  assert.equal(spokenText(doc, latest), "Leaves look green because chlorophyll reflects green light.");
});

test("a Hebrew Google UI finds the same answer and drops its localized markers", () => {
  const answer = `<div class="n6owBd"><span>פוטוסינתזה </span>` +
    `<mark><span style="${hidden}"><span>[תחילת ההדגשה]</span></span>` +
    `<strong>היא התהליך שבו צמחים הופכים אור לסוכר</strong>` +
    `<span style="${hidden}"><span>[סוף ההדגשה]</span></span></mark><span>.</span></div>`;
  const doc = parseHTML(aiModeTurn({ question: "איך עובדת פוטוסינתזה", answerHtml: answer, ui: "he" }));
  const root = GoogleAi.preferredRoot(GoogleAi.responseRoots(doc), "mode");
  assert.ok(root, "no dependency on the English 'Copy text' label");
  assert.equal(spokenText(doc, root), "פוטוסינתזה היא התהליך שבו צמחים הופכים אור לסוכר.");
});

test("a paragraph element maps to its answer for read-from-here", () => {
  const doc = parseHTML(
    aiModeTurn({ question: "one", answerHtml: firstAnswer }) +
    aiModeTurn({ question: "two", answerHtml: secondAnswer }));
  const paragraph = doc.querySelectorAll(".n6owBd")[1];
  const root = GoogleAi.responseRootFor(paragraph, doc);
  assert.equal(root, GoogleAi.responseRoots(doc)[0]);
  assert.equal(GoogleAi.responseRootFor(doc.querySelector("h3"), doc), null);
});

test("an older layout without the AI subtree is found by its copy-excluded action bar", () => {
  const doc = parseHTML(`<div data-container-id="r1"><div class="n6owBd"><span>Old layout answer.</span></div>` +
    `<div data-ignore-copy=""><button aria-label="העתקת הטקסט"></button></div></div>` +
    `<div data-container-id="r2"><span>Not an answer</span></div>`);
  const roots = GoogleAi.responseRoots(doc);
  assert.equal(roots.length, 1);
  assert.equal(spokenText(doc, roots[0]), "Old layout answer.");
});

const overview =
  `<div data-scope-id="turn" data-aioc="x"><div class="SGF5Lb"><div role="heading" aria-level="2">AI Overview</div></div>` +
  `<div data-subtree="aimc"><div class="pWvJNd" style="overflow:hidden" data-test-rect="100,0,600,200" ` +
  `data-test-scroll-height="900" data-test-client-height="200">` +
  `<div class="mZJni" data-container-id="main-col"><div>` +
  `<div class="fMjZBb"><div data-ignore-copy="" role="none"><div role="list">` +
  `<div role="listitem"><span>Image result</span></div></div></div></div>` +
  `<div class="n6owBd"><span>Photosynthesis turns sunlight into chemical energy.</span>` +
  `<span class="WBgIic"><span aria-hidden="true" data-ignore-copy="true">&#8288;</span><span><span>` +
  `<button aria-label="YouTube (+3) – related results"><span>YouTube</span><span> +3</span></button>` +
  `</span></span></span></div>` +
  `<div data-bfc=""><div role="heading" aria-level="3">Step 1: Light reactions</div></div>` +
  `<ul><div data-bfc=""><li><span><strong>Where:</strong> In the thylakoids.</span></li></div></ul>` +
  `<div data-bfc=""><div class="fMjZBb"><div class="n6owBd"><span>Watch these walkthroughs:</span></div>` +
  `<div data-ignore-copy=""><div role="list"><div role="listitem"><span>52s</span><span>How Photosynthesis Works</span></div></div></div></div></div>` +
  `<div data-bfc=""><div class="n6owBd"><span>Want to dig deeper, like </span>` +
  `<span><span><span role="link" tabindex="0"><span>how C4 plants adapt</span></span></span></span>` +
  `<span> or a </span><span><span><span role="link" tabindex="0"><span>simpler summary</span></span></span></span>` +
  `<span>?</span></div></div>` +
  `</div></div></div>` +
  `<div data-ignore-copy=""><button aria-label="Copy text"></button></div>` +
  `<button aria-expanded="false" aria-haspopup="menu" aria-label="More options" data-test-rect="310,0,40,40"></button>` +
  `<div role="button" aria-expanded="false" data-test-rect="305,200,200,36"><span>Show more</span></div>` +
  `</div></div>`;

test("AI Overview on search results is the default answer and is read without chrome", () => {
  const doc = parseHTML(`<div id="rso">${overview}` +
    `<div data-scope-id="turn"><div data-subtree="aimc"><div data-container-id="main-col">` +
    `<div class="n6owBd"><span>An AI answer further down the page.</span></div></div></div></div>` +
    `<div class="g"><h3>Photosynthesis - Wikipedia</h3><span>A search result snippet.</span></div></div>`);
  const root = GoogleAi.preferredRoot(GoogleAi.responseRoots(doc), "overview");
  assert.equal(spokenText(doc, root),
    "Photosynthesis turns sunlight into chemical energy. Step 1: Light reactions " +
    "Where: In the thylakoids. Watch these walkthroughs: " +
    "Want to dig deeper, like how C4 plants adapt or a simpler summary?");
});

test("a collapsed AI Overview is expanded once through its show-more control", () => {
  const doc = parseHTML(overview);
  const root = GoogleAi.responseRoots(doc)[0];
  const showMore = doc.querySelector("[role='button'][aria-expanded]");
  const menu = doc.querySelector("[aria-haspopup]");
  assert.equal(GoogleAi.expandCollapsed(root), true);
  assert.equal(showMore.clicked, 1);
  assert.equal(menu.clicked, 0);
  assert.equal(GoogleAi.expandCollapsed(root), false, "a second click would collapse it again");
  assert.equal(showMore.clicked, 1);
});

test("an AI Overview that is not clipped is left alone", () => {
  const doc = parseHTML(overview.replace('data-test-scroll-height="900"', 'data-test-scroll-height="200"'));
  const root = GoogleAi.responseRoots(doc)[0];
  assert.equal(GoogleAi.expandCollapsed(root), false);
  assert.equal(doc.querySelector("[role='button'][aria-expanded]").clicked, 0);
});

test("a feedback form that Google later opens is no longer ignored", () => {
  const doc = parseHTML(aiModeTurn({ question: "q", answerHtml: secondAnswer }));
  const root = GoogleAi.responseRoots(doc)[0];
  const form = doc.querySelector("[role='region']").parentElement;
  assert.equal(form.getAttribute("data-niv-ignore"), "google-ai-hidden");
  form.setAttribute("style", "display:block");
  GoogleAi.prepare(root);
  assert.equal(form.getAttribute("data-niv-ignore"), null);
});

test("simple LaTeX formulas become readable text", () => {
  assert.equal(GoogleAi.latexToText("\\text{C}_6\\text{H}_{12}\\text{O}_6"), "C6H12O6");
  assert.equal(GoogleAi.latexToText("6\\text{CO}_{2}+\\text{Light\\ Energy}\\rightarrow \\text{O}_{2}"),
    "6CO2+Light Energy → O2");
  assert.equal(GoogleAi.latexToText("\\frac{a}{b}\\cdot c"), "a/b · c");
});

/* ------- paragraph controls (shared getAiReadableBlocks) ------- */

function readableBlocks(html, { googleAi = true } = {}) {
  const doc = parseHTML(html);
  const root = doc.querySelector("[data-test-root]");
  const fns = productionFunctions([
    "normalizeWhitespace", "isLikelyTitle", "looksLikeProse", "hasOwnReadableText",
    "isAfterAiActionBoundary", "isAiControlOrCitation", "getAiReadableBlocks"
  ], {
    isGoogleAiMode: googleAi, NivGoogleAi: GoogleAi, Node: NodeConstants, chatSiteIgnoreSelector: "",
    getComputedStyle: element => doc.defaultView.getComputedStyle(element)
  });
  if (googleAi) GoogleAi.prepare(root);
  return { doc, blocks: Array.from(fns.getAiReadableBlocks(root)) };
}

test("a paragraph with bold words gets one control, not one per bold word", () => {
  // Direct text nodes around bold runs, as in Gemini or Claude markup.
  const direct = readableBlocks(`<div data-test-root=""><div class="para">To do this, plants take in ` +
    `<strong>water</strong> through their roots, absorb <strong>carbon dioxide</strong> from the air, ` +
    `and capture <strong>sunlight</strong> in their <strong>chloroplasts</strong>.</div></div>`, { googleAi: false });
  assert.deepEqual(direct.blocks.map(block => block.className), ["para"]);

  // Google AI answers wrap every run in a span, so the div has no own text.
  const google = readableBlocks(aiModeTurn({ question: "q", answerHtml:
    `<div class="n6owBd"><span>Photosynthesis is how plants </span><mark><strong>turn light into sugar</strong></mark><span>.</span></div>` +
    `<div class="n6owBd second"><span>To do this, plants take in </span><strong>water</strong>` +
    `<span> through their roots, absorb </span><strong>carbon dioxide</strong>` +
    `<span> and capture </span><strong>sunlight</strong><span> in </span><strong>chloroplasts</strong><span>.</span></div>`
  }).replace('data-container-id="main-col"', 'data-container-id="main-col" data-test-root=""'));
  assert.deepEqual(google.blocks.map(block => block.className), ["n6owBd", "n6owBd second"]);
});

test("a standalone bold label still gets its own control", () => {
  const { blocks } = readableBlocks(`<div data-test-root=""><div class="label"><strong>What to buy:</strong></div>` +
    `<div class="para">A long paragraph with <strong>one bold word</strong> inside a full sentence.</div></div>`,
  { googleAi: false });
  assert.deepEqual(blocks.map(block => block.localName === "strong" ? "label" : block.className), ["label", "para"]);
});

test("Google answer chrome never receives a paragraph control", () => {
  const { blocks } = readableBlocks(aiModeTurn({ question: "q", answerHtml: firstAnswer })
    .replace('data-container-id="main-col"', 'data-container-id="main-col" data-test-root=""'));
  const texts = blocks.map(block => GoogleAi.readableText(block));
  assert.ok(texts.includes("Water H2O is split into oxygen."));
  assert.ok(!texts.some(text => /mistakes|Copied|conversation will be attached|Why leaves/.test(text)), texts.join(" | "));
});

/* ------- generic hover on search results ------- */

// The hover target the player would pick under the pointer, on a Google page
// of the given kind ("overview" for search results, "mode" for AI Mode).
function hoverTarget(html, selector, kind) {
  const doc = parseHTML(html);
  const isAiSurface = !!kind;
  const fns = productionFunctions([
    "normalizeWhitespace", "isLikelyTitle", "looksLikeProse", "hasOwnReadableText",
    "getGoogleResultSnippet", "getHoverTarget"
  ], {
    document: doc, Node: NodeConstants, NivGoogleAi: GoogleAi, googleAiKind: kind, isAiSurface,
    usesGenericHover: !isAiSurface || kind === "overview",
    siteAdapter: { responseRootFor: element => GoogleAi.responseRootFor(element, doc) },
    NivGeometry: { firstTextLine: () => ({ top: 0, left: 0, height: 16 }) },
    getComputedStyle: element => doc.defaultView.getComputedStyle(element)
  });
  return fns.getHoverTarget(doc.querySelector(selector));
}

// Trimmed from a live results page: the snippet sentence is an inline span
// (with a date span beside it) inside a flow-root div.
const results = `<div id="rso"><div class="MjjYud"><div class="g">` +
  `<a href="https://example.org/dolphins"><h3>How long do dolphins live?</h3></a>` +
  `<div class="VwiC3b" style="display:flow-root"><span class="YrbPuc"><span>10 Jun 2022</span> — </span>` +
  `<span class="snippet">Most dolphins have a wild lifespan of <em>around 20 to 40 years</em>, ` +
  `and some females live far longer.</span></div></div></div></div>`;

test("search results without an AI Overview keep the generic hover button on snippets", () => {
  const target = hoverTarget(results, ".snippet", "overview");
  assert.ok(target, "a result snippet gets a hover target");
  assert.equal(target.className, "VwiC3b");
  assert.equal(hoverTarget(results, "h3", "overview"), null, "titles and links never do");
});

test("with an AI Overview, ordinary results keep generic hover and the overview does not", () => {
  const page = `<div id="rcnt">${overview}</div>${results}`;
  assert.equal(hoverTarget(page, ".snippet", "overview").className, "VwiC3b");
  assert.equal(hoverTarget(page, ".n6owBd span", "overview"), null,
    "the overview has its own paragraph buttons");
});

test("AI Mode still uses only its paragraph buttons inside answers", () => {
  const page = aiModeTurn({ question: "q", answerHtml: secondAnswer }) + results;
  assert.equal(hoverTarget(page, ".snippet", "mode"), null);
});

test("an answer that was only its action bar while streaming is read once its text arrives", () => {
  // Seen live (2026-12-03): prepare() ran while the answer wrapper held only
  // the Copy/feedback bar, marked the whole wrapper as footer, and the mark
  // stayed after the text streamed in, so AI Mode got no paragraph buttons.
  const doc = parseHTML(aiModeTurn({ question: "how do bees make honey", answerHtml: "" }));
  assert.equal(GoogleAi.responseRoots(doc).length, 0, "nothing readable yet");
  const wrapper = doc.querySelector("[data-container-id='6']");
  const paragraph = doc.createElement("div");
  const span = doc.createElement("span");
  span.textContent = "Bees make honey by collecting flower nectar and evaporating its water.";
  paragraph.appendChild(span);
  wrapper.appendChild(paragraph);
  const roots = GoogleAi.responseRoots(doc);
  assert.equal(roots.length, 1);
  assert.equal(spokenText(doc, roots[0]),
    "Bees make honey by collecting flower nectar and evaporating its water.");
});

test("an AI Overview paragraph ending in a source chip still gets its control", () => {
  // Seen live (2026-12-03): the chip is a button (inline-block) holding a
  // flex div. That div used to count as a paragraph break, so the first
  // AI Overview paragraph got no play button.
  const { blocks } = readableBlocks(aiModeTurn({ question: "why is the sky blue", answerHtml:
    `<div class="para"><span>The sky looks blue because </span><mark><span>gases scatter short ` +
    `blue wavelengths of sunlight in all directions</span></mark><span>. </span>` +
    `<span><span><button aria-label="View related links" style="display:inline-block">` +
    `<div style="display:flex"><span>NASA Space Place +1</span></div></button></span></span></div>`
  }).replace('data-container-id="main-col"', 'data-container-id="main-col" data-test-root=""'));
  assert.deepEqual(blocks.map(block => block.className), ["para"]);
});
