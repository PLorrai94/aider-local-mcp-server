/**
 * Context Manager Service
 * Manages the 16K context window for Qwen2.5-Coder on RTX 3080
 * Ensures we never overflow VRAM by smart context selection
 */

import path from "path";
import os from "os";
import { TokenCounter } from "./token-counter.js";

export class ContextManager {
  public readonly maxTokens: number;
  private readonly safetyBuffer: number;
  private readonly maxUsableTokens: number;
  private tokenCounter: TokenCounter;

  constructor(maxTokens: number = 16186) {
    this.maxTokens = maxTokens;
    // Reserve 4K tokens for:
    // - Model response (2K)
    // - System prompt overhead (1K)
    // - Safety buffer (1K)
    this.safetyBuffer = 4000;
    this.maxUsableTokens = maxTokens - this.safetyBuffer;
    this.tokenCounter = new TokenCounter();
  }

  /**
   * Estimate total tokens for a task (files + prompt + overhead)
   */
  async estimateTaskTokens(
    files: string[],
    prompt: string
  ): Promise<{
    filesTokens: number;
    promptTokens: number;
    overhead: number;
    total: number;
    fitsInContext: boolean;
  }> {
    const filesTokens = await this.tokenCounter.estimateFilesTokens(files);
    const promptTokens = this.tokenCounter.estimateTokens(prompt);
    
    // Overhead includes:
    // - Aider's repo map (if enabled): ~500-1000 tokens
    // - File path strings: ~50 tokens per file
    // - System instructions to model: ~300 tokens
    const overhead = 300 + files.length * 50 + Math.min(1000, filesTokens * 0.1);
    
    const total = filesTokens + promptTokens + overhead;
    const fitsInContext = total <= this.maxUsableTokens;

    return {
      filesTokens,
      promptTokens,
      overhead,
      total,
      fitsInContext,
    };
  }

  /**
   * Determine optimal context mode based on task size
   */
  async determineContextMode(
    files: string[],
    prompt: string
  ): Promise<"minimal" | "focused" | "full"> {
    const estimate = await this.estimateTaskTokens(files, prompt);

    if (estimate.total > this.maxUsableTokens) {
      return "minimal"; // Only absolutely necessary context
    } else if (estimate.total > this.maxUsableTokens * 0.7) {
      return "focused"; // Limited context, disable repo map
    } else {
      return "full"; // Can afford full context with repo map
    }
  }

  /**
   * Calculate how many files can fit in context
   */
  async calculateMaxFiles(
    averageFileSize: number,
    promptTokens: number
  ): Promise<number> {
    const availableForFiles = this.maxUsableTokens - promptTokens - 500; // 500 overhead
    return Math.floor(availableForFiles / averageFileSize);
  }

  /**
   * Build Aider flags based on context constraints
   */
  async getAiderFlags(
    files: string[],
    prompt: string,
    userContextMode?: "minimal" | "auto"
  ): Promise<{
    flags: string[];
    warnings: string[];
  }> {
    const estimate = await this.estimateTaskTokens(files, prompt);
    const flags: string[] = [];
    const warnings: string[] = [];

    // Determine actual context mode
    let contextMode = userContextMode === "minimal" 
      ? "minimal" 
      : await this.determineContextMode(files, prompt);

    // Context mode flags
    if (contextMode === "minimal") {
      flags.push("--no-auto-commits"); // Save tokens
      flags.push("--no-dirty-commits"); // Save tokens
      flags.push("--no-auto-lint"); // Save tokens on linting
      flags.push("--map-tokens", "0"); // Disable repo map entirely
      warnings.push("Using minimal context mode - repo map disabled");
    } else if (contextMode === "focused") {
      flags.push("--no-auto-commits");
      flags.push("--map-tokens", "512"); // Small repo map
      warnings.push("Using focused context mode - limited repo map");
    } else {
      flags.push("--map-tokens", "1024"); // Normal repo map
    }

    // Always disable git operations for speed & token savings
    flags.push("--no-auto-commits");
    
    // Token limit flag for safety
    flags.push("--model-settings-file", path.join(os.tmpdir(), "aider-qwen-settings.yml"));
    flags.push("--model-metadata-file", path.join(os.tmpdir(), "aider-qwen-metadata.json"));

    // If we're near the limit, warn
    if (estimate.total > this.maxUsableTokens * 0.9) {
      warnings.push(
        `Task using ${estimate.total} tokens (${Math.round((estimate.total / this.maxUsableTokens) * 100)}% of safe limit)`
      );
    }

    return { flags, warnings };
  }

  /**
   * Check if we need to use focused editing instead of full file
   */
  async shouldUseFocusedEdit(
    files: string[],
    prompt: string
  ): Promise<{
    shouldUse: boolean;
    reason?: string;
    recommendation?: string;
  }> {
    if (files.length > 1) {
      return {
        shouldUse: false,
        reason: "Multiple files - use simple_edit or batch",
      };
    }

    const fileInfo = await this.tokenCounter.getFileInfo(files[0]);
    const estimate = await this.estimateTaskTokens(files, prompt);

    // If file is large and task doesn't fit comfortably
    if (fileInfo.lines > 500 && estimate.total > this.maxUsableTokens * 0.6) {
      return {
        shouldUse: true,
        reason: `Large file (${fileInfo.lines} lines, ${fileInfo.estimatedTokens} tokens)`,
        recommendation: "Use aider_focused_edit with specific line range",
      };
    }

    return { shouldUse: false };
  }

  /**
   * Get VRAM usage estimate
   */
  getVRAMEstimate(tokens: number): {
    estimatedVRAM_GB: number;
    safe: boolean;
    warning?: string;
  } {
    // Qwen2.5-Coder-7B Q6_K on RTX 3080 10GB:
    // - Model weights: ~6GB
    // - KV cache: ~15-20 bytes per token (depends on context)
    // - Activations: ~1-2GB during generation
    
    const modelWeights = 6.0; // GB
    const kvCachePerToken = 0.000018; // GB per token (~18KB)
    const activations = 1.5; // GB
    
    const kvCache = tokens * kvCachePerToken;
    const total = modelWeights + kvCache + activations;
    const safe = total < 9.5; // Leave 0.5GB buffer

    return {
      estimatedVRAM_GB: total,
      safe,
      warning: safe ? undefined : `VRAM estimate ${total.toFixed(1)}GB exceeds safe limit`,
    };
  }

  /**
   * Suggest optimal chunk size for batch operations
   */
  suggestChunkSize(_totalFiles: number, avgTokensPerFile: number): number {
    const tokensPerChunk = this.maxUsableTokens * 0.8; // Use 80% of safe limit
    const filesPerChunk = Math.floor(tokensPerChunk / avgTokensPerFile);
    return Math.max(1, Math.min(filesPerChunk, 3)); // Between 1-3 files per chunk
  }
}
