// Speech for Niv for iPhone: Microsoft's free "Edge read aloud" neural voices,
// reached from the Worker over an outbound WebSocket. The token generator,
// voice list and SSML escaping are shared with the extension (edge-voice.js).
// Unofficial service: it can change or stop; the page then falls back to the
// iPhone's own voices.
import EdgeVoice from "../../edge-voice.js";

export const MAX_TEXT = 1500;
const EDGE_VERSION = "143.0.3650.75";
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";

export class TtsError extends Error {
  constructor(code, message, status = 502) { super(message || code); this.code = code; this.status = status; }
}

export function languageOf(text) {
  const t = String(text || "");
  const hebrew = (t.match(/[\u0590-\u05FF]/g) || []).length;
  const latin = (t.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
  if (hebrew > 0 && hebrew >= latin * 0.4) return "he-IL";
  const es = (t.match(/\b(el|la|los|las|que|del|y|por|para|una|con|es|se|muy|pero|como)\b/gi) || []).length;
  const en = (t.match(/\b(the|and|of|to|is|that|for|it|with|was|on|as|are|this)\b/gi) || []).length;
  if ((/[ñ¿¡]/i.test(t) || es > en * 1.5) && es > 0) return "es-ES";
  return "en-US";
}

// voice: "auto" / "female" / "male" (picked by the text's language) or a full
// Microsoft voice name such as "he-IL-AvriNeural".
export function pickVoice(text, voice) {
  const language = languageOf(text);
  if (/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(String(voice || ""))) {
    return { voice, language: voice.slice(0, 5) };
  }
  const kind = voice === "male" ? "male" : "female";
  return { voice: EdgeVoice.voiceFor(language, kind), language };
}

export function rateFor(rate) {
  const n = Math.max(0.5, Math.min(2, Number(rate) || 1));
  return EdgeVoice.rateFor(n);
}

const newId = () => crypto.randomUUID().replace(/-/g, "");
const stamp = () => new Date().toString();

export async function synthesize(text, { voice, language, rate = "+0%", timeoutMs = 25000 } = {}) {
  const url = "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1" +
    `?TrustedClientToken=${EdgeVoice.TOKEN}&ConnectionId=${newId()}&Sec-MS-GEC=${EdgeVoice.secMsGec()}&Sec-MS-GEC-Version=2-${EDGE_VERSION}`;
  let response;
  try {
    response = await fetch(url, {
      headers: {
        "Upgrade": "websocket",
        "User-Agent": USER_AGENT,
        "Origin": "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        "Pragma": "no-cache",
        "Cache-Control": "no-cache",
        "Accept-Language": "en-US,en;q=0.9"
      }
    });
  } catch {
    throw new TtsError("voice-unreachable", "Could not reach the voice service.");
  }
  const socket = response.webSocket;
  if (!socket) throw new TtsError("voice-refused", `The voice service refused (${response.status}).`);
  socket.accept();

  return new Promise((resolve, reject) => {
    const parts = [];
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(1000, "done"); } catch { /* already closed */ }
      if (error) return reject(error);
      if (!parts.length) return reject(new TtsError("voice-empty", "No audio came back."));
      let total = 0;
      for (const p of parts) total += p.byteLength;
      const out = new Uint8Array(total);
      let at = 0;
      for (const p of parts) { out.set(p, at); at += p.byteLength; }
      resolve(out);
    };
    const timer = setTimeout(() => finish(new TtsError("voice-timeout", "The voice service took too long.")), timeoutMs);

    // Binary frames may arrive as ArrayBuffer or Blob; keep their order.
    const pending = [];
    const readFrame = (buffer) => {
      if (buffer.byteLength < 2) return null;
      const headerLength = new DataView(buffer).getUint16(0);
      const header = new TextDecoder().decode(new Uint8Array(buffer, 2, Math.min(headerLength, buffer.byteLength - 2)));
      return header.includes("Path:audio") && buffer.byteLength > 2 + headerLength ? new Uint8Array(buffer.slice(2 + headerLength)) : null;
    };
    socket.addEventListener("message", (event) => {
      const data = event.data;
      if (typeof data === "string") {
        if (data.includes("Path:turn.end")) {
          Promise.all(pending).then((frames) => { for (const f of frames) if (f) parts.push(f); finish(); }, (e) => finish(e));
        }
        return;
      }
      if (data instanceof ArrayBuffer) pending.push(Promise.resolve(readFrame(data)));
      else if (ArrayBuffer.isView(data)) pending.push(Promise.resolve(readFrame(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))));
      else if (data && typeof data.arrayBuffer === "function") pending.push(data.arrayBuffer().then(readFrame));
    });
    socket.addEventListener("close", (event) => pending.length ? null : finish(parts.length ? null : new TtsError("voice-closed", `The voice service closed early (${event.code} ${event.reason || ""}).`.trim())));
    socket.addEventListener("error", (event) => finish(new TtsError("voice-error", `The voice service failed (${event?.message || event?.error?.message || "socket error"}).`)));

    socket.send(`X-Timestamp:${stamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
      '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n');
    socket.send(`X-RequestId:${newId()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp()}Z\r\nPath:ssml\r\n\r\n` +
      `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${language}'>` +
      `<voice name='${voice}'><prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${EdgeVoice.escapeXml(text)}</prosody></voice></speak>`);
  });
}
