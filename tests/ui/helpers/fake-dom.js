// A deliberately small DOM for UI tests. The project ships with zero dependencies,
// so instead of jsdom this implements only the surface `src/ui` actually touches:
// element tree + attributes, events with bubbling, a selector subset, and an HTML
// parser strict enough to load `src/ui/index.html`.
//
// It does not do layout: every box measures 0×0. Visibility is answered from the
// real stylesheets by `css.js`.

const SVG_NS = "http://www.w3.org/2000/svg";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const VOID_TAGS = new Set(["meta", "link", "input", "br", "hr", "img"]);
const RAW_TEXT_TAGS = new Set(["script", "style", "title"]);

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

const NEVER_MATCHING_PSEUDOS = new Set(["hover", "focus", "focus-visible", "focus-within", "active"]);
const selectorCache = new Map();

function readIdent(src, pos) {
  const m = /^(?:\\.|[\w-])+/.exec(src.slice(pos));
  if (!m) throw new Error(`Unsupported selector near "${src.slice(pos, pos + 20)}" in "${src}"`);
  return { name: m[0].replace(/\\(.)/g, "$1"), end: pos + m[0].length };
}

function parseCompound(src, start) {
  const compound = { tag: null, id: null, classes: [], attrs: [], pseudos: [], pseudoElement: false };
  let pos = start;
  while (pos < src.length) {
    const ch = src[pos];
    if (ch === "*") {
      pos += 1;
    } else if (ch === "#") {
      const ident = readIdent(src, pos + 1);
      compound.id = ident.name;
      pos = ident.end;
    } else if (ch === ".") {
      const ident = readIdent(src, pos + 1);
      compound.classes.push(ident.name);
      pos = ident.end;
    } else if (ch === "[") {
      const m = /^\[\s*([\w-]+)\s*(?:=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\]\s]+))\s*)?\]/.exec(src.slice(pos));
      if (!m) throw new Error(`Unsupported attribute selector in "${src}"`);
      const raw = m[2] ?? m[3] ?? m[4];
      compound.attrs.push({ name: m[1], value: raw === undefined ? null : raw.replace(/\\(.)/g, "$1") });
      pos += m[0].length;
    } else if (ch === ":") {
      if (src[pos + 1] === ":") {
        compound.pseudoElement = true;
        pos = readIdent(src, pos + 2).end;
        continue;
      }
      const ident = readIdent(src, pos + 1);
      pos = ident.end;
      let arg = null;
      if (src[pos] === "(") {
        const close = src.indexOf(")", pos);
        if (close < 0) throw new Error(`Unbalanced pseudo-class in "${src}"`);
        arg = src.slice(pos + 1, close).trim();
        pos = close + 1;
      }
      if (ident.name === "not") {
        compound.pseudos.push({ name: "not", arg: parseSelector(arg) });
      } else if (ident.name === "nth-child") {
        if (!/^\d+$/.test(arg ?? "")) throw new Error(`Unsupported :nth-child(${arg}) in "${src}"`);
        compound.pseudos.push({ name: "nth-child", arg: Number(arg) });
      } else if (["root", "disabled", "first-child", "last-child"].includes(ident.name) || NEVER_MATCHING_PSEUDOS.has(ident.name)) {
        compound.pseudos.push({ name: ident.name, arg: null });
      } else {
        throw new Error(`Unsupported pseudo-class :${ident.name} in "${src}"`);
      }
    } else if (/[\w-]/.test(ch)) {
      const ident = readIdent(src, pos);
      compound.tag = ident.name.toLowerCase();
      pos = ident.end;
    } else {
      break;
    }
  }
  if (pos === start) throw new Error(`Unsupported selector near "${src.slice(pos, pos + 20)}" in "${src}"`);
  return { compound, end: pos };
}

function parseComplex(src) {
  const steps = [];
  let pos = 0;
  let combinator = null;
  const text = src.trim();
  while (pos < text.length) {
    const ws = /^\s*(>?)\s*/.exec(text.slice(pos));
    if (steps.length > 0) {
      combinator = ws[1] === ">" ? ">" : " ";
      pos += ws[0].length;
    }
    const { compound, end } = parseCompound(text, pos);
    steps.push({ combinator, compound });
    pos = end;
  }
  if (steps.length === 0) throw new Error(`Empty selector in "${src}"`);
  return steps;
}

// Splits on commas that are not inside [...], (...) or a quoted string.
function splitSelectorList(src) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") { i += 1; continue; }
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "(") depth += 1;
    else if (ch === "]" || ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) { parts.push(src.slice(start, i)); start = i + 1; }
  }
  parts.push(src.slice(start));
  return parts;
}

export function parseSelector(src) {
  let parsed = selectorCache.get(src);
  if (!parsed) {
    parsed = splitSelectorList(src).map((part) => parseComplex(part));
    selectorCache.set(src, parsed);
  }
  return parsed;
}

function matchesCompound(node, compound) {
  if (compound.pseudoElement) return false;
  if (compound.tag && node.localName !== compound.tag) return false;
  if (compound.id && node.getAttribute("id") !== compound.id) return false;
  for (const name of compound.classes) if (!node.classList.contains(name)) return false;
  for (const attr of compound.attrs) {
    if (!node.hasAttribute(attr.name)) return false;
    if (attr.value !== null && node.getAttribute(attr.name) !== attr.value) return false;
  }
  for (const pseudo of compound.pseudos) {
    if (NEVER_MATCHING_PSEUDOS.has(pseudo.name)) return false;
    const siblings = node.parentNode ? node.parentNode.children : [node];
    if (pseudo.name === "root" && node !== node.ownerDocument.documentElement) return false;
    if (pseudo.name === "disabled" && !node.hasAttribute("disabled")) return false;
    if (pseudo.name === "first-child" && siblings[0] !== node) return false;
    if (pseudo.name === "last-child" && siblings[siblings.length - 1] !== node) return false;
    if (pseudo.name === "nth-child" && siblings[pseudo.arg - 1] !== node) return false;
    if (pseudo.name === "not" && matchesSelectorList(node, pseudo.arg)) return false;
  }
  return true;
}

function matchesComplex(node, steps, index = steps.length - 1) {
  if (!matchesCompound(node, steps[index].compound)) return false;
  if (index === 0) return true;
  const combinator = steps[index].combinator;
  let parent = node.parentNode;
  if (combinator === ">") {
    return isElement(parent) && matchesComplex(parent, steps, index - 1);
  }
  while (isElement(parent)) {
    if (matchesComplex(parent, steps, index - 1)) return true;
    parent = parent.parentNode;
  }
  return false;
}

export function matchesSelectorList(node, selectorList) {
  return selectorList.some((steps) => matchesComplex(node, steps));
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = init.bubbles === true;
    this.cancelable = init.cancelable === true;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.propagationStopped = false;
    this.immediatePropagationStopped = false;
    for (const [key, value] of Object.entries(init)) {
      if (!(key in this)) this[key] = value;
    }
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.propagationStopped = true; this.immediatePropagationStopped = true; }
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, listener, options) {
    if (typeof listener !== "function") return;
    const list = this.listeners.get(type) ?? [];
    if (list.some((entry) => entry.listener === listener)) return;
    list.push({ listener, once: Boolean(options && typeof options === "object" && options.once) });
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((entry) => entry.listener !== listener));
  }
  // Parent in the event path; overridden by nodes, documents and windows.
  eventParent() { return null; }
  dispatchEvent(event) {
    event.target = this;
    let current = this;
    while (current) {
      event.currentTarget = current;
      for (const entry of [...(current.listeners.get(event.type) ?? [])]) {
        if (entry.once) current.removeEventListener(event.type, entry.listener);
        entry.listener.call(current, event);
        if (event.immediatePropagationStopped) break;
      }
      if (!event.bubbles || event.propagationStopped) break;
      current = current.eventParent();
    }
    event.currentTarget = null;
    return !event.defaultPrevented;
  }
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const DOCUMENT_NODE = 9;

function isElement(node) {
  return Boolean(node) && node.nodeType === ELEMENT_NODE;
}

class FakeNode extends FakeEventTarget {
  constructor(nodeType, ownerDocument) {
    super();
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
  }
  eventParent() {
    return this.parentNode;
  }
  get parentElement() { return isElement(this.parentNode) ? this.parentNode : null; }
  get children() { return this.childNodes.filter(isElement); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { const kids = this.children; return kids[kids.length - 1] ?? null; }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node.nodeType === DOCUMENT_NODE;
  }
  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  insertBefore(child, reference) {
    if (!(child instanceof FakeNode)) throw new TypeError("insertBefore: argument is not a Node");
    if (child.contains(this)) throw new Error("insertBefore: cannot insert an ancestor into its descendant");
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
    if (index < 0) throw new Error("insertBefore: reference is not a child of this node");
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    if (index < 0) throw new Error("removeChild: node is not a child of this node");
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  toNode(value) {
    return value instanceof FakeNode ? value : this.ownerDocument.createTextNode(String(value));
  }
  append(...items) { for (const item of items) this.appendChild(this.toNode(item)); }
  prepend(...items) {
    const first = this.firstChild;
    for (const item of items) this.insertBefore(this.toNode(item), first);
  }
  replaceChildren(...items) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    this.append(...items);
  }
  get textContent() {
    return this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    const text = value === null || value === undefined ? "" : String(value);
    this.replaceChildren(...(text === "" ? [] : [text]));
  }
  descendants(out = []) {
    for (const child of this.childNodes) {
      if (!isElement(child)) continue;
      out.push(child);
      child.descendants(out);
    }
    return out;
  }
  querySelectorAll(selector) {
    const parsed = parseSelector(selector);
    return this.descendants().filter((node) => matchesSelectorList(node, parsed));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeText extends FakeNode {
  constructor(ownerDocument, data) {
    super(TEXT_NODE, ownerDocument);
    this.data = String(data);
  }
  get nodeValue() { return this.data; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

class FakeClassList {
  constructor(element) { this.element = element; }
  tokens() { return (this.element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean); }
  write(tokens) { this.element.setAttribute("class", tokens.join(" ")); }
  get length() { return this.tokens().length; }
  contains(name) { return this.tokens().includes(name); }
  add(...names) {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.write(tokens);
  }
  remove(...names) {
    const tokens = this.tokens();
    if (tokens.some((token) => names.includes(token))) this.write(tokens.filter((token) => !names.includes(token)));
  }
  toggle(name, force) {
    const shouldAdd = force === undefined ? !this.contains(name) : Boolean(force);
    if (shouldAdd) this.add(name); else this.remove(name);
    return shouldAdd;
  }
  [Symbol.iterator]() { return this.tokens()[Symbol.iterator](); }
}

class FakeStyle {
  setProperty(name, value) { this[name] = String(value); }
  removeProperty(name) { delete this[name]; }
  getPropertyValue(name) { return typeof this[name] === "string" ? this[name] : ""; }
}

function createDataset(element) {
  const toAttr = (key) => `data-${String(key).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
  return new Proxy({}, {
    get: (_target, key) => (typeof key === "string" && element.hasAttribute(toAttr(key)) ? element.getAttribute(toAttr(key)) : undefined),
    set: (_target, key, value) => { element.setAttribute(toAttr(key), String(value)); return true; },
    has: (_target, key) => typeof key === "string" && element.hasAttribute(toAttr(key)),
    deleteProperty: (_target, key) => { element.removeAttribute(toAttr(key)); return true; },
  });
}

class FakeElement extends FakeNode {
  constructor(ownerDocument, name, namespaceURI) {
    super(ELEMENT_NODE, ownerDocument);
    this.namespaceURI = namespaceURI;
    this.localName = namespaceURI === HTML_NS ? name.toLowerCase() : name;
    this.tagName = namespaceURI === HTML_NS ? name.toUpperCase() : name;
    this.attributes = new Map();
    this.classList = new FakeClassList(this);
    this.style = new FakeStyle();
    this.dataset = createDataset(this);
    this.currentValue = null;
    // No layout engine: every box is empty, which the app treats as "not measured".
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.scrollTop = 0;
    this.scrollLeft = 0;
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  matches(selector) { return matchesSelectorList(this, parseSelector(selector)); }
  closest(selector) {
    const parsed = parseSelector(selector);
    for (let node = this; isElement(node); node = node.parentNode) {
      if (matchesSelectorList(node, parsed)) return node;
    }
    return null;
  }
  get value() {
    if (this.localName === "select") {
      const options = this.querySelectorAll("option");
      const selected = options.find((option) => option.value === this.currentValue);
      return (selected ?? options[0])?.value ?? "";
    }
    if (this.localName === "option") return this.getAttribute("value") ?? this.textContent;
    return this.currentValue ?? this.getAttribute("value") ?? "";
  }
  set value(next) {
    if (this.localName === "option") this.setAttribute("value", next);
    else this.currentValue = String(next);
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  scrollIntoView() {}
  select() {}
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  click() {
    if (this.hasAttribute("disabled")) return;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  }
}

for (const name of ["id", "title", "lang", "type", "name", "placeholder", "href", "rel", "target"]) {
  Object.defineProperty(FakeElement.prototype, name, {
    get() { return this.getAttribute(name) ?? ""; },
    set(value) { this.setAttribute(name, value); },
  });
}
Object.defineProperty(FakeElement.prototype, "className", {
  get() { return this.getAttribute("class") ?? ""; },
  set(value) { this.setAttribute("class", value); },
});
for (const name of ["hidden", "disabled"]) {
  Object.defineProperty(FakeElement.prototype, name, {
    get() { return this.hasAttribute(name); },
    set(value) { if (value) this.setAttribute(name, ""); else this.removeAttribute(name); },
  });
}

class FakeDocument extends FakeNode {
  constructor(window) {
    super(DOCUMENT_NODE, null);
    this.ownerDocument = this;
    this.defaultView = window;
    this.activeElement = null;
    this.title = "";
  }
  eventParent() { return this.defaultView; }
  get documentElement() { return this.children[0] ?? null; }
  get head() { return this.documentElement?.children.find((node) => node.localName === "head") ?? null; }
  get body() { return this.documentElement?.children.find((node) => node.localName === "body") ?? null; }
  createElement(name) { return new FakeElement(this, name, HTML_NS); }
  createElementNS(namespaceURI, name) { return new FakeElement(this, name, namespaceURI); }
  createTextNode(data) { return new FakeText(this, data); }
  getElementById(id) {
    return this.descendants().find((node) => node.getAttribute("id") === id) ?? null;
  }
  execCommand() { return false; }
}

// ---------------------------------------------------------------------------
// HTML parser
// ---------------------------------------------------------------------------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return String.fromCodePoint(code);
    }
    if (!(body in ENTITIES)) throw new Error(`Unsupported HTML entity ${whole}`);
    return ENTITIES[body];
  });
}

// Strict on purpose: a mismatched or unclosed tag in index.html is a test failure
// here, where a browser would silently repair it into a different tree.
export function parseHtmlInto(document, html) {
  const tagPattern = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>/gi;
  const stack = [document];
  let lastIndex = 0;
  let match;
  const appendText = (raw) => {
    if (raw === "") return;
    const parent = stack[stack.length - 1];
    if (parent === document) {
      if (raw.trim() !== "") throw new Error(`Text outside the root element: "${raw.trim().slice(0, 40)}"`);
      return;
    }
    parent.appendChild(document.createTextNode(decodeEntities(raw)));
  };
  while ((match = tagPattern.exec(html)) !== null) {
    appendText(html.slice(lastIndex, match.index));
    lastIndex = tagPattern.lastIndex;
    const [whole, closeName, openName, attrSource, selfClosing] = match;
    if (whole.startsWith("<!")) continue;
    if (closeName) {
      const top = stack[stack.length - 1];
      if (top === document || top.localName.toLowerCase() !== closeName.toLowerCase()) {
        throw new Error(`Unexpected </${closeName}> while <${top === document ? "#document" : top.localName}> is open`);
      }
      stack.pop();
      continue;
    }
    const parent = stack[stack.length - 1];
    const inSvg = openName.toLowerCase() === "svg" || (parent !== document && parent.namespaceURI === SVG_NS);
    const element = inSvg ? document.createElementNS(SVG_NS, openName) : document.createElement(openName);
    for (const attr of attrSource.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      element.setAttribute(attr[1], decodeEntities(attr[2] ?? attr[3] ?? ""));
    }
    parent.appendChild(element);
    const lower = openName.toLowerCase();
    if (selfClosing || (!inSvg && VOID_TAGS.has(lower))) continue;
    if (!inSvg && RAW_TEXT_TAGS.has(lower)) {
      const close = html.toLowerCase().indexOf(`</${lower}`, lastIndex);
      if (close < 0) throw new Error(`Unclosed <${lower}>`);
      const text = html.slice(lastIndex, close);
      if (text !== "") element.appendChild(document.createTextNode(lower === "title" ? decodeEntities(text) : text));
      lastIndex = html.indexOf(">", close) + 1;
      tagPattern.lastIndex = lastIndex;
      continue;
    }
    stack.push(element);
  }
  appendText(html.slice(lastIndex));
  if (stack.length !== 1) throw new Error(`Unclosed <${stack[stack.length - 1].localName}>`);
  const title = document.head?.querySelector("title");
  if (title) document.title = title.textContent;
}

// ---------------------------------------------------------------------------
// Window-level fakes
// ---------------------------------------------------------------------------

class FakeStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(String(key), String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

// Records every stream the app opens so a test can push snapshots through it.
export class FakeEventSource extends FakeEventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = [];
  constructor(url) {
    super();
    this.url = url;
    this.readyState = FakeEventSource.CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    FakeEventSource.instances.push(this);
  }
  close() { this.readyState = FakeEventSource.CLOSED; }
  open() {
    this.readyState = FakeEventSource.OPEN;
    if (this.onopen) this.onopen(new FakeEvent("open"));
  }
  emit(type, payload) {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    this.dispatchEvent(new FakeEvent(type, { data }));
    if (type === "message" && this.onmessage) this.onmessage({ data });
  }
  fail(readyState) {
    this.readyState = readyState;
    if (this.onerror) this.onerror(new FakeEvent("error"));
  }
}

function cssEscape(value) {
  return String(value).replace(/[^\w-]/g, (ch) => `\\${ch}`);
}

class FakeWindow extends FakeEventTarget {
  constructor() {
    super();
    this.innerWidth = 1440;
    this.innerHeight = 900;
    this.localStorage = new FakeStorage();
    this.document = new FakeDocument(this);
    this.timeouts = new Map();
    this.intervals = [];
    this.nextTimerId = 1;
  }
  // Timers are recorded, not scheduled: tests advance them explicitly with
  // `runTimeouts()` so nothing fires after a test has finished.
  setTimeout(callback, delay = 0) {
    const id = this.nextTimerId++;
    this.timeouts.set(id, { callback, delay });
    return id;
  }
  clearTimeout(id) { this.timeouts.delete(id); }
  setInterval(callback, delay = 0) {
    const id = this.nextTimerId++;
    this.intervals.push({ id, callback, delay });
    return id;
  }
  clearInterval(id) { this.intervals = this.intervals.filter((entry) => entry.id !== id); }
  runTimeouts() {
    const pending = [...this.timeouts.values()];
    this.timeouts.clear();
    for (const entry of pending) entry.callback();
    return pending.length;
  }
}

/**
 * Builds a window + document from `html` and returns it together with the globals
 * a browser would expose. Nothing is installed on `globalThis`; see `app.js`.
 */
export function createFakeDom(html) {
  const window = new FakeWindow();
  parseHtmlInto(window.document, html);
  window.document.activeElement = window.document.body;
  return {
    window,
    document: window.document,
    globals: {
      window,
      document: window.document,
      localStorage: window.localStorage,
      navigator: { language: "en-US" },
      CSS: { escape: cssEscape },
      EventSource: FakeEventSource,
    },
  };
}

export function keydown(document, key, init = {}) {
  const event = new FakeEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
  (document.activeElement ?? document).dispatchEvent(event);
  return event;
}
