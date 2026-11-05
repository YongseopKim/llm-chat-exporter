# ChatGPT and Claude conversation capture

The reported conversations are:

- https://chatgpt.com/c/6aeb39a8-b684-83ec-b919-08e6ae9a1210
- https://claude.ai/chat/195dacd3-c572-45b0-afb8-b712f11ec344

## Original evidence

The downloaded `chatgpt_암호화폐 ETF 후보 제시.jsonl` records
`Source popup titles unavailable` and `no download URL is exposed` for its
generated files. Its attachment-only prompt now has a filename placeholder,
but its generated file records are missing.

The downloaded `claude_20261105T020819.jsonl` contains an error instead of a
conversation:

> Claude: could not read the Claude Docs document "크립토 ETF 백테스트 2024–2026". Open its document panel and export again.

The earlier `claude_20261104T151731.jsonl` reported:

> Response is still generating. Please wait until it completes.

The generation guard remains in place. The later frame failure is separate.
The Gemini export repeats `##### 말씀하신 내용 좋아 이제 백테스팅 진행` and
the prompt body. Surf includes a `User` avatar and
`unsupported external image origin` warnings for its own image CDN. These
files demonstrate failures but do not establish the exact live DOM that
produced each one.

## Current behavior

| Area | Behavior |
| --- | --- |
| ChatGPT message collection | Collect mixed message wrappers without nested duplicates. Keep attachment filename placeholders and explicit empty assistant messages. Never download user-uploaded attachment contents. |
| Rich source popups | Prefer ARIA-linked popups; otherwise require a unique newly opened dialog. Read full exact titles without depending on the old font-weight attribute. Keep complete ordered source-group matching and ambiguity warnings. |
| Generated files | Read exposed same-origin links, or use the matching native download control in MAIN. The page supplies its own request and emits the real URL or Blob. Never construct undocumented API endpoints. |
| File byte preservation | Preserve UTF-8 text, including BOMs, verbatim. Store other bytes as base64 with explicit encoding, MIME type and byte length. Preserve downloaded HTML without rewriting its images. |
| Download lifecycle | Keep Blob references across immediate object-URL revocation. Restore anchor/open/object-URL APIs and focus on success, failure and timeout. External signed URLs omit credentials and reject redirects. Apply bounded size and time limits. |
| Claude generated files | Download directly from the file card without requiring a Code/Preview viewer. Fall back to displayed Code text when necessary, labelled as rendered with a warning that original download bytes were unavailable. Restore the original viewer and mode. |
| Claude frames | Identify the exact artifact origin or its ancestor chain, including nested opaque frames. Do not require a fixed Dashboard title. Skip visible frame shells, script-only bootstraps and hidden support frames. Keep Docs editor title matching. |
| Dashboard preservation | Save the currently rendered view as static HTML with resolved layout, SVG, canvas images and form values. Remove scripts and disable controls. Scripts and inactive interactive views are not exported. |
| Gemini cleanup | Exclude accessibility summaries and response wrappers while preserving actual repeated prompt text and headings. |
| Surf images | Remove avatars outside prompt Markdown and preserve prompt images. Read `images.asksurf.ai` only for the Surf top-level conversation, without cookies or redirects. |

Unreadable files retain warnings rather than claiming to contain recovered
bytes. Source viewers remain a text fallback. The original Downloads files
are unchanged.

## Verification

Run from the project root:

```sh
npm test -- --exclude='tests/e2e/**' --maxWorkers=4 --minWorkers=1
node_modules/.bin/tsc --noEmit --resolveJsonModule
npm run validate:selectors
npm run build
```

Fixtures cover compatibility cases; they are not captured live DOM from the
failed run. Download unit tests use real Blob and Response bytes and check
success, timeout, asynchronous URLs, and cleanup. A browser fixture additionally
covers immediate object-URL revocation:

```sh
npm test -- tests/e2e/generated-download.test.ts --maxWorkers=1 --minWorkers=1
```

Test-only browser execution was blocked by the environment's
`memory-control: held: job lease is no longer active`. Native control of the
existing Chrome session remains usable for live inspection and export checks.
The installed extension was reloaded at `chrome://extensions/` and its version
was verified as `0.9.2` before the final live export below.


## Verification against the next live exports

The next Claude export includes `fetch_crypto.py`, its code ZIP and the static
dashboard. The exported ZIP/XLSX archives passed CRC checks, CSV parsed, and
Claude's Python source passed a syntax parse. Gemini's UI summary prefixes and
Surf's avatar markers and image warnings are absent from those exports.

The ChatGPT export now includes the workbook and CSV, but still reported a
missing-bytes error for its Python file and a source-title warning. Direct
inspection of the actual page established separate causes:

- The Python download endpoint returned HTTP 404. Its own preview says
  "이 파일을 불러오지 못했습니다". The missing-file marker remains, and the
  page-reader failure reason is preserved instead of being lost in transport.
- The SEC source's API item has `"title": null`. Its card is labelled
  `Open SEC`; visible card text combines the publisher and date. Missing API
  titles now use the exact source URL retained in that card's rendered
  declaration (`resetKey` children with `props.url`), without executing its
  callback. The nearest declaration must identify one URL already present in
  this answer's API candidates. Other entries still require full title or
  rendered URL evidence, complete ordered group matching and uniqueness.
  Publisher labels never become guessed URLs. No source navigation is needed.

These checks use the existing conversation and installed browser extension;
no user messages were sent and no source-file content was fabricated.

## Final live export

The agent reloaded the installed extension and triggered a new export in the
existing Chrome session. The result is
`~/Downloads/chatgpt_암호화폐 ETF 후보 제시 (2).jsonl`.
The source-title warning is gone. Both the SEC filing URL and the CoinDesk
methodology PDF URL are present in the answer's Markdown and its matching HTML
artifact. The workbook's archive CRC and the summary CSV's parsing and byte
length were verified against this new file.

The remaining warning identifies `crypto_etf_backtest_reproduce.py`, whose
original download returned HTTP 404 and whose own preview failed as described
above. No replacement source was invented. Reloading and re-exporting are
already complete; the user does not need to repeat those steps.
