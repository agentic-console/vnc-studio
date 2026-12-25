// Stores optional SSH passwords in the OS keychain (VS Code SecretStorage),
// never in the SSH config file or its backups. Two scopes:
//   - per host alias  (vncStudio.ssh.<alias>)        the target machine's password
//   - per hop host    (vncStudio.ssh.hop.<host>)     a bastion in a ProxyJump chain
// These let a machine you have not shared a key with still connect unattended,
// answering the ssh password prompt through the existing askpass bridge.
import * as vscode from "vscode";

const HOST_PREFIX = "vncStudio.ssh.host.";
const HOP_PREFIX = "vncStudio.ssh.hop.";
const VNC_PREFIX = "vncStudio.ssh.vnc.";

export class SshSecretStore {
  constructor(private readonly context: vscode.ExtensionContext) {}

  getHostPassword(alias: string): Thenable<string | undefined> {
    return this.context.secrets.get(HOST_PREFIX + alias);
  }

  async setHostPassword(alias: string, password: string | undefined): Promise<void> {
    if (password && password.length) {
      await this.context.secrets.store(HOST_PREFIX + alias, password);
    } else {
      await this.context.secrets.delete(HOST_PREFIX + alias);
    }
  }

  async hasHostPassword(alias: string): Promise<boolean> {
    return (await this.getHostPassword(alias)) !== undefined;
  }

  getHopPassword(host: string): Thenable<string | undefined> {
    return this.context.secrets.get(HOP_PREFIX + normalizeHost(host));
  }

  async setHopPassword(host: string, password: string | undefined): Promise<void> {
    const key = HOP_PREFIX + normalizeHost(host);
    if (password && password.length) {
      await this.context.secrets.store(key, password);
    } else {
      await this.context.secrets.delete(key);
    }
  }

  // The VNC display password for a host reached over SSH Connect. This is the
  // VNC server's own password (RFB auth), distinct from the SSH login password
  // above. Keyed by host alias.
  getDisplayPassword(alias: string): Thenable<string | undefined> {
    return this.context.secrets.get(VNC_PREFIX + alias);
  }

  async setDisplayPassword(alias: string, password: string | undefined): Promise<void> {
    if (password && password.length) {
      await this.context.secrets.store(VNC_PREFIX + alias, password);
    } else {
      await this.context.secrets.delete(VNC_PREFIX + alias);
    }
  }
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}
