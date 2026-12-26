/**
 * Tolerant JSON parser. It reads JSON the way models actually write it:
 * wrapped in prose or markdown fences, with trailing commas, comments,
 * single quotes, unquoted keys, Python literals, or cut off mid-stream.
 */

const MISSING: unique symbol = Symbol("missing");
/** A placeholder such as `...` that is dropped without ending its container. */
const SKIP: unique symbol = Symbol("skip");
type Parsed = unknown | typeof MISSING | typeof SKIP;

/**
 * Limits on trying `{` / `[` start positions: how many, and how many characters
 * of parsing in total (as a multiple of the input length). Prose brackets are
 * short, so they barely use the budget.
 */
const MAX_CANDIDATES = 1000;
const PARSE_BUDGET = 4;

const WHITESPACE = new Set([" ", "\t", "\n", "\r", " ", "﻿"]);
const VALUE_TERMINATORS = new Set([",", "}", "]", ":"]);
const QUOTES: Record<string, string> = {
  '"': '"',
  "'": "'",
  "`": "`",
  "“": "”",
  "‘": "’",
};
const ESCAPES: Record<string, string> = {
  '"': '"',
  "'": "'",
  "`": "`",
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};
const LITERALS = new Map<string, unknown>([
  ["true", true],
  ["false", false],
  ["null", null],
  ["True", true],
  ["False", false],
  ["None", null],
  ["undefined", null],
  ["NaN", null],
  ["+NaN", null],
  ["-NaN", null],
  ["Infinity", null],
  ["+Infinity", null],
  ["-Infinity", null],
]);
const ELLIPSES = ["...", "…"];
const NUMBER_RE = /[-+]?(?:\d+\.?\d*|\.\d+)?(?:[eE][-+]?\d*)?/y;
/** What follows a number that is really the start of an unquoted date, version, id, time or size. */
const NUMBER_TAIL_RE = /[\p{L}\p{N}_%+*=\\-]|\.\d|:\d|\/(?![/*])/uy;
/** `1,234` as an object value. A key can't be a bare number followed by `,` or `}`, so the comma is part of the number. */
const GROUPED_NUMBER_RE = /[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?=\s*[,}])/y;

/** Thrown when no JSON value can be recovered from the input. */
export class JsonMendError extends Error {
  readonly issues: readonly unknown[] | undefined;

  constructor(message: string, issues?: readonly unknown[]) {
    super(message);
    this.name = "JsonMendError";
    this.issues = issues;
  }
}

interface FenceMatch {
  text: string;
  index: number;
  preferred: boolean;
}

/**
 * The markdown fence to read from: the first one tagged `json`/`jsonc`/`json5`,
 * else the first one containing `{` or `[`. A fence may be unclosed (streaming).
 */
function fenceContent(text: string): FenceMatch | undefined {
  let fallback: FenceMatch | undefined;
  for (const { index, 2: lang = "", 3: body = "" } of text.matchAll(
    /(`{3,}|~{3,})(?:[^\S\n]*([\w-]+))?[^\S\n]*\n?([\s\S]*?)(?:(?<=^|\n)[^\S\n]*\1|\1(?=[^\S\n]*(?:\n|$))|$)/g,
  )) {
    if (!/[[{]/.test(body)) continue;
    if (/^json/i.test(lang)) return { text: body, index, preferred: true };
    fallback ??= { text: body, index, preferred: false };
  }
  return fallback;
}

interface Located {
  source: string;
  start: number;
  end: number;
  value: Parsed;
}

function isCommentAt(s: string, i: number): boolean {
  const c = s[i];
  if (c === "/") {
    const next = s[i + 1];
    return next === "/" || next === "*";
  }
  return c === "#" && /^[\s#]?$/.test(s[i + 1] ?? "");
}

function isLineStart(s: string, i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    const c = s[k] ?? "";
    if (c === "\n") return true;
    if (!WHITESPACE.has(c)) return false;
  }
  return true;
}

function nextBracket(source: string, from: number): number {
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (c === "[" || c === "{") return i;
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 1;
    } else if (isLineStart(source, i) && isCommentAt(source, i)) {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
    }
  }
  return -1;
}

interface Candidate extends Located {
  score: number;
  bareKeys: number;
}

function scanBrackets(source: string): Candidate | undefined {
  let best: Candidate | undefined;
  let outer: Candidate | undefined;
  let coveredUntil = -1;
  let tried = 0;
  let budget = PARSE_BUDGET * source.length + 1000;
  for (let start = nextBracket(source, 0); start !== -1 && tried < MAX_CANDIDATES && budget > 0; tried++) {
    const parser = new Parser(source, start);
    const value = parser.parseTop();
    const end = parser.index;
    const score = parser.strong - parser.weak;
    budget -= end - start;
    let found: Candidate = { source, start, end, value, score, bareKeys: parser.bareKeys };
    // `{status: done, tags: ["a", "b"]}`: bare words cost the object points, but its keys show
    // that the list belongs to it. The list then counts for the object, not against it.
    if (outer && start < outer.end && outer.score + outer.bareKeys >= score) found = { ...outer, score };
    else outer = found;
    if (
      value !== MISSING &&
      (!best || score > best.score || (score === best.score && found.end - found.start > best.end - best.start))
    ) {
      best = found;
    }
    // A clean parse already accounts for the brackets nested inside it.
    if (parser.weak === 0) coveredUntil = Math.max(coveredUntil, end);
    start = nextBracket(source, Math.max(start + 1, coveredUntil));
  }
  return best;
}

function scanScalar(source: string): Located {
  // No brackets: a bare scalar like `"hi"` or `true`. Plain prose or a fence prefix is not JSON.
  const trimmed = source.trim();
  if (trimmed === "`" || trimmed.startsWith("``")) {
    return { source: trimmed, start: 0, end: 0, value: MISSING };
  }
  const parser = new Parser(trimmed, 0);
  parser.skipWs();
  const start = parser.index;
  const quoted = (trimmed[start] ?? "") in QUOTES;
  let value = parser.parseTop();
  const end = parser.index;
  parser.skipWs();
  if (!parser.atEnd || (typeof value === "string" && !quoted)) {
    value = MISSING;
  }
  return { source: trimmed, start, end, value };
}

/** The JSON around the fence at `fenceIndex`, if that fence is only text inside one of its strings. */
function enclosing(text: string, fenceIndex: number): Located | undefined {
  let budget = PARSE_BUDGET * text.length + 1000;
  let start = nextBracket(text, 0);
  while (start !== -1 && start < fenceIndex && budget > 0) {
    const parser = new Parser(text, start, fenceIndex);
    const value = parser.parseTop();
    const end = parser.index;
    if (parser.markInString && parser.strong + parser.bareKeys > parser.weak && value !== MISSING) return { source: text, start, end, value };
    budget -= end - start;
    start = nextBracket(text, start + 1);
  }
  return undefined;
}

/**
 * Find the most JSON-like value in a model reply. Prose often has brackets of
 * its own (`<thinking>maybe {x}</thinking>`, `[note]`), so each `{` / `[` is
 * tried and scored: quoted strings, numbers and literals count for it, bare
 * words and keys with no value count against it.
 */
function locate(text: string): Located {
  const fence = fenceContent(text);
  if (fence) {
    const whole = enclosing(text, fence.index);
    if (whole) return whole;
    const best = scanBrackets(fence.text);
    if (fence.preferred) return best ?? scanScalar(fence.text);
    if (best && best.score > 0) return best;
    const outside = scanBrackets(text);
    if (outside && (!best || outside.score > best.score)) return outside;
    return best ?? scanScalar(fence.text);
  }
  return scanBrackets(text) ?? scanScalar(text);
}

/**
 * Return the part of a model reply that holds the JSON: the span of the most
 * JSON-like `{...}` / `[...]`, looking inside a code fence if there is one.
 */
export function extractJsonText(text: string): string {
  if (typeof text !== "string") {
    throw new JsonMendError(`Expected a string, got ${typeof text}`);
  }
  const { source, start, end, value } = locate(text);
  return value === MISSING || value === SKIP ? "" : source.slice(start, end);
}

/** Like `obj[key] = value`, but a `"__proto__"` key stays a plain property, as with JSON.parse. */
function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

class Parser {
  /** Tokens that only show up in real JSON. */
  strong = 0;
  /** Tokens that look like prose. */
  weak = 0;
  /** Unquoted keys followed by a colon. */
  bareKeys = 0;
  /** Whether `mark` turned out to be inside a string. */
  markInString = false;
  private i: number;

  constructor(
    private readonly s: string,
    start: number,
    private readonly mark = -1,
  ) {
    this.i = start;
  }

  get index(): number {
    return this.i;
  }

  get atEnd(): boolean {
    return this.eof;
  }

  parseTop(): Parsed {
    this.skipWs();
    const value = this.parseValue();
    return value === SKIP ? MISSING : value;
  }

  private get eof(): boolean {
    return this.i >= this.s.length;
  }

  private peek(offset = 0): string {
    return this.s[this.i + offset] ?? "";
  }

  private atTokenComment(start: number): boolean {
    const c = this.peek();
    if (c === "/") return isCommentAt(this.s, this.i);
    const afterWs = this.i > start && WHITESPACE.has(this.s[this.i - 1] ?? "");
    return afterWs && isCommentAt(this.s, this.i);
  }

  skipWs(): void {
    while (!this.eof) {
      const c = this.peek();
      if (WHITESPACE.has(c)) {
        this.i++;
      } else if (c === "/" && this.peek(1) === "/") {
        const end = this.s.indexOf("\n", this.i);
        this.i = end === -1 ? this.s.length : end + 1;
      } else if (c === "/" && this.peek(1) === "*") {
        const end = this.s.indexOf("*/", this.i + 2);
        this.i = end === -1 ? this.s.length : end + 2;
      } else if (c === "#" && /^[\s#]?$/.test(this.peek(1))) {
        // `# comment`, but not a value like `#fff`
        const end = this.s.indexOf("\n", this.i);
        this.i = end === -1 ? this.s.length : end + 1;
      } else {
        return;
      }
    }
  }

  private parseValue(): Parsed {
    const c = this.peek();
    if (c === "") return MISSING;
    if (c === "{") return this.parseObject();
    if (c === "[") return this.parseArray();
    if (c in QUOTES) return this.parseString();
    if (/[-+.\d]/.test(c)) return this.parseNumber();
    return this.parseWord();
  }

  private parseObject(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    this.i++; // {
    for (;;) {
      this.skipWs();
      const c = this.peek();
      if (c === "" || c === "]") return out;
      if (c === "}") {
        this.i++;
        return out;
      }
      if (c === ",") {
        this.i++;
        continue;
      }
      if (c === ":") {
        this.i++;
        this.weak++;
        continue;
      }

      const key = c in QUOTES ? this.parseString(true) : this.parseBareKey();
      if (key === MISSING) {
        this.weak++;
        continue;
      }
      this.skipWs();
      const hasColon = this.peek() === ":";
      if (hasColon) {
        this.i++;
        if (!(c in QUOTES)) this.bareKeys++;
      }
      this.skipWs();
      while (hasColon && this.peek() === ":") {
        this.i++;
        this.weak++;
        this.skipWs();
      }
      if (!hasColon && !(c in QUOTES) && ELLIPSES.includes(String(key))) continue;
      if (this.peek() === "," || this.peek() === "}" || this.peek() === "]") {
        if (!ELLIPSES.includes(String(key))) this.weak++; // key with no value
        continue;
      }
      if (!hasColon && !this.eof && !(c in QUOTES)) this.weak++;
      const value = this.parseGroupedNumber() ?? this.parseValue();
      if (value === MISSING) {
        if (this.eof) return out;
        this.weak++;
        continue;
      }
      if (value === SKIP) continue;
      setOwn(out, String(key), value);
    }
  }

  private parseArray(): unknown[] {
    const out: unknown[] = [];
    this.i++; // [
    for (;;) {
      this.skipWs();
      const c = this.peek();
      if (c === "" || c === "}") return out;
      if (c === "]") {
        this.i++;
        return out;
      }
      if (c === ",") {
        this.i++;
        continue;
      }
      if (c === ":") {
        this.i++;
        this.weak++;
        continue;
      }
      const value = this.parseValue();
      if (value === MISSING) return out;
      if (value === SKIP) continue;
      out.push(value);
    }
  }

  private parseBareKey(): Parsed {
    const start = this.i;
    while (!this.eof && !/[:,{}[\]\n"'`]/.test(this.peek()) && !this.atTokenComment(start)) {
      this.i++;
    }
    const key = this.s.slice(start, this.i).trim();
    if (key === "") {
      this.i = Math.max(this.i, start + 1); // skip an unexpected character rather than loop forever
      return MISSING;
    }
    return key;
  }

  private parseString(isKey = false): Parsed {
    const start = this.i;
    const text = this.readString(isKey);
    if (start < this.mark && this.mark < this.i) this.markInString = true;
    return text;
  }

  private readString(isKey: boolean): Parsed {
    const close = QUOTES[this.peek()] ?? '"';
    this.i++;
    this.strong++;
    let out = "";
    while (!this.eof) {
      const c = this.peek();
      if (c === "\\") {
        const next = this.peek(1);
        if (next === "") break;
        if (next === "u") {
          const hex = this.s.slice(this.i + 2, this.i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            if (this.i + 6 > this.s.length) break; // truncated escape
            out += "\\u";
            this.i += 2;
            continue;
          }
          out += String.fromCharCode(parseInt(hex, 16));
          this.i += 6;
          continue;
        }
        // `\d` in a regex or `C:\Users` is a backslash the model forgot to escape, not a stray one.
        out += ESCAPES[next] ?? (/[A-Za-z0-9]/.test(next) ? `\\${next}` : next);
        this.i += 2;
        continue;
      }
      if (c === close && (this.isStringEnd(close) || (isKey && WHITESPACE.has(this.peek(1))))) {
        this.i++;
        return out;
      }
      out += c;
      this.i++;
    }
    return out; // unterminated: keep what arrived
  }

  /** A quote only ends the string if what follows looks like JSON structure. */
  private isStringEnd(close: string): boolean {
    let j = this.i + 1;
    while (j < this.s.length && WHITESPACE.has(this.s[j] ?? "")) j++;
    if (this.s[j] === ",") return !this.isQuotedClause(j, close);
    if (this.s[j] === close && j > this.i + 1 && this.isQuotedKeyAhead(j, close)) return true;
    return this.isValueBoundary(this.i + 1, j);
  }

  private isQuotedKeyAhead(quotePos: number, close: string): boolean {
    for (let k = quotePos + 1; k < this.s.length; k++) {
      const ch = this.s[k];
      if (ch === "\n") return false;
      if (ch === "\\") {
        k++;
        continue;
      }
      if (ch === close) {
        k++;
        while (k < this.s.length && this.s[k] !== "\n" && WHITESPACE.has(this.s[k] ?? "")) k++;
        return this.s[k] === ":";
      }
    }
    return false;
  }

  private isValueBoundary(from: number, wsEnd?: number): boolean {
    let j = wsEnd ?? from;
    if (wsEnd === undefined) {
      while (j < this.s.length && WHITESPACE.has(this.s[j] ?? "")) j++;
    }
    const next = this.s[j] ?? "";
    return (
      next === "" ||
      VALUE_TERMINATORS.has(next) ||
      /\n/.test(this.s.slice(from, j)) ||
      isCommentAt(this.s, j)
    );
  }

  /**
   * `"He said "hi", then left"`: after the comma at `comma` come plain words
   * and then the real closing quote, followed by structure. Such a comma is
   * part of the string.
   */
  private isQuotedClause(comma: number, close: string): boolean {
    const clause = /^,[^\S\n]*([A-Za-z][^,:{}[\]\n"'`“”‘’]*)(.)/.exec(
      this.s.slice(comma, comma + 200),
    );
    if (clause?.[2] !== close || LITERALS.has((clause[1] ?? "").trim())) return false;
    return this.isValueBoundary(comma + clause[0].length);
  }

  private parseGroupedNumber(): number | undefined {
    GROUPED_NUMBER_RE.lastIndex = this.i;
    const raw = GROUPED_NUMBER_RE.exec(this.s)?.[0];
    if (raw === undefined) return undefined;
    this.i += raw.length;
    this.strong++;
    return Number(raw.replaceAll(",", ""));
  }

  private parseNumber(): Parsed {
    NUMBER_RE.lastIndex = this.i;
    const raw = NUMBER_RE.exec(this.s)?.[0] ?? "";
    const end = this.i + raw.length;
    NUMBER_TAIL_RE.lastIndex = end;
    const cutExponent = /[eE][-+]?$/.test(raw) && end < this.s.length;
    if (raw === "" || !/\d/.test(raw) || cutExponent || NUMBER_TAIL_RE.test(this.s)) {
      return this.parseWord();
    }
    this.i = end;
    this.strong++;
    const value = Number(raw.replace(/[eE][-+]?$/, ""));
    return Number.isFinite(value) ? value : null;
  }

  /** The colon in `10:30` or `user:42`, with no space on either side, belongs to the word. */
  private isInnerColon(start: number): boolean {
    return this.i > start && /[\p{L}\p{N}_]/u.test(this.peek(-1)) && /[\p{L}\p{N}_]/u.test(this.peek(1));
  }

  private parseWord(): Parsed {
    const start = this.i;
    while (!this.eof && !this.atTokenComment(start)) {
      if (this.s.startsWith("://", this.i)) {
        this.i += 3; // a URL, not a comment
      } else if (/[,{}[\]\n]/.test(this.peek()) || (this.peek() === ":" && !this.isInnerColon(start))) {
        break;
      } else {
        this.i++;
      }
    }
    const word = this.s.slice(start, this.i).trim();
    if (word === "") {
      this.i = Math.max(this.i, start + 1);
      return MISSING;
    }
    if (LITERALS.has(word)) {
      this.strong++;
      return LITERALS.get(word);
    }
    if (this.eof && [...LITERALS.keys(), ...ELLIPSES].some((lit) => lit.startsWith(word))) {
      return MISSING; // "tr" at the end of a stream is half of "true"
    }
    if (ELLIPSES.includes(word)) return SKIP;
    this.weak++;
    return word;
  }
}

export interface MendResult {
  /** The recovered value. */
  value: unknown;
  /** `false` if the input was already valid JSON. */
  repaired: boolean;
}

/** Recover a value from model output. Throws {@link JsonMendError} if there is none. */
export function mend(text: string): MendResult {
  if (typeof text !== "string") {
    throw new JsonMendError(`Expected a string, got ${typeof text}`);
  }
  try {
    return { value: JSON.parse(text), repaired: false };
  } catch {
    // fall through to the tolerant parser
  }
  const { value } = locate(text);
  if (value === MISSING || value === SKIP) {
    throw new JsonMendError(`No JSON value found in input: ${preview(text)}`);
  }
  return { value, repaired: true };
}

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat === "") return "(empty string)";
  return JSON.stringify(flat.length > 60 ? `${flat.slice(0, 57)}...` : flat);
}
