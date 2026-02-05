/**
 * Token Counter Service
 * Estimates token usage for Qwen2.5-Coder to prevent VRAM overflow
 */

import fs from "fs/promises";

export class TokenCounter {
  // Qwen2.5-Coder uses tiktoken-like tokenization
  // Average: ~1.3 tokens per word, ~4 chars per token for code
  private readonly CHARS_PER_TOKEN = 4;
  private readonly WORDS_PER_TOKEN = 0.75;

  /**
   * Estimate tokens for a text string
   * @param {string} text - The text to estimate tokens for.
   * @returns {number} - The estimated number of tokens.
   */
  estimateTokens(text: string): number {
    // Use character-based estimation for code (more accurate)
    const charEstimate = Math.ceil(text.length / this.CHARS_PER_TOKEN);
    
    // Use word-based estimation for natural language
    const words = text.split(/\s+/).length;
    const wordEstimate = Math.ceil(words / this.WORDS_PER_TOKEN);
    
    // Take average (hybrid approach works best for mixed code/comments)
    return Math.ceil((charEstimate + wordEstimate) / 2);
  }

  /**
   * Estimate tokens for a file
   * @param {string} filepath - The path to the file to estimate tokens for.
   * @returns {Promise<number>} - A promise that resolves with the estimated number of tokens.
   */
  async estimateFileTokens(filepath: string): Promise<number> {
    try {
      const content = await fs.readFile(filepath, "utf-8");
      return this.estimateTokens(content);
    } catch (error) {
      throw new Error(`Failed to read file ${filepath}: ${(error as Error).message}`);
    }
  }

  /**
   * Estimate tokens for multiple files
   * @param {string[]} filepaths - An array of paths to the files to estimate tokens for.
   * @returns {Promise<number>} - A promise that resolves with the total estimated number of tokens.
   */
  async estimateFilesTokens(filepaths: string[]): Promise<number> {
    const estimates = await Promise.all(
      filepaths.map((fp) => this.estimateFileTokens(fp))
    );
    return estimates.reduce((sum, tokens) => sum + tokens, 0);
  }

  /**
   * Get file size info (for deciding whether to load full file)
   * @param {string} filepath - The path to the file to get size info for.
   * @returns {Promise<{sizeBytes: number; estimatedTokens: number; lines: number}>} - A promise that resolves with an object containing the file size in bytes, estimated tokens, and line count.
   */
  async getFileInfo(filepath: string): Promise<{
    sizeBytes: number;
    estimatedTokens: number;
    lines: number;
  }> {
    const content = await fs.readFile(filepath, "utf-8");
    const lines = content.split("\n").length;
    const estimatedTokens = this.estimateTokens(content);
    const sizeBytes = Buffer.byteLength(content, "utf-8");

    return {
      sizeBytes,
      estimatedTokens,
      lines,
    };
  }

  /**
   * Check if files fit in a token budget
   * @param {string[]} filepaths - An array of paths to the files to check.
   * @param {number} budget - The token budget to check against.
   * @returns {Promise<{fits: boolean; totalTokens: number; remaining: number; fileBreakdown: Array<{ file: string; tokens: number }>>} - A promise that resolves with an object containing whether the files fit in the budget, the total estimated tokens, the remaining tokens, and a breakdown of tokens per file.
   */
  async checkFitsInBudget(
    filepaths: string[],
    budget: number
  ): Promise<{
    fits: boolean;
    totalTokens: number;
    remaining: number;
    fileBreakdown: Array<{ file: string; tokens: number }>;
  }> {
    const fileBreakdown = await Promise.all(
      filepaths.map(async (file) => ({
        file,
        tokens: await this.estimateFileTokens(file),
      }))
    );

    const totalTokens = fileBreakdown.reduce((sum, f) => sum + f.tokens, 0);
    const fits = totalTokens <= budget;
    const remaining = budget - totalTokens;

    return {
      fits,
      totalTokens,
      remaining,
      fileBreakdown,
    };
  }

  /**
   * Extract specific line range from file (for focused edits)
   * @param {string} filepath - The path to the file to extract lines from.
   * @param {number} startLine - The starting line number (1-indexed).
   * @param {number} endLine - The ending line number (1-indexed).
   * @param {number} [contextLines=0] - The number of context lines to include before and after the specified range.
   * @returns {Promise<{content: string; actualStart: number; actualEnd: number; estimatedTokens: number}>} - A promise that resolves with an object containing the extracted content, the actual start line, the actual end line, and the estimated tokens for the extracted content.
   */
  async extractLineRange(
    filepath: string,
    startLine: number,
    endLine: number,
    contextLines: number = 0
  ): Promise<{
    content: string;
    actualStart: number;
    actualEnd: number;
    estimatedTokens: number;
  }> {
    const fullContent = await fs.readFile(filepath, "utf-8");
    const lines = fullContent.split("\n");

    // Adjust for 1-indexed line numbers
    const adjustedStart = Math.max(0, startLine - 1 - contextLines);
    const adjustedEnd = Math.min(lines.length, endLine + contextLines);

    const extractedLines = lines.slice(adjustedStart, adjustedEnd);
    const content = extractedLines.join("\n");

    return {
      content,
      actualStart: adjustedStart + 1,
      actualEnd: adjustedEnd,
      estimatedTokens: this.estimateTokens(content),
    };
  }
}
