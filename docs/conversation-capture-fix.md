# ChatGPT and Claude conversation capture

The reported conversations are:

- https://chatgpt.com/c/6aeb39a8-b684-83ec-b919-08e6ae9a1210
- https://claude.ai/chat/195dacd3-c572-45b0-afb8-b712f11ec344

The original downloaded `chatgpt_암호화폐 ETF 후보 제시.jsonl` records:

> ChatGPT: Could not collect rich response sources: ChatGPT: Rich source group 2: Source popup titles unavailable.

The original downloaded `claude_20261104T151731.jsonl` records:

> Response is still generating. Please wait until it completes.

The generation guard remains in place. A completed Claude export was not obtained
from that run. The user's final instruction is "실제 실행은 내가 하면 되니 제대로
마무리만 지을 것." Live conversation execution is left to the user.

## Changes and limits

| Area | Behavior |
| --- | --- |
| ChatGPT mixed message wrappers | Collect configured message shapes together and avoid nested duplicates. |
| Attachment-only prompts | Keep a filename placeholder, including filename-labelled buttons without the library icon. Do not download user attachments. |
| Empty assistant turns | Keep explicit content containers and identified messages, while excluding heading-only scaffolds. |
| Rich source popups | Wait for nonempty source titles, rather than accepting empty mounted card shells. Keep exact ordered source-group matching and ambiguity warnings. |
| Generated file links | Read exposed same-origin HTTPS or blob download links with time and size bounds. Preserve UTF-8 text verbatim and other bytes as base64 with explicit encoding, MIME type and byte length. |
| Opaque generated file cards | Preserve ChatGPT filenames and emit warnings when no readable URL is exposed. Sandbox paths and external URLs are not translated into guessed private API endpoints. |
| Claude code files | Read non-Markdown generated file cards through their matching file viewer. Prefer readable download links, otherwise keep the displayed Code text with a warning that original download bytes were unavailable. Restore the original viewer and mode. |
| Claude Dashboard frames | Capture the current rendered view from the requested artifact's exact frame origin as static HTML, retaining resolved layout, SVG, canvas images and form values. Remove scripts and disable controls. Wait for loading to end and the capture to settle. |
| Downloaded HTML files | Keep original content rather than rewriting their image URLs during serialization. |

Dashboard capture preserves the currently displayed state; scripts and inactive
interactive views are not exported. Claude Docs still uses its title-matched
nested editor path. Uploaded files remain filename placeholders.

The attachment and generated-file regression fixtures exercise compatibility
with existing message attributes and accessible filenames. They are not an
exact saved DOM of the reported conversation. Passing them does not establish
that every live wrapper or opaque download mechanism is supported. In
particular, Excel cards without a readable download URL retain warnings rather
than claiming their workbook bytes were exported.

## Verification

Run from the project root:

```sh
npm test -- --exclude='tests/e2e/**' --maxWorkers=4 --minWorkers=1
node_modules/.bin/tsc --noEmit --resolveJsonModule
npm run validate:selectors
npm run build
```

The unit suite includes parser-to-JSONL binary round trips, exact Code text,
user-attachment download exclusion, popup title loading, static Dashboard frame
identity and serialization, viewer restoration, and unsupported-file warnings.
Browser E2E tests and fresh exports of the reported live conversations were not
run for this final verification. Reload the extension at `chrome://extensions/`
before checking the updated installed build.
