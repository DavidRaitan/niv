const test = require("node:test");
const assert = require("node:assert/strict");
const { LANG, segmentText, buildAdaptiveChunks } = require("../language-utils");

function spokenLanguages(text) {
  return segmentText(text).map(segment => ({
    text: segment.text.trim(),
    language: segment.language
  }));
}

test("keeps a Spanish sentence Spanish when it contains shared borrowed words", () => {
  assert.deepEqual(spokenLanguages("Este software funciona bien y el video es normal."), [
    { text: "Este software funciona bien y el video es normal.", language: LANG.SPANISH }
  ]);
});

test("keeps ambiguous Spanish-looking words in an English sentence", () => {
  assert.deepEqual(spokenLanguages("This is English, no matter what the video shows."), [
    { text: "This is English, no matter what the video shows.", language: LANG.ENGLISH }
  ]);
});

test("switches a confident English phrase inside Spanish", () => {
  assert.deepEqual(spokenLanguages("Este texto está en español but this phrase is English."), [
    { text: "Este texto está en español", language: LANG.SPANISH },
    { text: "but this phrase is English.", language: LANG.ENGLISH }
  ]);
});

test("switches one confident foreign word without switching surrounding context", () => {
  assert.deepEqual(spokenLanguages("Este texto está en español however termina aquí."), [
    { text: "Este texto está en español", language: LANG.SPANISH },
    { text: "however", language: LANG.ENGLISH },
    { text: "termina aquí.", language: LANG.SPANISH }
  ]);
});

test("switches Hebrew script immediately and returns to Latin context", () => {
  assert.deepEqual(spokenLanguages("This begins in English ואז עוברים לעברית and return."), [
    { text: "This begins in English", language: LANG.ENGLISH },
    { text: "ואז עוברים לעברית ", language: LANG.HEBREW },
    { text: "and return.", language: LANG.ENGLISH }
  ].map(item => ({ ...item, text: item.text.trim() })));
});

test("URLs, numbers, and names inherit the surrounding language", () => {
  const segments = spokenLanguages("Visita https://example.com para ver AI 2026 y más información.");
  assert.ok(segments.every(segment => segment.language === LANG.SPANISH));
});

test("starts with a one-word probe and then expands to natural sentence chunks", () => {
  const chunks = buildAdaptiveChunks(
    "Este texto está completamente en español. Esta segunda frase continúa normalmente."
  );
  assert.deepEqual(chunks.map(chunk => ({ text: chunk.text, language: chunk.language, probe: chunk.probe })), [
    { text: "Este", language: LANG.SPANISH, probe: true },
    { text: "texto está completamente en español.", language: LANG.SPANISH, probe: false },
    { text: "Esta segunda frase continúa normalmente.", language: LANG.SPANISH, probe: false }
  ]);
});

test("can disable probes so an opening word is never its own utterance", () => {
  const chunks = buildAdaptiveChunks("This first sentence stays whole. The second does too.", {
    probeWords: 0
  });
  assert.deepEqual(chunks.map(chunk => ({ text: chunk.text, probe: chunk.probe })), [
    { text: "This first sentence stays whole.", probe: false },
    { text: "The second does too.", probe: false }
  ]);
});

test("returns to a one-word probe whenever the detected language changes", () => {
  const chunks = buildAdaptiveChunks(
    "Este texto sigue en español. However this changes to English and continues. Ahora volvemos al español."
  );
  const probes = chunks.filter(chunk => chunk.probe);
  assert.deepEqual(probes.map(chunk => [chunk.text, chunk.language]), [
    ["Este", LANG.SPANISH],
    ["However", LANG.ENGLISH],
    ["Ahora", LANG.SPANISH]
  ]);
});

test("an English paragraph with a parenthetical Hebrew name starts in English", () => {
  const text = "Rabbi Israel Jacob Algazi (הרב ישראל יעקב אלגאזי, 1680–1756) [cite: 1.1.1], a prominent 18th-century scholar, kabbalist, and the Rishon LeZion (Chief Rabbi) of Jerusalem.";
  const chunks = buildAdaptiveChunks(text);
  assert.equal(chunks[0].language, LANG.ENGLISH);
  assert.deepEqual([...new Set(chunks.map(chunk => chunk.language))], [
    LANG.ENGLISH,
    LANG.HEBREW
  ]);
  assert.ok(chunks.filter(chunk => chunk.language === LANG.HEBREW)
    .every(chunk => !/[A-Za-z]{2,}/.test(chunk.text)));
});
