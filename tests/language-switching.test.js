// Niv keeps the paragraph's language and only switches voice on strong
// evidence: Hebrew vs Latin script, a quoted foreign phrase, or three or more
// words that exist only in the other language. Words valid in both English and
// Spanish ("sin", "son", "he", "no", "me", "come", "red", "once") never switch.
const test = require("node:test");
const assert = require("node:assert/strict");
const { LANG, segmentText, buildAdaptiveChunks, wordEvidence } = require("../language-utils");

const EN = LANG.ENGLISH;
const ES = LANG.SPANISH;
const HE = LANG.HEBREW;

function runs(text, options) {
  return segmentText(text, options).map(segment => [segment.language, segment.text.trim()]);
}

test("words valid in both languages give no evidence either way", () => {
  for (const word of ["sin", "son", "he", "has", "no", "me", "a", "come", "red", "once", "era", "sea", "fin", "pan"]) {
    assert.equal(wordEvidence(word), null, word);
  }
});

test("English Torah text: 'sin' and 'son' stay English (David's report)", () => {
  const text = "The sin of the golden calf was not a sin of ignorance. Moses saw the people and his son Gershom stood beside him.";
  assert.deepEqual(runs(text), [[EN, text]]);
  const sacks = "Rabbi Sacks wrote that the sin of Adam was not disobedience but denial; his son Cain did the same.";
  assert.deepEqual(runs(sacks), [[EN, sacks]]);
  const place = "In the wilderness of Sin the people complained, and no one came to their aid.";
  assert.deepEqual(runs(place), [[EN, place]]);
});

test("Spanish text full of words that are also English stays Spanish", () => {
  for (const text of [
    "Me dijo que no, sin embargo su hijo come pan en la red.",
    "He visto que has comido once veces sin parar.",
    "El hotel tiene un club, no me digas que es normal.",
    "La Torá dice que el pecado, sin duda, no es el fin: el hijo vuelve a su padre."
  ]) {
    assert.deepEqual(runs(text), [[ES, text]], text);
  }
});

test("one to three foreign words do not switch", () => {
  const spanish = "Este texto está en español however termina aquí.";
  assert.deepEqual(runs(spanish), [[ES, spanish]]);
  const english = "My grandmother always said gracias to the waiter, and then left.";
  assert.deepEqual(runs(english), [[EN, english]]);
});

test("after an English stretch in Spanish, an ambiguous word goes back to Spanish", () => {
  assert.deepEqual(runs("Ella me dijo that is the way sin pensar más en eso, y se fue a su casa."), [
    [ES, "Ella me dijo"],
    [EN, "that is the way"],
    [ES, "sin pensar más en eso, y se fue a su casa."]
  ]);
});

test("a real English sentence inside Spanish still switches, and comes back", () => {
  assert.deepEqual(runs("Este texto sigue en español. However this changes to English and continues. Ahora volvemos al español."), [
    [ES, "Este texto sigue en español."],
    [EN, "However this changes to English and continues."],
    [ES, "Ahora volvemos al español."]
  ]);
});

test("a quoted Spanish phrase inside English switches", () => {
  assert.deepEqual(runs("My grandmother wrote “Dios te bendiga, hijo mío” on every card she sent to the family, and the grandchildren kept them."), [
    [EN, "My grandmother wrote “"],
    [ES, "Dios te bendiga, hijo mío”"],
    [EN, "on every card she sent to the family, and the grandchildren kept them."]
  ]);
});

test("script changes always switch: Hebrew inside English, Latin inside Hebrew", () => {
  assert.deepEqual(runs("The verse says בראשית ברא אלהים and continues in English."), [
    [EN, "The verse says"],
    [HE, "בראשית ברא אלהים"],
    [EN, "and continues in English."]
  ]);
  assert.deepEqual(runs("the word שלום means peace"), [[EN, "the word"], [HE, "שלום"], [EN, "means peace"]]);
  assert.deepEqual(runs("קראתי את הספר Harry Potter אתמול בערב"), [
    [HE, "קראתי את הספר"],
    [EN, "Harry Potter"],
    [HE, "אתמול בערב"]
  ]);
  assert.deepEqual(runs("הוא אמר buenos días a todos והלך"), [
    [HE, "הוא אמר"],
    [ES, "buenos días a todos"],
    [HE, "והלך"]
  ]);
});

test("Hebrew acronyms with gershayim or a straight quote stay Hebrew", () => {
  for (const text of ["הרמב״ם כתב שר׳ עקיבא צדק", 'הרמב"ם כתב זאת בפירוש']) {
    assert.deepEqual(runs(text), [[HE, text]], text);
  }
});

test("a paragraph keeps the document's language unless it clearly changes", () => {
  assert.deepEqual(runs("Este capítulo habla de la vida.\nThe end\nY luego seguimos con la historia."), [
    [ES, "Este capítulo habla de la vida.\nThe end\nY luego seguimos con la historia."]
  ]);
  assert.deepEqual(runs("Este capítulo habla de la vida.\nThis paragraph is written in English for the readers.\nY luego seguimos."), [
    [ES, "Este capítulo habla de la vida."],
    [EN, "This paragraph is written in English for the readers."],
    [ES, "Y luego seguimos."]
  ]);
});

test("stickyLanguage keeps a short ambiguous paragraph in the previous language", () => {
  assert.deepEqual(runs("No me digas.", { stickyLanguage: EN }), [[EN, "No me digas."]]);
  assert.deepEqual(runs("Midbar Sin", { stickyLanguage: EN }), [[EN, "Midbar Sin"]]);
});

test("a Spanish sentence with 'sin' is one utterance, not split by a voice change", () => {
  const chunks = buildAdaptiveChunks("Lo hizo sin pensar, como siempre. Luego se fue a casa.", { probeWords: 0 });
  assert.deepEqual(chunks.map(chunk => [chunk.language, chunk.text]), [
    [ES, "Lo hizo sin pensar, como siempre."],
    [ES, "Luego se fue a casa."]
  ]);
});
