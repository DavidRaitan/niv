// A very small DOM for fixture tests: enough HTML parsing, CSS selectors,
// tree walking and computed style to run the reader's extraction code on
// markup copied (and trimmed) from real pages. Not a browser.
"use strict";

const VOID = new Set(["img", "br", "hr", "input", "meta", "link", "source"]);
const INLINE = new Set(["span", "strong", "b", "em", "i", "mark", "a", "code", "sub", "sup", "img",
  "button", "label", "small", "abbr", "cite", "q", "u", "s"]);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", "#39": "'" };

const decode = text => text.replace(/&(#?\w+);/g, (match, name) => ENTITIES[name] ?? match);

class Node {
  constructor(ownerDocument) {
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get textContent() {
    return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(child => child.textContent).join("");
  }
  set textContent(value) {
    this.childNodes = [];
    this.appendChild(new Text(this.ownerDocument, String(value)));
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.childNodes.splice(child.parentNode.childNodes.indexOf(child), 1);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
}

class Text extends Node {
  constructor(ownerDocument, value) { super(ownerDocument); this.nodeType = 3; this.nodeValue = value; }
}

class Element extends Node {
  constructor(ownerDocument, tagName, attributes = {}) {
    super(ownerDocument);
    this.nodeType = 1;
    this.localName = tagName.toLowerCase();
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map(Object.entries(attributes));
    this.clicked = 0;
  }
  get children() { return this.childNodes.filter(child => child.nodeType === 1); }
  get innerText() { return this.textContent; }
  get className() { return this.getAttribute("class") || ""; }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  matches(selector) { return parseSelector(selector).some(chain => matchChain(this, chain)); }
  closest(selector) {
    for (let node = this; node?.nodeType === 1; node = node.parentNode) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    const chains = parseSelector(selector);
    return descendants(this).filter(element => chains.some(chain => matchChain(element, chain)));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  click() { this.clicked += 1; this.setAttribute("aria-expanded", "true"); }
  // Geometry comes from data-test-* attributes; everything is visible by default.
  getBoundingClientRect() {
    const [top, left, width, height] = (this.getAttribute("data-test-rect") || "0,0,100,20").split(",").map(Number);
    return { top, left, width, height, right: left + width, bottom: top + height };
  }
  get scrollHeight() { return Number(this.getAttribute("data-test-scroll-height") || 0); }
  get clientHeight() { return Number(this.getAttribute("data-test-client-height") || 0); }
}

class Document extends Element {
  constructor() {
    super(null, "#document");
    this.ownerDocument = this;
    this.nodeType = 9;
    this.defaultView = { getComputedStyle: element => computedStyle(element) };
  }
  get body() { return this.querySelector("body"); }
  createElement(tagName) { return new Element(this, tagName); }
  createTreeWalker(root, whatToShow, filter) {
    const texts = [];
    const visit = node => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) texts.push(child);
        else visit(child);
      }
    };
    visit(root);
    let index = -1;
    return {
      currentNode: root,
      nextNode() {
        while (++index < texts.length) {
          if (!filter || filter.acceptNode(texts[index]) === 1) {
            this.currentNode = texts[index];
            return texts[index];
          }
        }
        return null;
      }
    };
  }
}

function descendants(root) {
  const out = [];
  const visit = node => {
    for (const child of node.children) { out.push(child); visit(child); }
  };
  visit(root);
  return out;
}

function computedStyle(element) {
  const style = {
    display: INLINE.has(element.localName) ? "inline" : "block",
    position: "static", clip: "auto", clipPath: "none", overflow: "visible", overflowY: "visible",
    width: "100px", height: "20px"
  };
  for (const declaration of (element.getAttribute("style") || "").split(";")) {
    const at = declaration.indexOf(":");
    if (at < 0) continue;
    const name = declaration.slice(0, at).trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    style[name] = declaration.slice(at + 1).trim();
  }
  if (style.overflow !== "visible" && style.overflowY === "visible") style.overflowY = style.overflow;
  return style;
}

/* ---------------- selectors ---------------- */

const selectorCache = new Map();

function parseSelector(selector) {
  if (selectorCache.has(selector)) return selectorCache.get(selector);
  const chains = splitTopLevel(selector, ",").map(group => {
    const parts = [];
    let combinator = " ";
    for (const token of tokenizeCompound(group.trim())) {
      if (token === ">") { combinator = ">"; continue; }
      parts.push({ combinator, compound: parseCompound(token) });
      combinator = " ";
    }
    return parts;
  });
  selectorCache.set(selector, chains);
  return chains;
}

function splitTopLevel(text, separator) {
  const out = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === "'" || c === "\"") quote = c;
    else if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (c === separator && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out;
}

function tokenizeCompound(group) {
  const tokens = [];
  let depth = 0, quote = null, current = "";
  for (const c of group) {
    if (quote) { current += c; if (c === quote) quote = null; continue; }
    if (c === "'" || c === "\"") { quote = c; current += c; continue; }
    if (c === "[") depth++;
    if (c === "]") depth--;
    if (depth === 0 && (c === " " || c === ">")) {
      if (current) tokens.push(current);
      if (c === ">") tokens.push(">");
      current = "";
      continue;
    }
    current += c;
  }
  if (current) tokens.push(current);
  return tokens;
}

function parseCompound(text) {
  const compound = { tag: null, classes: [], ids: [], attrs: [] };
  const pattern = /^([a-zA-Z*][\w-]*)|\.([\w-]+)|#([\w-]+)|\[\s*([\w-]+)\s*(?:([*~^$|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*(i)?)?\s*\]/g;
  let match;
  while ((match = pattern.exec(text))) {
    if (match[1]) compound.tag = match[1] === "*" ? null : match[1].toLowerCase();
    else if (match[2]) compound.classes.push(match[2]);
    else if (match[3]) compound.ids.push(match[3]);
    else compound.attrs.push({ name: match[4], op: match[5], value: match[6] ?? match[7] ?? match[8], ci: !!match[9] });
  }
  return compound;
}

function matchCompound(element, compound) {
  if (element?.nodeType !== 1 || element.nodeType === 9) return false;
  if (compound.tag && element.localName !== compound.tag) return false;
  const classes = element.className.split(/\s+/);
  if (compound.classes.some(name => !classes.includes(name))) return false;
  if (compound.ids.some(id => element.getAttribute("id") !== id)) return false;
  return compound.attrs.every(({ name, op, value, ci }) => {
    let actual = element.getAttribute(name);
    if (actual === null) return false;
    if (!op) return true;
    let wanted = value;
    if (ci) { actual = actual.toLowerCase(); wanted = wanted.toLowerCase(); }
    switch (op) {
      case "=": return actual === wanted;
      case "*=": return actual.includes(wanted);
      case "^=": return actual.startsWith(wanted);
      case "$=": return actual.endsWith(wanted);
      case "~=": return actual.split(/\s+/).includes(wanted);
      case "|=": return actual === wanted || actual.startsWith(`${wanted}-`);
      default: return false;
    }
  });
}

function matchChain(element, chain, index = chain.length - 1) {
  if (!matchCompound(element, chain[index].compound)) return false;
  if (index === 0) return true;
  if (chain[index].combinator === ">") return matchChain(element.parentElement, chain, index - 1);
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (matchChain(ancestor, chain, index - 1)) return true;
  }
  return false;
}

/* ---------------- HTML ---------------- */

function parseHTML(html) {
  const doc = new Document();
  const html_ = new Element(doc, "html");
  const body = new Element(doc, "body");
  doc.appendChild(html_);
  html_.appendChild(body);
  const stack = [body];
  const tokens = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let match;
  while ((match = tokens.exec(html))) {
    if (match[1]) {
      const name = match[1].toLowerCase();
      const at = stack.map(element => element.localName).lastIndexOf(name);
      if (at > 0) stack.length = at;
    } else if (match[2]) {
      const attributes = {};
      const attrPattern = /([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let attr;
      while ((attr = attrPattern.exec(match[3] || ""))) {
        attributes[attr[1]] = decode(attr[2] ?? attr[3] ?? attr[4] ?? "");
      }
      const element = new Element(doc, match[2], attributes);
      stack[stack.length - 1].appendChild(element);
      if (!match[4] && !VOID.has(element.localName)) stack.push(element);
    } else if (match[5]) {
      stack[stack.length - 1].appendChild(new Text(doc, decode(match[5])));
    }
  }
  return doc;
}

module.exports = { parseHTML, NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 },
  NodeConstants: { ELEMENT_NODE: 1, TEXT_NODE: 3 } };
