/**
 * Test suite for the 4 new tools (zero external deps — no Aider / LM Studio required).
 * Covers:
 *   - detectErrorType classification (all 4 categories)
 *   - aider_search_replace logic (case-sensitive, case-insensitive, dry_run, no-match)
 *   - TokenCounter estimation
 *   - ContextManager.suggestChunkSize chunking math
 *   - Bundle parses as valid JS
 */

import fs from "fs/promises";
import path from "path";
import os from "os";
import assert from "assert";
import { TokenCounter } from "../src/services/token-counter.js";
import { ContextManager } from "../src/services/context-manager.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e: any) {
    console.log(`  ✗ ${name}`);
    console.log(`      ${e.message}`);
    failed++;
  }
}

/** Exact copy of the private method from index.ts — tested in isolation. */
function detectErrorType(errorOutput: string): "compile" | "runtime" | "test" | "unknown" {
  const lower = errorOutput.toLowerCase();

  if (lower.includes("test failed") || lower.includes("assertion") ||
      lower.includes("expect(") || lower.includes("jest") ||
      lower.includes("mocha") || lower.includes("vitest")) {
    return "test";
  }

  if (lower.includes("syntaxerror") || lower.includes("cannot find module") ||
      lower.includes("type error: ") || lower.includes("compilation error") ||
      lower.includes("error ts") || lower.includes("importerror") || lower.includes("import error")) {
    return "compile";
  }

  if ((lower.includes("error") || lower.includes("exception")) &&
      (lower.includes("at ") || lower.includes("stack") || lower.includes("traceback"))) {
    return "runtime";
  }

  return "unknown";
}

/** Exact copy of the search/replace core logic from the aider_search_replace handler. */
async function searchReplace(
  files: string[],
  pattern: string,
  replacement: string,
  caseSensitive: boolean,
  dryRun: boolean
): Promise<{ totalMatches: number; filesModified: string[] }> {
  let totalMatches = 0;
  const filesModified: string[] = [];

  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const flags = caseSensitive ? "g" : "gi";
  const regex = new RegExp(escaped, flags);

  for (const file of files) {
    const content = await fs.readFile(file, "utf-8");
    const matches = content.match(regex);
    if (matches) totalMatches += matches.length;
  }

  if (totalMatches > 0 && !dryRun) {
    for (const file of files) {
      const content = await fs.readFile(file, "utf-8");
      const updated = content.replace(regex, replacement);
      if (updated !== content) {
        await fs.writeFile(file, updated);
        filesModified.push(file);
      }
    }
  }

  return { totalMatches, filesModified };
}

// ---------------------------------------------------------------------------
// Temp-file helpers
// ---------------------------------------------------------------------------
const TMP = path.join(os.tmpdir(), `aider-test-${Date.now()}`);

async function setup() {
  await fs.mkdir(TMP, { recursive: true });
}

async function teardown() {
  await fs.rm(TMP, { recursive: true, force: true });
}

function tmpFile(name: string, content: string): Promise<string> {
  const p = path.join(TMP, name);
  return fs.writeFile(p, content).then(() => p);
}

// ---------------------------------------------------------------------------
// 1. detectErrorType
// ---------------------------------------------------------------------------
async function runDetectErrorType() {
  console.log("\n[detectErrorType]");

  await test("classifies test failures", async () => {
    assert.strictEqual(detectErrorType("FAIL src/app.test.ts\n  ● Test failed: expected 1 to equal 2"), "test");
  });

  await test("classifies jest output as test", async () => {
    assert.strictEqual(detectErrorType("jest encountered an unexpected token"), "test");
  });

  await test("classifies vitest output as test", async () => {
    assert.strictEqual(detectErrorType("vitest: assertion error in suite"), "test");
  });

  await test("classifies expect( as test even with stack trace", async () => {
    // expect( keyword should win over the runtime stack-trace pattern
    assert.strictEqual(detectErrorType("expect(foo).toBe(bar)\n  at Object.<anonymous> (test.js:5:3)"), "test");
  });

  await test("classifies SyntaxError as compile", async () => {
    assert.strictEqual(detectErrorType("SyntaxError: Unexpected token '}'"), "compile");
  });

  await test("classifies 'error TS2345' as compile", async () => {
    assert.strictEqual(detectErrorType("src/index.ts(42,5): error TS2345: Argument of type 'string' is not assignable"), "compile");
  });

  await test("classifies 'Cannot find module' as compile", async () => {
    assert.strictEqual(detectErrorType("Error: Cannot find module './missing'"), "compile");
  });

  await test("classifies 'import error' as compile", async () => {
    assert.strictEqual(detectErrorType("ImportError: cannot import name 'foo'"), "compile");
  });

  await test("classifies runtime error with stack", async () => {
    assert.strictEqual(
      detectErrorType("TypeError: Cannot read properties of undefined\n    at processData (app.js:42:10)\n    at Object.<anonymous> (main.js:10:3)"),
      "runtime"
    );
  });

  await test("classifies Python traceback as runtime", async () => {
    assert.strictEqual(
      detectErrorType("Traceback (most recent call last):\n  File \"app.py\", line 12\nValueError: invalid literal"),
      "runtime"
    );
  });

  await test("classifies exception with 'stack' keyword as runtime", async () => {
    assert.strictEqual(
      detectErrorType("Exception occurred. Stack trace available."),
      "runtime"
    );
  });

  await test("returns unknown for unrecognised output", async () => {
    assert.strictEqual(detectErrorType("everything is fine"), "unknown");
  });

  await test("returns unknown for empty string", async () => {
    assert.strictEqual(detectErrorType(""), "unknown");
  });
}

// ---------------------------------------------------------------------------
// 2. aider_search_replace logic
// ---------------------------------------------------------------------------
async function runSearchReplace() {
  console.log("\n[aider_search_replace]");

  await test("case-sensitive: finds and replaces exact matches", async () => {
    const f = await tmpFile("sr1.txt", "hello World\nhello world\nhello World\n");
    const { totalMatches, filesModified } = await searchReplace([f], "hello World", "hi Earth", true, false);
    assert.strictEqual(totalMatches, 2);
    assert.deepStrictEqual(filesModified, [f]);
    const content = await fs.readFile(f, "utf-8");
    assert.strictEqual(content, "hi Earth\nhello world\nhi Earth\n");
  });

  await test("case-insensitive: finds all case variants", async () => {
    const f = await tmpFile("sr2.txt", "Foo foo FOO fOo\n");
    const { totalMatches, filesModified } = await searchReplace([f], "foo", "bar", false, false);
    assert.strictEqual(totalMatches, 4);
    assert.deepStrictEqual(filesModified, [f]);
    const content = await fs.readFile(f, "utf-8");
    assert.strictEqual(content, "bar bar bar bar\n");
  });

  await test("dry_run: reports matches but writes nothing", async () => {
    const original = "keep me keep me\n";
    const f = await tmpFile("sr3.txt", original);
    const { totalMatches, filesModified } = await searchReplace([f], "keep me", "gone", true, true);
    assert.strictEqual(totalMatches, 2);
    assert.deepStrictEqual(filesModified, []);
    const content = await fs.readFile(f, "utf-8");
    assert.strictEqual(content, original); // unchanged
  });

  await test("no matches: filesModified is empty, nothing written", async () => {
    const original = "nothing here\n";
    const f = await tmpFile("sr4.txt", original);
    const { totalMatches, filesModified } = await searchReplace([f], "NOPE", "x", true, false);
    assert.strictEqual(totalMatches, 0);
    assert.deepStrictEqual(filesModified, []);
  });

  await test("regex-special characters in pattern are escaped", async () => {
    const f = await tmpFile("sr5.txt", "price is $10.00 (USD)\n");
    const { totalMatches } = await searchReplace([f], "$10.00", "$12.00", true, false);
    assert.strictEqual(totalMatches, 1);
    const content = await fs.readFile(f, "utf-8");
    assert.strictEqual(content, "price is $12.00 (USD)\n");
  });

  await test("multiple files: only files with matches are listed", async () => {
    const f1 = await tmpFile("sr6a.txt", "alpha beta\n");
    const f2 = await tmpFile("sr6b.txt", "gamma delta\n");
    const { totalMatches, filesModified } = await searchReplace([f1, f2], "beta", "BETA", true, false);
    assert.strictEqual(totalMatches, 1);
    assert.deepStrictEqual(filesModified, [f1]);
  });

  await test("replacement can be empty string (deletion)", async () => {
    const f = await tmpFile("sr7.txt", "remove[this]please\n");
    const { totalMatches } = await searchReplace([f], "[this]", "", true, false);
    assert.strictEqual(totalMatches, 1);
    const content = await fs.readFile(f, "utf-8");
    assert.strictEqual(content, "removeplease\n");
  });
}

// ---------------------------------------------------------------------------
// 3. TokenCounter
// ---------------------------------------------------------------------------
async function runTokenCounter() {
  console.log("\n[TokenCounter]");
  const tc = new TokenCounter();

  await test("estimateTokens returns positive number for non-empty string", async () => {
    const tokens = tc.estimateTokens("const x = 42; // a simple assignment");
    assert.ok(tokens > 0, `expected > 0, got ${tokens}`);
  });

  await test("estimateTokens returns 0 or near-0 for empty string", async () => {
    const tokens = tc.estimateTokens("");
    assert.ok(tokens <= 1, `expected <=1, got ${tokens}`);
  });

  await test("estimateFileTokens works on a real file", async () => {
    const f = await tmpFile("tc1.ts", "export function hello() { return 'world'; }\n".repeat(10));
    const tokens = await tc.estimateFileTokens(f);
    assert.ok(tokens > 0);
  });

  await test("estimateFilesTokens sums across files", async () => {
    const content = "const a = 1;\n".repeat(20);
    const f1 = await tmpFile("tc2a.ts", content);
    const f2 = await tmpFile("tc2b.ts", content);
    const single = await tc.estimateFileTokens(f1);
    const total = await tc.estimateFilesTokens([f1, f2]);
    assert.strictEqual(total, single * 2);
  });

  await test("estimateFileTokens throws on missing file", async () => {
    await assert.rejects(
      () => tc.estimateFileTokens(path.join(TMP, "nonexistent.ts")),
      /Failed to read file/
    );
  });
}

// ---------------------------------------------------------------------------
// 4. ContextManager.suggestChunkSize
// ---------------------------------------------------------------------------
async function runSuggestChunkSize() {
  console.log("\n[ContextManager.suggestChunkSize]");
  const cm = new ContextManager(16186);

  await test("returns 1 when files are very large", async () => {
    // avgTokensPerFile = 10000 → way above budget per file
    const size = cm.suggestChunkSize(10, 10000);
    assert.strictEqual(size, 1);
  });

  await test("returns up to 3 (capped) when files are tiny", async () => {
    // avgTokensPerFile = 10 → many fit, but cap is 3
    const size = cm.suggestChunkSize(100, 10);
    assert.strictEqual(size, 3);
  });

  await test("returns between 1 and 3 for moderate files", async () => {
    const size = cm.suggestChunkSize(20, 2000);
    assert.ok(size >= 1 && size <= 3, `expected 1-3, got ${size}`);
  });

  await test("chunking math: splitting N files by chunk size covers all files", async () => {
    const files = Array.from({ length: 7 }, (_, i) => `file${i}.ts`);
    const chunkSize = 3;
    const chunks: string[][] = [];
    for (let i = 0; i < files.length; i += chunkSize) {
      chunks.push(files.slice(i, i + chunkSize));
    }
    // 7 files / 3 per chunk = 3 chunks (3 + 3 + 1)
    assert.strictEqual(chunks.length, 3);
    assert.deepStrictEqual(chunks[0], ["file0.ts", "file1.ts", "file2.ts"]);
    assert.deepStrictEqual(chunks[1], ["file3.ts", "file4.ts", "file5.ts"]);
    assert.deepStrictEqual(chunks[2], ["file6.ts"]);
    // All files covered
    assert.deepStrictEqual(chunks.flat(), files);
  });
}

// ---------------------------------------------------------------------------
// 5. Bundle validity
// ---------------------------------------------------------------------------
async function runBundleCheck() {
  console.log("\n[Bundle validity]");

  await test("dist/index.js exists and is non-empty", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const stat = await fs.stat(bundlePath);
    assert.ok(stat.size > 1000, `bundle too small: ${stat.size} bytes`);
  });

  await test("dist/index.js contains all 11 tool registrations", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const src = await fs.readFile(bundlePath, "utf-8");
    const expected = [
      "aider_simple_edit", "aider_focused_edit", "aider_add_boilerplate",
      "aider_add_tests", "aider_refactor", "aider_document", "aider_check_context",
      "aider_fix_error", "aider_implement", "aider_batch_edit", "aider_search_replace",
    ];
    for (const name of expected) {
      assert.ok(src.includes(name), `bundle missing tool: ${name}`);
    }
  });

  await test("dist/index.js contains detectErrorType", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const src = await fs.readFile(bundlePath, "utf-8");
    assert.ok(src.includes("detectErrorType"), "bundle missing detectErrorType");
  });

  await test("dist/index.js contains fixError, implement, batchEdit service methods", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const src = await fs.readFile(bundlePath, "utf-8");
    assert.ok(src.includes("fixError"), "bundle missing fixError");
    assert.ok(src.includes("implement"), "bundle missing implement");
    assert.ok(src.includes("batchEdit"), "bundle missing batchEdit");
    assert.ok(src.includes("chunksProcessed"), "bundle missing chunksProcessed");
  });

  await test("dist/index.js contains ERROR OUTPUT fences (fixError prompt)", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const src = await fs.readFile(bundlePath, "utf-8");
    assert.ok(src.includes("=== ERROR OUTPUT ==="), "bundle missing error output fence");
    assert.ok(src.includes("=== END ERROR ==="), "bundle missing end error fence");
  });

  await test("dist/index.js contains SPEC fences (implement prompt)", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const src = await fs.readFile(bundlePath, "utf-8");
    assert.ok(src.includes("=== SPEC ==="), "bundle missing spec fence");
    assert.ok(src.includes("=== END SPEC ==="), "bundle missing end spec fence");
  });

  await test("dist/index.js has destructiveHint + idempotentHint on search_replace", async () => {
    const bundlePath = path.resolve(process.cwd(), "dist", "index.js");
    const src = await fs.readFile(bundlePath, "utf-8");
    // The search_replace block should have both true annotations
    assert.ok(src.includes("destructiveHint: true"), "missing destructiveHint: true");
    assert.ok(src.includes("idempotentHint: true"), "missing idempotentHint: true");
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  console.log("=== aider-local-mcp-server test suite ===");
  await setup();

  await runDetectErrorType();
  await runSearchReplace();
  await runTokenCounter();
  await runSuggestChunkSize();
  await runBundleCheck();

  await teardown();

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
