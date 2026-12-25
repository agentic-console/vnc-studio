# Security Policy

## Supported versions

The latest published version of VNC Studio receives security fixes.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**
(https://github.com/agentic-console/vnc-studio/security/advisories/new).

Include the VNC Studio version, your operating system and VS Code version, and the steps to reproduce. Do not
include real passwords, private keys or internal host names; redact them.

You can expect an acknowledgement within 7 days. Fixes are released as a new version and credited in the
changelog unless you prefer otherwise.

## Scope

In scope: the extension, its local proxy, the SSH askpass bridge, and the display helper.

Out of scope: vulnerabilities in the VNC or SSH servers you connect to, in VS Code itself, or in the OpenSSH
client on your machine.
