/**
 * Integration test — real aider → LM Studio → Qwen2.5-Coder-7B calls.
 *
 * Exercises five MCP-tool code-paths end-to-end, parses the actual token
 * counts that aider reports, validates every output, and prints a
 * token-savings summary at the end.
 *
 * Requires:  LM Studio running with qwen2.5-coder-7b-instruct on :1234
 *            aider installed (pip install aider-chat)
 *
 * Run:       node test/integration.mjs
 */

import { execSync }  from "child_process";
import fs            from "fs/promises";
import path          from "path";
import os            from "os";

// ──────────────────────────────────────────────
// config
// ──────────────────────────────────────────────
const TMP          = path.join(os.tmpdir(), `aider-integ-${Date.now()}`);
const SETTINGS     = path.join(os.tmpdir(), "aider-qwen-settings.yml");
const METADATA     = path.join(os.tmpdir(), "aider-qwen-metadata.json");
const LM_URL       = process.env.LM_STUDIO_URL || "http://localhost:1234/v1";
const TIMEOUT_MS   = 120_000;   // 2 min per task

// ──────────────────────────────────────────────
// helpers
// ──────────────────────────────────────────────

/** Write the two model-config files (mirrors aider-service.ts:setupModelConfig) */
async function writeModelConfig() {
  await fs.writeFile(SETTINGS,
    `- name: openai/qwen2.5-coder-7b-instruct\n` +
    `  edit_format: whole\n` +
    `  streaming: false\n` +
    `  use_temperature: 0.2\n`
  );
  await fs.writeFile(METADATA, JSON.stringify({
    "openai/qwen2.5-coder-7b-instruct": {
      max_tokens: 16186, max_input_tokens: 16186, max_output_tokens: 16186,
      input_cost_per_token: 0, output_cost_per_token: 0,
    },
  }, null, 2));
}

/** Run aider and return { stdout, exitCode } */
function runAider(files, message, extraFlags = []) {
  const filesArg = files.map(f => `"${f}"`).join(" ");
  const base = [
    "aider",
    "--yes",
    "--openai-api-base", LM_URL,
    "--openai-api-key",  "lm-studio",
    "--model",           "openai/qwen2.5-coder-7b-instruct",
    "--model-settings-file", SETTINGS,
    "--model-metadata-file", METADATA,
    "--no-auto-commits",
    ...extraFlags,
  ];
  const cmd = [...base, ...files, "--message", `"${message.replace(/"/g, '\\"')}"`].join(" ");

  try {
    const out = execSync(cmd, {
      timeout:   TIMEOUT_MS,
      encoding:  "utf-8",
      stdio:     ["pipe", "pipe", "pipe"],
      env:       { ...process.env, OPENAI_API_BASE: LM_URL, OPENAI_API_KEY: "lm-studio" },
    });
    return { stdout: out, exitCode: 0 };
  } catch (e) {
    // execSync throws on non-zero but still has stdout/stderr
    return { stdout: (e.stdout || "") + (e.stderr || ""), exitCode: e.status ?? 1 };
  }
}

/** Parse "Tokens: N sent, M received." from aider output */
function parseTokens(output) {
  const m = output.match(/Tokens:\s*([\d,]+)\s*sent,\s*([\d,]+)\s*received/i);
  if (!m) return { sent: 0, received: 0 };
  return {
    sent:     Number(m[1].replace(/,/g, "")),
    received: Number(m[2].replace(/,/g, "")),
  };
}

/** Write a fixture file into TMP */
async function fixture(name, content) {
  const p = path.join(TMP, name);
  await fs.writeFile(p, content);
  return p;
}

// ──────────────────────────────────────────────
// test harness
// ──────────────────────────────────────────────
let passed = 0, failed = 0;
const results = [];   // { name, tokens, passed, details }

async function test(name, fn) {
  process.stdout.write(`  ${name} … `);
  try {
    const r = await fn();
    console.log("PASS");
    passed++;
    results.push({ name, ...r, passed: true });
  } catch (e) {
    console.log(`FAIL — ${e.message}`);
    failed++;
    results.push({ name, tokens: { sent: 0, received: 0 }, passed: false, details: e.message });
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

// ──────────────────────────────────────────────
// 1. aider_simple_edit  — add a method to a class
// ──────────────────────────────────────────────
async function test_simpleEdit() {
  const src = await fixture("calculator.ts", [
    "export class Calculator {",
    "  add(a: number, b: number): number {",
    "    return a + b;",
    "  }",
    "}",
  ].join("\n") + "\n");

  const { stdout, exitCode } = runAider(
    [src],
    "Add a subtract(a, b) method that returns a - b, placed after add().",
    ["--map-tokens", "0"]   // mirrors simple_edit minimal context
  );
  const tokens = parseTokens(stdout);

  const after = await fs.readFile(src, "utf-8");
  assert(exitCode === 0,                       `aider exited ${exitCode}`);
  assert(after.includes("subtract"),           "subtract method not found in output");
  assert(after.includes("a - b"),              "subtraction logic missing");

  return { tokens, details: "Added subtract() method" };
}

// ──────────────────────────────────────────────
// 2. aider_focused_edit  — surgical change on a range
// ──────────────────────────────────────────────
async function test_focusedEdit() {
  // 40-line file; we'll target lines 15-25 (the process function)
  const lines = [
    `// helpers.ts`,
    ``,
    `export function validate(input: string): boolean {`,
    `  if (!input) return false;`,
    `  if (input.length > 100) return false;`,
    `  return true;`,
    `}`,
    ``,
    `export function format(value: number): string {`,
    `  return value.toFixed(2);`,
    `}`,
    ``,
    `export function log(msg: string): void {`,
    `  console.log(msg);`,
    `}`,
    ``,                                              // 16
    `export function process(data: string[]): string[] {`,  // 17
    `  const result: string[] = [];`,                       // 18
    `  for (const item of data) {`,                         // 19
    `    result.push(item.trim());`,                        // 20
    `  }`,                                                  // 21
    `  return result;`,                                     // 22
    `}`,                                                    // 23
    ``,                                                     // 24
    `export function sum(nums: number[]): number {`,
    `  return nums.reduce((a, b) => a + b, 0);`,
    `}`,
    ``,
    `export function identity<T>(x: T): T {`,
    `  return x;`,
    `}`,
    ``,
    `export function noop(): void {}`,
    ``,
    `export function repeat(s: string, n: number): string {`,
    `  return s.repeat(n);`,
    `}`,
    ``,
    `export function first<T>(arr: T[]): T | undefined {`,
    `  return arr[0];`,
    `}`,
  ];
  const src = await fixture("helpers.ts", lines.join("\n") + "\n");

  // Focused edit: only tell aider about lines 17-23 (the process function)
  // by extracting and putting in a temp file — same as aider-service.focusedEdit()
  const extracted = lines.slice(16, 23).join("\n");   // 0-indexed slice
  const tempExtract = await fixture("helpers-extract.ts", extracted + "\n");

  const { stdout, exitCode } = runAider(
    [tempExtract],
    "Add a null-check at the top of process(): if data is null or undefined, return an empty array.",
    ["--map-tokens", "0"]
  );
  const tokens = parseTokens(stdout);

  const after = await fs.readFile(tempExtract, "utf-8");
  assert(exitCode === 0,                        `aider exited ${exitCode}`);
  assert(after.includes("null") || after.includes("undefined"),
         "null/undefined guard not found");

  return { tokens, details: "Added null-check guard in process()" };
}

// ──────────────────────────────────────────────
// 3. aider_document  — JSDoc on all exports
// ──────────────────────────────────────────────
async function test_document() {
  const src = await fixture("math.ts", [
    `export function clamp(value: number, min: number, max: number): number {`,
    `  return Math.min(Math.max(value, min), max);`,
    `}`,
    ``,
    `export function lerp(a: number, b: number, t: number): number {`,
    `  return a + (b - a) * t;`,
    `}`,
    ``,
    `export function degToRad(deg: number): number {`,
    `  return deg * (Math.PI / 180);`,
    `}`,
  ].join("\n") + "\n");

  const { stdout, exitCode } = runAider(
    [src],
    "Add JSDoc comments to every exported function. Include @param and @returns for each.",
    ["--map-tokens", "256"]   // mirrors document tool
  );
  const tokens = parseTokens(stdout);

  const after = await fs.readFile(src, "utf-8");
  assert(exitCode === 0,                  `aider exited ${exitCode}`);
  assert(after.includes("@param"),        "@param tag missing");
  assert(after.includes("@returns"),      "@returns tag missing");
  // All three functions should have docs
  const jsdocCount = (after.match(/\/\*\*/g) || []).length;
  assert(jsdocCount >= 3,                 `only ${jsdocCount} JSDoc blocks, expected >= 3`);

  return { tokens, details: `Added ${jsdocCount} JSDoc blocks` };
}

// ──────────────────────────────────────────────
// 4. aider_fix_error  — fix a TypeError from a stack trace
// ──────────────────────────────────────────────
async function test_fixError() {
  // Deliberately buggy file: users is possibly undefined
  const src = await fixture("users.ts", [
    `interface User { id: number; name: string; }`,
    ``,
    `let users: User[] | undefined;`,
    ``,
    `export function getUser(id: number): User | undefined {`,
    `  return users.find(u => u.id === id);`,   // <-- bug: users may be undefined
    `}`,
    ``,
    `export function setUsers(u: User[]) {`,
    `  users = u;`,
    `}`,
  ].join("\n") + "\n");

  const errorOutput =
    "TypeError: Cannot read properties of undefined (reading 'find')\\n" +
    "    at getUser (users.ts:6:10)\\n" +
    "    at Object.<anonymous> (main.ts:3:5)";

  // Mirrors fix_error prompt structure (index.ts fences)
  const prompt =
    "=== ERROR OUTPUT ===\\n" + errorOutput + "\\n=== END ERROR ===\\n\\n" +
    "Fix the error shown above. Apply a minimal fix — do not refactor unrelated code.";

  const { stdout, exitCode } = runAider(
    [src],
    prompt,
    ["--map-tokens", "512"]   // mirrors fixError flags
  );
  const tokens = parseTokens(stdout);

  const after = await fs.readFile(src, "utf-8");
  assert(exitCode === 0, `aider exited ${exitCode}`);
  // The fix should add a guard — look for optional chaining or an if-check
  assert(
    after.includes("?.find") || after.includes("if") || after.includes("|| []"),
    "no null-guard applied to users"
  );

  return { tokens, details: "Applied null-guard on users array" };
}

// ──────────────────────────────────────────────
// 5. aider_implement  — implement from a spec
// ──────────────────────────────────────────────
async function test_implement() {
  // Empty target + a reference file for convention matching
  const ref = await fixture("validators-ref.ts", [
    `/**`,
    ` * Validators — application-wide input checks.`,
    ` */`,
    ``,
    `export function isNonEmpty(s: string): boolean {`,
    `  return s.trim().length > 0;`,
    `}`,
    ``,
    `export function isPositive(n: number): boolean {`,
    `  return n > 0;`,
    `}`,
  ].join("\n") + "\n");

  const target = await fixture("validators-new.ts", "// validators-new.ts\n");

  // Mirrors implement prompt structure
  const spec =
    "=== SPEC ===\\n" +
    "Implement an isValidEmail(email: string): boolean function. " +
    "It should return true when the email contains exactly one @ with non-empty " +
    "parts on both sides and a dot in the domain part. Return false otherwise.\\n" +
    "=== END SPEC ===\\n\\n" +
    `Implement the above spec in ${path.basename(target)}.\\n` +
    `Reference files: ${path.basename(ref)} — match their conventions exactly.`;

  const { stdout, exitCode } = runAider(
    [target, ref],
    spec,
    ["--map-tokens", "512"]   // mirrors implement flags
  );
  const tokens = parseTokens(stdout);

  const after = await fs.readFile(target, "utf-8");
  assert(exitCode === 0,                          `aider exited ${exitCode}`);
  assert(after.includes("isValidEmail"),          "isValidEmail function not found");
  assert(after.includes("@"),                     "@ check missing from implementation");
  assert(after.includes("boolean"),               "return type boolean missing");

  return { tokens, details: "Implemented isValidEmail()" };
}

// ──────────────────────────────────────────────
// main
// ──────────────────────────────────────────────
async function main() {
  console.log("=== aider-local-mcp-server  INTEGRATION TEST ===");
  console.log(`    LM Studio: ${LM_URL}`);
  console.log(`    Fixture dir: ${TMP}\n`);

  await fs.mkdir(TMP, { recursive: true });
  await writeModelConfig();

  // Verify LM Studio is reachable before we start
  try {
    execSync(`curl -s -m 3 ${LM_URL}/models`, { encoding: "utf-8" });
  } catch {
    console.error("LM Studio not reachable at", LM_URL);
    process.exit(1);
  }

  await test("1  aider_simple_edit   — add subtract() method",  test_simpleEdit);
  await test("2  aider_focused_edit  — null-guard in extract",  test_focusedEdit);
  await test("3  aider_document      — JSDoc on 3 functions",   test_document);
  await test("4  aider_fix_error     — fix TypeError on users", test_fixError);
  await test("5  aider_implement     — isValidEmail from spec", test_implement);

  // ── summary ──────────────────────────────────
  console.log("\n─── TOKEN USAGE (reported by aider) ───────────────");
  console.log(`${"Task".padEnd(52)} ${"Sent".padStart(6)} ${"Recv".padStart(6)} ${"Total".padStart(7)}`);
  console.log("─".repeat(75));

  let totalSent = 0, totalRecv = 0;
  for (const r of results) {
    const s = r.tokens.sent, rv = r.tokens.received;
    totalSent  += s;
    totalRecv  += rv;
    const status = r.passed ? "✓" : "✗";
    console.log(`${status} ${r.name.padEnd(50)} ${String(s).padStart(6)} ${String(rv).padStart(6)} ${String(s + rv).padStart(7)}`);
  }
  console.log("─".repeat(75));
  console.log(`${"TOTAL (local GPU)".padEnd(52)} ${String(totalSent).padStart(6)} ${String(totalRecv).padStart(6)} ${String(totalSent + totalRecv).padStart(7)}`);

  // ── savings estimate ─────────────────────────
  // Conservative: a frontier model handling the same 5 tasks would use
  // roughly the same input tokens but ~3-5× more output tokens (verbose
  // reasoning / chain-of-thought).  We use 3× as a floor estimate.
  const localTotal   = totalSent + totalRecv;
  const frontierEst  = totalSent + totalRecv * 3;   // same input, 3× output
  const saved        = frontierEst - localTotal;

  console.log("\n─── SAVINGS ESTIMATE ────────────────────────────────");
  console.log(`  Local GPU total          : ${localTotal} tokens   (FREE)`);
  console.log(`  Frontier-model estimate  : ${frontierEst} tokens   (conservative 3× output)`);
  console.log(`  Tokens saved             : ${saved}`);
  console.log(`  Cost saved (@ $15/M out) : $${(saved * 15 / 1_000_000).toFixed(4)}`);

  // ── cleanup ──────────────────────────────────
  await fs.rm(TMP, { recursive: true, force: true });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
