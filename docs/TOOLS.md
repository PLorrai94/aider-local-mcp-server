# Tool Reference

All 11 tools exposed by the MCP server. Tools 1–6 and 8–10 delegate to Aider + Qwen2.5-Coder-7B via LM Studio. Tool 7 (`check_context`) and tool 11 (`search_replace`) run entirely locally — zero GPU usage.

---

## 1. aider_simple_edit

Quick, pattern-based edits across 1–3 files. The default tool for small, well-defined changes.

### Input

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `files` | string[] | yes | — | Files to edit (max 3) |
| `prompt` | string | yes | — | What to change |
| `context_mode` | `"minimal"` \| `"auto"` | no | `"auto"` | `"minimal"` disables repo map and auto-commits |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `files_modified` | string[] |
| `tokens_used` | number |
| `warnings` | string[] |

### Example

```json
{
  "files": ["src/utils.ts"],
  "prompt": "Add a formatDate function that returns the date as YYYY-MM-DD"
}
```

**Use when** — adding fields, renaming, small bug fixes, format changes. Under ~5 K tokens total.
**Skip when** — more than 3 files (use `batch_edit`), files > 500 lines (use `focused_edit`).

---

## 2. aider_focused_edit

Edit a specific line range inside a single file. The server extracts just that range (plus optional context lines), runs Aider on the extract, then splices the result back in.

### Input

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `file` | string | yes | — | File to edit |
| `line_start` | int (>= 1) | yes | — | Start of range (1-indexed) |
| `line_end` | int (>= line_start) | yes | — | End of range (inclusive) |
| `prompt` | string | yes | — | What to change |
| `context_lines` | int (0–50) | no | 10 | Extra lines of context above and below |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `original_range` | string |
| `modified_range` | string |
| `tokens_used` | number |

### Example

```json
{
  "file": "src/controller.ts",
  "line_start": 150,
  "line_end": 200,
  "prompt": "Add input validation to the create handler"
}
```

**Use when** — files > 500 lines, tight VRAM, you know exactly which lines to touch.
**Limit** — max 200-line range per call.

---

## 3. aider_add_boilerplate

Generate standard code patterns: CRUD endpoints, models, DTOs, services, and more.

### Input

| Field | Type | Required | Description |
|---|---|---|---|
| `boilerplate_type` | enum | yes | See options below |
| `target_file` | string | yes | File to create or edit |
| `entity_name` | string | yes | E.g. `"User"`, `"Product"` |
| `fields` | `{name, type, required?, description?}[]` | no | Entity fields |
| `framework` | string | no | Auto-detected if omitted |

`boilerplate_type` options: `crud-endpoints`, `rest-api`, `model-class`, `dto`, `service-class`, `controller`, `repository`, `middleware`, `validation`, `error-handler`.

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `files_created` | string[] |
| `files_modified` | string[] |
| `tokens_used` | number |

### Example

```json
{
  "boilerplate_type": "crud-endpoints",
  "target_file": "src/api/products.ts",
  "entity_name": "Product",
  "fields": [
    { "name": "title", "type": "string", "required": true },
    { "name": "price", "type": "number", "required": true }
  ]
}
```

---

## 4. aider_add_tests

Generate unit, integration, or e2e tests. The output test file is placed next to the source with a `.test` suffix.

### Input

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `source_file` | string | yes | — | File to test |
| `test_type` | `"unit"` \| `"integration"` \| `"e2e"` | no | `"unit"` | Kind of tests |
| `test_framework` | string | no | auto | E.g. `"jest"`, `"vitest"` |
| `coverage_target` | int (1–100) | no | 80 | Target coverage % |
| `focus_functions` | string[] | no | all | Limit tests to these functions |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `test_file` | string |
| `tests_generated` | number |
| `tokens_used` | number |

### Example

```json
{
  "source_file": "src/calculator.ts",
  "test_type": "unit",
  "coverage_target": 90,
  "focus_functions": ["add", "multiply"]
}
```

---

## 5. aider_refactor

Refactor code using one of six strategies. Max 2 files to stay within VRAM.

### Input

| Field | Type | Required | Description |
|---|---|---|---|
| `files` | string[] (max 2) | yes | Files to refactor |
| `refactor_type` | enum | yes | See options below |
| `description` | string | yes | What specifically to refactor |

`refactor_type` options: `extract-function`, `extract-class`, `async-await`, `clean-code`, `rename`, `remove-duplication`.

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `files_modified` | string[] |
| `tokens_used` | number |
| `improvements` | string[] |

### Example

```json
{
  "files": ["src/legacy-api.js"],
  "refactor_type": "async-await",
  "description": "Convert all callback-based HTTP calls to async/await"
}
```

---

## 6. aider_document

Add documentation in the style of your choice.

### Input

| Field | Type | Required | Default |
|---|---|---|---|
| `files` | string[] (max 3) | yes | — |
| `doc_style` | `"jsdoc"` \| `"pydoc"` \| `"javadoc"` \| `"inline"` \| `"readme"` | no | `"jsdoc"` |
| `comprehensive` | boolean | no | false |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `files_modified` | string[] |
| `tokens_used` | number |

### Example

```json
{
  "files": ["src/auth.ts"],
  "doc_style": "jsdoc",
  "comprehensive": true
}
```

---

## 7. aider_check_context

Estimate how many tokens a task will consume *before* running it. No GPU usage. Run this first whenever you are unsure whether a task will fit.

### Input

| Field | Type | Required |
|---|---|---|
| `files` | string[] | yes |
| `prompt` | string | yes |

### Output

| Field | Type |
|---|---|
| `estimated_tokens` | number |
| `fits_in_context` | boolean |
| `max_context` | number |
| `recommendations` | string[] |

### Example

```json
{
  "files": ["src/a.ts", "src/b.ts", "src/c.ts"],
  "prompt": "Refactor all three files to use async/await"
}
```

---

## 8. aider_fix_error

Paste an error message or stack trace. The server classifies it locally, then asks Aider to apply a minimal fix. Max 3 files.

### Input

| Field | Type | Required | Description |
|---|---|---|---|
| `error_output` | string | yes | The full error / stack trace |
| `files` | string[] (max 3) | yes | Files involved |
| `context` | string | no | When / how the error occurs |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `error_type` | `"compile"` \| `"runtime"` \| `"test"` \| `"unknown"` |
| `files_modified` | string[] |
| `tokens_used` | number |
| `warnings` | string[] |

### Example

```json
{
  "error_output": "TypeError: Cannot read properties of undefined (reading 'name')\n    at getUser (src/users.ts:42:18)\n    at Object.<anonymous> (src/main.ts:10:3)",
  "files": ["src/users.ts"],
  "context": "Happens when the user ID does not exist in the database"
}
```

### Error-type detection (local, no GPU)

Keywords are checked in priority order:

1. **test** — `test failed`, `assertion`, `expect(`, `jest`, `mocha`, `vitest`. Checked first because test runners produce output that also matches runtime patterns.
2. **compile** — `SyntaxError`, `Cannot find module`, `error TS`, `ImportError` / `importerror`, `compilation error`, `type error: `.
3. **runtime** — requires both (`error` or `exception`) AND (`at ` or `stack` or `traceback`).
4. **unknown** — fallback when nothing matches.

---

## 9. aider_implement

Implement a feature from a written specification. The server reads the target file before and after the Aider call to compute how many lines were added.

### Input

| Field | Type | Required | Description |
|---|---|---|---|
| `description` | string | yes | The spec / feature description |
| `target_file` | string | yes | Primary file to write to |
| `reference_files` | string[] | no | Files included for convention matching |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `lines_added` | number |
| `files_modified` | string[] |
| `tokens_used` | number |
| `warnings` | string[] |

### Example

```json
{
  "description": "Add a validateEmail function. It should accept a string and return true if the address matches standard email format, false otherwise.",
  "target_file": "src/validators.ts",
  "reference_files": ["src/validators.test.ts"]
}
```

`reference_files` are sent to Aider so the model can match existing naming conventions, import patterns, and style.

---

## 10. aider_batch_edit

Apply the same prompt to an unlimited number of files. The server auto-chunks the list so each Aider invocation stays within VRAM. Chunks run sequentially; a failed chunk is recorded as a warning and the batch continues.

### Input

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `files` | string[] (min 1) | yes | — | All files to edit |
| `prompt` | string | yes | — | Edit instruction (applied to every chunk) |
| `chunk_size` | int (1–3) | no | auto | Override the auto-calculated chunk size |

### Output

| Field | Type |
|---|---|
| `success` | boolean |
| `chunks_processed` | number |
| `files_modified` | string[] |
| `tokens_used` | number |
| `warnings` | string[] |

### Example

```json
{
  "files": ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"],
  "prompt": "Add a null-check before every console.log call"
}
```

### How chunking works (when `chunk_size` is not set)

1. `estimateFilesTokens(files)` computes total tokens across all files.
2. `avgTokensPerFile = total / files.length`
3. `suggestChunkSize(fileCount, avgTokensPerFile)` returns 1, 2, or 3 (clamped).
4. Files are sliced into groups of that size and processed in order.

---

## 11. aider_search_replace

Pure local string find-and-replace. Zero GPU / LLM tokens. Good for mechanical renames, import-path swaps, constant renames, and any other literal-text substitution across many files.

### Input

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `files` | string[] (min 1) | yes | — | Files to search |
| `pattern` | string (min 1 char) | yes | — | Literal string to find |
| `replacement` | string | yes | — | What to replace it with (can be empty for deletion) |
| `case_sensitive` | boolean | no | true | Case-sensitive matching |
| `dry_run` | boolean | no | false | Report matches without writing |

### Output

| Field | Type |
|---|---|
| `matches_found` | number |
| `files_modified` | string[] |
| `dry_run` | boolean |

### Example — dry run first

```json
{
  "files": ["src/config.ts", "src/db.ts", "src/api.ts"],
  "pattern": "DB_HOST",
  "replacement": "DATABASE_HOST",
  "dry_run": true
}
```

### Example — live replace

```json
{
  "files": ["src/config.ts", "src/db.ts", "src/api.ts"],
  "pattern": "DB_HOST",
  "replacement": "DATABASE_HOST"
}
```

### Notes

- Regex metacharacters in `pattern` are escaped automatically. The pattern is always a literal string — no regex syntax knowledge needed.
- Case-insensitive mode (`case_sensitive: false`) replaces every case variant with the literal `replacement` string.
- Tool annotations: `destructiveHint: true`, `idempotentHint: true`.
- Two-pass internally: count matches first, then write only if `count > 0 && !dry_run`.
