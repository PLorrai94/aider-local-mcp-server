# aider-local-mcp-server

MCP server that lets Claude Code delegate routine coding tasks to **Aider + Qwen2.5-Coder-7B** running locally on your GPU. Repetitive work runs free on your RTX 3080; complex reasoning stays with Claude.

```
Claude Code  ──tool call──►  MCP Server  ──aider CLI──►  LM Studio (Qwen 7B)
     ▲                                                          │
     │                     result (files modified)               │
     └──────────────────────────────────────────────────────────┘
```

The server estimates token counts before every call, picks the right context mode (full / focused / minimal), and auto-chunks large file sets so nothing overflows the 16 K-token / 10 GB VRAM window.

One tool — `aider_search_replace` — is pure local string replacement and never touches the GPU.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| Node.js 18+ | Runtime for the MCP server |
| Python + pip | Required by Aider |
| Aider | `pip install aider-chat` |
| LM Studio | API server enabled on port 1234 |
| Model | `qwen2.5-coder-7b-instruct` Q6_K (GGUF) |
| GPU | 10 GB+ VRAM (RTX 3080 is the target) |

---

## Quick start

```bash
# 1. Install and build
npm install
npm run build

# 2. Register with Claude Code  (adjust the path if needed)
claude mcp add aider-local '{
  "type": "stdio",
  "command": "node",
  "args": ["'$(pwd)'/dist/index.js"],
  "env": { "LM_STUDIO_URL": "http://localhost:1234/v1" }
}'

# 3. Install the orchestration skill so Claude knows when to delegate
#    Linux / macOS:
mkdir -p ~/.claude/skills/aider-orchestration
cp ORCHESTRATION_SKILL.md ~/.claude/skills/aider-orchestration/SKILL.md

#    Windows:
# mkdir %USERPROFILE%\.claude\skills\aider-orchestration
# copy ORCHESTRATION_SKILL.md %USERPROFILE%\.claude\skills\aider-orchestration\SKILL.md
```

Or run the interactive setup script (Linux / macOS):

```bash
./setup-fixed.sh
```

---

## LM Studio settings

```
Model:          qwen2.5-coder-7b-instruct  (Q6_K GGUF)
Context length: 16186
Temperature:    0.2
Top-P:          0.95
GPU layers:     -1   (offload everything)
Batch size:     512
API server:     enabled, port 1234
```

Verify: `curl http://localhost:1234/v1/models`

---

## Available tools

| # | Tool | Needs GPU? | What it does |
|---|---|---|---|
| 1 | `aider_simple_edit` | Yes | Pattern-based edits across 1-3 files |
| 2 | `aider_focused_edit` | Yes | Surgical edit on a specific line range |
| 3 | `aider_add_boilerplate` | Yes | Generate CRUD / models / DTOs / middleware |
| 4 | `aider_add_tests` | Yes | Unit, integration, or e2e test generation |
| 5 | `aider_refactor` | Yes | Extract functions, async/await, dedup, cleanup |
| 6 | `aider_document` | Yes | JSDoc / PyDoc / inline comments |
| 7 | `aider_check_context` | No | Estimate tokens before running anything |
| 8 | `aider_fix_error` | Yes | Paste an error/stack trace; model applies a minimal fix |
| 9 | `aider_implement` | Yes | Give a spec; model implements it; reports lines added |
| 10 | `aider_batch_edit` | Yes | Same prompt across unlimited files; auto-chunked |
| 11 | `aider_search_replace` | No | Local find & replace with case-insensitive + dry-run support |

Full input/output schemas and examples: [docs/TOOLS.md](docs/TOOLS.md)

---

## VRAM budget

```
Model weights (Q6_K):      ~6.0 GB
KV cache (16 K context):   ~0.3 GB
Activations:               ~1.5 GB
────────────────────────────────────
Total:                     ~7.8 GB   (safe on 10 GB)

Token budget:              16 186 tokens
  – response buffer:        2 000
  – system overhead:        1 000
  – safety margin:          1 000
  ──────────────────────────────────
  Available for task:      12 186 tokens
```

Context mode selected automatically:

| Mode | When | Repo map |
|---|---|---|
| Full | task < ~8 K tokens | 1024 tokens |
| Focused | 8–12 K tokens | 512 tokens |
| Minimal | > 12 K tokens | disabled |

---

## Running tests

36 tests, zero GPU required. They cover `detectErrorType` classification, `search_replace` logic (case-sensitive, case-insensitive, dry-run, regex escaping, multi-file), `TokenCounter` estimation, `ContextManager` chunk sizing, and full bundle-content verification.

```bash
npm run build
npx esbuild test/test.ts --bundle --platform=node --outfile=dist/test.js --format=esm --packages=external
node dist/test.js
```

---

## Logging

```bash
export AIDER_MCP_LOG=true   # write to ~/.aider-mcp-server.log
export DEBUG=true            # extra messages on stderr
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Cannot connect to LM Studio | Start LM Studio, enable API server, verify port 1234 |
| VRAM overflow | Lower context length in LM Studio; use `aider_focused_edit` |
| "Aider not found" | `pip install aider-chat` |
| "Task too large" | Run `aider_check_context` first, then use `aider_batch_edit` or split manually |
| Server not responding | `claude mcp restart aider-local`; check logs |
| Build fails (out of memory) | See [MANUAL_INSTALLATION.md](MANUAL_INSTALLATION.md) |

---

## Cost savings

Without this server every task consumes frontier-model tokens. With it, only architecture and security-critical work does — everything else runs free on the local model.

| Task | Without Aider | With Aider |
|---|---|---|
| Simple edit | ~8 K tokens | FREE |
| CRUD API | ~40 K tokens | ~5 K (design only) |
| Test generation | ~15 K tokens | FREE |
| Refactoring | ~30 K tokens | FREE |
| Documentation | ~8 K tokens | FREE |

---

## Documentation map

| File | Purpose |
|---|---|
| [docs/TOOLS.md](docs/TOOLS.md) | Full API reference — every input, output, and example |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the server works internally |
| [ORCHESTRATION_SKILL.md](ORCHESTRATION_SKILL.md) | Copy into your Claude skill dir — teaches Claude when to delegate |
| [QUICK_REFERENCE.md](QUICK_REFERENCE.md) | One-page cheat sheet |
| [MANUAL_INSTALLATION.md](MANUAL_INSTALLATION.md) | Build troubleshooting for low-RAM systems |

---

## License

MIT
