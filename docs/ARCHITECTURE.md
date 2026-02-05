# Architecture

## Project layout

```
src/
├── index.ts                   # MCP server entry, tool registration, all handlers
└── services/
    ├── aider-service.ts       # Every Aider CLI invocation lives here
    ├── context-manager.ts     # Token budgeting, context-mode selection, chunk sizing
    └── token-counter.ts       # Per-file and per-string token estimation
test/
└── test.ts                    # 36-test suite — no GPU required
```

The server is bundled into a single file (`dist/index.js`) by esbuild at build time. Nothing is compiled at runtime.

---

## Request lifecycle

```
Claude Code
    │  calls a tool  (e.g. aider_fix_error)
    ▼
index.ts handler
    │  1. Input validation  (file count, token budget)
    │  2. Pre-work           (read file for line diff, detect error type, etc.)
    │  3. Delegate           → AiderService method
    ▼
aider-service.ts
    │  4. Build prompt string
    │  5. Call executeAider(files, prompt, flags)
    ▼
executeAider()
    │  6. ContextManager.getAiderFlags()  → context mode + warnings
    │  7. Shell out:  aider --yes --model openai/… --message "…" <files>
    │  8. Parse stdout for modified-file list
    │  9. Return AiderResult  { success, output, tokensUsed, filesModified, warnings }
    ▼
LM Studio  →  Qwen2.5-Coder-7B  →  response
```

`aider_search_replace` short-circuits at step 3 — it never reaches AiderService or the GPU.

---

## Context management  (`context-manager.ts`)

The 16 186-token context window is the tightest constraint in the whole system. Every GPU-bound tool call estimates tokens *before* it runs.

### Token estimation

```
estimateTaskTokens(files, prompt)
    ├── filesTokens   = sum of per-file estimates  (see Token counter below)
    ├── promptTokens  = estimate on the prompt string
    ├── overhead      = 300 + 50 × fileCount + min(1000, filesTokens × 0.1)
    └── total         = filesTokens + promptTokens + overhead
```

### Context modes  (chosen automatically)

| Mode | Condition | Repo map | Auto-commits |
|---|---|---|---|
| Full | total < 70 % of usable | 1024 tokens | off |
| Focused | 70–100 % of usable | 512 tokens | off |
| Minimal | > 100 % of usable | 0 (disabled) | off |

"Usable" = `maxTokens − 4000` (the 4 K safety buffer).

### Chunk sizing  (used by `batch_edit`)

```
tokensPerChunk  = maxUsable × 0.8
filesPerChunk   = floor(tokensPerChunk / avgTokensPerFile)
result          = clamp(filesPerChunk, 1, 3)
```

---

## Token estimation  (`token-counter.ts`)

A hybrid char + word approach tuned for mixed code / prose:

```
charEstimate = ceil(text.length / 4)        // ~4 chars per token
wordEstimate = ceil(wordCount / 0.75)       // ~1.3 tokens per word
final        = ceil((charEstimate + wordEstimate) / 2)
```

This deliberately over-estimates slightly — it is better to be safe with VRAM than to overflow mid-generation.

---

## Aider service  (`aider-service.ts`)

### `executeAider`  (shared entry point)

1. Calls `ContextManager.getAiderFlags()` for the context-mode flags.
2. Appends tool-specific flags (e.g. `--map-tokens 512` for `fixError`).
3. Builds the full `aider` CLI command and runs it via `child_process.exec` (10 MB buffer, 3-minute timeout).
4. Parses stdout for lines matching `Applied edit to …` or `Modified …`.
5. Catches `CUDA out of memory` / `OutOfMemoryError` and re-throws with a clear recovery message.

### Model config  (written at startup)

Two temp files are created once:

| File | What it does |
|---|---|
| `aider-qwen-settings.yml` | Sets `edit_format: whole`, `streaming: false`, `use_temperature: 0.2` |
| `aider-qwen-metadata.json` | Tells litellm the context window (16 186) and zeroes cost fields (local model) |

### Flags per tool

| Method | Prompt structure | Extra flags |
|---|---|---|
| `simpleEdit` | raw user prompt | `--no-auto-commits` if minimal mode |
| `focusedEdit` | line-range extract in a temp file | `--map-tokens 0` |
| `addBoilerplate` | type-specific template | `--map-tokens 512` |
| `addTests` | test-spec prompt | `--map-tokens 256` |
| `refactor` | type-specific instructions | default flags only |
| `document` | style + comprehensive toggle | `--map-tokens 256` |
| `fixError` | error fenced in `=== ERROR OUTPUT === … === END ERROR ===` | `--map-tokens 512` |
| `implement` | spec fenced in `=== SPEC === … === END SPEC ===` | `--map-tokens 512` |
| `batchEdit` | same prompt per chunk, sequential loop | `--map-tokens 256` per chunk |

---

## New-tool internals

### `aider_fix_error` — error-type detection

`detectErrorType` runs *before* Aider, purely on the error string. The priority order is important:

1. **test** — checked first. Test runners (jest, vitest, mocha) produce output containing "error" and stack traces, which would otherwise match the runtime pattern.
2. **compile** — `SyntaxError`, `error TS…`, `ImportError` / `importerror`, `Cannot find module`, `compilation error`, `type error: `.
3. **runtime** — requires *both* an error/exception keyword *and* a stack-trace keyword (`at `, `stack`, `traceback`).
4. **unknown** — fallback.

### `aider_implement` — lines-added diff

The handler reads `target_file` before and after the Aider call:

```
lines_added = max(0, linesAfter − linesBefore)
```

If the file does not exist before the call, `linesBefore` defaults to 0 (Aider may create it).

### `aider_batch_edit` — chunk loop

```
for each chunk in chunks:
    try:
        executeAider(chunk, prompt, ["--map-tokens", "256"])
        append output, filesModified, warnings
    catch error:
        record as warning → continue to next chunk

deduplicate filesModified
success = true only if zero chunks threw
```

### `aider_search_replace` — two-pass replacement

Pass 1 — count:  read every file, count regex matches. Nothing is written.
Pass 2 — write:  only executes when `matches > 0 && !dry_run`. Reads each file again, replaces, writes only when the content actually changed.

The pattern is always escaped with `/[.*+?^${}()|[\]\\]/g → \\$&` so users never have to think about regex syntax. Case-insensitive mode simply adds the `i` flag.

---

## Logger  (`utils/logger.ts`)

All output goes to **stderr**, not stdout, so it never corrupts the MCP stdio stream that Claude Code reads. File logging is opt-in:

```bash
export AIDER_MCP_LOG=true   # writes to ~/.aider-mcp-server.log
export DEBUG=true            # enables debug-level messages
```

---

## Build

```bash
npm run build
# internally: esbuild src/index.ts --bundle --platform=node --outfile=dist/index.js --format=esm --packages=external
```

Produces a single ESM file. `@modelcontextprotocol/sdk` and `zod` are marked external and are loaded from `node_modules` at runtime.
