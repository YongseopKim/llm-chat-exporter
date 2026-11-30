# LLM Chat Exporter

**English** | [한국어](README.ko.md)

A Chrome Extension that exports conversations from ChatGPT, Claude, Gemini, Grok, Perplexity, and Surf web UIs to JSONL format with a single keyboard shortcut.

## Introduction

**LLM Chat Exporter** extracts conversations from LLM web interfaces—no API keys required. It preserves conversations exactly as they appear in the web UI, including service-optimized system prompts and rich formatting. Most platforms are read by parsing the page's DOM; Claude is read from the conversation API that claude.ai's own page loads, using your existing session.

### Core Values

- **Context Preservation**: Captures the complete web UI experience, not just raw API responses
- **Local-First**: All processing happens in-browser; requests go to the chat site itself (Claude's conversation and project APIs, Grok's project file API, same-origin images), to the signed storage URL Grok's API returns for a project file, and to images.openai.com for ChatGPT or assets.grok.com for Grok image exports (Grok CDN requests use its existing session; ChatGPT CDN requests omit cookies). Claude visualizations are captured locally from their displayed frames.
- **Data Ownership**: Your conversations stay on your machine permanently

### Use Cases

- Build a local knowledge base from your LLM conversations
- Backup important conversations for archival
- Create training data for RAG (Retrieval-Augmented Generation) pipelines
- Analyze conversation patterns and learning materials

## Features

### Supported Platforms

| Platform | URL Pattern |
|----------|-------------|
| ChatGPT | `https://chatgpt.com/*` |
| Claude | `https://claude.ai/*` |
| Gemini | `https://gemini.google.com/*` |
| Grok | `https://grok.com/*` |
| Perplexity | `https://www.perplexity.ai/*` |
| Surf | `https://asksurf.ai/*` |

### Key Features

- **Keyboard Shortcut**: `Ctrl+Shift+E` (Windows/Linux) or `Cmd+Shift+E` (Mac)
- **DOM Virtualization Handling**: Scrolls to load all messages before export
- **Markdown Conversion**: Code blocks, tables, lists preserved accurately
- **Deep Research**: ChatGPT iframe reports and Gemini completed reports are included in the associated assistant message. Gemini source links are appended under "Research sources". Keep the research app loaded until export finishes.
- **Gemini Interactive Visuals**: The displayed view is saved as a static HTML artifact named after the visual. In a page opened before the extension was installed or updated, the export loads the visual's frame again to read it, and the visual redraws once. A visual that still cannot be read is marked `[Visualization unavailable: Untitled]` with a warning.
- **Mermaid Diagram Support**: Compatible with [Mermaid Preserving Renderer](https://github.com/YongseopKim/llm-chat-mermaid-renderer) extension
- **Timestamp Preservation**: Message timestamps when available in DOM
- **Configuration-Driven**: DOM selectors externalized for easy updates

## Installation

### From Source (Developer Mode)

```bash
# Clone the repository
git clone https://github.com/YongseopKim/llm-chat-exporter.git
cd llm-chat-exporter

# Install dependencies
npm install

# Build the extension
npm run build
```

Then load in Chrome:
1. Navigate to `chrome://extensions/`
2. Enable "Developer mode" (toggle in top-right)
3. Click "Load unpacked"
4. Select the `llm-chat-exporter` folder

## Usage

1. Open a conversation on a supported platform
2. Press `Ctrl+Shift+E` (or `Cmd+Shift+E` on Mac)
3. The extension scrolls to load all messages, then downloads a JSONL file
4. File is saved as `{platform}_{timestamp}.jsonl`

### Notifications

- **Success**: Shows message count and filename
- **Error**: Displays user-friendly message with detailed error file
- **Unsupported Site**: Warning when used on non-supported platforms

## Output Format

### JSONL Schema

First line contains metadata, subsequent lines contain individual messages:

```jsonl
{"_meta":true,"platform":"chatgpt","url":"https://chatgpt.com/c/...","exported_at":"2025-11-29T10:00:00Z"}
{"role":"user","content":"What is RWA tokenization?","timestamp":"2025-11-29T10:00:05Z"}
{"role":"assistant","content":"RWA (Real World Asset) tokenization involves...","timestamp":"2025-11-29T10:00:10Z"}
```

### Metadata Fields (Line 1)

| Field | Type | Description |
|-------|------|-------------|
| `_meta` | `true` | Metadata line identifier |
| `platform` | `"chatgpt"` \| `"claude"` \| `"gemini"` \| `"grok"` \| `"perplexity"` \| `"surf"` | Platform identifier |
| `url` | string | Full conversation URL |
| `exported_at` | ISO 8601 | Export timestamp |

### Message Fields (Lines 2+)

| Field | Type | Description |
|-------|------|-------------|
| `role` | `"user"` \| `"assistant"` | Normalized sender role |
| `content` | string | Markdown-converted message body |
| `timestamp` | ISO 8601 | Message time (or export time if unavailable) |

### Artifact Lines (After the Messages)

Documents an answer produced outside its text follow the messages, one line each. The message marks where each one appeared with `[Artifact: <title>]`.

```jsonl
{"_artifact":true,"title":"claude/BASE (Base) 조건부 평가 리포트.md","version":"file","content":"# BASE - Base ..."}
```

| `version` | Source |
|-----------|--------|
| `v<n>` | Claude artifact, rebuilt from its `n` create/update/rewrite commands |
| `rendered` | Claude Markdown document read from its document panel |
| `file` | File Claude or Grok wrote to the project and showed as a card, as the project stores it now |

## Development

### Commands

```bash
npm install          # Install dependencies
npm run build        # Build extension (TypeScript → JavaScript)
npm run watch        # Build in watch mode
npm test             # Run all tests (294 tests)
npm run test:watch   # Run tests in watch mode
npm run test:ui      # Run tests with UI
npm run test:coverage # Run tests with coverage report
npm run validate:selectors # Validate selector configuration
```

### Project Structure

```
llm-chat-exporter/
├── manifest.json              # Chrome Extension Manifest V3
├── config/
│   ├── selectors.json         # Centralized DOM selectors
│   └── README.md              # Selector update guide
├── src/
│   ├── background.ts          # Service Worker
│   ├── utils/
│   │   └── background-utils.ts
│   └── content/
│       ├── index.ts           # Content script entry
│       ├── converter.ts       # HTML → Markdown (Turndown)
│       ├── serializer.ts      # JSONL builder
│       ├── scroller.ts        # Scroll utility
│       └── parsers/
│           ├── interface.ts   # ChatParser interface
│           ├── factory.ts     # ParserFactory
│           ├── base-parser.ts # BaseParser (shared logic)
│           ├── config-loader.ts # Configuration singleton
│           ├── chatgpt.ts     # ChatGPTParser
│           ├── claude.ts      # ClaudeParser (conversation API, no DOM)
│           └── gemini.ts      # GeminiParser
├── tests/
│   ├── unit/                  # Unit tests (12 files)
│   └── e2e/                   # E2E tests (2 files)
├── samples/                   # Sample HTML for testing
└── dist/                      # Build output
```

### Architecture

**Design Patterns**:
- **Strategy Pattern**: Platform-specific parsers implement `ChatParser` interface
- **Factory Pattern**: `ParserFactory` selects parser based on URL hostname
- **Configuration-Driven**: All DOM selectors in `config/selectors.json` (Claude needs none)

**Selector Strategies by Platform**:
- **ChatGPT**: Attribute-based (`data-message-author-role`, `data-turn`)
- **Claude**: No selectors - reads `/api/organizations/<org>/chat_conversations/<id>`
- **Gemini**: Tag name-based (`user-query`, `model-response`)

### Testing

- **Framework**: Vitest with jsdom environment
- **Total Tests**: 294 tests passing
- **Coverage**: Core utilities 100%, Parsers 95%+, Mermaid handling 100%

Test structure:
- `unit/background-utils.test.ts` - Background script utilities
- `unit/parsers/*.test.ts` - Platform-specific parser tests
- `unit/config-loader.test.ts` - Configuration system tests
- `unit/base-parser.test.ts` - Base parser logic tests
- `e2e/export-flow.test.ts` - End-to-end export tests

### Updating Selectors

When platform UIs change, update selectors without recompiling:

1. Edit `config/selectors.json`
2. Run `npm run validate:selectors`
3. Run `npm test`
4. Test manually in browser

See `config/README.md` for detailed selector update guide.

## Tech Stack

- **Chrome Extension Manifest V3**
- **TypeScript 5.9** + **esbuild**
- **Turndown** for HTML → Markdown
- **Vitest** for unit testing
- **Puppeteer** for E2E testing

## Known Limitations

- DOM structure changes may require selector updates
- Same-origin images, ChatGPT images from images.openai.com and Grok images from assets.grok.com are embedded as data URIs in Markdown and HTML exports (up to 5 MiB per image). Unsupported or failed images retain their URLs and add export warnings.
- Claude visualizations are saved as static HTML `_artifact` records, preserving the displayed SVG or canvas and resolved styles. They preserve the current view, without the chat's interactive actions. Unreadable visualizations keep a placeholder and add an export warning. Reading these frames requires access to `*.claudemcpcontent.com`.
- Claude artifacts: only the latest version of the latest artifact is exported
- Project files (Claude `project_write` with a card, Grok file cards) are read as the project stores them at export time; a later edit or overwrite of the same file is what gets exported. A file that cannot be read keeps its `[Artifact: ...]` marker and produces a warning.
- A question Claude asked with AskUserQuestion is exported inside the assistant message as `[Question: ...]`, its options, and `[User answer: ...]`
- Prompts are exported as typed: ChatGPT shows a typed prompt unrendered, so its line breaks and Markdown characters are kept verbatim; Grok's paragraph line breaks and literal `## Title` lines are kept as typed
- Grok search sources are checked against the count on the drawer button ("45 sources"); a different count produces a warning
- Claude Markdown documents whose source is absent from the conversation API are read from their document panel. The `_artifact` record uses `version: "rendered"` and metadata includes a warning; conversation messages still come from the API. Unsupported document types fail explicitly rather than producing an empty artifact.
- Claude Docs documents are read from their sandboxed editor frame. This requires access to `*.frame.claudeusercontent.com`; an inaccessible document fails the export instead of silently omitting its body.
- Claude document citation URLs missing from an otherwise complete API artifact are appended from its matching document panel under "Research sources". The API body and version are preserved; failed source verification produces a warning.
- Surf attachment-only prompts are recorded as `[File: name]`; the file contents are not downloaded.
- ChatGPT research export requires access to `*.web-sandbox.oaiusercontent.com` because the report app runs in a separate origin. An unreadable report fails the export instead of silently saving only a status message.
- Single conversation export only (no batch/history export)

### Mermaid Diagrams

When Mermaid diagrams are rendered by browser extensions, the original source code may be lost. For best results:

- **Recommended**: Use [Mermaid Preserving Renderer](https://github.com/YongseopKim/llm-chat-mermaid-renderer) - preserves original code while rendering
- **Known Issue**: Grok renders Mermaid diagrams natively before our extension can capture them - original code may be lost

## Contributing

Issues and improvement suggestions are welcome. Please report issues at the GitHub repository.

## License

MIT License

Copyright (c) 2025

This project is for personal use. Please comply with the terms of service of ChatGPT, Claude, and Gemini.

---

**Made with care for preserving valuable AI conversations**
