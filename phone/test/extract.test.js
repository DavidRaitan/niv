import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlockedHost, checkUrl, detectLanguage, extractFromHtml } from "../src/extract.js";
import { linkFromRequest, firstLink } from "../src/index.js";

test("private and local addresses are refused", () => {
  for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.1", "172.20.1.1", "169.254.169.254", "[::1]", "fd00::1", "0x7f000001", "2130706433", "printer.local"]) {
    assert.equal(isBlockedHost(h), true, h);
  }
  for (const h of ["example.com", "8.8.8.8", "he.wikipedia.org"]) assert.equal(isBlockedHost(h), false, h);
  assert.throws(() => checkUrl("file:///etc/passwd"));
  assert.throws(() => checkUrl("http://user:pw@example.com/"));
});

test("language", () => {
  assert.equal(detectLanguage("שלום עולם, זהו מאמר בעברית שנכתב כדי לבדוק את הזיהוי של השפה."), "he");
  assert.equal(detectLanguage("The quick brown fox jumps over the lazy dog and that is the end of it."), "en");
});

test("link from request keeps raw & parts", () => {
  assert.equal(linkFromRequest("https://x.dev/read?url=https://a.com/p?b=1&c=2"), "https://a.com/p?b=1&c=2");
  assert.equal(linkFromRequest("https://x.dev/read?url=" + encodeURIComponent("https://a.com/p?b=1&c=2")), "https://a.com/p?b=1&c=2");
});

test("article: menus dropped, scripts gone, images absolute; non-article refused", () => {
  const para = (n) => `<p>${"This is a real sentence about the topic at hand, written to be long enough. ".repeat(4)} (${n})</p>`;
  const html = `<html lang="en"><head><title>Big Story</title></head><body>
    <nav><a href="/">Home</a><a href="/x">Sports</a></nav>
    <article><h1>Big Story</h1><p class="byline">By A. Writer</p>${para(1)}<img src="/pic.jpg" width="600" onerror="alert(1)">${para(2)}<script>alert(1)</script>${para(3)}${para(4)}${para(5)}</article>
    <footer>Copyright</footer></body></html>`;
  const a = extractFromHtml(html, new URL("https://news.example/story"));
  assert.equal(a.error, undefined);
  assert.equal(a.lang, "en");
  assert.equal(a.dir, "ltr");
  assert.ok(!/script|onerror/i.test(a.html));
  assert.ok(a.blocks.some(b => b.type === "img" && b.src === "https://news.example/pic.jpg"));
  assert.ok(!a.blocks.some(b => /Sports|Copyright/.test(b.text || "")));
  const none = extractFromHtml(`<html><body><nav><a href="/a">A</a></nav><p>Welcome.</p></body></html>`, new URL("https://x.example/"));
  assert.equal(none.error, "no-article");
});

test("a shared WhatsApp message keeps only its first link", () => {
  const msg = "The Jerusalem Post | Bar-Ilan mourns\nhttps://share.google/AbC123xyz 🙏";
  assert.equal(linkFromRequest("https://x.dev/read?url=" + encodeURIComponent(msg)), "https://share.google/AbC123xyz");
  assert.equal(firstLink("see (https://a.com/x?y=1)."), "https://a.com/x?y=1");
  assert.equal(firstLink("  a.com/x "), "a.com/x");
});
