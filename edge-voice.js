// Niv audiobook voices: Microsoft's online neural voices (the ones Edge's
// "Read aloud" uses), fetched as MP3 so a whole document can be saved as an
// audiobook. Unofficial service: it can change or stop working; the text is
// sent to Microsoft. Chrome's own reading voices cannot be recorded, which is
// why the audiobook uses these instead.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivEdgeVoice = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ---- Sec-MS-GEC token (port of the edge-tts "v2" generator; no deps) ----
  const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  const IV = [0x6A09E667,0xBB67AE85,0x3C6EF372,0xA54FF53A,0x510E527F,0x9B05688C,0x1F83D9AB,0x5BE0CD19];
  const MID = [0xFD9FBEA2,0x91243CE7,0xBE499094,0xCD2E1E0A,0x6C006F49,0x04BD35AB,0xFEB0A7E4,0x03EFFBD2];
  const SCHED = [0xEB24BF9E,0x1558691F,0xA0C09EE2,0x0CFA32BA,0xA622EE8C,0xD1DD9491,0xC0DD25A0,0xF9E70AB6,0xF0C31573,0x7058CE4E,0x7188E606,0x00E5AB33,0xD258B060,0x72766564];
  const K = [0x428A2F98,0x71374491,0xB5C0FBCF,0xE9B5DBA5,0x3956C25B,0x59F111F1,0x923F82A4,0xAB1C5ED5,0xD807AA98,0x12835B01,0x243185BE,0x550C7DC3,0x72BE5D74,0x80DEB1FE,0x9BDC06A7,0xC19BF174,0xE49B69C1,0xEFBE4786,0x0FC19DC6,0x240CA1CC,0x2DE92C6F,0x4A7484AA,0x5CB0A9DC,0x76F988DA,0x983E5152,0xA831C66D,0xB00327C8,0xBF597FC7,0xC6E00BF3,0xD5A79147,0x06CA6351,0x14292967,0x27B70A85,0x2E1B2138,0x4D2C6DFC,0x53380D13,0x650A7354,0x766A0ABB,0x81C2C92E,0x92722C85,0xA2BFE8A1,0xA81A664B,0xC24B8B70,0xC76C51A3,0xD192E819,0xD6990624,0xF40E3585,0x106AA070,0x19A4C116,0x1E376C08,0x2748774C,0x34B0BCB5,0x391C0CB3,0x4ED8AA4A,0x5B9CCA4F,0x682E6FF3,0x748F82EE,0x78A5636F,0x84C87814,0x8CC70208,0x90BEFFFA,0xA4506CEB,0xBEF9A3F7,0xC67178F2];
  const ADJ = 0xC9DC06A7, S0ADJ = 0x059C0B80, S1ADJ = 0x000B92C0;
  const KB = K.slice(); KB[14] = ADJ;
  const CS = [[0xE82E91B1,0xB32700D0],[0x44DE24C6,0x88DFF51D],[0x3BEB65BC,0x29514038],[0xC89C5933,0xB328CBDF],[0x8D1EC211,0xD405B4D5],[0x314EF5D5,0x26E55F3C],[0xE92491B1,0x607801C6],[0xF0A5B9D5,0x82B2C1FB],[0x06064CF3,0xFA51A3DA],[0xDA79FA60,0x207CC464],[0xBED20560,0x3C3C74F3],[0x89F9C9F8,0xD2D14B61],[0x35FA38C6,0xBB04A2C1],[0xCB49E3C6,0xC5626167]];
  const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
  const rol16 = (x) => ((x << 16) | (x >>> 16)) >>> 0;
  const s0 = (v) => (rotr(v, 7) ^ rotr(v, 18) ^ (v >>> 3)) >>> 0;
  const s1 = (v) => (rotr(v, 17) ^ rotr(v, 19) ^ (v >>> 10)) >>> 0;
  const mul = (a, b) => Math.imul(a, b) >>> 0;
  
  function expand(w, from) { for (let i = from; i < 64; i++) w[i] = (s1(w[i-2]) + w[i-7] + s0(w[i-15]) + w[i-16]) >>> 0; }
  function rounds(st, w, first, k) {
    let [a, b, c, d, e, f, g, h] = st;
    for (let i = first; i < 64; i++) {
      const t1 = (h + (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) + (g ^ (e & (f ^ g))) + k[i] + w[i]) >>> 0;
      const t2 = ((rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) + ((a & b) | (c & (a | b)))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    return [a, b, c, d, e, f, g, h];
  }
  function sha(data) { // data: Uint8Array (ASCII)
    const w = new Array(14).fill(0);
    w[14] = (data[0] << 16 | data[1] << 8 | data[2]) >>> 0;
    w[15] = ((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0;
    for (let i = 16; i < 30; i++) {
      let v = SCHED[i - 16];
      if (i - 2 >= 14) v += i === 16 ? (s1(w[i-2]) ^ S1ADJ) >>> 0 : s1(w[i-2]);
      if (i - 7 >= 14) v += w[i-7];
      if (i - 15 >= 14) v += i === 29 ? (s0(w[i-15]) ^ S0ADJ) >>> 0 : s0(w[i-15]);
      w[i] = v >>> 0;
    }
    w[30] = (s1(w[28]) + w[23] + s0(w[15]) + w[14] + ADJ - K[14]) >>> 0;
    expand(w, 31);
    let state = rounds(MID, w, 14, KB).map((x, i) => (x + IV[i]) >>> 0);
    const total = 57 + data.length, rest = data.slice(7);
    const padLen = rest.length + 1 + (((55 - total) % 64) + 64) % 64 + 8;
    const buf = new Uint8Array(padLen); buf.set(rest); buf[rest.length] = 0x80;
    const dv = new DataView(buf.buffer); dv.setUint32(padLen - 4, (total * 8) >>> 0); dv.setUint32(padLen - 8, Math.floor(total * 8 / 2 ** 32));
    for (let off = 0; off < padLen; off += 64) {
      const bw = []; for (let i = 0; i < 16; i++) bw.push(dv.getUint32(off + i * 4));
      expand(bw, 16);
      state = rounds(state, bw, 0, K).map((x, i) => (x + state[i]) >>> 0);
    }
    const out = new Uint8Array(32), odv = new DataView(out.buffer);
    state.forEach((x, i) => odv.setUint32(i * 4, x));
    return out;
  }
  function cs64(data, digest) {
    const ddv = new DataView(digest.buffer);
    const ka = (ddv.getUint32(0, true) | 1) >>> 0, kb = (ddv.getUint32(4, true) | 1) >>> 0;
    const fac = [mul(ka, 0x82893933), mul(kb, 0x82893933)];
    const terms = CS.map(([c], i) => mul(c, fac[i % 2])), offs = CS.map(([, o]) => o);
    const src = new Uint8Array(1 + data.length); src.set(data, 1);
    let n = Math.ceil(src.length / 4); const padded = new Uint8Array(n * 4); padded.set(src);
    const pdv = new DataView(padded.buffer); const words = [];
    for (let i = 0; i < n; i++) words.push(pdv.getUint32(i * 4, true));
    if (words.length % 2) words.push(0);
    words.forEach((wd, i) => {
      let term = mul(wd, i % 2 === 0 ? ka : kb), off = mul(rol16(wd), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB);
      if (i === 0) { term = (term + mul(0xF2F90B1A, fac[0])) >>> 0; off = (off + 0x0B1A0000) >>> 0; }
      terms.push(term); offs.push(off);
    });
    let swapAcc = 0, swapLast = 0, st = 0, acc = 0;
    for (let i = 0; i < terms.length; i += 2) {
      const x = terms[i], y = terms[i + 1];
      let t = rol16((offs[i] + x) >>> 0), q = mul(t, 0x76F50F34);
      swapAcc = (swapAcc + mul(rol16(q), 0xC3EFEA97) + q) >>> 0;
      t = rol16((offs[i + 1] + y) >>> 0); q = mul(t, 0x1881CE3C);
      swapLast = (mul(rol16(q), 0x35BD1EC9) + q) >>> 0;
      swapAcc = (swapAcc + swapLast) >>> 0;
      st = (mul(st, ka) + x) >>> 0;
      st = mul(rol16(st), 0xCF98B111); st = mul(rol16(st), 0x87085B9F); st = mul(rol16(st), 0x12CEB96D); st = mul(rol16(st), 0x257E1D83);
      acc = (acc + st) >>> 0;
      t = (mul(st, kb) + y) >>> 0;
      t = mul(rol16(t), 0xA27416F5); t = mul(rol16(t), 0xD38396FF);
      st = mul(rol16(mul(rol16(t), 0x7C932B89)), 0xBFA49F69);
      acc = (acc + st) >>> 0;
    }
    return [(swapLast ^ st) >>> 0, (swapAcc ^ acc) >>> 0];
  }
  const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  function secMsGec(unixSeconds = Date.now() / 1000) {
    let s = Math.floor(unixSeconds) + 11644473600; s -= s % 300;
    const data = new TextEncoder().encode(`${BigInt(s) * 10000000n}${TOKEN}`);
    const d = sha(data), [r0, r1] = cs64(data, d);
    const c = new Uint8Array(8), cdv = new DataView(c.buffer); cdv.setUint32(0, r0, true); cdv.setUint32(4, r1, true);
    return `${hex(c)}-${hex(d)}`;
  }

  // ---- Voices ----
  const EDGE_VERSION = "143.0.3650.75";
  const VOICES = Object.freeze({
    "he-IL": { female: "he-IL-HilaNeural", male: "he-IL-AvriNeural" },
    "en-US": { female: "en-US-AvaNeural", male: "en-US-AndrewNeural" },
    "es-ES": { female: "es-ES-ElviraNeural", male: "es-ES-AlvaroNeural" }
  });
  function voiceFor(language, kind) {
    const set = VOICES[language] || VOICES["en-US"];
    return set[kind === "male" ? "male" : "female"];
  }

  const escapeXml = text => String(text)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;")
    // Control characters break the SSML.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ");
  const utf8Length = text => new TextEncoder().encode(text).length;

  // Speed 1 = "+0%", 1.25 = "+25%", 0.8 = "-20%".
  function rateFor(speed) {
    const percent = Math.round((Number(speed) || 1) * 100 - 100);
    return `${percent >= 0 ? "+" : ""}${Math.max(-50, Math.min(100, percent))}%`;
  }

  // ---- Plan: paragraphs in reading order, one language each, split into
  // requests below the service's size limit at sentence ends. ----
  function paragraphLanguage(paragraph, fallback) {
    const NivLanguage = (typeof globalThis !== "undefined" && globalThis.NivLanguage) ||
      (typeof require === "function" ? require("./language-utils.js") : null);
    if (!NivLanguage) return fallback;
    const totals = new Map();
    // Sticky: a paragraph keeps the previous one's language unless it clearly changes.
    for (const segment of NivLanguage.segmentText(paragraph, { fallbackLanguage: fallback, stickyLanguage: fallback })) {
      totals.set(segment.language, (totals.get(segment.language) || 0) + segment.text.trim().length);
    }
    let best = fallback, most = -1;
    for (const [language, count] of totals) if (count > most) { best = language; most = count; }
    return best;
  }

  function splitToFit(text, maxBytes) {
    const pieces = [];
    let rest = text.trim();
    while (rest && utf8Length(escapeXml(rest)) > maxBytes) {
      // Longest prefix that fits, then back up to a sentence end, else a space.
      let low = 1, high = rest.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (utf8Length(escapeXml(rest.slice(0, mid))) <= maxBytes) low = mid; else high = mid - 1;
      }
      const head = rest.slice(0, low);
      let cut = Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "),
        head.lastIndexOf("׃ "), head.lastIndexOf(": "), head.lastIndexOf("; "));
      if (cut < low * 0.5) cut = head.lastIndexOf(" ");
      if (cut < low * 0.3) cut = low - 1;
      pieces.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) pieces.push(rest);
    return pieces;
  }

  function planChunks(text, options = {}) {
    const maxBytes = options.maxBytes || 3000;
    let fallback = options.fallbackLanguage || "en-US";
    const chunks = [];
    // Lines wrapped mid-sentence (PDF text) are joined first, so they are not read as stops.
    const NivLanguage = (typeof globalThis !== "undefined" && globalThis.NivLanguage) ||
      (typeof require === "function" ? require("./language-utils.js") : null);
    const joined = NivLanguage?.joinWrappedLines ? NivLanguage.joinWrappedLines(String(text || "")) : String(text || "");
    const paragraphs = joined.split(/\n+/).map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (const paragraph of paragraphs) {
      const language = paragraphLanguage(paragraph, fallback);
      fallback = language;
      const last = chunks[chunks.length - 1];
      // Join short paragraphs of the same language into one request; the
      // newline keeps the pause between them.
      if (last && last.language === language && utf8Length(escapeXml(`${last.text}\n${paragraph}`)) <= maxBytes) {
        last.text += `\n${paragraph}`;
        continue;
      }
      for (const piece of splitToFit(paragraph, maxBytes)) chunks.push({ text: piece, language });
    }
    return chunks;
  }

  // ---- One request: SSML in, MP3 bytes out ----
  const newId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/-/g, "").slice(0, 32);
  const stamp = () => new Date().toString();

  function synthesize(text, { voice, language = "en-US", rate = "+0%", signal, WebSocketImpl } = {}) {
    const Socket = WebSocketImpl || globalThis.WebSocket;
    return new Promise((resolve, reject) => {
      const url = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1" +
        `?TrustedClientToken=${TOKEN}&ConnectionId=${newId()}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=2-${EDGE_VERSION}`;
      const socket = new Socket(url);
      socket.binaryType = "arraybuffer";
      const parts = [];
      let finished = false;
      const timer = setTimeout(() => fail(new Error("The voice service took too long.")), 60000);
      function fail(error) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try { socket.close(); } catch {}
        reject(error);
      }
      const onAbort = () => fail(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      signal?.addEventListener?.("abort", onAbort, { once: true });
      socket.onopen = () => {
        socket.send(`X-Timestamp:${stamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n');
        socket.send(`X-RequestId:${newId()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp()}Z\r\nPath:ssml\r\n\r\n` +
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${language}'>` +
          `<voice name='${voice}'><prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`);
      };
      socket.onmessage = event => {
        if (typeof event.data === "string") {
          if (event.data.includes("Path:turn.end")) {
            finished = true;
            clearTimeout(timer);
            signal?.removeEventListener?.("abort", onAbort);
            try { socket.close(); } catch {}
            resolve(parts);
          }
          return;
        }
        const view = new DataView(event.data);
        const headerLength = view.getUint16(0);
        const header = new TextDecoder().decode(new Uint8Array(event.data, 2, headerLength));
        if (header.includes("Path:audio") && event.data.byteLength > 2 + headerLength) {
          parts.push(new Uint8Array(event.data.slice(2 + headerLength)));
        }
      };
      socket.onerror = () => fail(new Error("Could not reach the voice service."));
      socket.onclose = () => fail(new Error("The voice service closed early."));
    });
  }

  // ---- Whole book: a few requests at a time, retries, progress ----
  async function makeAudiobook(chunks, { kind = "female", speed = 1, concurrency = 2, retries = 4, signal, onProgress, synth = synthesize } = {}) {
    const results = new Array(chunks.length);
    const totalChars = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0) || 1;
    let doneChars = 0, next = 0;
    const rate = rateFor(speed);
    async function worker() {
      while (next < chunks.length) {
        if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
        const index = next++;
        const chunk = chunks[index];
        for (let attempt = 0; ; attempt++) {
          try {
            results[index] = await synth(chunk.text, { voice: voiceFor(chunk.language, kind), language: chunk.language, rate, signal });
            if (!results[index].length) throw new Error("No audio came back.");
            break;
          } catch (error) {
            if (error.name === "AbortError" || attempt >= retries) throw error;
            await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
          }
        }
        doneChars += chunk.text.length;
        onProgress?.(doneChars / totalChars);
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
    return results.flat();
  }

  return { TOKEN, secMsGec, VOICES, voiceFor, rateFor, escapeXml, planChunks, synthesize, makeAudiobook };
});
