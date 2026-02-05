/**
 * Logger Utility
 * Logs to stderr so it doesn't interfere with MCP stdio communication
 */

import fs from "fs";
import path from "path";

export class Logger {
  private logFile: string;
  private enableFileLogging: boolean;

  constructor() {
    this.logFile = path.join(process.env.HOME || "/tmp", ".aider-mcp-server.log");
    this.enableFileLogging = process.env.AIDER_MCP_LOG === "true";
    
    if (this.enableFileLogging) {
      // Initialize log file
      fs.writeFileSync(this.logFile, `=== Aider MCP Server Log Started at ${new Date().toISOString()} ===\n`);
    }
  }

  private formatMessage(level: string, message: string, data?: any): string {
    const timestamp = new Date().toISOString();
    const dataStr = data ? ` ${JSON.stringify(data)}` : "";
    return `[${timestamp}] [${level}] ${message}${dataStr}`;
  }

  info(message: string, data?: any): void {
    const formatted = this.formatMessage("INFO", message, data);
    console.error(formatted); // stderr doesn't interfere with MCP
    
    if (this.enableFileLogging) {
      fs.appendFileSync(this.logFile, formatted + "\n");
    }
  }

  error(message: string, error?: Error | any): void {
    const formatted = this.formatMessage(
      "ERROR",
      message,
      error instanceof Error ? { message: error.message, stack: error.stack } : error
    );
    console.error(formatted);
    
    if (this.enableFileLogging) {
      fs.appendFileSync(this.logFile, formatted + "\n");
    }
  }

  warn(message: string, data?: any): void {
    const formatted = this.formatMessage("WARN", message, data);
    console.error(formatted);
    
    if (this.enableFileLogging) {
      fs.appendFileSync(this.logFile, formatted + "\n");
    }
  }

  debug(message: string, data?: any): void {
    if (process.env.DEBUG === "true") {
      const formatted = this.formatMessage("DEBUG", message, data);
      console.error(formatted);
      
      if (this.enableFileLogging) {
        fs.appendFileSync(this.logFile, formatted + "\n");
      }
    }
  }

  trace(message: string, data?: any): void {
    if (process.env.TRACE === "true") {
      const formatted = this.formatMessage("TRACE", message, data);
      console.error(formatted);
      
      if (this.enableFileLogging) {
        fs.appendFileSync(this.logFile, formatted + "\n");
      }
    }
  }

  verbose(message: string, data?: any): void {
    if (process.env.VERBOSE === "true") {
      const formatted = this.formatMessage("VERBOSE", message, data);
      console.error(formatted);
      
      if (this.enableFileLogging) {
        fs.appendFileSync(this.logFile, formatted + "\n");
      }
    }
  }
}
