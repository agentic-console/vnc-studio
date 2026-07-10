import * as vscode from "vscode";
import { redactSecrets } from "./redact";

/**
 * Centralized logging for Vnc Studio. All user-facing diagnostic output flows
 * through this channel. Secrets are redacted defensively before anything is
 * written, so passwords cannot leak into the output panel even if a caller
 * accidentally passes one through.
 */
class Logger {
  private channel: vscode.OutputChannel | undefined;
  private secrets = new Set<string>();

  initialize(channel: vscode.OutputChannel): void {
    this.channel = channel;
  }

  /**
   * Register a sensitive value so any later occurrence of it in log text is
   * masked. Used for passwords supplied at connect time.
   */
  registerSecret(value: string | undefined): void {
    if (value && value.length > 0) {
      this.secrets.add(value);
    }
  }

  clearSecrets(): void {
    this.secrets.clear();
  }

  private redact(message: string): string {
    return redactSecrets(message, this.secrets);
  }

  private write(level: string, message: string): void {
    const line = `[${new Date().toISOString()}] [${level}] ${this.redact(message)}`;
    this.channel?.appendLine(line);
  }

  info(message: string): void {
    this.write("INFO", message);
  }

  warn(message: string): void {
    this.write("WARN", message);
  }

  error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? `${message}: ${err.message}` : message;
    this.write("ERROR", detail);
  }

  debug(message: string): void {
    this.write("DEBUG", message);
  }

  show(): void {
    this.channel?.show(true);
  }
}

export const logger = new Logger();
