# Aider Local Orchestration Skill

Guide Claude Code on when to delegate coding tasks to Aider running with Qwen2.5-Coder-7B locally. The goal: use the free local model for repetitive, pattern-based work and keep complex reasoning for yourself.

---

## Handle yourself (Claude Code) — always

- System architecture and API design
- Security-critical code (auth, crypto, permissions, input validation)
- Novel algorithms and complex business logic
- Performance analysis and optimisation
- Final review of any model-generated code

---

## Tool guide

### `aider_check_context` — run this first for any large task

Estimates tokens with zero GPU usage. Returns whether the task fits and what to do if it does not. Free to call as many times as you want.

---

### `aider_simple_edit` — small, well-defined changes (1-3 files, < 5 K tokens)

- Add / remove fields
- Rename variables or functions
- Add logging or error handling
- Simple bug fixes (typos, missing imports)
- Format conversions

*Example*: "Add an `email` field to the User model"

---

### `aider_focused_edit` — surgical changes in large files

- Files > 500 lines where you know the exact line range
- Tight VRAM budget
- Max 200-line range per call

*Example*: "Refactor the validation logic at lines 300-350"

---

### `aider_add_boilerplate` — pattern-based generation

- CRUD endpoints, REST routes
- Model / DTO / entity classes
- Service, controller, repository layers
- Middleware, validation, error handlers

*Example*: "Create CRUD endpoints for the Product entity"

---

### `aider_add_tests` — test generation

- Unit, integration, or e2e tests
- Raising coverage on an existing file
- Output goes to a `.test` file next to the source

*Example*: "Generate unit tests for Calculator targeting 90% coverage"

---

### `aider_refactor` — code improvements (max 2 files)

- Extract functions or classes
- Callbacks to async/await
- Remove duplication (DRY)
- Clean up dead code

*Example*: "Convert all callbacks in api.js to async/await"

---

### `aider_document` — documentation (max 3 files)

- JSDoc / PyDoc / Javadoc
- Inline comments for complex logic
- README generation

*Example*: "Add comprehensive JSDoc to all public functions in auth.ts"

---

### `aider_fix_error` — error / stack trace to fix (max 3 files)

Paste the **full error output**. The server classifies it automatically (`compile` / `runtime` / `test` / `unknown`) and instructs Aider to apply a minimal fix. Use the optional `context` field to explain when or how the error occurs.

*Example*: "TypeError: Cannot read properties of undefined … at getUser (users.ts:42)"

**Use when** — you have an actual error message or stack trace to paste.
**Do not use when** — the problem is vague ("something is broken"). Investigate first, reproduce, then paste the concrete output.

---

### `aider_implement` — spec to implementation

Write a clear specification. The model implements it in `target_file`. Pass `reference_files` so it can match existing naming and style conventions. The tool reports `lines_added` so you can see exactly how much was written.

*Example*: "Implement a `validateEmail` function that checks RFC-5322 format and returns a boolean"

**Use when** — new functions, new modules, well-defined features with a clear spec.
**Do not use when** — the description is vague. The local 7B model needs a precise spec to produce good output. Write the spec yourself first.

---

### `aider_batch_edit` — same edit across many files (unlimited)

The server auto-chunks the file list so each Aider run stays within VRAM. Chunks run sequentially. A failed chunk becomes a warning — the rest continue. You can override `chunk_size` (1-3) for manual control.

*Example*: "Add null-checks before every console.log" across 10 files

**Use when** — the same mechanical change applies identically to many files.
**Do not use when** — the change differs per file. Use `simple_edit` or `implement` instead.

---

### `aider_search_replace` — literal find & replace (zero GPU)

No LLM tokens consumed. Case-sensitive or case-insensitive. Pattern is always treated as a literal string — no regex knowledge needed. **Always do a `dry_run: true` first** to see the match count before committing.

*Example*: Rename the constant `DB_HOST` to `DATABASE_HOST` across the whole codebase.

**Use when** — renaming constants / imports, swapping strings, any purely mechanical text substitution.
**Do not use when** — the change requires understanding code semantics.

---

## Workflow patterns

### New feature

```
1. [You]               Design the feature, write a clear spec
2. [check_context]     Estimate tokens for target + reference files
3. [implement]         Hand the spec to Aider
4. [You]               Review the output (especially any security paths)
5. [add_tests]         Generate tests
6. [document]          Add documentation
```

### Bug fix — with an error message

```
1. [You]               Reproduce the bug, capture the full error output
2. [fix_error]         Paste error + relevant files + context
3. [add_tests]         Add a regression test
4. [You]               Verify the fix handles edge cases
```

### Bug fix — no error message yet

```
1. [You]               Investigate, identify root cause
2. [simple_edit]       Apply the fix
3. [add_tests]         Regression test
```

### Mechanical rename across codebase

```
1. [search_replace]    dry_run: true  — confirm the match count is what you expect
2. [search_replace]    dry_run: false — apply the replacement
```

### Large refactor (many files)

```
1. [You]               Identify every file that needs changing
2. [check_context]     See if they all fit at once
3a. If yes  → [refactor]    (max 2 files at a time, repeat)
3b. If no   → [batch_edit]  (auto-chunked, single call)
4. [You]               Integration review — make sure everything still works together
```

### Add tests to an existing module

```
1. [check_context]     source file + expected test file location
2. [add_tests]         specify coverage target + focus functions if needed
3. [You]               review generated tests for correctness
```

---

## File-count limits

| Tool | Max files | Notes |
|---|---|---|
| `simple_edit` | 3 | Token budget gate at 12 K |
| `focused_edit` | 1 | Max 200-line range |
| `fix_error` | 3 | Token budget gate at 12 K |
| `implement` | target + refs | Token budget gate on combined set |
| `batch_edit` | unlimited | Auto-chunked into groups of 1-3 |
| `search_replace` | unlimited | Pure local, no token cost |
| `refactor` | 2 | VRAM constraint |
| `document` | 3 | |
| `boilerplate` | 1 | |
| `add_tests` | 2 | source + generated test file |

---

## Key principles

1. **Aider for patterns, Claude for problems.** If it follows a template, delegate it. If it requires deep reasoning, keep it.
2. **`check_context` before anything big.** It is free and tells you exactly what will fit.
3. **`dry_run` before destructive ops.** `search_replace` with `dry_run: true` shows you exactly what will change — zero cost.
4. **Chunk intelligently.** `batch_edit` does this automatically. For `refactor`, you chunk manually (2 files at a time).
5. **Review security-critical code.** Let Aider generate; you review auth, crypto, permissions, and any input that reaches the outside world.
6. **Use the right tool.** Literal text swap → `search_replace`. 1-3 files with model help → `simple_edit`. Same change everywhere → `batch_edit`. New feature → `implement`. Got a stack trace → `fix_error`.
