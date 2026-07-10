/**
 * Pure secret-redaction helpers, kept free of any VS Code dependency so they
 * can be unit tested in isolation.
 */

/** Mask any registered secret values and common credential patterns. */
export function redactSecrets(message: string, secrets: Iterable<string>): string {
  let out = message;
  for (const secret of secrets) {
    if (!secret) {
      continue;
    }
    const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "g"), "***");
  }
  out = out.replace(/(password|passwd|pwd|secret|token)\s*[=:]\s*\S+/gi, "$1=***");
  return out;
}
