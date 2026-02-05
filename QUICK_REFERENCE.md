# Aider Local MCP — Quick Reference

## Quick start

```bash
npm install && npm run build

claude mcp add aider-local '{
  "type": "stdio",
  "command": "node",
  "args": ["'$(pwd)'/dist/index.js"],
  "env": { "LM_STUDIO_URL": "http://localhost:1234/v1" }
}'

export AIDER_MCP_LOG=true   # optional: log to ~/.aider-mcp-server.log
```

---

## All 11 tools at a glance

| Tool | GPU? | Max files | Best for |
|---|---|---|---|
| `aider_simple_edit` | Yes | 3 | Quick edits, renames, small fixes |
| `aider_focused_edit` | Yes | 1 | Surgical change to a line range |
| `aider_add_boilerplate` | Yes | 1 | CRUD, models, DTOs, middleware |
| `aider_add_tests` | Yes | 2 | Unit / integration / e2e tests |
| `aider_refactor` | Yes | 2 | Extract, async/await, dedup |
| `aider_document` | Yes | 3 | JSDoc, PyDoc, comments |
| `aider_check_context` | No | any | Token estimate — run first for big tasks |
| `aider_fix_error` | Yes | 3 | Paste error output → model fixes it |
| `aider_implement` | Yes | target + refs* | Spec → implementation, reports lines added |
| `aider_batch_edit` | Yes | unlimited | Same prompt across many files, auto-chunked |
| `aider_search_replace` | No | unlimited | Literal find & replace, dry-run support |

\* `implement` token-budget-checks the combined target + reference file set.

---

## Context budget  (RTX 3080 / 16 K context)

```
Total:              16 186 tokens
  – response:        2 000
  – system:          1 000
  – safety:          1 000
  ─────────────────────────
  Available:        12 186 tokens
```

| Mode | Trigger | Repo map |
|---|---|---|
| Full | < ~8 K used | 1024 tokens |
| Focused | 8–12 K | 512 tokens |
| Minimal | > 12 K | off |

---

## Decision tree

```
What do you need?
│
├─ Fix a broken build / crash / test failure?
│  └── aider_fix_error
│
├─ Implement a new feature from a spec?
│  └── aider_implement
│
├─ Find & replace a string (no model needed)?
│  └── aider_search_replace  (dry_run first!)
│
├─ Same edit across 4+ files?
│  └── aider_batch_edit
│
├─ Quick edit, 1-3 files?
│  └── aider_simple_edit
│
├─ Edit specific lines in a large file?
│  └── aider_focused_edit
│
├─ Generate boilerplate (CRUD, model, DTO…)?
│  └── aider_add_boilerplate
│
├─ Write tests?
│  └── aider_add_tests
│
├─ Refactor (extract, async, dedup…)?
│  └── aider_refactor
│
├─ Add documentation?
│  └── aider_document
│
├─ Not sure if it fits in context?
│  └── aider_check_context  (always safe to run)
│
└─ Complex logic / security / architecture?
   └── Handle it yourself  (Claude Code)
```

---

## Common workflows

### New feature
```
1. [Claude]           Design and write a spec
2. [check_context]    Verify target + reference files fit
3. [implement]        Hand the spec to Aider
4. [add_tests]        Generate tests
5. [document]         Add docs
6. [Claude]           Review security-critical parts
```

### Bug fix (with an error message)
```
1. [Claude]           Reproduce and capture the full error output
2. [fix_error]        Paste error + files (+ context if helpful)
3. [add_tests]        Add a regression test
4. [Claude]           Verify the fix
```

### Mechanical rename across codebase
```
1. [search_replace]   dry_run: true  → confirm match count
2. [search_replace]   dry_run: false → apply
```

### Large refactor (many files)
```
1. [check_context]    See if everything fits in one shot
2a. If yes  → [refactor]     (2 files at a time)
2b. If no   → [batch_edit]   (auto-chunked)
3. [Claude]           Integration review
```

---

## LM Studio settings

```
Model:       qwen2.5-coder-7b-instruct  Q6_K
Context:     16186
Temp:        0.2
Top-P:       0.95
GPU layers:  -1
Batch size:  512
API port:    1234
```

---

## Troubleshooting

| Error | Fix |
|---|---|
| LM Studio not responding | Start it; enable API server; verify port 1234 |
| VRAM overflow | Use `focused_edit`; reduce files; lower context length |
| "Aider not found" | `pip install aider-chat` |
| "Task too large" | Run `check_context`, then use `batch_edit` or split manually |
| Server silent | `claude mcp restart aider-local`; check `~/.aider-mcp-server.log` |

---

## Environment variables

| Variable | Effect |
|---|---|
| `LM_STUDIO_URL` | Override endpoint (default `http://localhost:1234/v1`) |
| `AIDER_MCP_LOG=true` | Log to `~/.aider-mcp-server.log` |
| `DEBUG=true` | Extra stderr messages |

---

## File locations

```
Server bundle:     dist/index.js
Logs:              ~/.aider-mcp-server.log
Skill:             ~/.claude/skills/aider-orchestration/SKILL.md
Aider model cfg:   /tmp/aider-qwen-settings.yml  +  /tmp/aider-qwen-metadata.json
```

---

## Token estimation rules of thumb

| Item | ~Tokens |
|---|---|
| 1 line of code | 4–6 |
| 100 lines | 400–600 |
| Average file | 2 000–4 000 |
| Safe task budget | 12 186 |
