import * as vscode from "vscode";
import { ConnectionProfile, ProfileDraft, ProfileStore } from "./profileStore";
import { validateHost, validatePort, validateProfileName } from "./validation";

/**
 * Native multi-step dialogs for creating and editing connection profiles. Uses
 * standard VS Code input boxes and quick picks for a consistent, accessible
 * experience without a custom webview form.
 */

async function inputBox(options: vscode.InputBoxOptions): Promise<string | undefined> {
  return vscode.window.showInputBox({ ignoreFocusOut: true, ...options });
}

interface ProfileFormDefaults {
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  rememberPassword?: boolean;
  viewOnly?: boolean;
  verifyServerCert?: boolean;
  pinned?: boolean;
  /** Whether a password is already saved for this profile (edit only). */
  hasStoredPassword?: boolean;
}

interface ProfileFormResult {
  draft: ProfileDraft;
  /** A new VNC password to store, or undefined to leave the stored one unchanged. */
  password?: string;
  /** True when the user turned "remember" off and any stored password should be cleared. */
  forgetStoredPassword: boolean;
}

/**
 * Collect profile fields through a sequence of dialogs. Returns the result, or
 * undefined if the user cancels at any step.
 */
async function runProfileForm(
  store: ProfileStore,
  title: string,
  defaults: ProfileFormDefaults,
  exceptId: string | undefined,
  defaultPort: number
): Promise<ProfileFormResult | undefined> {
  const host = await inputBox({
    title: `${title} (1/5): Host`,
    prompt: "Remote host name or IP address",
    placeHolder: "e.g. 192.0.2.37 or labhost1",
    value: defaults.host ?? "",
    validateInput: validateHost,
  });
  if (host === undefined) {
    return undefined;
  }

  const portStr = await inputBox({
    title: `${title} (2/5): Port`,
    prompt: "VNC port (display :0 is 5900, :1 is 5901)",
    placeHolder: "e.g. 5901 for display :1",
    value: String(defaults.port ?? defaultPort),
    validateInput: validatePort,
  });
  if (portStr === undefined) {
    return undefined;
  }

  const username = await inputBox({
    title: `${title} (3/5): Username (optional)`,
    prompt: "Username for VeNCrypt/PAM authentication. Leave blank for password-only servers.",
    placeHolder: "e.g. user2 (leave blank for password-only servers)",
    value: defaults.username ?? "",
  });
  if (username === undefined) {
    return undefined;
  }

  const name = await inputBox({
    title: `${title} (4/5): Display name`,
    prompt: "A friendly name for this connection",
    placeHolder: "e.g. Lab WS :1",
    value: defaults.name ?? suggestName(host.trim(), Number(portStr)),
    validateInput: (v) => {
      const base = validateProfileName(v);
      if (base) {
        return base;
      }
      if (store.nameExists(v, exceptId)) {
        return "A profile with this name already exists";
      }
      return undefined;
    },
  });
  if (name === undefined) {
    return undefined;
  }

  const options = await vscode.window.showQuickPick(
    [
      {
        label: "Remember password",
        description: "Store the password securely in the OS keychain",
        picked: defaults.rememberPassword ?? false,
        key: "rememberPassword" as const,
      },
      {
        label: "Open in view-only mode",
        description: "Do not send mouse or keyboard input by default",
        picked: defaults.viewOnly ?? false,
        key: "viewOnly" as const,
      },
      {
        label: "Require verified server certificate",
        description: "Reject self-signed or anonymous TLS (stricter, may block some servers)",
        picked: defaults.verifyServerCert ?? false,
        key: "verifyServerCert" as const,
      },
    ],
    {
      title: `${title} (5/5): Options`,
      canPickMany: true,
      placeHolder: "Toggle options, then press Enter (Escape to cancel)",
      ignoreFocusOut: true,
    }
  );
  if (options === undefined) {
    return undefined;
  }
  const chosen = new Set(options.map((o) => o.key));
  const rememberPassword = chosen.has("rememberPassword");

  // When the user opts to remember the password, actually collect the VNC
  // display password now so it is stored. Previously the toggle saved nothing,
  // so the user was prompted on every connect even after "remembering" it.
  let password: string | undefined;
  if (rememberPassword) {
    const entered = await inputBox({
      title: `${title}: VNC display password`,
      prompt: defaults.hasStoredPassword
        ? "Enter the VNC display password (the VNC server's password, not your SSH login). Leave blank to keep the saved one."
        : "Enter the VNC display password (the VNC server's password, not your SSH login). Stored securely in the OS keychain.",
      placeHolder: defaults.hasStoredPassword
        ? "Leave blank to keep the saved password"
        : "VNC display password",
      password: true,
    });
    if (entered === undefined) {
      return undefined;
    }
    if (entered.length > 0) {
      password = entered;
    }
  }

  const draft: ProfileDraft = {
    name: name.trim(),
    host: host.trim(),
    port: Number(portStr),
    username: username.trim().length > 0 ? username.trim() : undefined,
    rememberPassword,
    viewOnly: chosen.has("viewOnly"),
    verifyServerCert: chosen.has("verifyServerCert"),
    pinned: defaults.pinned ?? false,
  };
  return { draft, password, forgetStoredPassword: !rememberPassword };
}

function suggestName(host: string, port: number): string {
  const display = port >= 5900 && port < 6000 ? `:${port - 5900}` : `:${port}`;
  return `${host} ${display}`;
}

/** Create a new profile. Returns the created profile or undefined if cancelled. */
export async function createProfileDialog(
  store: ProfileStore,
  defaultPort: number,
  prefill?: ProfileFormDefaults
): Promise<ConnectionProfile | undefined> {
  const result = await runProfileForm(store, "Add Connection", prefill ?? {}, undefined, defaultPort);
  if (!result) {
    return undefined;
  }
  const profile = await store.addProfile(result.draft);
  if (result.password) {
    await store.setPassword(profile.id, result.password);
  }
  return profile;
}

/** Edit an existing profile in place. */
export async function editProfileDialog(
  store: ProfileStore,
  profile: ConnectionProfile,
  defaultPort: number
): Promise<boolean> {
  const hasStoredPassword =
    profile.rememberPassword && (await store.getPassword(profile.id)) !== undefined;
  const result = await runProfileForm(
    store,
    "Edit Connection",
    {
      name: profile.name,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      rememberPassword: profile.rememberPassword,
      viewOnly: profile.viewOnly,
      verifyServerCert: profile.verifyServerCert,
      pinned: profile.pinned,
      hasStoredPassword,
    },
    profile.id,
    defaultPort
  );
  if (!result) {
    return false;
  }
  await store.updateProfile(profile.id, result.draft);
  if (result.password) {
    await store.setPassword(profile.id, result.password);
  } else if (result.forgetStoredPassword) {
    await store.forgetPassword(profile.id);
  }
  return true;
}

/** Rename a profile through a single input box. */
export async function renameProfileDialog(
  store: ProfileStore,
  profile: ConnectionProfile
): Promise<boolean> {
  const name = await inputBox({
    title: "Rename Connection",
    prompt: "New display name",
    value: profile.name,
    validateInput: (v) => {
      const base = validateProfileName(v);
      if (base) {
        return base;
      }
      if (store.nameExists(v, profile.id)) {
        return "A profile with this name already exists";
      }
      return undefined;
    },
  });
  if (name === undefined) {
    return false;
  }
  await store.updateProfile(profile.id, { name: name.trim() });
  return true;
}

/** Confirm and delete a profile. */
export async function deleteProfileDialog(
  store: ProfileStore,
  profile: ConnectionProfile
): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    `Delete connection "${profile.name}"? Any saved password will also be removed.`,
    { modal: true },
    "Delete"
  );
  if (choice !== "Delete") {
    return false;
  }
  await store.deleteProfile(profile.id);
  return true;
}
