# Changelog

## [0.3.3] - 2026-12-27

### Fixed

- Unquoted dates, versions, times, phone numbers and similar values are kept whole: `{date: 2024-01-15}` gave `2024`, `{size: 10px}` gave `10`, `{n: 1_000}` gave `1`. They're strings now.
- `1,234` as an object value is `1234`. It was `1`.
- Unquoted URLs are kept whole. `{url: https://example.com, n: 1}` gave `{ url: "https" }` and lost everything after it on the line.
- An object with mostly unquoted values is no longer dropped in favor of a list or object inside it: `{status: done, owner: Ada, tags: ["a", "b"]}` gave `["a", "b"]`.
- A code fence inside a JSON string is no longer mistaken for the fence around the JSON.
- A backslash before a letter or digit that isn't a JSON escape is kept, so `"\d+"` and `"C:\Users"` keep theirs.

## [0.3.2] - 2026-12-07

### Fixed
- Fix inline fences inside JSON strings, non-JSON fence fallback, leading-comment brackets/scalars, missing commas before quoted keys, arbitrary-length numbers and signed Infinity/NaN, and PromiseLike/DeepPartial handling.

## [0.3.1] - 2026-11-25

### Fixed
- Fix variable-length backtick/tilde fences, prose/empty-fence misdetection, inline comments after bare words/keys, mismatched closing brackets in objects, and newline/comment boundaries after quoted clauses.

## 0.2.2

- No library changes. First release published from GitHub Actions with npm trusted publishing, so it carries a provenance attestation that links it to the exact commit and workflow that built it.

## [0.3.2] - 2026-12-07

### Fixed
- Fix inline fences inside JSON strings, non-JSON fence fallback, leading-comment brackets/scalars, missing commas before quoted keys, arbitrary-length numbers and signed Infinity/NaN, and PromiseLike/DeepPartial handling.

## [0.3.1] - 2026-11-25

### Fixed
- Fix variable-length backtick/tilde fences, prose/empty-fence misdetection, inline comments after bare words/keys, mismatched closing brackets in objects, and newline/comment boundaries after quoted clauses.

## 0.2.1

- Tagged on GitHub but never published to npm: the first trusted-publishing attempt was rejected. 0.2.2 is the same code.

## [0.3.2] - 2026-12-07

### Fixed
- Fix inline fences inside JSON strings, non-JSON fence fallback, leading-comment brackets/scalars, missing commas before quoted keys, arbitrary-length numbers and signed Infinity/NaN, and PromiseLike/DeepPartial handling.

## [0.3.1] - 2026-11-25

### Fixed
- Fix variable-length backtick/tilde fences, prose/empty-fence misdetection, inline comments after bare words/keys, mismatched closing brackets in objects, and newline/comment boundaries after quoted clauses.

## 0.2.0

- Finds the JSON even when the prose before it has its own brackets or braces (`<thinking>maybe {x}</thinking>`, `[note]`, checklists).
- When there are several code fences, prefers the one tagged `json`/`jsonc`/`json5`.
- Handles more sloppy output: unescaped quotes followed by a comma (`"He said "hi", then left"`), `...` / `?圳 placeholders, unquoted keys with spaces, and `#fff`-style values. `#` comments still work.
- New `parseWithSchemaAsync` and `safeParseWithSchemaAsync` for schemas with async refinements or transforms.
- `parsePartial<T>` now returns `DeepPartial<T> | undefined`, matching what a half-streamed value can actually look like.
- The "No JSON value found" error now quotes the start of the input.
- `extractJsonText` returns just the JSON span, not everything after it.

## [0.3.2] - 2026-12-07

### Fixed
- Fix inline fences inside JSON strings, non-JSON fence fallback, leading-comment brackets/scalars, missing commas before quoted keys, arbitrary-length numbers and signed Infinity/NaN, and PromiseLike/DeepPartial handling.

## [0.3.1] - 2026-11-25

### Fixed
- Fix variable-length backtick/tilde fences, prose/empty-fence misdetection, inline comments after bare words/keys, mismatched closing brackets in objects, and newline/comment boundaries after quoted clauses.

## 0.1.0

- First release.
