// Pure, testable helpers for deciding which stored SSH password answers a given
// ssh prompt, and for caching answers correctly across multi-hop connections.
// These have no VS Code or filesystem dependencies so they can be unit tested in
// isolation.

/**
 * Extract the host ssh is asking about from a prompt such as
 * "user@host's password:" or "(user@host) Password:". Returns undefined when no
 * host can be identified (e.g. a key passphrase prompt naming a file).
 */
export function hostFromPrompt(prompt: string): string | undefined {
  const at = prompt.match(/@([A-Za-z0-9._-]+)/);
  if (at) {
    return at[1];
  }
  return undefined;
}

/**
 * Build the per-answer cache key. During a single connect flow ssh may prompt
 * several times: once per ProxyJump hop and then for the target. Keying the
 * cache by host (not just prompt kind) keeps distinct passwords apart so a hop's
 * password is never replayed to the target, and vice versa. When no host can be
 * parsed we fall back to the flow alias so a single-host connect still caches.
 */
export function askpassCacheKey(
  host: string | undefined,
  alias: string | undefined,
  kind: string
): string {
  const scope = (host ?? alias ?? "").trim().toLowerCase();
  return `${scope}::${kind}`;
}

/**
 * Decide whether an ssh password prompt is for the connection target itself (as
 * opposed to an intermediate ProxyJump/bastion host). Only the target's stored
 * host password should answer a target prompt; feeding it to a jump host it does
 * not belong to would just fail (and could lock an account).
 *
 * A prompt is treated as the target when no host was parsed from it (the common
 * single-host case) or when the parsed host matches the config alias or its
 * resolved HostName (case-insensitive).
 */
export function isTargetHostPrompt(
  parsedHost: string | undefined,
  alias: string,
  targetHostName?: string
): boolean {
  if (!parsedHost) {
    return true;
  }
  const h = parsedHost.trim().toLowerCase();
  if (h.length === 0) {
    return true;
  }
  if (h === alias.trim().toLowerCase()) {
    return true;
  }
  if (targetHostName && h === targetHostName.trim().toLowerCase()) {
    return true;
  }
  return false;
}
