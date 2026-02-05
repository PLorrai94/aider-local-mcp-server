#!/usr/bin/env node

/**
 * Aider Local MCP Server
 * Optimized for Qwen2.5-Coder-7B running on LM Studio with RTX 3080 10GB
 * 
 * This server intelligently manages context to prevent VRAM overflow and
 * delegates appropriate coding tasks to Aider with local models.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "fs/promises";
import { TokenCounter } from "./services/token-counter.js";
import { ContextManager } from "./services/context-manager.js";
import { AiderService } from "./services/aider-service.js";
import { Logger } from "./utils/logger.js";

class AiderLocalMCPServer {
  private server: McpServer;
  private tokenCounter: TokenCounter;
  private contextManager: ContextManager;
  private aiderService: AiderService;
  private logger: Logger;

  constructor() {
    this.server = new McpServer({
      name: "aider-local-mcp-server",
      version: "1.0.0",
    });

    this.logger = new Logger();
    this.tokenCounter = new TokenCounter();
    this.contextManager = new ContextManager(16186); // LM Studio context length
    this.aiderService = new AiderService(this.logger, this.tokenCounter, this.contextManager);

    this.registerTools();
  }

  private registerTools(): void {
    // Tool 1: Simple file edits (pattern-based, low token usage)
    this.server.registerTool(
      "aider_simple_edit",
      {
        title: "Simple File Edit",
        description: "Edit files using Aider for simple, pattern-based changes like adding fields, renaming variables, adding error handling. Best for tasks under 5K tokens context.",
        inputSchema: z.object({
          files: z.array(z.string()).describe("Files to edit (max 3 files recommended)"),
          prompt: z.string().describe("Clear, specific instruction for the change"),
          context_mode: z.enum(["minimal", "auto"]).default("auto").describe("minimal=only edited files, auto=smart context selection"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
          warnings: z.array(z.string()).optional(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ files, prompt, context_mode }) => {
        try {
          this.logger.info("aider_simple_edit", { files, context_mode });

          // Validate file count
          if (files.length > 3) {
            return this.errorResponse("Too many files. Simple edits support max 3 files. Use aider_batch_edit for more.");
          }

          // Estimate token usage before execution
          const estimate = await this.contextManager.estimateTaskTokens(files, prompt);
          
          if (estimate.total > 12000) { // Leave 4K buffer for response
            return this.errorResponse(
              `Task too large (${estimate.total} tokens estimated). Try:\n` +
              `1. Reduce files (currently ${files.length})\n` +
              `2. Use aider_focused_edit with specific line ranges\n` +
              `3. Split into multiple smaller edits`
            );
          }

          // Execute Aider
          const result = await this.aiderService.simpleEdit({
            files,
            prompt,
            contextMode: context_mode,
          });

          return {
            content: [
              {
                type: "text",
                text: result.output,
              },
            ],
            structuredContent: {
              success: result.success,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
              warnings: result.warnings,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 2: Focused edit with line range (for precise, surgical changes)
    this.server.registerTool(
      "aider_focused_edit",
      {
        title: "Focused Edit with Line Range",
        description: "Edit specific sections of a file using line ranges. Minimizes context to fit in VRAM. Best for surgical changes to large files.",
        inputSchema: z.object({
          file: z.string().describe("File to edit"),
          line_start: z.number().int().positive().describe("Starting line number (1-indexed)"),
          line_end: z.number().int().positive().describe("Ending line number (inclusive)"),
          prompt: z.string().describe("What to change in this section"),
          context_lines: z.number().int().min(0).max(50).default(10).describe("Lines of context around the range (default: 10)"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          original_range: z.string(),
          modified_range: z.string(),
          tokens_used: z.number(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ file, line_start, line_end, prompt, context_lines }) => {
        try {
          this.logger.info("aider_focused_edit", { file, line_start, line_end });

          // Validate line range
          if (line_end < line_start) {
            return this.errorResponse("line_end must be >= line_start");
          }

          const rangeSize = line_end - line_start + 1;
          if (rangeSize > 200) {
            return this.errorResponse(
              `Line range too large (${rangeSize} lines). Max 200 lines.\n` +
              `For larger refactoring, use aider_simple_edit or split into chunks.`
            );
          }

          const result = await this.aiderService.focusedEdit({
            file,
            lineStart: line_start,
            lineEnd: line_end,
            prompt,
            contextLines: context_lines,
          });

          return {
            content: [
              {
                type: "text",
                text: `✅ Focused edit completed\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              original_range: result.originalRange,
              modified_range: result.modifiedRange,
              tokens_used: result.tokensUsed,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 3: Add boilerplate (CRUD, REST endpoints, models, etc.)
    this.server.registerTool(
      "aider_add_boilerplate",
      {
        title: "Add Boilerplate Code",
        description: "Generate boilerplate code like CRUD operations, REST endpoints, models, DTOs. Optimized for pattern-based generation with minimal context.",
        inputSchema: z.object({
          boilerplate_type: z.enum([
            "crud-endpoints",
            "rest-api",
            "model-class",
            "dto",
            "service-class",
            "controller",
            "repository",
            "middleware",
            "validation",
            "error-handler"
          ]).describe("Type of boilerplate to generate"),
          target_file: z.string().describe("File to create or edit"),
          entity_name: z.string().describe("Entity name (e.g., 'User', 'Product')"),
          fields: z.array(z.object({
            name: z.string(),
            type: z.string(),
            required: z.boolean().optional(),
            description: z.string().optional(),
          })).optional().describe("Fields for the entity (for models/DTOs)"),
          framework: z.string().optional().describe("Framework/language (auto-detected if not provided)"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          files_created: z.array(z.string()),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ boilerplate_type, target_file, entity_name, fields, framework }) => {
        try {
          this.logger.info("aider_add_boilerplate", { boilerplate_type, target_file, entity_name });

          const result = await this.aiderService.addBoilerplate({
            type: boilerplate_type,
            targetFile: target_file,
            entityName: entity_name,
            fields: fields || [],
            framework,
          });

          return {
            content: [
              {
                type: "text",
                text: `✅ ${boilerplate_type} boilerplate generated for ${entity_name}\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              files_created: result.filesCreated,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 4: Add tests (optimized for test generation)
    this.server.registerTool(
      "aider_add_tests",
      {
        title: "Generate Tests",
        description: "Generate unit, integration, or e2e tests for a file or function. Uses minimal context for efficiency.",
        inputSchema: z.object({
          source_file: z.string().describe("File to generate tests for"),
          test_type: z.enum(["unit", "integration", "e2e"]).default("unit"),
          test_framework: z.string().optional().describe("Testing framework (auto-detected if not provided)"),
          coverage_target: z.number().int().min(1).max(100).default(80).describe("Target coverage percentage"),
          focus_functions: z.array(z.string()).optional().describe("Specific functions to test (tests all if not provided)"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          test_file: z.string(),
          tests_generated: z.number(),
          tokens_used: z.number(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ source_file, test_type, test_framework, coverage_target, focus_functions }) => {
        try {
          this.logger.info("aider_add_tests", { source_file, test_type, coverage_target });

          const result = await this.aiderService.addTests({
            sourceFile: source_file,
            testType: test_type,
            framework: test_framework,
            coverageTarget: coverage_target,
            focusFunctions: focus_functions,
          });

          return {
            content: [
              {
                type: "text",
                text: `✅ ${test_type} tests generated\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              test_file: result.testFile,
              tests_generated: result.testsGenerated,
              tokens_used: result.tokensUsed,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 5: Refactor code
    this.server.registerTool(
      "aider_refactor",
      {
        title: "Refactor Code",
        description: "Refactor code: extract functions, convert callbacks to async/await, clean up, rename. Context-aware to prevent VRAM overflow.",
        inputSchema: z.object({
          files: z.array(z.string()).max(2).describe("Files to refactor (max 2)"),
          refactor_type: z.enum([
            "extract-function",
            "extract-class",
            "async-await",
            "clean-code",
            "rename",
            "remove-duplication"
          ]),
          description: z.string().describe("Specific refactoring instructions"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
          improvements: z.array(z.string()),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ files, refactor_type, description }) => {
        try {
          this.logger.info("aider_refactor", { files, refactor_type });

          if (files.length > 2) {
            return this.errorResponse("Max 2 files for refactoring to prevent VRAM overflow");
          }

          const result = await this.aiderService.refactor({
            files,
            type: refactor_type,
            description,
          });

          return {
            content: [
              {
                type: "text",
                text: `✅ Refactoring completed\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
              improvements: result.improvements,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 6: Document code
    this.server.registerTool(
      "aider_document",
      {
        title: "Add Documentation",
        description: "Add JSDoc, PyDoc, inline comments, or README documentation. Uses minimal context.",
        inputSchema: z.object({
          files: z.array(z.string()).max(3).describe("Files to document"),
          doc_style: z.enum(["jsdoc", "pydoc", "javadoc", "inline", "readme"]).default("jsdoc"),
          comprehensive: z.boolean().default(false).describe("Generate comprehensive docs vs minimal"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ files, doc_style, comprehensive }) => {
        try {
          this.logger.info("aider_document", { files, doc_style });

          const result = await this.aiderService.document({
            files,
            style: doc_style,
            comprehensive,
          });

          return {
            content: [
              {
                type: "text",
                text: `✅ Documentation added\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 7: Check context size (utility for Claude Code to plan tasks)
    this.server.registerTool(
      "aider_check_context",
      {
        title: "Check Context Size",
        description: "Estimate token usage for a potential Aider task before executing it. Helps plan whether task fits in VRAM.",
        inputSchema: z.object({
          files: z.array(z.string()),
          prompt: z.string(),
        }),
        outputSchema: z.object({
          estimated_tokens: z.number(),
          fits_in_context: z.boolean(),
          max_context: z.number(),
          recommendations: z.array(z.string()),
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
      },
      async ({ files, prompt }) => {
        try {
          const estimate = await this.contextManager.estimateTaskTokens(files, prompt);
          const fitsInContext = estimate.total <= 12000; // Leave 4K buffer

          const recommendations: string[] = [];
          if (!fitsInContext) {
            recommendations.push("Task too large for current context window");
            if (files.length > 1) {
              recommendations.push(`Reduce files from ${files.length} to ${Math.max(1, Math.floor(files.length / 2))}`);
            }
            recommendations.push("Use aider_focused_edit with line ranges");
            recommendations.push("Split into multiple smaller tasks");
          }

          return {
            content: [
              {
                type: "text",
                text: `Context estimate:\n` +
                  `- Files: ${estimate.filesTokens} tokens\n` +
                  `- Prompt: ${estimate.promptTokens} tokens\n` +
                  `- Total: ${estimate.total} tokens\n` +
                  `- Max context: ${this.contextManager.maxTokens}\n` +
                  `- Fits: ${fitsInContext ? '✅ Yes' : '❌ No'}`,
              },
            ],
            structuredContent: {
              estimated_tokens: estimate.total,
              fits_in_context: fitsInContext,
              max_context: this.contextManager.maxTokens,
              recommendations,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 8: Fix an error from its output / stack trace
    this.server.registerTool(
      "aider_fix_error",
      {
        title: "Fix Error from Output",
        description: "Takes an error message or stack trace plus the relevant files and asks the model to apply a minimal fix. Detects error type locally.",
        inputSchema: z.object({
          error_output: z.string().describe("The error message or stack trace to fix"),
          files: z.array(z.string()).describe("Files involved in the error (max 3)"),
          context: z.string().optional().describe("Additional context about when/how the error occurs"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          error_type: z.string(),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
          warnings: z.array(z.string()).optional(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ error_output, files, context }) => {
        try {
          this.logger.info("aider_fix_error", { files, error_output: error_output.substring(0, 120) });

          if (files.length > 3) {
            return this.errorResponse("Too many files. aider_fix_error supports max 3 files.");
          }

          // Token budget check
          const estimate = await this.contextManager.estimateTaskTokens(files, error_output);
          if (estimate.total > 12000) {
            return this.errorResponse(
              `Task too large (${estimate.total} tokens). Reduce files or shorten the error output.`
            );
          }

          const errorType = this.detectErrorType(error_output);

          const result = await this.aiderService.fixError({
            errorOutput: error_output,
            files,
            context,
          });

          return {
            content: [
              {
                type: "text",
                text: `Fix attempted (detected error type: ${errorType})\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              error_type: errorType,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
              warnings: result.warnings,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 9: Implement a feature from a specification
    this.server.registerTool(
      "aider_implement",
      {
        title: "Implement Feature",
        description: "Takes a specification and a target file, implements the feature. Optional reference files for convention matching. Reports lines added via pre/post diff.",
        inputSchema: z.object({
          description: z.string().describe("Specification / description of the feature to implement"),
          target_file: z.string().describe("Primary file to implement the feature in"),
          reference_files: z.array(z.string()).optional().describe("Additional files to use as convention references"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          lines_added: z.number(),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
          warnings: z.array(z.string()).optional(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ description, target_file, reference_files }) => {
        try {
          this.logger.info("aider_implement", { target_file, reference_files });

          const allFiles = [target_file, ...(reference_files || [])];

          // Token budget check on combined file list
          const estimate = await this.contextManager.estimateTaskTokens(allFiles, description);
          if (estimate.total > 12000) {
            return this.errorResponse(
              `Task too large (${estimate.total} tokens). Reduce reference files or shorten the description.`
            );
          }

          // Read target file before to compute diff later
          let linesBefore = 0;
          try {
            const beforeContent = await fs.readFile(target_file, "utf-8");
            linesBefore = beforeContent.split("\n").length;
          } catch {
            // File may not exist yet — that's fine, linesBefore stays 0
          }

          const result = await this.aiderService.implement({
            description,
            targetFile: target_file,
            referenceFiles: reference_files,
          });

          // Read target file after to compute lines_added
          let linesAfter = 0;
          try {
            const afterContent = await fs.readFile(target_file, "utf-8");
            linesAfter = afterContent.split("\n").length;
          } catch {
            // File might not exist if aider failed
          }

          const linesAdded = Math.max(0, linesAfter - linesBefore);

          return {
            content: [
              {
                type: "text",
                text: `Implementation complete (+${linesAdded} lines)\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              lines_added: linesAdded,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
              warnings: result.warnings,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 10: Batch edit — unlimited files, auto-chunked
    this.server.registerTool(
      "aider_batch_edit",
      {
        title: "Batch Edit Files",
        description: "Like simple_edit but supports unlimited files. Auto-chunks files to fit context window. Runs chunks sequentially; per-chunk failures are recorded as warnings and the batch continues.",
        inputSchema: z.object({
          files: z.array(z.string()).min(1).describe("Files to edit (no upper limit — will be chunked automatically)"),
          prompt: z.string().describe("Edit instruction applied to every chunk"),
          chunk_size: z.number().int().min(1).max(3).optional().describe("Override auto chunk size (1-3 files per chunk)"),
        }),
        outputSchema: z.object({
          success: z.boolean(),
          chunks_processed: z.number(),
          files_modified: z.array(z.string()),
          tokens_used: z.number(),
          warnings: z.array(z.string()).optional(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async ({ files, prompt, chunk_size }) => {
        try {
          this.logger.info("aider_batch_edit", { fileCount: files.length, chunk_size });

          // Determine chunk size
          let effectiveChunkSize: number;
          if (chunk_size !== undefined) {
            effectiveChunkSize = chunk_size;
          } else {
            const totalTokens = await this.tokenCounter.estimateFilesTokens(files);
            const avgTokensPerFile = files.length > 0 ? Math.ceil(totalTokens / files.length) : 500;
            effectiveChunkSize = this.contextManager.suggestChunkSize(files.length, avgTokensPerFile);
          }

          // Split files into chunks
          const chunks: string[][] = [];
          for (let i = 0; i < files.length; i += effectiveChunkSize) {
            chunks.push(files.slice(i, i + effectiveChunkSize));
          }

          const result = await this.aiderService.batchEdit({
            chunks,
            prompt,
          });

          return {
            content: [
              {
                type: "text",
                text: `Batch edit done: ${result.chunksProcessed} chunk(s) processed, ${result.filesModified.length} file(s) modified\n\n${result.output}`,
              },
            ],
            structuredContent: {
              success: result.success,
              chunks_processed: result.chunksProcessed,
              files_modified: result.filesModified,
              tokens_used: result.tokensUsed,
              warnings: result.warnings,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );

    // Tool 11: Search & replace (pure local, zero tokens)
    this.server.registerTool(
      "aider_search_replace",
      {
        title: "Search and Replace",
        description: "Pure local string find/replace across one or more files. Supports case-insensitive matching and dry-run mode. Uses zero LLM tokens.",
        inputSchema: z.object({
          files: z.array(z.string()).min(1).describe("Files to search/replace in"),
          pattern: z.string().min(1).describe("String to search for"),
          replacement: z.string().describe("String to replace matches with"),
          case_sensitive: z.boolean().default(true).describe("Whether matching is case-sensitive (default: true)"),
          dry_run: z.boolean().default(false).describe("If true, report matches without writing changes"),
        }),
        outputSchema: z.object({
          matches_found: z.number(),
          files_modified: z.array(z.string()),
          dry_run: z.boolean(),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
        },
      },
      async ({ files, pattern, replacement, case_sensitive, dry_run }) => {
        try {
          this.logger.info("aider_search_replace", { files, pattern, dry_run });

          let totalMatches = 0;
          const filesModified: string[] = [];

          // Escaped pattern for regex use
          const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const flags = case_sensitive ? "g" : "gi";
          const regex = new RegExp(escaped, flags);

          // First pass: count matches
          for (const file of files) {
            const content = await fs.readFile(file, "utf-8");
            const matches = content.match(regex);
            if (matches) {
              totalMatches += matches.length;
            }
          }

          // Second pass: replace only if there are matches and not a dry run
          if (totalMatches > 0 && !dry_run) {
            for (const file of files) {
              const content = await fs.readFile(file, "utf-8");
              const updated = content.replace(regex, replacement);
              if (updated !== content) {
                await fs.writeFile(file, updated);
                filesModified.push(file);
              }
            }
          }

          const summary = dry_run
            ? `[DRY RUN] ${totalMatches} match(es) found across ${files.length} file(s) — no changes written.`
            : totalMatches === 0
              ? `No matches found for pattern "${pattern}".`
              : `Replaced ${totalMatches} match(es) in ${filesModified.length} file(s).`;

          return {
            content: [
              {
                type: "text",
                text: summary,
              },
            ],
            structuredContent: {
              matches_found: totalMatches,
              files_modified: filesModified,
              dry_run,
            },
          };
        } catch (error) {
          return this.handleError(error as Error);
        }
      }
    );
  }

  private detectErrorType(errorOutput: string): "compile" | "runtime" | "test" | "unknown" {
    const lower = errorOutput.toLowerCase();

    // Check test keywords first — test runners produce runtime-like output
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

  private errorResponse(message: string) {
    return {
      content: [
        {
          type: "text" as const,
          text: `❌ Error: ${message}`,
        },
      ],
      isError: true,
    };
  }

  private handleError(error: Error) {
    this.logger.error("Tool execution failed", error);
    return {
      content: [
        {
          type: "text" as const,
          text: `❌ Error: ${error.message}\n\nIf this is a VRAM overflow, try:\n1. Use fewer files\n2. Use aider_focused_edit with line ranges\n3. Split task into smaller pieces`,
        },
      ],
      isError: true,
    };
  }

  async start(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    this.logger.info("Aider Local MCP Server started", { 
      context_window: this.contextManager.maxTokens,
      model: "qwen2.5-coder-7b-instruct"
    });
  }
}

// Start server
const server = new AiderLocalMCPServer();
server.start().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
