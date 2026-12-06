(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivLanguage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const LANG = Object.freeze({ ENGLISH: "en-US", SPANISH: "es-ES", HEBREW: "he-IL" });

  // Words that are real words in both English and Spanish ("sin", "son", "he",
  // "no", "come", "red"...). They never count as evidence for either language,
  // so they can never switch the voice on their own.
  const AMBIGUOUS_LATIN = new Set((
    "a al as e ha he has me mi no o once sin son red come sea era fin pan mar dice ten van pie " +
    "club doctor hotel idea internet menu normal radio real software solo total video plan final " +
    "general animal actual local social natural cultural central popular similar regular particular " +
    "personal original legal moral global metal hospital capital color error horror motor actor director " +
    "factor sector interior superior exterior inferior honor humor favor terror chocolate piano drama area " +
    "region religion gas base debate plaza patio rodeo taco salsa casino alto bus bar cancer cereal crisis " +
    "dental digital fatal festival formal ideal industrial liberal literal manual mental mineral musical " +
    "neutral oral plural rural sexual tropical universal visual vital opera panorama propaganda radar " +
    "tractor villa gala gorila mosquito tornado vanilla cruel elite"
  ).split(" "));

  const SPANISH_WORDS = new Set((
    "de del el la las los lo le les un unos unas uno y en es que por para con sobre entre hasta desde " +
    "hacia contra segun pero porque como cuando donde mientras aunque si ya muy mas tambien nunca siempre " +
    "ahora hoy ayer manana aqui alli ahi bien mal mejor peor mucho mucha muchos muchas poco poca pocos " +
    "pocas todo toda todos todas nada algo alguien nadie cada otro otra otros otras mismo misma mismos " +
    "este esta esto estos estas ese esa eso esos esas aquel aquella aquellos su sus tu tus nos nosotros " +
    "nosotras vosotros ellos ellas el ella usted ustedes yo te se ser estar esta estan estaba estaban fue " +
    "fueron han hay haber habia hace hacer hizo tiene tienen tener tengo tenia puede pueden puedo poder " +
    "podemos quiero quiere quieren debe deben dijo dicen decir sabe saber sabemos ver vez veces cosa cosas " +
    "ano anos dia dias vida mundo casa tiempo parte gente hombre hombres mujer mujeres nino ninos entonces " +
    "asi aun todavia solamente ademas sino ni ningun ninguna ninguno algun alguna algunos algunas cual " +
    "cuales quien quienes gracias hola adios buenos buenas senor senora hijo hija hijos padre madre " +
    "hermano hermana nuestro nuestra nuestros nuestras vuestro suyo suya mio tuyo pues luego despues antes " +
    "durante tras bajo cerca lejos dentro fuera arriba abajo delante detras sigue seguir volver hablar " +
    "voy vamos va fui estoy eres somos soy estamos tenemos hemos seria podria deberia texto palabra " +
    "palabras libro pregunta respuesta ejemplo verdad nuevo nueva gran grande pequeno primero primera " +
    "ultimo tal tan tanto tanta cuanto menos dios termina aquí espanol tambien siguiente sido estado " +
    "sera seran les tenia hacia hecho dicho mismo luego otra vez"
  ).split(" "));

  const ENGLISH_WORDS = new Set((
    "the and of to in is it that this was for on with by at be are from or an have had not but what all " +
    "were we when your can said there use each which she do how their if will up other about out many " +
    "then them these so some her would make like him into time look two more write go see number way " +
    "could people my than first water been call who its now find long down day did get made may part " +
    "over new after also because before between both does even every here however most only our please " +
    "should those through while why where without you they his just know take year good give under very " +
    "much think say great same any own still again never always something nothing being upon shall unto " +
    "thou thee thy hath doth word words question answer whom whose whatever yet though although within " +
    "across against around among during until since toward towards done gave went got seen known told " +
    "asked left right world life man men woman women child children father mother us hello is isn't " +
    "it's don't doesn't didn't can't won't i'm that's there's what's let's"
  ).split(" "));

  for (const word of AMBIGUOUS_LATIN) {
    SPANISH_WORDS.delete(word);
    ENGLISH_WORDS.delete(word);
  }

  function normalizeWord(value) {
    return (value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/’/g, "'");
  }

  function tokenize(text) {
    const tokens = [];
    const matcher = /https?:\/\/\S+|www\.\S+|[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*|\d+(?:[.,]\d+)*|\s+|[^\s]/gu;
    let match;
    while ((match = matcher.exec(text || ""))) {
      const raw = match[0];
      let type = "punctuation";
      if (/^\s+$/u.test(raw)) type = "space";
      else if (/^(?:https?:\/\/|www\.)/i.test(raw)) type = "neutral";
      else if (/^[\p{L}\p{M}]/u.test(raw)) type = "word";
      else if (/^\d/u.test(raw)) type = "neutral";
      tokens.push({ raw, type, index: match.index });
    }
    return tokens;
  }

  const isHebrewWord = raw => /[֐-׿]/u.test(raw);
  const isLatinWord = raw => /[A-Za-zÀ-ÿ]/u.test(raw);

  // How sure one word is about its language. Returns null for no evidence
  // (unknown words, names, and words valid in both English and Spanish), or
  // { language, confidence, ambiguous? }. Hebrew script is always Hebrew.
  // A capitalized word in mid-sentence is treated as a name: no evidence.
  function wordEvidence(raw, options = {}) {
    if (isHebrewWord(raw)) return { language: LANG.HEBREW, confidence: 1 };
    if (!isLatinWord(raw)) return null;
    if (raw === "I") return { language: LANG.ENGLISH, confidence: 0.94 };
    const word = normalizeWord(raw);
    if (AMBIGUOUS_LATIN.has(word)) return null;
    if (/[ñ¿¡]|[áéíóú]/iu.test(raw)) {
      // Spanish spelling, unless a capitalized name or loanword ("José", "café" stay weak).
      return { language: LANG.SPANISH, confidence: options.name ? 0.5 : 1 };
    }
    if (options.name) return null;
    if (SPANISH_WORDS.has(word)) return { language: LANG.SPANISH, confidence: 0.94 };
    if (ENGLISH_WORDS.has(word)) return { language: LANG.ENGLISH, confidence: 0.94 };
    if (/^[a-z]+$/.test(raw)) {
      // Spelling patterns that only occur in one of the two languages.
      if (/th|w|sh|ck|ough|ould|ight/.test(raw) || /(?:ing|ly|ness|tion|tions)$/.test(raw) && raw.length >= 5) {
        return { language: LANG.ENGLISH, confidence: 0.8 };
      }
      if (raw.length >= 6 && /(?:mente|ciones|idad|idades|amos|emos|imos|ando|iendo|aban)$/.test(raw)) {
        return { language: LANG.SPANISH, confidence: 0.8 };
      }
    }
    return null;
  }

  // A capitalized word counts as a name unless it starts a sentence.
  function annotateWords(tokens) {
    const words = [];
    let sentenceStart = true;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.type === "word") {
        const capitalized = /^\p{Lu}/u.test(token.raw) && token.raw !== "I";
        const evidence = wordEvidence(token.raw, { name: capitalized && !sentenceStart });
        words.push({ index, raw: token.raw, evidence, hebrew: isHebrewWord(token.raw), latin: isLatinWord(token.raw) });
        sentenceStart = false;
      } else if (token.type === "punctuation" && /[.!?:;¿¡"“«(\[\n—–]/u.test(token.raw)) {
        sentenceStart = true;
      } else if (token.type === "space" && /\n/.test(token.raw)) {
        sentenceStart = true;
      }
    }
    return words;
  }

  function otherLatin(language) {
    return language === LANG.SPANISH ? LANG.ENGLISH : LANG.SPANISH;
  }

  // The language of one paragraph. With `sticky` (the previous paragraph's
  // language), a paragraph only changes language on clear evidence: Hebrew
  // script, or several words that exist only in the other language.
  function dominantLanguage(words, fallback, sticky) {
    let hebrew = 0;
    let latin = 0;
    let spanish = 0;
    let english = 0;
    for (const word of words) {
      if (word.hebrew) hebrew++;
      else if (word.latin) latin++;
      const evidence = word.evidence;
      if (!evidence || word.hebrew || evidence.confidence < 0.75) continue;
      if (evidence.language === LANG.SPANISH) spanish++;
      else if (evidence.language === LANG.ENGLISH) english++;
    }
    const hebrewShare = hebrew / Math.max(hebrew + latin, 1);
    if (hebrew >= 1 && (hebrewShare >= 0.6 || (sticky === LANG.HEBREW && hebrewShare >= 0.4))) return LANG.HEBREW;
    const latinFallback = fallback && fallback !== LANG.HEBREW ? fallback : LANG.ENGLISH;
    if (sticky && sticky !== LANG.HEBREW) {
      const kept = sticky === LANG.SPANISH ? spanish : english;
      const foreign = sticky === LANG.SPANISH ? english : spanish;
      const switches = (foreign >= 3 && foreign > kept * 1.5) || (foreign >= 2 && kept === 0);
      return switches ? otherLatin(sticky) : sticky;
    }
    if (spanish > english) return LANG.SPANISH;
    if (english > spanish) return LANG.ENGLISH;
    return latinFallback;
  }

  const OPEN_QUOTES = new Set(["“", "«", "„", "‹"]);
  const CLOSE_QUOTES = new Set(["”", "»", "‟", "›"]);

  // Token ranges [open, close] of quoted phrases. A straight " only counts
  // when it stands at a word edge, so Hebrew acronyms like רמב"ם are not quotes.
  function quoteSpans(tokens) {
    const spans = [];
    let open = null;
    for (let index = 0; index < tokens.length; index++) {
      const raw = tokens[index].raw;
      const before = tokens[index - 1];
      const after = tokens[index + 1];
      if (OPEN_QUOTES.has(raw)) open = index;
      else if (CLOSE_QUOTES.has(raw) && open !== null) { spans.push([open, index]); open = null; }
      else if (raw === "\"") {
        const atStart = !before || before.type === "space" || /[(\[—–]/u.test(before.raw);
        const atEnd = !after || after.type === "space" || /^[.,;:!?)\]—–]/u.test(after.raw);
        if (open === null && atStart && !atEnd) open = index;
        else if (open !== null && atEnd) { spans.push([open, index]); open = null; }
      }
    }
    return spans;
  }

  const CLAUSE_STOP = /[.,;:!?()\[\]"“”«»—–]/u;

  function punctuationBetween(tokens, from, to) {
    for (let index = from + 1; index < to; index++) {
      if (tokens[index].type === "punctuation" && CLAUSE_STOP.test(tokens[index].raw)) return true;
      if (tokens[index].type === "space" && /\n/.test(tokens[index].raw)) return true;
    }
    return false;
  }

  function isClear(word, language) {
    return word.evidence && word.evidence.language === language && word.evidence.confidence >= 0.75;
  }

  function segmentUnit(text, state) {
    const tokens = tokenize(text);
    const words = annotateWords(tokens);
    const dominant = dominantLanguage(words, state.fallback, state.sticky);
    const assignments = new Map();

    if (dominant === LANG.HEBREW) {
      // Latin script inside Hebrew text switches: each run of Latin words gets
      // the Latin language its words point to (else the text's Latin default).
      let run = [];
      const flush = () => {
        if (!run.length) return;
        let spanish = 0;
        let english = 0;
        for (const word of run) {
          if (isClear(word, LANG.SPANISH)) spanish++;
          if (isClear(word, LANG.ENGLISH)) english++;
        }
        const language = spanish > english ? LANG.SPANISH : english > spanish ? LANG.ENGLISH : state.latin;
        for (const word of run) assignments.set(word.index, language);
        run = [];
      };
      for (const word of words) {
        if (word.hebrew) { flush(); assignments.set(word.index, LANG.HEBREW); }
        else run.push(word);
      }
      flush();
    } else {
      const base = dominant;
      const foreign = otherLatin(base);
      for (const word of words) assignments.set(word.index, word.hebrew ? LANG.HEBREW : base);

      // A quoted phrase in the other language: two or more of its words, none of the base's.
      for (const [open, close] of quoteSpans(tokens)) {
        const inside = words.filter(word => word.index > open && word.index < close);
        if (!inside.length || inside.some(word => word.hebrew)) continue;
        const foreignCount = inside.filter(word => isClear(word, foreign)).length;
        const baseCount = inside.filter(word => isClear(word, base)).length;
        if (foreignCount >= 2 && baseCount === 0) {
          for (const word of inside) assignments.set(word.index, foreign);
        }
      }

      // An unquoted stretch in the other language needs three or more words
      // that exist only in that language, with no clear base-language word
      // between them. One to three ambiguous or borrowed words never switch.
      let position = 0;
      while (position < words.length) {
        if (!isClear(words[position], foreign) || words[position].hebrew) { position++; continue; }
        let last = position;
        let count = 1;
        let cursor = position + 1;
        // Stop at a base-language word, Hebrew, or six words without a new foreign one.
        while (cursor < words.length && !words[cursor].hebrew && !isClear(words[cursor], base) &&
          cursor - last <= 6) {
          if (isClear(words[cursor], foreign)) { last = cursor; count++; }
          cursor++;
        }
        if (count >= 3) {
          let first = position;
          // Unknown words just before the stretch (a name, a noun) join it,
          // up to a clause mark or a word of the base language.
          while (first > 0 && !words[first - 1].hebrew && !words[first - 1].evidence &&
            !AMBIGUOUS_LATIN.has(normalizeWord(words[first - 1].raw)) &&
            !punctuationBetween(tokens, words[first - 1].index, words[first].index)) first--;
          // Unknown words right after it join too, but never a word that is
          // also valid in the base language ("... the way sin pensar").
          let end = last;
          while (end + 1 < words.length && !words[end + 1].hebrew && !words[end + 1].evidence &&
            !AMBIGUOUS_LATIN.has(normalizeWord(words[end + 1].raw)) &&
            !punctuationBetween(tokens, words[end].index, words[end + 1].index)) end++;
          for (let k = first; k <= end; k++) assignments.set(words[k].index, foreign);
        }
        position = cursor;
      }
    }

    const segments = [];
    let activeLanguage = dominant;
    for (let index = 0; index < tokens.length; index++) {
      if (assignments.has(index)) activeLanguage = assignments.get(index);
      appendSegment(segments, tokens[index].raw, activeLanguage, activeLanguage === dominant ? 0.9 : 0.8);
    }
    return { segments, dominant };
  }

  function appendSegment(segments, text, language, confidence) {
    if (!text) return;
    const previous = segments[segments.length - 1];
    if (previous && previous.language === language) {
      previous.text += text;
      previous.confidence = Math.min(previous.confidence, confidence);
      return;
    }
    segments.push({ text, language, confidence });
  }

  /* ---------- Line wraps ---------- */

  const TERMINAL_END = /[.!?:;…׃]["'”’»)\]]*$/u;

  // Does `next` continue the sentence that `previous` (one wrapped line, as in
  // text copied from a PDF) left open? Used to join lines before reading so a
  // line break is never spoken as a full stop.
  function continuesSentence(previous, next) {
    const before = String(previous || "").trimEnd();
    const after = String(next || "").trimStart();
    if (!before || !after) return false;
    if (TERMINAL_END.test(before)) return false;
    // A list item, heading mark or table row starts a new block.
    if (/^(?:[-*+•▪◦‣●■|>#]|\d{1,3}[.)]\s)/u.test(after)) return false;
    if (/\p{L}-$/u.test(before) && /^\p{Ll}/u.test(after)) return true;
    if (/,$/.test(before) && /^[\p{L}\p{N}]/u.test(after)) return true;
    const lastLine = before.slice(before.lastIndexOf("\n") + 1);
    return lastLine.length >= 30 && /^\p{Ll}/u.test(after);
  }

  // Is the "\n" at text[index] a soft wrap inside a sentence?
  function isSoftLineBreak(text, index) {
    if (text[index] !== "\n" || text[index + 1] === "\n" || text[index - 1] === "\n") return false;
    const lineStart = text.lastIndexOf("\n", index - 1) + 1;
    let lineEnd = text.indexOf("\n", index + 1);
    if (lineEnd < 0) lineEnd = text.length;
    return continuesSentence(text.slice(lineStart, index), text.slice(index + 1, lineEnd));
  }

  // Joins wrapped lines into running text: "effec-\ntive" becomes "effective",
  // "a line that\ngoes on" becomes "a line that goes on". Paragraph breaks,
  // list items and lines that end a sentence stay as they are.
  function joinWrappedLines(text) {
    const source = String(text || "").replace(/\r\n?/g, "\n");
    let out = "";
    for (let index = 0; index < source.length; index++) {
      const char = source[index];
      if (char === "\n" && isSoftLineBreak(source, index)) {
        if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(source.slice(index + 1))) out = out.slice(0, -1);
        else out = out.replace(/[ \t]+$/u, "") + " ";
        while (/[ \t]/.test(source[index + 1] || "")) index++;
        continue;
      }
      out += char;
    }
    return out;
  }

  /* ---------- Real sentence ends ---------- */

  // Never end a sentence: titles and reference abbreviations (English, Spanish,
  // and Latin forms used in Torah and academic writing).
  const NO_END_ABBREVIATIONS = new Set((
    "mr mrs ms mx dr drs prof profs rev fr sr sra srta dra st mt ft hon capt col lt sgt gov sen rep pres " +
    "gen messrs mme mlle ud uds vs v vv cf e.g i.e eg ie viz approx ca c vol vols p pp ch chap chs fig figs " +
    "eq eqs ed eds trans al ibid op cit loc n nn ll pag num ej p.ej aprox cfr vid sec secs " +
    "esp jan feb apr jun jul aug sep sept oct nov dec"
  ).split(" "));
  const CLOSERS = /["'”’»)\]}]/u;

  // Both scan only near `index`, so long documents stay fast.
  const NEXT_WORD = /\s*(\S{1,40})/uy;
  function nextWordAfter(text, index) {
    NEXT_WORD.lastIndex = index + 1;
    const match = NEXT_WORD.exec(text);
    return match ? match[1] : "";
  }

  function wordBefore(text, index) {
    let start = index;
    while (start > 0 && index - start < 40 && !/\s/u.test(text[start - 1])) start--;
    return text.slice(start, index);
  }

  // Is the . ! ? or … at text[index] (or a closing quote/bracket right after
  // one) the real end of a sentence? It is not after an abbreviation (Dr.,
  // e.g., vol.), an initial (J. Sacks, ר. עקיבא), a short reference before a
  // number (Gen. 1:1, p. 45), inside an ellipsis that runs on ("and then...
  // he left"), or when the next word starts with a lowercase letter.
  function isSentenceEnd(text, index) {
    if (typeof text !== "string") text = String(text || "");
    const next = text[index + 1];
    if (next !== undefined && !/\s/u.test(next)) return false;
    let mark = index;
    while (mark >= 0 && CLOSERS.test(text[mark])) mark--;
    if (mark < 0 || !/[.!?…]/u.test(text[mark])) return false;
    const nextWord = nextWordAfter(text, index);
    if (!nextWord) return true;
    if (/^[.…]/u.test(nextWord)) return false;
    const nextLetter = nextWord.replace(/^["'“‘«(\[¿¡*_]+/u, "")[0] || "";
    const lowercaseNext = /\p{Ll}/u.test(nextLetter);
    if (lowercaseNext) return false;
    const terminal = text[mark];
    if (terminal === "!" || terminal === "?") return true;

    const ellipsis = terminal === "…" || /\.\s?\.\s?\.$/u.test(text.slice(Math.max(0, mark - 4), mark + 1));
    if (ellipsis) return /\p{Lu}/u.test(nextLetter) || /\d/u.test(nextLetter);

    const before = wordBefore(text, mark);
    const word = before.replace(/^["'“‘«(\[¿¡]+/u, "");
    if (!word) return true;
    const lower = normalizeWord(word);
    if (NO_END_ABBREVIATIONS.has(lower)) return false;
    // One letter: an initial or a list letter ("J. Sacks", "R. Akiva", "ר. עקיבא").
    if (/^\p{L}$/u.test(word)) return false;
    // Dotted initials and abbreviations: "J.R.R. Tolkien", "U.S. Army", "e.g. Rashi".
    if (/^(?:\p{L}\.)+\p{L}$/u.test(word)) return false;
    // A short word or Hebrew abbreviation before a number is a reference: "Gen. 1:1", "Ber. 5a", "עמ׳. 5".
    if (/^\d/u.test(nextLetter) && /^[\p{L}\p{M}׳״']{1,5}$/u.test(word) && !/^\d/u.test(word)) return false;
    return true;
  }

  // Index just past the next real sentence end in `text` at or after `from`, or -1.
  function findSentenceEnd(text, from = 0) {
    for (let index = from; index < text.length; index++) {
      if (/[.!?…"'”’»)\]}]/u.test(text[index]) && isSentenceEnd(text, index)) return index + 1;
    }
    return -1;
  }

  /* ---------- Units, chunks ---------- */

  // Lines (Docs paragraphs). A soft wrap inside a sentence does not start a new unit.
  function splitLogicalUnits(text) {
    const source = text || "";
    const parts = [];
    let start = 0;
    for (let index = 0; index < source.length; index++) {
      if (source[index] !== "\n" || isSoftLineBreak(source, index)) continue;
      let end = index + 1;
      while (source[end] === "\n") end++;
      parts.push(source.slice(start, end));
      start = end;
      index = end - 1;
    }
    if (start < source.length) parts.push(source.slice(start));
    return parts.length ? parts : [source];
  }

  function segmentText(text, options = {}) {
    const fallback = options.fallbackLanguage || LANG.ENGLISH;
    const state = {
      fallback,
      sticky: options.stickyLanguage || null,
      latin: fallback !== LANG.HEBREW ? fallback : LANG.ENGLISH
    };
    const segments = [];
    for (const unit of splitLogicalUnits(text)) {
      if (!unit.trim()) {
        if (segments.length) segments[segments.length - 1].text += unit;
        continue;
      }
      const result = segmentUnit(unit, state);
      for (const segment of result.segments) {
        appendSegment(segments, segment.text, segment.language, segment.confidence);
      }
      // Later paragraphs keep this language unless they clearly change it.
      state.sticky = result.dominant;
      state.fallback = result.dominant;
      if (result.dominant !== LANG.HEBREW) state.latin = result.dominant;
    }
    return segments.filter(segment => segment.text.trim());
  }

  function takeWordProbe(text, wordCount = 2) {
    const tokens = tokenize(text);
    let words = 0;
    let splitAt = 0;
    for (const token of tokens) {
      splitAt += token.raw.length;
      if (token.type === "word" || token.type === "neutral") words++;
      if (words >= wordCount) {
        while (/\s/u.test(text[splitAt] || "")) splitAt++;
        break;
      }
    }
    if (!words) return { probe: "", rest: text };
    return {
      probe: text.slice(0, splitAt).trim(),
      rest: text.slice(splitAt).trim()
    };
  }

  // Utterances end only at real sentence ends and paragraph breaks, never at
  // "Dr.", "J.", "3.5", "e.g.", a running ellipsis or a line wrapped mid-sentence.
  function splitNaturalChunks(text, maxLength = 300) {
    const chunks = [];
    let buffer = "";
    const flush = () => {
      const clean = buffer.trim();
      if (clean) chunks.push(clean);
      buffer = "";
    };
    const source = text || "";
    for (let index = 0; index < source.length; index++) {
      let char = source[index];
      if (char === "\n" && isSoftLineBreak(source, index)) char = " ";
      buffer += char;
      // "1." / "a." / "iv." opening a list item is a label, not a sentence.
      const listLabel = char === "." && /^\s*(?:\d{1,3}|[a-z]|[ivxlc]{1,5})\.$/iu.test(buffer);
      const sentenceEnd = !listLabel && /[.!?…"'”’»)\]}]/u.test(char) && isSentenceEnd(source, index);
      if (char === "\n" || sentenceEnd) flush();
      else if (buffer.length >= maxLength) {
        const space = buffer.lastIndexOf(" ");
        if (space >= Math.floor(maxLength * 0.55)) {
          const head = buffer.slice(0, space).trim();
          if (head) chunks.push(head);
          buffer = buffer.slice(space + 1);
        }
      }
    }
    flush();
    return chunks;
  }

  // A chunk with no letters or digits ("." "…" "—") would be spoken as
  // "dot" or "full stop"; it is never sent to the voice.
  const speakable = text => /[\p{L}\p{N}]/u.test(text);

  function buildAdaptiveChunks(text, options = {}) {
    const maxLength = options.maxLength || 300;
    const probeWords = options.probeWords ?? 1;
    const chunks = [];
    let stableLanguage = null;

    for (const run of segmentText(text, options)) {
      let remaining = run.text.trim();
      if (!remaining || !speakable(remaining)) continue;
      if (run.language !== stableLanguage && probeWords > 0) {
        const { probe, rest } = takeWordProbe(remaining, probeWords);
        if (probe) chunks.push({ text: probe, language: run.language, confidence: run.confidence, probe: true });
        remaining = rest;
      }
      stableLanguage = run.language;
      for (const chunk of splitNaturalChunks(remaining, maxLength)) {
        if (!speakable(chunk)) continue;
        chunks.push({ text: chunk, language: run.language, confidence: run.confidence, probe: false });
      }
    }
    return chunks;
  }

  return {
    LANG,
    normalizeWord,
    wordEvidence,
    segmentText,
    buildAdaptiveChunks,
    splitNaturalChunks,
    isSentenceEnd,
    findSentenceEnd,
    isSoftLineBreak,
    continuesSentence,
    joinWrappedLines
  };
});
