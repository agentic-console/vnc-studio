import * as vscode from "vscode";

const PROFILES_KEY = "vncStudio.profiles";
const RECENTS_KEY = "vncStudio.recents";
const SECRET_PREFIX = "vncStudio.pw.";
const MAX_RECENTS = 15;

/**
 * A saved, named connection profile. Passwords are never stored here; when the
 * user opts in to remembering a password it is kept in the OS keychain through
 * VS Code SecretStorage, keyed by the profile id.
 */
export interface ConnectionProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username?: string;
  rememberPassword: boolean;
  pinned: boolean;
  viewOnly?: boolean;
  /** Require a verifiable server certificate (X509). Off by default. */
  verifyServerCert?: boolean;
  lastUsed?: number;
  createdAt: number;
}

/** Lightweight, auto-captured history entry (no secrets, no name). */
export interface RecentConnection {
  host: string;
  port: number;
  username?: string;
  lastUsed: number;
}

export type ProfileDraft = Omit<ConnectionProfile, "id" | "createdAt">;

function generateId(): string {
  return "p_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

/**
 * Persists connection profiles and recent-connection history. Profile metadata
 * lives in global state (so it follows the user across windows); remembered
 * passwords live only in SecretStorage.
 */
export class ProfileStore {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  // --- Profiles -----------------------------------------------------------

  listProfiles(): ConnectionProfile[] {
    const profiles = this.context.globalState.get<ConnectionProfile[]>(PROFILES_KEY, []);
    return [...profiles].sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      return (b.lastUsed ?? b.createdAt) - (a.lastUsed ?? a.createdAt);
    });
  }

  getProfile(id: string): ConnectionProfile | undefined {
    return this.listProfiles().find((p) => p.id === id);
  }

  async addProfile(draft: ProfileDraft): Promise<ConnectionProfile> {
    const profile: ConnectionProfile = { ...draft, id: generateId(), createdAt: Date.now() };
    const profiles = this.context.globalState.get<ConnectionProfile[]>(PROFILES_KEY, []);
    profiles.push(profile);
    await this.context.globalState.update(PROFILES_KEY, profiles);
    this.emitter.fire();
    return profile;
  }

  async updateProfile(id: string, changes: Partial<ProfileDraft>): Promise<void> {
    const profiles = this.context.globalState.get<ConnectionProfile[]>(PROFILES_KEY, []);
    const idx = profiles.findIndex((p) => p.id === id);
    if (idx === -1) {
      return;
    }
    const previous = profiles[idx];
    profiles[idx] = { ...previous, ...changes };
    await this.context.globalState.update(PROFILES_KEY, profiles);
    // If remembering was turned off, drop any stored secret.
    if (changes.rememberPassword === false && previous.rememberPassword) {
      await this.forgetPassword(id);
    }
    this.emitter.fire();
  }

  async deleteProfile(id: string): Promise<void> {
    const profiles = this.context.globalState.get<ConnectionProfile[]>(PROFILES_KEY, []);
    const filtered = profiles.filter((p) => p.id !== id);
    await this.context.globalState.update(PROFILES_KEY, filtered);
    await this.forgetPassword(id);
    this.emitter.fire();
  }

  async duplicateProfile(id: string): Promise<ConnectionProfile | undefined> {
    const source = this.getProfile(id);
    if (!source) {
      return undefined;
    }
    const copy: ProfileDraft = {
      name: `${source.name} (copy)`,
      host: source.host,
      port: source.port,
      username: source.username,
      rememberPassword: false,
      pinned: false,
      viewOnly: source.viewOnly,
      verifyServerCert: source.verifyServerCert,
    };
    return this.addProfile(copy);
  }

  async togglePin(id: string): Promise<void> {
    const profile = this.getProfile(id);
    if (profile) {
      await this.updateProfile(id, { pinned: !profile.pinned });
    }
  }

  async markUsed(id: string): Promise<void> {
    const profiles = this.context.globalState.get<ConnectionProfile[]>(PROFILES_KEY, []);
    const idx = profiles.findIndex((p) => p.id === id);
    if (idx === -1) {
      return;
    }
    profiles[idx] = { ...profiles[idx], lastUsed: Date.now() };
    await this.context.globalState.update(PROFILES_KEY, profiles);
    this.emitter.fire();
  }

  /** True if a profile name is already taken (case-insensitive). */
  nameExists(name: string, exceptId?: string): boolean {
    const target = name.trim().toLowerCase();
    return this.listProfiles().some(
      (p) => p.id !== exceptId && p.name.trim().toLowerCase() === target
    );
  }

  // --- Remembered passwords (SecretStorage) -------------------------------

  async getPassword(id: string): Promise<string | undefined> {
    return this.context.secrets.get(SECRET_PREFIX + id);
  }

  async setPassword(id: string, password: string): Promise<void> {
    await this.context.secrets.store(SECRET_PREFIX + id, password);
    this.emitter.fire();
  }

  async forgetPassword(id: string): Promise<void> {
    await this.context.secrets.delete(SECRET_PREFIX + id);
  }

  // --- Recents ------------------------------------------------------------

  listRecents(): RecentConnection[] {
    return this.context.globalState.get<RecentConnection[]>(RECENTS_KEY, []);
  }

  async addRecent(entry: Omit<RecentConnection, "lastUsed">): Promise<void> {
    const existing = this.listRecents().filter(
      (c) => !(c.host === entry.host && c.port === entry.port)
    );
    existing.unshift({ ...entry, lastUsed: Date.now() });
    await this.context.globalState.update(RECENTS_KEY, existing.slice(0, MAX_RECENTS));
    this.emitter.fire();
  }

  async removeRecent(host: string, port: number): Promise<void> {
    const filtered = this.listRecents().filter((c) => !(c.host === host && c.port === port));
    await this.context.globalState.update(RECENTS_KEY, filtered);
    this.emitter.fire();
  }

  async clearRecents(): Promise<void> {
    await this.context.globalState.update(RECENTS_KEY, []);
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
