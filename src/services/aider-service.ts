/**
 * Aider Service
 * Handles execution of Aider with Qwen2.5-Coder via LM Studio
 */

import { exec } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { TokenCounter } from "./token-counter.js";
import { ContextManager } from "./context-manager.js";
import { Logger } from "../utils/logger.js";

const execAsync = promisify(exec);

interface AiderResult {
  success: boolean;
  output: string;
  tokensUsed: number;
  filesModified: string[];
  warnings: string[];
}

export class AiderService {
  private logger: Logger;
  private tokenCounter: TokenCounter;
  private contextManager: ContextManager;
  private lmStudioUrl: string;

  constructor(
    logger: Logger,
    tokenCounter: TokenCounter,
    contextManager: ContextManager
  ) {
    this.logger = logger;
    this.tokenCounter = tokenCounter;
    this.contextManager = contextManager;
    
    // LM Studio default OpenAI-compatible endpoint
    this.lmStudioUrl = process.env.LM_STUDIO_URL || "http://localhost:1234/v1";
    
    this.setupModelConfig();
  }

  /**
   * Create Aider model configuration for LM Studio.
   * Two files are needed:
   * - model-settings.yml: YAML list of ModelSettings (edit_format, streaming, etc.)
   * - model-metadata.json: litellm model info (context window, costs)
   */
  private async setupModelConfig(): Promise<void> {
    // YAML list — each entry must have "name" plus valid ModelSettings fields
    const settingsYaml =
      `- name: openai/qwen2.5-coder-7b-instruct\n` +
      `  edit_format: whole\n` +
      `  streaming: false\n` +
      `  use_temperature: 0.2\n`;

    const settingsPath = path.join(os.tmpdir(), "aider-qwen-settings.yml");
    await fs.writeFile(settingsPath, settingsYaml);

    // JSON keyed by model name — tells litellm the context window and costs
    const metadata = {
      "openai/qwen2.5-coder-7b-instruct": {
        max_tokens: 16186,
        max_input_tokens: 16186,
        max_output_tokens: 16186,
        input_cost_per_token: 0,
        output_cost_per_token: 0,
      },
    };

    const metadataPath = path.join(os.tmpdir(), "aider-qwen-metadata.json");
    await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2));

    this.logger.info("Aider model config created", { settingsPath, metadataPath });
  }

  /**
   * Execute Aider with smart context management
   */
  private async executeAider(
    files: string[],
    prompt: string,
    additionalFlags: string[] = []
  ): Promise<AiderResult> {
    // Get optimal flags based on context
    const { flags, warnings } = await this.contextManager.getAiderFlags(files, prompt);
    
    // Build Aider command
    const filesArg = files.map(f => `"${f}"`).join(" ");
    const escapedPrompt = prompt.replace(/"/g, '\\"').replace(/\$/g, '\\$');
    
    const allFlags = [
      ...flags,
      ...additionalFlags,
      "--yes", // Auto-confirm
      "--openai-api-base", this.lmStudioUrl,
      "--openai-api-key", "lm-studio",
      "--model", "openai/qwen2.5-coder-7b-instruct", // Tell Aider to use OpenAI format
    ];

    const cmd = `aider ${allFlags.join(" ")} ${filesArg} --message "${escapedPrompt}"`;
    
    this.logger.info("Executing Aider", { cmd: cmd.substring(0, 200) + "..." });

    try {
      const startTime = Date.now();
      const { stdout, stderr } = await execAsync(cmd, {
        maxBuffer: 1024 * 1024 * 10, // 10MB buffer
        timeout: 180000, // 3 min timeout
        cwd: process.cwd(),
        env: {
          ...process.env,
          OPENAI_API_BASE: this.lmStudioUrl,
          OPENAI_API_KEY: "lm-studio",
        },
      });
      const duration = Date.now() - startTime;

      // Parse output to find modified files
      const filesModified = this.parseModifiedFiles(stdout);
      
      // Estimate tokens used
      const tokensUsed = await this.estimateTokensUsed(files, prompt);

      this.logger.info("Aider completed", { duration, filesModified, tokensUsed });

      return {
        success: true,
        output: stdout,
        tokensUsed,
        filesModified,
        warnings: [...warnings, ...(stderr ? [stderr] : [])],
      };
    } catch (error: any) {
      const errorMsg = error.message || String(error);
      
      // Check for VRAM overflow
      if (errorMsg.includes("CUDA out of memory") || errorMsg.includes("OutOfMemoryError")) {
        this.logger.error("VRAM overflow detected", { error: errorMsg });
        throw new Error(
          "VRAM overflow! Try:\n" +
          "1. Use aider_focused_edit with smaller line range\n" +
          "2. Reduce number of files\n" +
          "3. Use minimal context mode\n" +
          "4. Check LM Studio settings (reduce context length?)"
        );
      }

      this.logger.error("Aider execution failed", { error: errorMsg });
      throw new Error(`Aider failed: ${errorMsg}`);
    }
  }

  /**
   * Parse Aider output to find modified files
   */
  private parseModifiedFiles(output: string): string[] {
    const modified: string[] = [];
    const lines = output.split("\n");
    
    for (const line of lines) {
      // Aider outputs "Applied edit to <filename>"
      if (line.includes("Applied edit to")) {
        const match = line.match(/Applied edit to (.+)/);
        if (match) modified.push(match[1].trim());
      }
      // Or "Modified <filename>"
      if (line.includes("Modified")) {
        const match = line.match(/Modified (.+)/);
        if (match) modified.push(match[1].trim());
      }
    }
    
    return [...new Set(modified)]; // Deduplicate
  }

  /**
   * Estimate tokens used in the operation
   */
  private async estimateTokensUsed(files: string[], prompt: string): Promise<number> {
    const estimate = await this.contextManager.estimateTaskTokens(files, prompt);
    // Add estimate for response (usually 20-30% of input)
    return Math.ceil(estimate.total * 1.25);
  }

  /**
   * Simple edit operation
   */
  async simpleEdit(params: {
    files: string[];
    prompt: string;
    contextMode?: "minimal" | "auto";
  }): Promise<AiderResult> {
    const additionalFlags = [];
    
    if (params.contextMode === "minimal") {
      additionalFlags.push("--no-auto-commits", "--no-dirty-commits");
    }

    return await this.executeAider(params.files, params.prompt, additionalFlags);
  }

  /**
   * Focused edit with line range
   */
  async focusedEdit(params: {
    file: string;
    lineStart: number;
    lineEnd: number;
    prompt: string;
    contextLines: number;
  }): Promise<AiderResult & { originalRange: string; modifiedRange: string }> {
    // Extract the line range
    const extracted = await this.tokenCounter.extractLineRange(
      params.file,
      params.lineStart,
      params.lineEnd,
      params.contextLines
    );

    // Create a temp file with just this range
    const tempFile = path.join(os.tmpdir(), `aider-focused-${Date.now()}.tmp`);
    await fs.writeFile(tempFile, extracted.content);

    // Run Aider on the temp file
    const enhancedPrompt = 
      `Edit lines ${params.lineStart}-${params.lineEnd} of ${params.file}:\n${params.prompt}\n\n` +
      `Context: This is an extract from a larger file. Only modify the requested section.`;

    const result = await this.executeAider([tempFile], enhancedPrompt, [
      "--no-auto-commits",
      "--map-tokens", "0", // No repo map for focused edits
    ]);

    // Read the modified temp file
    const modifiedContent = await fs.readFile(tempFile, "utf-8");
    
    // Apply changes back to original file
    const originalFile = await fs.readFile(params.file, "utf-8");
    const originalLines = originalFile.split("\n");
    
    // Replace the range
    const modifiedLines = modifiedContent.split("\n");
    originalLines.splice(
      extracted.actualStart - 1,
      extracted.actualEnd - extracted.actualStart + 1,
      ...modifiedLines
    );
    
    await fs.writeFile(params.file, originalLines.join("\n"));
    
    // Cleanup
    await fs.unlink(tempFile);

    return {
      ...result,
      originalRange: extracted.content,
      modifiedRange: modifiedContent,
      filesModified: [params.file],
    };
  }

  /**
   * Add boilerplate code
   */
  async addBoilerplate(params: {
    type: string;
    targetFile: string;
    entityName: string;
    fields: Array<{ name: string; type: string; required?: boolean; description?: string }>;
    framework?: string;
  }): Promise<AiderResult & { filesCreated: string[] }> {
    const { type, targetFile, entityName, fields, framework } = params;

    // Build detailed prompt based on boilerplate type
    let prompt = "";
    
    switch (type) {
      case "crud-endpoints":
        prompt = `Create CRUD REST endpoints for ${entityName} entity in ${targetFile}.\n`;
        if (fields.length > 0) {
          prompt += `Fields: ${fields.map(f => `${f.name}: ${f.type}`).join(", ")}\n`;
        }
        prompt += `Include: GET (list & single), POST (create), PUT (update), DELETE.\n`;
        if (framework) prompt += `Framework: ${framework}\n`;
        break;
        
      case "model-class":
        prompt = `Create a ${entityName} model class in ${targetFile}.\n`;
        if (fields.length > 0) {
          prompt += `Fields:\n${fields.map(f => 
            `- ${f.name}: ${f.type}${f.required ? ' (required)' : ''}${f.description ? ' - ' + f.description : ''}`
          ).join("\n")}\n`;
        }
        prompt += `Include validation, getters/setters if appropriate.\n`;
        break;
        
      case "rest-api":
        prompt = `Create REST API routes for ${entityName} in ${targetFile}.\n`;
        prompt += `Include proper HTTP methods, status codes, error handling.\n`;
        break;
        
      case "dto":
        prompt = `Create Data Transfer Object (DTO) for ${entityName} in ${targetFile}.\n`;
        if (fields.length > 0) {
          prompt += `Fields:\n${fields.map(f => `- ${f.name}: ${f.type}`).join("\n")}\n`;
        }
        prompt += `Include validation decorators.\n`;
        break;
        
      default:
        prompt = `Create ${type} boilerplate for ${entityName} in ${targetFile}.\n`;
    }

    const result = await this.executeAider([targetFile], prompt, [
      "--map-tokens", "512", // Small map for boilerplate
    ]);

    return {
      ...result,
      filesCreated: result.filesModified.filter(f => !result.filesModified.includes(f)),
    };
  }

  /**
   * Add tests
   */
  async addTests(params: {
    sourceFile: string;
    testType: "unit" | "integration" | "e2e";
    framework?: string;
    coverageTarget: number;
    focusFunctions?: string[];
  }): Promise<AiderResult & { testFile: string; testsGenerated: number }> {
    const { sourceFile, testType, framework, coverageTarget, focusFunctions } = params;

    // Determine test file path
    const ext = path.extname(sourceFile);
    const base = path.basename(sourceFile, ext);
    const dir = path.dirname(sourceFile);
    const testFile = path.join(dir, `${base}.test${ext}`);

    let prompt = `Generate ${testType} tests for ${sourceFile}.\n`;
    prompt += `Target coverage: ${coverageTarget}%\n`;
    
    if (framework) {
      prompt += `Framework: ${framework}\n`;
    }
    
    if (focusFunctions && focusFunctions.length > 0) {
      prompt += `Focus on testing these functions: ${focusFunctions.join(", ")}\n`;
    }
    
    prompt += `\nInclude:\n`;
    prompt += `- Happy path tests\n`;
    prompt += `- Edge cases\n`;
    prompt += `- Error handling\n`;
    prompt += `- Input validation\n`;

    const result = await this.executeAider([sourceFile, testFile], prompt, [
      "--map-tokens", "256", // Minimal map for test generation
    ]);

    // Count tests generated (rough estimate)
    const testContent = await fs.readFile(testFile, "utf-8");
    const testMatches = testContent.match(/\b(test|it)\s*\(/g);
    const testsGenerated = testMatches ? testMatches.length : 0;

    return {
      ...result,
      testFile,
      testsGenerated,
    };
  }

  /**
   * Refactor code
   */
  async refactor(params: {
    files: string[];
    type: string;
    description: string;
  }): Promise<AiderResult & { improvements: string[] }> {
    const { files, type, description } = params;

    let prompt = `Refactor (${type}): ${description}\n\n`;
    
    switch (type) {
      case "extract-function":
        prompt += `Extract repeated code into reusable functions.\n`;
        break;
      case "extract-class":
        prompt += `Extract related functionality into a new class.\n`;
        break;
      case "async-await":
        prompt += `Convert callbacks and promises to async/await.\n`;
        break;
      case "clean-code":
        prompt += `Clean up code: remove dead code, improve readability, fix formatting.\n`;
        break;
      case "rename":
        prompt += `Rename variables, functions, classes for clarity.\n`;
        break;
      case "remove-duplication":
        prompt += `Remove code duplication using DRY principle.\n`;
        break;
    }

    const result = await this.executeAider(files, prompt);

    // Parse improvements from output
    const improvements = this.parseImprovements(result.output);

    return {
      ...result,
      improvements,
    };
  }

  /**
   * Add documentation
   */
  async document(params: {
    files: string[];
    style: string;
    comprehensive: boolean;
  }): Promise<AiderResult> {
    const { files, style, comprehensive } = params;

    let prompt = `Add ${style} documentation to the code.\n`;
    
    if (comprehensive) {
      prompt += `Be comprehensive:\n`;
      prompt += `- Document all public functions/methods\n`;
      prompt += `- Include parameter descriptions\n`;
      prompt += `- Include return types\n`;
      prompt += `- Add examples where helpful\n`;
      prompt += `- Document complex logic\n`;
    } else {
      prompt += `Add minimal documentation:\n`;
      prompt += `- Document public API only\n`;
      prompt += `- Brief descriptions\n`;
    }

    return await this.executeAider(files, prompt, [
      "--map-tokens", "256",
    ]);
  }

  /**
   * Fix an error given its output / stack trace
   */
  async fixError(params: {
    errorOutput: string;
    files: string[];
    context?: string;
  }): Promise<AiderResult> {
    let prompt =
      `=== ERROR OUTPUT ===\n${params.errorOutput}\n=== END ERROR ===\n\n` +
      `Fix the error shown above. Apply a minimal fix — do not refactor unrelated code.\n`;

    if (params.context) {
      prompt += `\nAdditional context: ${params.context}\n`;
    }

    return await this.executeAider(params.files, prompt, [
      "--map-tokens", "512",
    ]);
  }

  /**
   * Implement a feature from a specification
   */
  async implement(params: {
    description: string;
    targetFile: string;
    referenceFiles?: string[];
  }): Promise<AiderResult> {
    const refs = params.referenceFiles || [];
    const allFiles = [params.targetFile, ...refs];

    let prompt =
      `=== SPEC ===\n${params.description}\n=== END SPEC ===\n\n` +
      `Implement the above spec in ${params.targetFile}.\n`;

    if (refs.length > 0) {
      prompt +=
        `Reference files: ${refs.join(", ")} — match their conventions exactly.\n`;
    }

    return await this.executeAider(allFiles, prompt, [
      "--map-tokens", "512",
    ]);
  }

  /**
   * Batch edit: run Aider sequentially on pre-chunked file groups
   */
  async batchEdit(params: {
    chunks: string[][];
    prompt: string;
  }): Promise<AiderResult & { chunksProcessed: number }> {
    const allWarnings: string[] = [];
    const allFilesModified: string[] = [];
    let totalTokensUsed = 0;
    let anyChunkFailed = false;
    let chunksProcessed = 0;
    const outputs: string[] = [];

    for (const chunk of params.chunks) {
      try {
        const result = await this.executeAider(chunk, params.prompt, [
          "--map-tokens", "256",
        ]);
        outputs.push(result.output);
        allFilesModified.push(...result.filesModified);
        totalTokensUsed += result.tokensUsed;
        allWarnings.push(...result.warnings);
      } catch (error: any) {
        anyChunkFailed = true;
        allWarnings.push(`Chunk [${chunk.join(", ")}] failed: ${error.message || String(error)}`);
      }
      chunksProcessed++;
    }

    return {
      success: !anyChunkFailed,
      output: outputs.join("\n---\n"),
      tokensUsed: totalTokensUsed,
      filesModified: [...new Set(allFilesModified)],
      warnings: allWarnings,
      chunksProcessed,
    };
  }

  /**
   * Parse improvements from refactoring output
   */
  private parseImprovements(output: string): string[] {
    const improvements: string[] = [];
    const lines = output.split("\n");
    
    for (const line of lines) {
      if (line.includes("Extracted") || line.includes("Refactored") || 
          line.includes("Removed") || line.includes("Improved")) {
        improvements.push(line.trim());
      }
    }
    
    return improvements.length > 0 ? improvements : ["Refactoring completed"];
  }
}
