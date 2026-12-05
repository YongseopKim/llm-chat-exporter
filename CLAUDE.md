# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**LLM Chat Exporter** is a Chrome Extension (Manifest V3) that exports conversations from ChatGPT, Claude, Gemini, and Grok web UIs to JSONL format. ChatGPT, Gemini, Grok and Perplexity are parsed from the DOM (ChatGPT rich source URLs are supplemented from the same conversation API); Claude is read from the conversation API claude.ai's own page loads (see "Claude Exports From The Conversation API"). No API keys, no third-party servers.

### Core Value Proposition
- **Context Preservation**: Captures conversations as they appear in the web UI, including service-optimized system prompts
- **Local-First**: All processing happens in the browser, no external server communication
- **Data Ownership**: Users own their conversation data permanently

### Project Status
🚀 Phase 7 Complete - Configuration-Driven Architecture with 388 passing tests

**Completed Phases**:
- ✅ Phase 0: Architecture & Planning
- ✅ Phase 1: DOM Selector Validation (2025-11-29)
- ✅ Phase 2: Extension Skeleton (2025-11-29)
- ✅ Phase 2.5: Test Environment Setup (2025-11-29)
- ✅ Phase 3: Core Utilities (2025-11-29)
- ✅ Phase 4: Platform Parsers (ChatGPT, Claude, Gemini) (2025-11-29)
- ✅ Phase 4D: Factory Integration (2025-11-29)
- ✅ Phase 5: Integration & Testing (2025-11-29)
- ✅ Phase 7: Configuration-Driven Architecture (2025-11-29)
- ⏳ Phase 6: Documentation & Deployment (optional)

## Version Up

Automatically bump versions when a task makes a clear bug fix, adds a feature, or makes a major structural change. Do not wait for a separate version-up request:

- Bug fix: **patch**
- New feature: **minor**
- Major structural or architectural change: **major**

When a task includes more than one category, use the highest level and bump once for that task. An explicit version or level requested by the user takes precedence. A standalone "version up" (버전 업) request defaults to patch.

1. `npm version <patch|minor|major> --no-git-tag-version` (updates `package.json` + `package-lock.json`)
2. Bump `"version"` in `manifest.json` by the same level (the version Chrome shows)
3. `npm install && npm run build && npm test`
4. Tell the user to reload the extension at `chrome://extensions/`

Note: `manifest.json` (0.x) and `package.json` (1.x) have separate version lines; bump each by the selected level. When the user names a version (e.g. 0.2.0), it is the `manifest.json` version; bump `package.json` by the same level (minor -> 1.1.0).

## Development Commands

### Build System

```bash
# Install dependencies
npm install

# Build extension (TypeScript → JavaScript via esbuild)
npm run build

# Run all tests (388 tests)
# The e2e tests start a Chrome with the extension loaded. It runs without a
# window, so it does not take the keyboard focus; E2E_HEADFUL=1 shows it.
npm test

# Validate selector configuration
npm run validate:selectors

# Run tests in watch mode
npm run test:watch

# Run tests with UI
npm run test:ui

# Run tests with coverage
npm run test:coverage

# Build in watch mode (auto-rebuild on changes)
npm run watch

# Load extension in Chrome
# 1. Navigate to chrome://extensions/
# 2. Enable "Developer mode"
# 3. Click "Load unpacked extension"
# 4. Select the project root directory
```

**Output**: `dist/background.js`, `dist/content.js`, `dist/gemini-visual-frame.js` (the one script declared in `manifest.json`; see "Gemini Interactive Visuals")

## Architecture Overview

### Strategy Pattern Implementation
The project uses Strategy Pattern to handle three different platforms (ChatGPT, Claude, Gemini), each with different DOM structures:

```
[User Shortcut Ctrl+Shift+E]
         ↓
[Background Script (Service Worker)]
  - Listens for keyboard shortcut
  - Checks current tab URL
  - Determines if supported site
  - Sends message to Content Script
         ↓
[Content Script]
  - Identifies platform from URL
  - Instantiates appropriate Parser
  - Executes scroll logic (full conversation loading)
  - Parses DOM → ParsedMessage[]
  - Converts HTML → Markdown
  - Serializes to JSONL
  - Returns result to Background
         ↓
[Parser Strategy Layer]
  ├─ ChatGPTParser
  ├─ ClaudeParser (no DOM: reads the page's conversation API)
  └─ GeminiParser (Shadow DOM handling)
```

### Key Design Patterns
- **Strategy Pattern**: Platform-specific parsers implement common `ChatParser` interface
- **Factory Pattern**: `ParserFactory` selects appropriate parser based on URL hostname
- **Adapter Pattern**: Turndown library wrapped for HTML→Markdown conversion

### File Structure (Implemented)
```
llm-chat-exporter/
├── manifest.json              # Extension config (Manifest V3)
├── config/
│   ├── selectors.json         # Centralized selector configuration
│   └── README.md              # Selector update guide
├── src/
│   ├── background.ts          # Service Worker (101 lines)
│   ├── utils/
│   │   └── background-utils.ts
│   └── content/
│       ├── index.ts           # Content Script entry point
│       ├── parsers/
│       │   ├── interface.ts   # ChatParser interface
│       │   ├── factory.ts     # ParserFactory
│       │   ├── base-parser.ts # BaseParser abstract class (280 lines)
│       │   ├── config-types.ts # TypeScript types for config
│       │   ├── config-loader.ts # Configuration loader singleton
│       │   ├── chatgpt.ts     # ChatGPTParser (31 lines, extends BaseParser)
│       │   ├── claude.ts      # ClaudeParser (conversation API; does not extend BaseParser)
│       │   └── gemini.ts      # GeminiParser (36 lines, extends BaseParser)
│       ├── scroller.ts        # Scroll utility
│       ├── serializer.ts      # JSONL builder
│       └── converter.ts       # HTML→Markdown with Turndown
├── scripts/
│   └── validate-selectors.js  # CLI selector validation
├── tests/
│   ├── unit/                  # 14 test files
│   └── e2e/                   # E2E tests
├── dist/                      # Compiled output (esbuild)
│   ├── background.js
│   └── content.js
└── node_modules/
```

**Test Stats**: 388 tests passing (includes Mermaid compatibility tests)

## Parser Interface Contract

Every platform parser must implement:

```typescript
interface ChatParser {
  canHandle(hostname: string): boolean;           // Platform identification
  loadAllMessages(): Promise<void>;                // DOM virtualization handling
  getMessageNodes(): HTMLElement[];                // Collect message DOM nodes
  parseNode(node: HTMLElement): ParsedMessage;     // Extract role + content HTML
  isGenerating(): boolean;                         // Check if response in progress
}

interface ParsedMessage {
  role: 'user' | 'assistant';
  contentHtml: string;
  timestamp?: string;
}
```

## Output Schema

JSONL format with metadata line followed by message lines:

```jsonl
{"_meta":true,"platform":"chatgpt","url":"https://chatgpt.com/c/...","exported_at":"2025-11-29T10:00:00Z"}
{"role":"user","content":"Hello","timestamp":"2025-11-29T10:00:05Z"}
{"role":"assistant","content":"Hi there! How can I help?","timestamp":"2025-11-29T10:00:10Z"}
```

### Metadata (First Line)
- `_meta`: Always `true` (identifies this as metadata line)
- `platform`: `"chatgpt"` | `"claude"` | `"gemini"`
- `url`: Full conversation page URL
- `exported_at`: ISO 8601 timestamp when export was performed

### Message Fields (Lines 2+)
- `role`: `"user"` | `"assistant"` (normalized across platforms)
- `content`: Markdown-converted message body
- `timestamp`: ISO 8601 datetime (message time or export time if unavailable)

## Critical Technical Challenges

### 1. DOM Virtualization
**Problem**: ChatGPT unmounts messages outside the viewport in long conversations.
**Solution**: Walk the scroll container upward, snapshot mounted messages at every step (`onStep`), merge by turn identity.

### 2. Unstable Selectors (Solved in Phase 7)
**Problem**: All three platforms use CSS modules with obfuscated class names that change frequently.
**Solution**: Configuration-Driven Architecture
- All selectors externalized to `config/selectors.json`
- Update time reduced from 30-60 minutes to 5-10 minutes
- No TypeScript recompilation needed for selector changes
- Validation via `npm run validate:selectors`

**Selector Strategies by Platform**:
- **ChatGPT**: Attribute strategy (`data-message-author-role`, `data-turn`)
- **Claude**: None - not parsed from the DOM
- **Gemini**: Tag name strategy (`user-query`, `model-response`)

### 3. Claude (Solved by leaving the DOM)
Virtualized rows, a paginated "Load earlier messages" button, thinking/tool steps told apart only by inline styles, artifacts in a separate panel, citations hidden in hover popups: see "Claude Exports From The Conversation API" below. From the API response:
- **Branch**: walk `current_leaf_message_uuid` back through `parent_message_uuid`
- **Body**: `text` blocks; `thinking`, `tool_use`, `tool_result` are skipped, except the two tools the page shows (see "Answers Keep What The Page Shows Outside The Text")
- **Citations**: ` [n]` after each cited span (`end_index`), `[n]: url "title"` definitions under the turn
- **Artifacts**: `[Artifact: title]` inline; the latest artifact is rebuilt by replaying its `create`/`update`/`rewrite` commands into the `_artifact` line
- **Visualizations**: `[Artifact: title.html]` with a static HTML capture of the displayed widget. An unreadable widget keeps `[Visualization unavailable: title]` and emits a metadata warning. Visualization help calls are skipped. Focus the history pagination control before clicking it, because Claude mounts adjacent virtualized ranges on focus. Restore focus and scroll positions afterwards.

### 4. Silent Partial Exports
**Problem**: A selector that stops matching a message body exports an empty or truncated message with no error.
**Solution**: Every export is checked against the page and the result carries `warnings` (meta line + notification titled "Exported with warnings"):
- DOM parsers: a message (200+ characters) whose export holds under half of its element's text
  - The element's text leaves out what the export drops on purpose (`pageText`). Gemini: thinking (`model-thoughts`, `spark-thinking-steps`) and screen reader labels; on 2026-12-01 an answer's thinking was 982 of its 1,314 characters and set off the warning although the body was complete.
- Claude: the page's `aria-setsize` above the exported message count. It counts only the history loaded so far (32 on a 135-message conversation, 2026-12-05), so a smaller number is not a loss

### 5. Gemini Shadow DOM
**Problem**: Gemini may use Web Components with Shadow DOM, making standard `querySelector` fail.
**Solution**: Implement recursive `queryShadowSelector()` utility.

### 6. Generating Responses
**Problem**: Exporting incomplete responses during generation.
**Solution**: Check for "Stop generating" button existence before export, throw error if generating.

### 7. Mermaid Diagram Rendering (Solved)
**Problem**: Browser extensions that render Mermaid diagrams replace `<pre><code class="language-mermaid">` with `<svg>`, losing the original source code.
**Solution**: `converter.ts` removes rendered elements while preserving original source:
```typescript
// In cleanCodeBlockHtml():
doc.querySelectorAll('.mpr-rendered').forEach((el) => el.remove());
doc.querySelectorAll('.mpr-toggle').forEach((el) => el.remove());
doc.querySelectorAll('svg').forEach((el) => el.remove());
```

**Companion Extension**: [Mermaid Preserving Renderer](https://github.com/YongseopKim/llm-chat-mermaid-renderer)
- Renders Mermaid diagrams while keeping original source hidden in DOM
- Structure: `.mpr-container` > `.mpr-source` (hidden original) + `.mpr-rendered` (SVG)
- LLM Chat Exporter extracts from `.mpr-source`, ignores rendered SVG

**Grok Mermaid Handling**: Grok renders Mermaid natively, but provides a "원본 보기" (View Source) button. GrokParser automatically clicks this button during export to convert SVG back to source code.

## Development Phases

### Phase 1: DOM Selector Validation ✅ COMPLETE (2025-11-29)
**Completion Criteria**: Successfully extract 10+ messages from each platform using console scripts.
- ✅ ChatGPT: 12 messages extracted
- ✅ Claude: 11 messages extracted
- ✅ Gemini: 12 messages extracted

### Phase 2: Extension Skeleton ✅ COMPLETE (2025-11-29)
- ✅ Shortcut → Background → Content Script message flow implemented
- ✅ Dummy JSONL download working

### Phase 3: Core Utilities ✅ COMPLETE (2025-11-29)
- ✅ Parser interface definition (ChatParser, ParsedMessage)
- ✅ Simplified scroller (timeout-based fallback)
- ✅ Turndown integration with custom rules
- ✅ JSONL serialization
- ✅ 82 tests passing

### Phase 4: Platform Parsers ✅ COMPLETE (2025-11-29)
- ✅ **ChatGPTParser**: Fallback selector chain (25 tests)
- ✅ **ClaudeParser**: Hybrid selectors + streaming detection (25 tests) + Edge cases (6 tests)
- ✅ **GeminiParser**: Custom element handling (25 tests)
- ✅ **Factory Integration**: 4 tests
- ✅ 162 total tests passing initially

### Phase 5: Integration & Edge Cases ✅ COMPLETE (2025-11-29)
- ✅ End-to-end testing integration ready
- ✅ Error handling (unsupported sites, generating responses, empty conversations)
- ✅ Chrome notifications system integrated
- ✅ Title functionality removed (unreliable DOM selectors across platforms)
- ✅ 156 tests passing
- ⏸️ Long conversation testing (100+ messages) - manual testing by user
- ⏸️ Rich content testing - manual testing by user

## Testing Strategy

**Pre-implementation validation** (Phase 1):
```javascript
// In browser console on ChatGPT/Claude/Gemini
const messages = document.querySelectorAll('[data-message-author-role]');
console.log('Message count:', messages.length);
console.log('First role:', messages[0]?.getAttribute('data-message-author-role'));
console.log('Content:', messages[0]?.querySelector('.markdown')?.textContent);
```

**Integration testing**:
- Test with conversations of varying lengths (short, medium, 100+)
- Test with rich content (code blocks in multiple languages, tables, nested lists)
- Test during response generation (should gracefully error)
- Test on empty conversations

**Current Test Coverage**:
- 388 tests passing across 20 test files
- Unit tests: Background utils (16), Content (6), Parsers (108 including Grok), Converter (33 including Mermaid), Utilities (48), ConfigLoader (16), BaseParser (31)
- E2E tests: Extension flow (6), Integration (2)
- Coverage: Core utilities 100%, Parsers 95%+, Config system 100%, Mermaid handling 100%

## Important Constraints

- Use only the existing OpenAI Chrome plugin for live-site checks and export
  verification in the user's signed-in Google Chrome tabs. Follow the installed
  plugin version's documentation for its browser client. If the connection
  fails, diagnose and retry through the same plugin until it works or a
  specific blocker requires user action. Report that blocker and resume after
  it is cleared. Switching browser-control methods, installing a new connector,
  or enabling remote debugging requires the user's explicit approval.
- Native Chrome window inspection and automation are prohibited, including
  read-only access to window titles, screenshots, and accessibility trees
  through desktop-wide or native-app tools.
- Automated E2E tests use the project's configured Puppeteer runner with its
  default headless setting.
- **Browser**: Chrome desktop only (Manifest V3)
- **Platforms**: `chatgpt.com`, `claude.ai`, `gemini.google.com`, `grok.com`
- **Scope**: Single conversation per export (no batch/history export)
- **Privacy**: Requests go to the chat site itself (Claude's conversation and project APIs, Grok's project file API, same-origin images), with the user's own session, plus the signed storage URL Grok's API returns for a project file, fetched without cookies. Image CDN reads go to images.openai.com for ChatGPT and assets.grok.com for Grok. Grok CDN requests use its existing session; ChatGPT CDN requests omit cookies. Claude visualization captures read already displayed claudemcpcontent.com frames locally, and Gemini visual captures the already displayed `*.scf.usercontent.goog` frame.
- **Images**: Embed same-origin images, images.openai.com ChatGPT images and assets.grok.com Grok images as data URIs in message Markdown and HTML artifacts, up to 5 MiB per image. Retain failed or unsupported URLs with metadata warnings. Only the corresponding provider's top-level page may request its CDN. If the Grok CDN rejects an extension request, retry in MAIN only while that exact image remains mounted in the Grok conversation.
- **Timestamps**: Claude has real message times; DOM platforms fall back to export time
- **Title**: Not extracted (removed in Phase 5 - unstable selectors across platforms)
- **Mermaid on Grok**: Auto-converts via "원본 보기" button click during export

## Important Design Decisions

### Title Extraction (Removed in Phase 5)
**Decision**: Do not extract conversation titles
**Rationale**:
- Platform-specific title selectors are highly unstable (UI changes frequently)
- Generic `h1` selector produces incorrect results (e.g., Gemini sidebar "최근")
- Best-effort approach still lacks reliability
- Title is non-essential metadata for core export functionality
- Better to have no field than unreliable data

### Notification System (Added in Phase 5)
**Decision**: Use Chrome Notifications API for user feedback
**Implementation**:
- Success: Shows message count and filename
- Error: User-friendly messages + detailed error file download
- Unsupported site: Clear warning about supported platforms
- Empty conversation: Validation prevents empty exports

### Empty Assistant Messages Are Kept (2026-07-19)
**Decision**: Export empty assistant messages as `{"role":"assistant","content":""}` rather than skipping them
**Rationale**:
- An empty assistant turn is a real thing that happened in the conversation (interrupted or failed generation), not a parser failure
- Verified against a real export: Claude's UI itself showed only a status line with no body for that turn, so the empty content is faithful
- The export is a record of the conversation as it exists, so filtering would hide information the user may care about

**Do not "fix" this**: seeing `content: ""` in a JSONL is expected and does not by itself indicate a parsing bug.

### Pasted Prompts And File Attachments

File attachments keep `[File: <name>]` in the message. When the service turned a pasted prompt into a file, also keep its full text in that user message, including whitespace. Use a warning when the pasted text cannot be read.

ChatGPT renders only the paste's file card in the conversation. In the file viewer, the associated `data-tab-id` identifies the file by user turn, file position and title. Its namespace can be `chatgpt-file:local-chatgpt:` or `chatgpt-file:<current conversation ID>:` (the persisted form was observed in `커리어 설계` on 2026-12-05). Match the exact card identity and current conversation. The viewer's `.whitespace-pre-wrap.select-text` was a single text node. On 2026-12-03 both such nodes in `커리어 설계` had the same SHA-256 as their native TXT downloads. Capture each from its visible card while the turn is mounted.

ChatGPT history collection must settle at the beginning before exporting. The previous default cap of 150 scroll steps truncated `커리어 설계`. The walk now uses a time guard instead of a default step count; ChatGPT aborts an incomplete walk instead of saving a partial conversation as a successful export. Uploaded-file citation popups preserve their displayed filename and line or page range without inventing a web URL. Reacquire generated-file controls within the same turn before each download because earlier downloads can replace the remaining cards.

Only one export may manipulate a tab at a time, including across injected builds. On 2026-12-05 the Chrome console showed two export starts before either finished; the resulting files reported `Another generated file is being read` and omitted messages. Refuse a duplicate request without downloading an error file. Notify when an export starts so a long-running capture is distinguishable from an ignored shortcut. Rich `Open <filename>` links are navigation controls, not additional downloadable file cards.

Claude returns the pasted prompt in `attachments[].extracted_content` on the conversation response. The three pasted prompts measured on 2026-12-03 had `file_name: ""` and `file_type: "txt"`. The file thumbnails in the conversation show only the beginning of the text.

### Claude Exports From The Conversation API (2026-09-24)
**Decision**: `ClaudeParser` reads `GET /api/organizations/<org>/chat_conversations/<id>?tree=True&rendering_mode=messages&render_all_tools=true` instead of parsing the DOM. The org comes from the `lastActiveOrg` cookie, else from `/api/organizations`.
**Rationale**:
- The DOM parser grew to 1,065 lines, 11 of its 20 commits were fixes, and every failure was silent. On 2026-09-24 an app-shell style (`--desktop-top-bar-row-height: 0px`) made the collapsed-block check drop every assistant turn: seven live conversations exported all assistant turns as `""`, and multi-paragraph prompts kept only their first paragraph.
- The API returns the exact branch the page shows, as the Markdown Claude wrote, with message times, title and project - nothing to scroll, wait for, or infer from styles. Verified on those seven conversations: message counts matched the page and every body was complete.
- It is the same request the page makes, to claude.ai, with the user's session: nothing leaves the browser.
- A failed request throws (`Claude: could not load this conversation (HTTP n)`) rather than exporting a partial page. There is no DOM fallback for conversation messages. If the API does not carry artifact source commands, the latest visible Markdown document card is opened and its document panel is exported as `_artifact` with `version: "rendered"` and a metadata warning. This artifact-only fallback never substitutes DOM message parsing for the conversation API.

**Unverified against a live conversation** (no example available on 2026-09-24): the `artifacts` tool input (`id`, `command`, `title`, `content`, `old_str`, `new_str`) and attachment `file_name` for pasted text. Check these first if an artifact or attachment exports wrongly.

**Visualization tool name** (measured 2026-11-30): the API names the call `mcp__visualize__show_widget` (inputs `title`, `widget_code`, `loading_messages`), not the older `visualize:show_widget`; `mcp__visualize__read_me` draws nothing. Checking only for a `visualize` prefix dropped the widget with no marker and no warning. The frame title is still `visualize: <Title Words>`. `isVisualizationCall` accepts both names. On the same day the capture of that widget failed although it was displayed, with `proxy frames 2, URL matches 0, handshakes 0, #vis-container 2`. The frame `src` carries a query string (`stable-origin`, `connect-src`, `resource-src`, `keep`), and on Chrome the proxy page ("MCP-UI Proxy") deletes `keep` and `uniq` from its own address with `history.replaceState`: the frame's location (434 characters) no longer equalled the `src` (441). The widget document it writes into its child frame is on the same origin and path (2 proxy frames were counted for the one widget, whose frame has a single child). Frames are therefore matched by the proxy's origin and path, never by the whole address; the handshake still picks the one widget. The iframe also shows an empty `sandbox` attribute, yet its messages arrive from the proxy's own origin. The widget frame mounts only once its placeholder ("Connecting to visualize...") has been scrolled into view. A failed capture names the step that never happened (`proxy frames`, `handshakes`, `#vis-container`).

**Citations missing from the API** (measured 2026-11-30): the page now loads a conversation over a Connect RPC (`/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/StreamTimeline`, binary protobuf). Its message objects hold `citations` with `start_index`, `end_index`, `url` and `title`, but the REST endpoint above returned `citations: []` for the same blocks: 0 against the page's 17, 28 and 6 on three answers. Every text block carries `citations_grouping_mode: "paragraph_end"` whether or not it has sources, so it is not a signal. When an answer that used WebSearch or WebFetch has no citations, the parser asks the background worker (`READ_CLAUDE_CITATIONS`) to read the page's own message objects in MAIN (`src/claude-page-citations.ts`): each answer's `[data-is-streaming]` element reaches its message as the `first` prop about 20 fibers up. Only text and citation spans, URLs and titles cross the boundary, and a block takes the page's citations only when its text is identical to the API's. Measured on that conversation, the reader returned all 51.

**Rows the page has not mounted** (measured 2026-11-30): an export from the user's own tab lost the first answer's 17 citations, kept the other two answers' and warned about message 2. That tab's DOM was not captured; reading a newly loaded page while only its last three rows were mounted gave the same result. The page mounts rows as it goes: reloading that conversation, rows 4 to 6 of 6 (`[role="article"][aria-setsize][aria-posinset]`) were mounted 893 ms after navigation and all six at 2,127 ms, and an answer's own props exist only while its row is mounted. The list component above the rows (10 fibers above a row, a function component with `renderMessage`, `estimateSize`, `keepMountedIndexes`) holds every row from the start in `messageChainData[n]`: `{ chain: { messages: [message], isChain, mergedContent, ... }, lastMessage, ... }`. The reader takes the answers from that array as well, by shape and not by prop name: a message in an entry, or in an array one object further in. The built function, run in that page while only rows 4 to 6 were mounted, returned all three answers (28, 6 and 17 citations) in under 2 ms. Not observed: a row holding several messages (`isChain` was false on all six), and a conversation long enough that the list itself pages (`olderRows.requestOlder`). An answer the page does not hold at all keeps the metadata warning.

**Answers that cited nothing** (measured 2026-12-01 on `claude.ai/chat/642ff8f0-8792-4750-850d-fbea32ca34de`): the sixth message searched and read 12 pages but cited none of them; the page's own message object held 0 citations and its body had no source links, yet the export warned that its sources were missing. An answer the page holds with the same text blocks and no citations is no longer reported.

### ChatGPT and Grok Preserve History and Sources (2026-09-29)

ChatGPT's current conversation scroller uses `flex-direction: column-reverse`: the bottom is `scrollTop = 0`, and older history is at negative positions. Wait for the "Loading earlier messages" status to finish before declaring the beginning reached. A history request that exceeds the timeout fails the export; reaching the scroll-step limit produces a metadata warning.

Both ChatGPT and Grok must snapshot mounted messages at each scroll stop, before virtualization removes them. Merge Grok windows by response ID or `data-plane-row`, never by body text: repeated messages are distinct turns. Grok must also visit the newest window before walking upward, because export can begin at the top or middle. If a source drawer replaces the scroller, reacquire the connected conversation scroller and continue; never treat the detached element as a completed walk.

Grok's source drawer has one section per agent step. Steps other than web searches ("명령 실행함", "파일 작성함") have no links: read each section once it renders, whatever it holds. On 2026-10-03 waiting for a link in every section timed out on the first step and dropped all 45 sources. The button counts search-result cards, including repeated URLs within a section; count each card once despite its title and domain anchors, while exporting each URL once. A different collected count produces a metadata warning. Current collapsed sections have `aria-expanded` but acquire `aria-controls` only after opening; wait for that attribute and the rendered panel after clicking.

ChatGPT's `+N` citation badge exposes additional URLs only in its hover tooltip. Collect each tooltip page while the original message is mounted, then write readable source links into its detached snapshot. Grok's collapsed source drawer exposes search-result links; append them under "Search sources" without exporting thinking. Retry transient ChatGPT tooltip failures and read the current popup DOM after each page change. Cache only complete citation groups; a failed group gets a bounded retry in a later mounted window, and metadata warnings include only groups still unresolved after the walk. Persistent source UI failures must produce metadata warnings while preserving the visible body and links. Markdown table cells must convert their inner HTML, because `textContent` discards source URLs.

### Typed Prompts Keep Their Text (2026-10-03)

ChatGPT shows a typed prompt unrendered in `.whitespace-pre-wrap`, splitting out only fenced code blocks. Its line breaks and Markdown characters are the prompt: `ChatGPTParser` wraps the body in `data-export-verbatim`, and the converter keeps its text as written and writes each code block back as a fence. Measured on 2026-10-03: a prompt's text held 670 line breaks, the export kept 87, and 26,801 characters after its code block became one escaped line. A rich pasted prompt (`.markdown`) converts as usual.

Grok renders a prompt's Markdown but keeps a paragraph's line breaks with `white-space: pre-wrap` and shows a typed `## Title` line as text. The snapshot marks elements whose live style keeps line breaks (`data-export-line-breaks`, see `line-breaks.ts`), and turns a prompt paragraph starting with `#{1,6} ` back into that heading, so the export reads `## Title`, not `\## Title`.

### Answers Keep What The Page Shows Outside The Text (2026-10-03)

Measured on the 2026-10-03 conversations; each was missing from their exports:
- **Claude AskUserQuestion**: the question and the option the user picked are a turn inside the assistant message. Exported where asked as `[Question: q]`, `- label: description` per option, and `[User answer: a]`. The answer is read from the result text `"<question>"="<answer>"`; if it cannot be picked out, the result text is kept as written.
- **Claude project files**: `Projects` with `method: "project_write"` and `present_to_user: true` shows a file card after the answer. The text is only in the project: `GET /api/organizations/<org>/projects/<project>/docs/<doc_uuid>` (doc_uuid from the tool result). Exported as `[Artifact: <path>]` after the answer's text and an `_artifact` line with `version: "file"`. Writes without `present_to_user` are working files and are not exported.
- **Grok file cards**: `[role=button]` labelled with the file name, holding an icon, name, size and a download button. The icon was inlined as 26 KB of base64 and the labels read as answer text. Replaced with `[Artifact: <name>]`; the file comes from `GET /rest/workspaces/<project>/files?recursive=true` (name to path), `GET /rest/workspaces/<project>/files/content?path=<path>` (`signedUrl`, `size`), then the signed URL without cookies. A download whose byte length differs from `size` is rejected.

Project files are read as stored at export time, so a later overwrite is what gets exported. An unreadable file keeps its marker and adds a metadata warning; the messages are complete without it. `Conversation.artifacts` holds every document, and each becomes one `_artifact` line after the messages.

**Do not "fix" this**: `[Question: ...]`/`[User answer: ...]` inside an assistant message, and several `_artifact` lines, are the expected output.

### ChatGPT Code Blocks Preserve Exact Whitespace (2026-09-29)

Current ChatGPT marks code-block divs with `data-markdown-copy="code-block"`, without a `pre` element. Normalize these wrappers to `pre/code` and discard their copy toolbar before Markdown conversion. Read the original code text when writing fences, preserving indentation, blank lines and literal Markdown. The fence must be longer than any embedded backtick run.

Verify each code block against the original DOM text, including whitespace, through JSONL serialization. Alphanumeric normalization checks cannot detect lost line breaks and must not establish format completeness.

### Deep Research and Surf (2026-10-02)

ChatGPT research runs in a cross-origin app frame that hosts an about:blank report frame. The background worker reads it through `chrome.scripting.executeScript`; the app can read its own child document. Attach the report to the assistant turn identified by its containing `data-turn-key`, preserve it across virtualization windows, and fail explicitly on missing report content. The manifest grants the app's `*.web-sandbox.oaiusercontent.com` origin, without using `<all_urls>`.

Gemini completed research cards open `deep-research-immersive-panel`; the report is outside `model-response`. Read its Markdown body and source links, associate it with the clicked card, and restore the original panel state. Inline KaTeX may store its source in `data-math` without a MathML annotation; preserve that source during conversion.

Claude's API artifact body can be complete while omitting the document's rendered citation URLs. Check the Markdown panel whose card title matches the reconstructed artifact, even when its API content is nonempty. Append missing URLs under "Research sources" while preserving the original API body and version. Do not use another artifact's panel; failed source verification must produce a metadata warning. The original downloaded example and measured comparison are recorded in `docs/research-surf-export-plan.md`.

Claude Docs uses `frame-card-open` and `/code/artifact/<id>`, rather than `artifact-card-open` and `#markdown-artifact`. Its `.ProseMirror[role="textbox"]` body is rendered at runtime inside a sandboxed srcdoc iframe under `<id>.frame.claudeusercontent.com`; on 2026-12-05 that frame was `<id>.docs.frame.claudeusercontent.com/_f/<n>/` (still one child frame, inside the panel's `claude.ai/code/artifact/<id>` frame), and with only the old host accepted 9 of a conversation's 13 documents failed as unreadable (the other 4 as "the document card is unavailable", cause not determined). Both hosts are accepted. With both accepted (0.10.23), 8 exported, the tabbed one failed ("could not read the tabs"), and the same 4 were missing with no warning. Its tab control is now a `[data-testid="frame-page-control-rail"]` button ("<tab>, Tabs", `aria-haspopup="dialog"`) in the claude.ai page, while its list (checkmarked tab names, "New tab...", "Show on page") opens inside the docs frame; the URL fragment holds the selected tab's id. Since 0.10.24 the documents are listed once, as IDs, from the page's cards and from the conversation API (each `*Claude_Docs__batch` result that made one holds `"created":{..."minted":"<uuid>"...}`, its call names it in `container.create.name`); each card is looked up by ID when its turn comes, and every listed document is exported or warned about. A unit test reproduces one way the 4 could vanish (a card element reused for an already exported document); whether that is what happened in the user's tab is not established. The 0.10.24 export from the user's tab (14:41 KST) accounted for all 13: 8 exported, among them the tabbed one with its three tabs (nine sentences checked against the Claude Docs original, all present; why it read this time and not before is not known), and 5 warned "the document card is unavailable". Those 5 are the five whose titles first appear in messages 2, 2, 12, 12 and 25 of 135; the 8 first appear at 37 or later. That points at cards in history the page had not mounted or loaded (inferred from positions, not observed in that tab). Read it through the background worker's `chrome.scripting.executeScript`, matching both the editor's parent origin and its title. The srcdoc attribute itself contains only the editor bootstrap, so parsing that attribute does not recover the document. Missing document content must fail the export. Preserve the original panel state and record the artifact as `version: "rendered"` with the existing metadata warning.

Surf uses `#surf-root .justify-start` for prompts and `[data-markdown-renderer]` for answers. Exclude renderers nested inside a user prompt. File tiles use their full `title` as `[File: name]`; preserve report tables and links while dropping controls.

See `docs/research-surf-export-plan.md` for original observations, verification results, and live-download limitations.

### Configuration-Driven Architecture (Phase 7)
**Decision**: Externalize all DOM selectors to JSON configuration
**Benefits**:
- Selector update time: 30-60 min → 5-10 min (73% reduction)
- Parser code: 763 lines → 105 lines (86% reduction)
- No TypeScript recompilation for selector changes
- Automated validation via `npm run validate:selectors`

**Key Components**:
- `config/selectors.json`: Central selector configuration
- `BaseParser`: Abstract class with shared parsing logic
- `ConfigLoader`: Singleton for configuration access
- Role strategies: attribute (ChatGPT), tagname (Gemini), sibling-button (Grok), combined-selector (Perplexity)

**Updating Selectors**:
1. Edit `config/selectors.json`
2. Run `npm run validate:selectors`
3. Run `npm test`
4. Manual browser test

## Known Risks

1. **DOM Structure Changes**: All three services update frontends frequently
   - Mitigation: Stable selector strategy + modular parser isolation
2. **Server-Side Pagination**: Services might not load full history via scroll
   - Fallback: Warn user or limit to currently loaded messages
3. **Shadow DOM/Canvas Rendering**: DOM parsing becomes impossible
   - No mitigation available (fundamental limitation)

## Additional Documentation

- `README.md`: User-facing project overview and feature documentation
- `DESIGN.md`: Detailed architecture, implementation patterns, risk mitigation strategies
- `PLAN.md`: Phase-by-phase development roadmap with task breakdown
- `config/README.md`: Selector update guide and configuration reference
- `docs/by_*.md`: Design proposals from different AI assistants (reference material)

## User Instructions

When implementing features:
1. **Always test first**: User preference is to reproduce issues with tests before fixing
2. **Validate selectors**: Before implementing parsers, validate all DOM selectors in browser console
3. **Preserve modularity**: Keep platform parsers completely isolated from each other
4. **Minimize dependencies**: Vanilla JavaScript/TypeScript preferred
5. **Stable selectors first**: Always prioritize data attributes and ARIA over class names

### ChatGPT Component-Rendered Answers (2026-10-09)

The conversation `6ac89493-99fc-83e8-8f45-e3cc2011c4ae` renders the entire answer
inside `[data-dil-message-id]`, within the existing assistant Markdown wrapper.
`data-d-default-strong` marks emphasis; checkbox buttons use `aria-checked` and a
sibling label. Normalize these only in ChatGPT rich answers. Code language can
live in the excluded toolbar rather than on `code`.

Diagrams combine HTML boxes, rows, grids and SVG icons. Preserve SVG icons as
inline data images in Markdown, and capture each complete rich answer as a
standalone HTML `_artifact` with resolved layout styles before detaching the
virtualized snapshot. Its `[Artifact: chatgpt-answer-<message-id>.html]` marker
links the readable message to the layout capture. Never infer arrow direction
from an unfamiliar SVG path. Remove copy controls and citation favicons.

Rich citation badges are popover buttons rather than anchors; their popup
source cards are also buttons with no URL attributes. Read this conversation's
API source component results at
`mapping[messageId].message.metadata.model_dil_v2.appData.opGenui.componentResults`.
Only `state.items` with HTTP(S) source URLs are candidates. Match each popup's
complete ordered title list to a unique URL group before writing links. If an
API title is null, read the exact URL from that card's rendered declaration
instead; verify it against this answer's API candidates and the complete group.
Never assume API object order matches badge order or collect unrelated search
results. Preserve
visible anchors directly. Ambiguous or missing groups must emit metadata
warnings, retain successful groups, and receive bounded retries.

The source reader runs in MAIN through the existing scripting permission,
shares one API read across the mounted answers in each scroll window, uses the
current same-origin session only in memory, and returns only source
titles, URLs and warnings. Do not export session tokens, raw API responses, or
generated component code; do not execute that code. No source card clicks,
external tabs, extra host permissions or permanent page hooks are required.
Native card render boundaries retain a declarative tree at
`memoizedProps.resetKey`; nested `children` nodes carry the original source in
`props.url`. Read only a unique URL from the nearest such boundary, constrained
to the current answer's API URLs. Do not execute callbacks, inspect component
code, or guess URLs from publisher labels.


### ChatGPT Answers Drawn Empty At A Scroll Stop (2026-12-01)

Measured on `chatgpt.com/c/6b0d8982-8850-83ec-bf01-c453089ada19` after two
follow-up questions: the export 0.10.9 made from the user's tab kept only
`[Artifact: chatgpt-answer-c0dddd98-....html]` for the first answer (68
characters, where the 0.10.8 export had 21,802), its layout capture shrank
from 553,486 to 1,368 characters, and there was no warning. Walking the live
page upward the way the export does, one stop had turns 1 and 2 mounted with
an empty `[data-dil-message-id]` (no children, height 0). The snapshot taken
there replaced the full one taken earlier, and the characters-on-the-page
check compared the export with that same empty snapshot.

A turn cannot change during an export (export is refused while an answer is
generating), so a snapshot replaces the kept one only when its live turn holds
at least as much text, screen reader labels left out. A shorter one changes
nothing: not the snapshot, its layout capture, file reads or sources. An
answer whose element was empty at every stop gets a metadata warning naming
the message. Not determined: why the third message of that export (an
attached file) came out as `""` instead of `[File: ...]`; the user's tab DOM
was not captured.

### ChatGPT Writing Blocks And Doubled Emphasis (2026-11-30)

Measured on conversation `6b0d3a34` (three component-rendered answers). The
page nests turns as `[data-rail-chat-transcript]` > `[data-virtualized-turn]` >
`[data-turn-key]`, which the parser already read.

- A writing block (`[data-client-defined-widget="writing_block"]` >
  `[data-oai-writing-block-surface]`) is a boxed draft inside the answer. Its
  `header` is a toolbar: a "페이지로 저장" button holding the placeholder title
  "제목 없음" in an `aria-hidden` span, then "복사" and "편집기 열기", with icons
  that reference the site's sprite sheet. Its text is an editor
  (`contenteditable`) under `[data-markdown-copy-content="true"]`. The export
  read "제목 없음" before each of the three blocks. A block is now a blockquote
  in Markdown; header text the page does not hide (none observed) is kept as a
  bold first line. The layout capture drops the emptied toolbar and
  `contenteditable`.
- `span[data-d-default-strong]` now holds a real `<strong>` (80 on the page)
  and every title is `hN[data-d-weight="semibold"] > strong` (46, one of them
  as two side by side). The export read `****text****` and `## **Title**`.
  Nested emphasis is written once, and a heading that is bold all over gets
  no markers. A heading in a typed prompt is the user's text and keeps its
  markers (11 on that page).

Replayed through the built extension (`CAPTURED_DIR=<directory>` makes
`npm run test:captured` read samples from outside `samples/captured/`): 6
messages, 3 layout artifacts, no warnings. Of the page's 595 text lines with 8
or more letters, the 5 not in the export are page labels (the title, "ChatGPT
답변:" three times, the disclaimer). Against the replay before the change,
every line but one is the same once quote prefixes, the label and the extra
markers are undone; the one is the title made of two `<strong>`, now without
markers. Left as they are: the "Diagram icon" images of icon components (kept
by the rule above, 30 of the 36 images) and a code block labelled "일반 텍스트",
which exports as a fence without a language.

### ChatGPT Export Conversation Scope (2026-10-13)

Resolve one visible `.thread-scroll-container` at export start and use that same
root for message collection, generation/history-loading indicators, research frames and
scroll-container discovery. Ignore hidden/inert conversation roots, but keep
messages outside the viewport. Fail on ambiguous visible roots, navigation, or
replacement of the selected root instead of merging unrelated conversations.
Legacy pages fall back to a visible `main`, then the body.

Legacy grouped citations need pointer movement as well as hover-entry events.
Prefer a popup linked by `aria-describedby` or `aria-controls`; otherwise require
a unique tooltip whose primary URL matches the badge. The parser owns retries:
two openings per mounted window, at most four across the walk. A loaded popup
with incompatible navigation controls fails once and records a warning. Keep
successful sources, original visible links on failure, and later-window recovery.

Regression coverage: `tests/unit/parsers/chatgpt-scope.test.ts` and the scoped
source export in `tests/e2e/export-flow.test.ts`. The observed failures and timing
were diagnosed on the user's Circle/Arc conversation; fixture timing does not
establish live-site export timing.

### Capture Completeness (2026-10-22)

Claude Docs widgets can contain meaningful `svg[role="img"]` diagrams inside
`[data-lfile-widget]`. Wait for the widget's `data-lfile-widget-state="live"`,
resolve its SVG colors and fonts in the original frame, and embed the SVG as a
data image before report/Markdown cleanup removes SVG icons. A cold-open editor
can expose a `[data-lfile-embed][role="figure"][aria-label="Widget"]` caption
before its `[data-lfile-widget]` exists. Wait for that widget to appear too;
an empty widget query does not mean the document is ready. Keep the caption
and original document untouched. The frame reader is serialized by
`chrome.scripting` and must remain self-contained.

Grok now uses native `button[aria-label$=" sources"]` elements without an
explicit `role` attribute. Use the same trigger selector for source discovery
and snapshot cleanup, supporting both native and older explicit-role buttons.
Otherwise the source list is silently skipped and favicon controls enter the
answer instead.

Grok's conversation page changed again (measured 2026-11-30 on
`grok.com/c/f1f6ca4c-e3d7-4343-98a1-aae0f86c2a7c`). The export the installed
extension made at 15:03 KST from the user's own tab returned all six messages,
each with its "당신" or "Grok" heading and "N초동안 생각함" inside, and no sources.
The same conversation loaded in a new tab from 15:18 on had no `.message-bubble` class (its message articles
carry a `data-message-bubble` attribute), no `.thinking-container` and no
`aria-label="N sources"` button, and build 0.9.6 replayed on that captured page
failed with "No messages found in this conversation". The DOM behind the 15:03
export was not captured: that its messages still had the class is inferred, not
observed. On the newly loaded page, messages are `[data-testid="user-message"]` and
`[data-testid="assistant-message"]` inside
`[data-testid="chat-transcript-scroller"]`, one `#response-<uuid>` per message
(the key), each in its own `[data-plane-row]`. A message also holds page UI that
is removed: its `h2[id^="turn-heading-"]` ("당신"/"Grok"), the thinking fold
`[data-testid="conversation-trace-slot"]`, and
`[data-testid="user-message-actions"]`. A prompt is one text-only span with
`white-space: pre-wrap`; it is exported as typed (`data-export-verbatim`). The
sources button is `button[data-testid="conversation-response-sources"]`, beside
the answer in `[data-testid="response-footer-actions"]`, with no `aria-label`:
its text ("52개의 소스") carries the count. It opens a `role="dialog"` that it
names with `aria-controls` only while open (another unrelated dialog stays on
the page), holding `ul[data-testid="tool-call-source-list"] > li` cards, each
one link with a title and a domain; clicking the button again closes it. On
that conversation the three dialogs held 52, 50 and 47 cards, matching their
buttons. Not observed there, so unverified on this page: a prompt with line
breaks or Markdown, code blocks, Mermaid, file cards, images.

ChatGPT can return identical popup titles for Wiley `/doi/<DOI>` and
`/doi/full/<DOI>` URLs in the same answer. Match complete ordered popup titles
as before, but accept URL variants identifying the same Wiley DOI and preserve
all original URLs. Never resolve genuinely different documents by candidate
order, title similarity, or a DOI-looking path on another host. Keep ambiguity
warnings for those cases.

### Captured Pages Replayed Through The Built Extension (2026-11-30)

Hand-written fixtures and live spot checks leave the built code untested on
real markup. `npm run capture:build` writes `dist/capture-page.js`; run its text
in a conversation page (ChatGPT, Claude, Gemini, Grok) and it downloads
`llm-export-sample-<platform>.json` (see `scripts/capture-page.ts` for what it
stores). Samples go in `samples/captured/`, which is not committed: a sample is
a real conversation, and Gemini's `<main>` includes the sidebar's chat titles.
`npm run test:captured` serves each sample at its real URL in a Chrome with the
extension loaded and no network, exports through the service worker, and
compares with `<platform>.expected.json` beside the sample. It is skipped in
`npm test` (the ChatGPT replay alone takes over two minutes).

**Rule: checking whether a conversation exports correctly starts by saving it**
(2026-12-01, user request). When asked whether given conversation pages
export correctly, capture every one of them before judging it, into its own
directory, `samples/captured/<YYYY-MM-DD>/<platform>/` (add `-2`, `-3` for a
second conversation of a platform on the same day), so no earlier sample is
overwritten and `CAPTURED_DIR=<that directory> npm run test:captured` replays
it alone. Judge the replay's export against the sample's `innerText`, and say
what the replay cannot show (live source popups, scrolling). The sample stays
as the record of what the page held when the verdict was made, and the next
fix is tested against it.

A replay has no site scripts: Grok's dialog is put in and taken out by a click
handler following the measured behavior, Claude's captured message objects are
attached where the live page had them, and every other request gets a 404, so
ChatGPT citation badges stay unresolved (16 warnings on the sample). Scrolling
through virtualized history and Claude's frame captures are not exercised. A
Gemini visual is: with `llm-export-sample-gemini-visual.json` (the messages
Gemini posted to the visual's frame; see `samples/README.md`) the frame's
address is answered with the shim (`gemini-shim.html` if present, else a
stand-in that follows its blob path) and the messages are posted as measured,
so the visual's own scripts draw it. `DUMP_CAPTURED=<directory>` writes the
exported artifacts there.

Measured on 2026-11-30 with four conversations and the exports the installed
extension had produced from them at 15:03 KST:
- Gemini: five of six messages identical; the sixth lacks only the follow-up
  question line that 0.9.5 removes.
- Grok: every body identical line for line; the three heading lines and three
  thinking lines are gone and 52, 50 and 47 source links are added, no warning.
- Claude: identical once citation markers and definitions are removed; all 51
  citations the page held follow their cited span and point at their URL.
- ChatGPT: prose identical once citation constructs are removed from both.

### Gemini Interactive Visuals (2026-11-30)

An interactive visual is exported as `[Artifact: <title>.html]` where it stood
and an `_artifact` line (`version: "rendered"`) holding the displayed view as
static HTML. Until 0.10.0 it was only marked `[Visualization unavailable:
Untitled]`.

Measured on `gemini.google.com/app/fabf48747c59f0ca`:
- `mini-app` holds one iframe (title "미리보기", sandbox with `allow-scripts
  allow-same-origin`) whose src is a "SafeContentFrame" shim,
  `https://<50 characters>-h<number>.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1`.
  The host was the same on two page loads.
- Gemini posts `{ body, mimeType, salt, urlFragment, unsafeDocumentWrite }` to
  it with a MessagePort. `body` is the visual's whole HTML (232,276 characters,
  20 inline scripts, no external script, 5 style elements, a `<title>`);
  `unsafeDocumentWrite` is undefined, so the shim navigates itself to a blob:
  URL of the body. 108 ms later, when the visual first reports its size, Gemini
  posts `SUPPLEMENTAL_DATA_UPDATE`, `RESTORE_STATE` (the view the user left:
  mode and step), `APPLY_THEME` and `initInlineMode`.
- The page gives the visual no title; its document has one.

What reaches a blob: document (measured in Chrome for Testing 131 with a
scratch extension): `chrome.scripting.executeScript` does not ("Cannot access
contents of the page", by `allFrames`, `frameIds` and `documentIds` alike), and
`chrome.webNavigation.getAllFrames` does not list the frame. A content script
declared with `match_origin_as_fallback` does run in it. So
`dist/gemini-visual-frame.js` is declared in `manifest.json` for
`https://*.scf.usercontent.goog/*`: the only script the extension does not
inject on demand. It listens only when its parent is `https://gemini.google.com`
and does nothing until asked. `fetch(location.href)` fails inside the blob
document, so the original interactive source cannot be read back.

The parser asks each visual's own iframe with a `LLM_EXPORT_GEMINI_VISUAL`
message that carries a MessagePort, addressed to the frame's content origin;
the frame script answers on the port with `document.title` and the static
document (`src/gemini-visual.ts`). The port ties the answer to that iframe, so
several visuals need no other bookkeeping. Of the window message listeners in
that visual's document, the six that were read each check one
`event.data.type` (`APPLY_THEME`, `MAKE_SCREENSHOT`, ...), which the request's
type is not. The shim answers a request with an error on the port, which is
ignored, and the frame is asked again every 300 ms for up to 5 seconds.

The static document is a clone of the displayed DOM with: scripts, frames and
event handlers removed; the style rules read from the style sheets (rules a
script inserted included, `@import` left out); a canvas written as an image;
form controls holding their current values; and a policy that forbids scripts
and every network request. Controls stay visible and do nothing.

The parser does not take the answer on trust (0.10.5). The request is a window
message, so the visual's own scripts receive it and its port as well. Shown in
Chrome for Testing 131 by an e2e test: a visual that answered on the port
itself and stopped the event had its markup exported as sent, with a script,
an `onclick`, an iframe and no policy. The parser now parses the markup it
receives without displaying it, removes the same things again and puts the
policy first (`inertDocument` in `src/gemini-visual.ts`); style elements stay.
A document the frame script captured comes out unchanged. The title was the
page's to choose before as well (`document.title`).

Cleaning once was not enough (0.10.6): the string written from a cleaned tree
need not read back as that tree. Measured in Chrome 131 on 0.10.5: two files it
made went to another site when opened, without a click. In one a `meta`
refresh was a comment inside `noscript` to the cleaner (scripting off) and
markup to the browser (scripting on); in the other it was text in a `style`
inside `<math><mtext><table><mglyph>`, and markup once the output was read
again. A form's button also sent its field to another site, since
`default-src` does not cover navigation. No script ran in the files that
stayed open; in the two that left, the page was gone before that could be
read. Now
`noscript` and `template` are taken out (a page whose scripts ran shows
neither), the output is read back and cleaned again until reading it back
turns up nothing (three rounds, then the visual is refused with "its markup
could not be made safe to save"), script URLs are tested as a browser reads
them (tabs and line breaks dropped), and the policy adds `form-action 'none';
base-uri 'none'`. The e2e test opens the exported file and checks that it asks
for nothing, with and without a click. Chrome 131 writes `<` and `>` in
attribute values as entities, so markup hidden in an attribute did not come
back. Links (`a href`) still work on a click, as links in a message do.

A frame that loaded before the extension could put its script in holds none,
and nothing answers in it. Two exports from the user's own Gemini tab on
2026-11-30 (18:58 and 21:29 KST) kept the marker with "its frame did not
answer", while the same conversation opened in a new tab of the same Chrome
answered at once (title, 114,780 characters, no script). Whether that tab had
been reloaded in between is not known. The parser therefore loads such a frame
again itself: when nothing has answered for 1.5 seconds, it sets the iframe's
`src` again, once. Measured on the live page three times in a row: Gemini then
removes the element holding the iframe and adds a new iframe 154 to 279 ms
later, and the new frame answered 360 to 487 ms after the reload with the same
view (114,780 characters each time). In one more run that was traced, the
removal came 247 ms after the reload, within 3 ms of the old frame's `load`
event, and the new frame answered at 575 ms. The parser looks the iframe up under its
`mini-app` at every attempt, and the new frame gets the full 5 seconds. A frame
whose script answers that the visual has drawn nothing yet is not loaded
again. Not measured: whether a view the user changed in that session survives
the rebuild (Gemini posts `RESTORE_STATE`; the view was not changed during the
measurement), and the user's own tab, where the frame that would be loaded
again is one without the script.

A visual that still cannot be read keeps `[Visualization unavailable:
Untitled]` and adds a metadata warning with the reason ("its frame did not
answer, also after it was loaded again").

Verified in Chrome for Testing 131 by replaying the captured visual document
through the real shim and the built extension (`npm run test:captured`): the
artifact (112,761 characters, no script) opened without network shows the same
tabs, step 5 of 5, diagram and detail card as a screenshot of the live page,
and its text held the 8 labels checked from that screenshot. Not verified:
other visuals (a canvas chart, one with open
shadow roots, which a clone does not carry), and web fonts are not kept
(Google Fonts is an `@import`). If Gemini switched to `unsafeDocumentWrite`,
`document.open()` would remove the frame script's listener, and the capture
would load the frame again and then time out with the warning above.

**HTML reports in an answer** (measured 2026-12-01 on
`gemini.google.com/app/7afdaa2b0cf83cf3`, a research answer that ends with
"10년차 이상 한국 개발자 이직 사례 보고서 표시"). The report is not a `mini-app`
but `response-element > immersive-entry-chip > inline-preview`: a title bar
(the title in `.title`, a "변경사항이 저장됨" state, previous/next version
buttons, a "내보내기" menu) over `web-preview > iframe` with the same
`*.scf.usercontent.goog/gemini-code-immersive/shim.html` address. Until 0.10.7
the export kept only the title line, with no marker and only the
characters-on-the-page warning. Asked with the request above on the live page,
its frame answered at once with the report's title and 39,395 characters. It is
exported like a visual, and a report that cannot be read keeps
`[Visualization unavailable: <the title the page shows>]`. A research report's
`immersive-entry-chip` holds a card and no frame, and is still read from its
panel (see "Deep Research and Surf"). Not measured for this chip: loading a
silent frame again.

### Generated Files and Dashboard Capture

Generated file records can carry `encoding: "base64"`, `mime_type` and
`size_bytes`. UTF-8 downloads keep exact text, including BOMs; binary and
undecodable text keep original bytes. Preserve downloaded HTML verbatim.
Only read download URLs actually supplied by the page. For opaque file cards,
use the matching native download control in MAIN, briefly capturing the URL or
Blob emitted by its handler. Restore anchor/open/object-URL APIs and focus on
success and failure. Never guess private file APIs. Keep warnings when neither
a download nor a source viewer is readable.
User-uploaded attachment contents remain excluded.

A ChatGPT source badge is not a file card (measured 2026-12-01 on
`chatgpt.com/c/6b0d8982-8850-83ec-bf01-c453089ada19`). The badge of a
component-rendered answer is `[data-d-component="popover-trigger"][role="button"]`
named after the site, and "Channel.io", "60hz.io" and "stayge.io" read like
filenames: the live export of 0.10.7 appended `[Artifact: Channel.io]` and two
more to the answer, with a warning each. Those triggers are not file controls.
A replay did not show it: files are read during the scroll walk, which a
replay does not run.

Claude generated code file viewers can supply rendered Code text when download
bytes are unavailable. Label that fallback `version: "rendered"` and warn.
Restore the previous viewer and mode. Dashboard capture matches the exact
artifact origin or its ancestor chain, including nested opaque frames. Do not
require a fixed document title. Ignore script-only bootstraps and hidden
support frames, and leave visible frame containers to their rendered children.
Preserve the current view as static HTML with layout, SVG and canvas content;
do not execute its scripts or claim to preserve inactive interactive views. See
`docs/conversation-capture-fix.md` for regression coverage and live-test limits.


### Export Follow-up Regressions

Gemini response wrappers contain accessibility labels and thinking. Read the
answer's `message-content .markdown` when available. Remove prompt summary
labels outside `.query-text-line` without deduplicating actual repeated text.
Gemini interactive visuals (`mini-app`) render inside the answer Markdown, in a
cross-origin `*.scf.usercontent.goog` frame; see "Gemini Interactive Visuals".
Gemini's follow-up suggestions (`elicitations`, and `follow-up`
with a single question) are page UI and are removed; like `mini-app` and the
citation chips they carry the class `hide-from-message-actions`. The Gemini
title comes from `document.title` (`<title> - Google Gemini`, or plain
`Google Gemini` when untitled): on 2026-11-30 no
`span.conversation-title` existed, and the title appeared only in the sidebar list.
Surf user avatars sit outside the prompt Markdown; exclude those controls while
preserving prompt images. `images.asksurf.ai` is Surf's image CDN and may only
be read for the Surf top-level conversation, without cookies or redirects.

Rich source dialogs may lack `aria-controls`, or use a title without the old
font-weight attribute. Prefer linked popups; otherwise require a unique newly
opened dialog. Match full exact titles to this answer's API groups, preserving
ordered-group and ambiguity checks. Never use title similarity or API order.


Injected download failures must return plain error data across the scripting
boundary. A rejected page Promise can lose its error in Chrome's result list;
preserve HTTP status errors instead of replacing them with a missing-bytes
message. A source file returning HTTP 404 is unavailable upstream, not a
successful artifact. Keep its marker and clear warning.

### A Rebuilt Bundle Under A Loaded Extension (2026-11-30)

The worker and the content script address each other with the build id
(`PING_EXPORTER:<id>`, `EXPORT_CONVERSATION:<id>`). Rebuilding `dist/` while
the extension stays loaded leaves the worker and a tab on different builds:
Chrome reads the files again when it restarts the worker or injects, but a tab
keeps the script it has. Measured in Chrome (e2e): a message that only another
build's listener received resolves with `undefined` and no error, where a tab
without any content script rejects. Three exports failed that day with `Cannot
read properties of undefined (reading 'success')`. The loader
(`src/content-script-loader.ts`) injects unless this build answers its ping,
and an export that still gets no answer returns an error that says to reload
the extension.

### Bounded Export And Recovery Priority (2026-12-05)

The 0.11.1 Claude/Gemini downloads exposed attachment collection failures even
though their message bodies matched the stored exports. The manifests said
`"artifact_count": 3` for both; Claude warned `"the document card is unavailable"`
and `"could not read the tabs"`, while Gemini warned `"its export menu is unavailable"`.
Audit: `python3 /private/tmp/verify-other-chat-parts.py` against Downloads and
`samples/captured/career-recovery-2026-12-05/supplements/`.

Since 0.11.2, Claude reads document cards while paging earlier/later history
through the page's own pagination controls (focus can mount the range before
click). Message bodies still come from the API. Document IDs deduplicate
successful reads, failed reads get one retry, and unresolved documents retain
individual warnings. The host's `frame-page-control-rail` button is scoped to
the requested artifact iframe; the document frame supplies its tab tree and
the editor frame its body. A visible host tab control with an unreadable tab
list fails instead of treating the current tab as the entire document.
Gemini waits for a connected, enabled PDF export button and acquires its
controlled menu after opening; it reacquires the button when the preview is
replaced. Headless regressions cover these cases. The precise live transitions
behind the latest failures were not observed, and these fixtures do not prove
that a new live export has recovered every missing document.

The subsequent 0.11.2 download still reported `"the document card is unavailable"`
for eight documents, while saving five; its 135 message bodies matched the
stored Claude export in order. Audit command:
`python3 /private/tmp/verify-other-chat-parts.py`. The saved document set differed
from the preceding download, so a larger saved count was not proof of recovery.
The failed download is preserved under
`samples/captured/2026-12-05/claude-parts/failed-0.11.2/`.

Since 0.11.3, a history range mounted by focus is read before clicking that
control again. If documents remain missing after pagination, walk the nested
chat scroller in overlapping viewport steps and read cards at each stop. Scope
the walk to `chat-column-body` and its feed articles; these selectors were
checked against `samples/captured/2026-12-02/claude-2/page.dom.json`. Do not
scroll an artifact editor or the sidebar. Message bodies still come from the
API; unresolved documents retain individual warnings. Regression tests fail
on 0.11.2 for a focus/click range skip and for documents exposed only by scroll.
A headless extension test covers the scroll walk through nested document
frames and restoration of scroll, focus and panel state. These are simulated
transitions, not an observation of the failed live export. The existing Chrome
plugin's live lookup was blocked by automatic approval review; a fresh live
export is still needed before claiming that all missing documents are recovered.

The user's requested direction, quoted verbatim: "너가 컨트롤 가능한 크기를 정하고 그 다음에 얘를 몇개로 나누고 그걸 파일 하나 단위로 뽑는거야."
Apply bounded export output to every supported platform. The implementation
uses one prompt and its next answer per unit, or one unpaired message, with a
1 MiB UTF-8 limit per conversation data file. This numeric limit was chosen
by the agent during implementation, not specified by the user. Oversized units
use ordered text fragments; keep the original message boundaries on reassembly.

The user also said: "첨부파일을 굳이 jsonl에 안 넣어도 된다고 생각함. jsonl 위치한 곳에 같이 있는 것만으로도 충분함."
The keyboard shortcut writes native attachment bytes beside the JSONL files,
with numbered filename prefixes to distinguish same-name versions. JSONL
metadata maps original titles to those relative paths; it carries no attachment
payloads. Rendered HTML remains a rendered capture, not original source.

A per-export folder contains the data files, attachments, README.txt, restore.py,
and manifest.json. The manifest records byte lengths, SHA-256 hashes, completion
and content warnings. Chrome download acceptance is not completion: acknowledge
a file only after downloads.search reports it complete at the requested path
and size. Save sequentially. Retry the same shortcut in the same tab to resume
a failed file; retain completed files and pending state. Reloading the tab loses
the in-memory resume state, while disk files remain. The optional restore.py
verifies the manifest and files before joining conversation text; it leaves
attachments separate. Legacy programmatic EXPORT_CONVERSATION requests without
format: 'parts' still return the previous inline JSONL for compatibility.

The parser still gathers the conversation before output begins. The file size
limit bounds serialized conversation files, not parser memory or attachment
size. Resume currently covers file saving, not interrupted history collection.
Do not describe this as persistent, per-turn source collection or claim that
complete download status proves content completeness.

The 0.11.0 career export downloaded every listed file intact, but its manifest
reported `"message_count": 57` against 61 in the previously recovered
`samples/captured/career-recovery-2026-12-05/conversation.jsonl`. Audit command:
`python3 /private/tmp/verify-career-parts.py`. The downloaded folder is preserved
under `samples/captured/2026-12-05/chatgpt-parts/failed-0.11.0`. Two complete
prompt/answer pairs were missing, including the prompt "3C 시작"; its answer
was still present in the live page. The exact live scroll transition causing
the omission was not observed. Do not treat the simulated reflow regression
as proof of that cause.

Since 0.11.1 ChatGPT first snapshots bodies in viewport-sized steps, without
opening file viewers or source popups. A separate walk enriches those kept
bodies. If it misses an inventoried message, one further viewport-sized walk
tries again; unresolved messages keep their bodies and a numbered warning
about missing attachments/sources. This adds a history walk and therefore
takes longer. An identity absent from the initial inventory stops the export
instead of guessing where the new message belongs. This does not independently
prove that the initial inventory contains every server-side message; compare a new live download with the
existing recovery evidence before claiming that this conversation is fixed.

For the immediate recovery task, the user said: "합쳐서 원문 내용이 나오면 나는 우선 됨."
Merge available exports without discarding differing source versions, verify
message identity and order against the live page, and enumerate recovered and
missing attachments, including files available inside ZIPs. Distinguish a file
reference, readable text, and original download bytes. Report precisely which
uploads the user can download to fill gaps before resuming exporter changes.
