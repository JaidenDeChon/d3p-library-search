# Library search

The offline library part of [d3p](https://github.com/JaidenDeChon/d3p).

Searches offline `.zim` collections (Wikipedia, textbooks, Stack Exchange, medical references) so a local model can answer from them and cite its sources. Read-only and offline.

| File | What it does |
|---|---|
| `search.mjs` | Opens the collections, finds and ranks passages |
| `tools.mjs` | `search_library` and `read_source`, with citation numbers that stay the same all session. Start here when building an app on it. |
| `ask.mjs` | Terminal command: asks a llama.cpp server at `MODEL_URL` and prints the sources |
| `index-pdfs.mjs` | Extracts the text of PDFs inside the collections into `pdf-text.sqlite`. Run it again after adding collections. Needs `pdftotext` (macOS: `brew install poppler`). |
| `library.mjs` | The same tools as an MCP server, for OpenCode and other AI apps |

`LIBRARY_DIRS` lists the folders to search, separated by colons. Subfolders are topics: `math`, `science`, `medicine`, `practical`, `general`, `literature`. Literature is only searched when asked for, so a novel isn't used as a source of facts.

## Things to know

- LibreTexts pages are empty shells. Their text is in `content/page_content_<n>.json`, which `search.mjs` handles. Check that each new collection returns readable text; don't assume it.
- Many collections keep whole books as PDFs, which a `.zim`'s own search ignores: all of the emergency guides, most of the Open Textbook Library, parts of Gutenberg and MedlinePlus. Without `pdf-text.sqlite` those are silently missing.
- Some PDFs are scans with no text inside. `index-pdfs.mjs` lists them; they need OCR to be searchable.
- PhET has no text to search.
- Reading passages is the slow part: about 60 tokens a second for Bonsai 27B on a 16 GB M4. Keep prompts short. OpenCode's own instructions add about 7,000 tokens, or two minutes.
- First test, 2026-12-31, Bonsai 27B, 12 factual questions on topics Wikipedia covers: 4 right from memory, 12 right with the library. It rejected 3 of 3 made-up topics both ways.
