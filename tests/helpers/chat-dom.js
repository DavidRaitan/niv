// A very small DOM for the chat-site fixture tests (helpers/mini-dom.js serves
// the Google AI tests): parses simple HTML and supports the
// selector features Niv's chat-site code uses (tag, #id, .class, [attr],
// [attr='v' i], [attr^=], [attr*=], descendant and child combinators,
// :has(> compound) and :has(compound)). Not a general-purpose DOM.
"use strict";

const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "source", "wbr"]);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", "#39": "'" };
const DEFAULT_RECT = Object.freeze({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 });

function decode(text) {
  return text.replace(/&(#\d+|[a-z]+);/gi, (all, name) => {
    if (ENTITIES[name] !== undefined) return ENTITIES[name];
    if (name[0] === "#") return String.fromCodePoint(Number(name.slice(1)));
    return all;
  });
}

class Node {
  constructor() { this.parentNode = null; }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node instanceof Document;
  }
  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.childNodes;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
}

class Text extends Node {
  constructor(value) { super(); this.nodeType = 3; this.nodeValue = value; }
  get textContent() { return this.nodeValue; }
}

class ParentNode extends Node {
  constructor() { super(); this.childNodes = []; }
  get children() { return this.childNodes.filter(node => node instanceof Element); }
  get textContent() { return this.childNodes.map(node => node.textContent).join(""); }
  get innerText() { return this.textContent; }
  appendChild(node) {
    node.remove();
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  replaceChild(next, previous) {
    const index = this.childNodes.indexOf(previous);
    next.remove();
    previous.parentNode = null;
    next.parentNode = this;
    this.childNodes[index] = next;
    return previous;
  }
  contains(node) {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  querySelectorAll(selector) {
    const list = parseSelectorList(selector);
    return Array.from(this.descendants()).filter(element => list.some(complex => matchComplex(element, complex)));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

class Element extends ParentNode {
  constructor(tagName, attributes = {}) {
    super();
    this.nodeType = 1;
    this.localName = tagName.toLowerCase();
    this.tagName = this.localName.toUpperCase();
    this.attributes = new Map(Object.entries(attributes));
    this.rect = null;
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  get id() { return this.getAttribute("id") || ""; }
  get className() { return this.getAttribute("class") || ""; }
  matches(selector) { return parseSelectorList(selector).some(complex => matchComplex(this, complex)); }
  closest(selector) {
    const list = parseSelectorList(selector);
    for (let element = this; element instanceof Element; element = element.parentNode) {
      if (list.some(complex => matchComplex(element, complex))) return element;
    }
    return null;
  }
  getBoundingClientRect() { return this.rect || DEFAULT_RECT; }
}

class Document extends ParentNode {
  constructor() {
    super();
    this.nodeType = 9;
    this.documentElement = this.appendChild(new Element("html"));
    this.body = this.documentElement.appendChild(new Element("body"));
  }
  createElement(tagName) { return new Element(tagName); }
  createTreeWalker(root, whatToShow, filter) {
    const texts = [];
    const visit = node => {
      for (const child of node.childNodes) {
        if (child instanceof Text) {
          if (filter.acceptNode(child) === NodeFilter.FILTER_ACCEPT) texts.push(child);
        } else visit(child);
      }
    };
    visit(root);
    let index = -1;
    return {
      currentNode: root,
      nextNode() {
        index++;
        this.currentNode = texts[index] || this.currentNode;
        return texts[index] || null;
      }
    };
  }
  getElementById(id) { return this.querySelector(`#${id}`); }
}

const NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };

/* ---------------- HTML ---------------- */

function parseHTML(html, parent) {
  const stack = [parent];
  const tokens = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  for (const match of html.matchAll(tokens)) {
    const [, closing, opening, rawAttributes, selfClosing, text] = match;
    const top = stack[stack.length - 1];
    if (text !== undefined) {
      top.appendChild(new Text(decode(text)));
    } else if (closing) {
      const name = closing.toLowerCase();
      const index = stack.map(node => node.localName).lastIndexOf(name);
      if (index > 0) stack.length = index;
    } else if (opening) {
      const attributes = {};
      for (const attribute of (rawAttributes || "").matchAll(/([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        attributes[attribute[1]] = decode(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
      }
      const element = top.appendChild(new Element(opening, attributes));
      if (!selfClosing && !VOID.has(element.localName)) stack.push(element);
    }
  }
  return parent;
}

function createDocument(html) {
  const document = new Document();
  parseHTML(html, document.body);
  return document;
}

/* ---------------- Selectors ---------------- */

const selectorCache = new Map();

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) { if (char === quote) quote = ""; continue; }
    if (char === "'" || char === "\"") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map(part => part.trim()).filter(Boolean);
}

function parseSelectorList(selector) {
  if (!selectorCache.has(selector)) {
    selectorCache.set(selector, splitTopLevel(selector, ",").map(parseComplex));
  }
  return selectorCache.get(selector);
}

// "a > b c" -> [{ compound: a }, { combinator: ">", compound: b }, { combinator: " ", compound: c }]
function parseComplex(text) {
  const parts = [];
  let combinator = null, buffer = "", depth = 0, quote = "";
  const flush = () => {
    if (!buffer) return;
    parts.push({ combinator: parts.length ? (combinator || " ") : null, compound: parseCompound(buffer) });
    buffer = "";
    combinator = null;
  };
  for (const char of text.trim()) {
    if (quote) { buffer += char; if (char === quote) quote = ""; continue; }
    if (char === "'" || char === "\"") { quote = char; buffer += char; continue; }
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") depth--;
    if (depth === 0 && (char === " " || char === ">")) {
      flush();
      if (char === ">") combinator = ">";
      continue;
    }
    buffer += char;
  }
  flush();
  return parts;
}

function parseCompound(text) {
  const compound = { tag: "", id: "", classes: [], attributes: [], has: [] };
  const pattern = /^\*|^[a-zA-Z][\w-]*|#[\w-]+|\.[\w-]+|\[\s*([^\s~|^$*=\]]+)\s*(?:([~^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*(i)?)?\s*\]|:has\(((?:[^()]|\([^()]*\))*)\)/gy;
  let match;
  while (pattern.lastIndex < text.length && (match = pattern.exec(text))) {
    const token = match[0];
    if (token === "*") continue;
    if (/^[a-zA-Z]/.test(token)) compound.tag = token.toLowerCase();
    else if (token[0] === "#") compound.id = token.slice(1);
    else if (token[0] === ".") compound.classes.push(token.slice(1));
    else if (token[0] === "[") {
      compound.attributes.push({
        name: match[1], operator: match[2] || "", value: match[3] ?? match[4] ?? match[5] ?? "",
        caseInsensitive: !!match[6]
      });
    } else {
      const inner = match[7].trim();
      const child = inner.startsWith(">");
      compound.has.push({ child, compound: parseCompound(inner.replace(/^>\s*/, "")) });
    }
  }
  if (pattern.lastIndex !== text.length) throw new Error(`mini-dom: unsupported selector "${text}"`);
  return compound;
}

function matchAttribute(element, { name, operator, value, caseInsensitive }) {
  let actual = element.getAttribute(name);
  if (actual === null) return false;
  if (!operator) return true;
  if (caseInsensitive) { actual = actual.toLowerCase(); value = value.toLowerCase(); }
  if (operator === "=") return actual === value;
  if (operator === "^=") return actual.startsWith(value);
  if (operator === "$=") return actual.endsWith(value);
  if (operator === "*=") return actual.includes(value);
  if (operator === "~=") return actual.split(/\s+/).includes(value);
  return false;
}

function matchCompound(element, compound) {
  if (!(element instanceof Element)) return false;
  if (compound.tag && element.localName !== compound.tag) return false;
  if (compound.id && element.id !== compound.id) return false;
  const classes = element.className.split(/\s+/);
  if (!compound.classes.every(name => classes.includes(name))) return false;
  if (!compound.attributes.every(attribute => matchAttribute(element, attribute))) return false;
  return compound.has.every(({ child, compound: inner }) => (child
    ? element.children
    : Array.from(element.descendants())).some(candidate => matchCompound(candidate, inner)));
}

function matchComplex(element, parts, index = parts.length - 1) {
  if (!matchCompound(element, parts[index].compound)) return false;
  if (index === 0) return true;
  const { combinator } = parts[index];
  if (combinator === ">") return matchComplex(element.parentNode, parts, index - 1);
  for (let ancestor = element.parentNode; ancestor instanceof Element; ancestor = ancestor.parentNode) {
    if (matchComplex(ancestor, parts, index - 1)) return true;
  }
  return false;
}

module.exports = { createDocument, parseHTML, Document, Element, Text, NodeFilter };
