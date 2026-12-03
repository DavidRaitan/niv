(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivLanguage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const LANG = Object.freeze({ ENGLISH: "en-US", SPANISH: "es-ES", HEBREW: "he-IL" });

  const AMBIGUOUS_LATIN = new Set([
    "a", "al", "as", "club", "doctor", "hotel", "idea", "internet", "me", "menu",
    "no", "normal", "radio", "real", "software", "solo", "total", "video"
  ]);
  const SPANISH_WORDS = new Set([
    "ahora", "aunque", "bien", "buenas", "buenos", "cada", "como", "cuando", "de", "del",
    "desde", "donde", "el", "ella", "ellos", "en", "entonces", "es", "esa", "ese", "esta",
    "este", "esto", "gracias", "hasta", "hola", "la", "las", "lo", "los", "mas", "mientras",
    "muy", "nos", "nosotros", "para", "pero", "porque", "por", "puede", "puedo", "que", "quien",
    "se", "ser", "si", "sin", "sobre", "son", "su", "sus", "tambien", "termina", "tiene", "todo", "una",
    "uno", "usted", "ustedes", "vamos", "y", "ya", "yo"
  ]);
  const ENGLISH_WORDS = new Set([
    "about", "after", "again", "all", "also", "and", "are", "because", "before", "between", "both",
    "but", "can", "could", "did", "does", "each", "even", "every", "for", "from", "had", "has",
    "have", "he", "hello", "her", "here", "however", "how", "if", "in", "into", "is", "it", "its",
    "more", "most", "not", "now", "of", "on", "only", "or", "our", "please", "should", "so", "some",
    "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "those", "through",
    "to", "was", "we", "were", "what", "when", "where", "which", "while", "who", "why", "will", "with",
    "without", "would", "you", "your"
  ]);

  function normalizeWord(value) {
    return (value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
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
      tokens.push({ raw, type });
    }
    return tokens;
  }

  function wordEvidence(raw) {
    if (/[\u0590-\u05FF]/u.test(raw)) return { language: LANG.HEBREW, confidence: 1 };
    if (!/[A-Za-zÀ-ÿ]/u.test(raw)) return null;
    if (/[áéíóúüñ¿¡]/iu.test(raw)) return { language: LANG.SPANISH, confidence: 1 };
    const word = normalizeWord(raw);
    if (AMBIGUOUS_LATIN.has(word)) return null;
    if (SPANISH_WORDS.has(word)) return { language: LANG.SPANISH, confidence: 0.94 };
    if (ENGLISH_WORDS.has(word)) return { language: LANG.ENGLISH, confidence: 0.94 };
    return null;
  }

  function dominantLanguage(tokens, fallback) {
    let hebrewWords = 0;
    let latinWords = 0;
    let spanish = 0;
    let english = 0;
    for (const token of tokens) {
      if (token.type !== "word") continue;
      if (/[\u0590-\u05FF]/u.test(token.raw)) hebrewWords++;
      else if (/[A-Za-zÀ-ÿ]/u.test(token.raw)) latinWords++;
      const evidence = wordEvidence(token.raw);
      if (!evidence) continue;
      if (evidence.language === LANG.SPANISH) spanish += evidence.confidence;
      else english += evidence.confidence;
    }
    if (hebrewWords >= 1 && hebrewWords / Math.max(hebrewWords + latinWords, 1) >= 0.6) {
      return LANG.HEBREW;
    }
    if (spanish > english + 0.45) return LANG.SPANISH;
    if (english > spanish + 0.45) return LANG.ENGLISH;
    return fallback || LANG.ENGLISH;
  }

  function recentMajority(recent, fallback) {
    const counts = new Map();
    for (const language of recent.slice(-5)) counts.set(language, (counts.get(language) || 0) + 1);
    let best = fallback;
    let bestCount = 0;
    for (const [language, count] of counts) {
      if (count > bestCount) {
        best = language;
        bestCount = count;
      }
    }
    return best || LANG.ENGLISH;
  }

  function splitLogicalUnits(text) {
    const parts = (text || "").match(/[^\n]+(?:\n+|$)|\n+/gu);
    return parts && parts.length ? parts : [text || ""];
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

  function segmentUnit(text, previousLanguage) {
    const tokens = tokenize(text);
    const dominant = dominantLanguage(tokens, previousLanguage);
    const assignments = new Array(tokens.length).fill(null);
    const recent = [];

    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.type !== "word") continue;
      const evidence = wordEvidence(token.raw);
      if (!evidence) {
        const previousWord = [...tokens.slice(0, index)].reverse().find(candidate => candidate.type === "word");
        const nextWord = tokens.slice(index + 1).find(candidate => candidate.type === "word");
        const previousEvidence = previousWord ? wordEvidence(previousWord.raw) : null;
        const nextEvidence = nextWord ? wordEvidence(nextWord.raw) : null;
        const previousAssignment = [...assignments.slice(0, index)].reverse().find(Boolean);
        const returnsFromDifferentScript = previousAssignment?.language === LANG.HEBREW &&
          dominant !== LANG.HEBREW && /[A-Za-zÀ-ÿ]/u.test(token.raw);
        let language = returnsFromDifferentScript
          ? dominant
          : previousAssignment && nextEvidence && previousAssignment.language === nextEvidence.language
          ? previousAssignment.language
          : previousAssignment?.confidence >= 0.9
            ? previousAssignment.language
            : previousEvidence && nextEvidence && previousEvidence.language === nextEvidence.language
            ? previousEvidence.language
            : recentMajority(recent, dominant);
        if (language === LANG.HEBREW && dominant !== LANG.HEBREW && /[A-Za-zÀ-ÿ]/u.test(token.raw)) {
          language = dominant;
        }
        assignments[index] = { language, confidence: 0.55 };
        continue;
      }

      let language = evidence.language;
      if (language !== dominant && language !== LANG.HEBREW && dominant !== LANG.HEBREW) {
        const nextWord = tokens.slice(index + 1).find(candidate => candidate.type === "word");
        const nextEvidence = nextWord ? wordEvidence(nextWord.raw) : null;
        const previousEvidence = [...tokens.slice(0, index)].reverse().find(candidate => candidate.type === "word");
        const previousStrong = previousEvidence ? wordEvidence(previousEvidence.raw) : null;
        const supported = evidence.confidence >= 0.9 ||
          nextEvidence?.language === language || previousStrong?.language === language;
        if (!supported) language = recentMajority(recent, dominant);
      }

      assignments[index] = { language, confidence: language === evidence.language ? evidence.confidence : 0.62 };
      if (evidence.confidence >= 0.9) {
        recent.push(language);
        if (recent.length > 5) recent.shift();
      }
    }

    const segments = [];
    let activeLanguage = dominant;
    let activeConfidence = 0.65;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (assignments[index]) {
        activeLanguage = assignments[index].language;
        activeConfidence = assignments[index].confidence;
      }
      appendSegment(segments, token.raw, activeLanguage, activeConfidence);
    }
    return { segments, dominant };
  }

  function segmentText(text, options = {}) {
    const fallback = options.fallbackLanguage || LANG.ENGLISH;
    const segments = [];
    let previousLanguage = fallback;
    for (const unit of splitLogicalUnits(text)) {
      const result = segmentUnit(unit, previousLanguage);
      for (const segment of result.segments) {
        appendSegment(segments, segment.text, segment.language, segment.confidence);
      }
      previousLanguage = result.dominant;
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

  function splitNaturalChunks(text, maxLength = 300) {
    const chunks = [];
    let buffer = "";
    const flush = () => {
      const clean = buffer.trim();
      if (clean) chunks.push(clean);
      buffer = "";
    };
    for (let index = 0; index < (text || "").length; index++) {
      const char = text[index];
      buffer += char;
      const next = text[index + 1] || "";
      // "1." / "a." / "iv." opening a list item is a label, not a sentence.
      const listLabel = char === "." && /^\s*(?:\d{1,3}|[a-z]|[ivxlc]{1,5})\.$/iu.test(buffer);
      const sentenceEnd = /[.!?]/u.test(char) && (!next || /\s/u.test(next)) && !listLabel;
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

  function buildAdaptiveChunks(text, options = {}) {
    const maxLength = options.maxLength || 300;
    const probeWords = options.probeWords ?? 1;
    const chunks = [];
    let stableLanguage = null;

    for (const run of segmentText(text, options)) {
      let remaining = run.text.trim();
      if (!remaining) continue;
      if (run.language !== stableLanguage && probeWords > 0) {
        const { probe, rest } = takeWordProbe(remaining, probeWords);
        if (probe) chunks.push({ text: probe, language: run.language, confidence: run.confidence, probe: true });
        remaining = rest;
      }
      stableLanguage = run.language;
      for (const chunk of splitNaturalChunks(remaining, maxLength)) {
        chunks.push({ text: chunk, language: run.language, confidence: run.confidence, probe: false });
      }
    }
    return chunks;
  }

  return { LANG, normalizeWord, wordEvidence, segmentText, buildAdaptiveChunks };
});
