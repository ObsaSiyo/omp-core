# agent-ssh

OpenSSH file and command tools for **omp** and **pi**. Supports POSIX hosts, native Windows PowerShell, and SFTP streaming. MIT-licensed, extracted from oh-my-pi with its original attribution retained.

## Requirements

- OpenSSH `ssh` on PATH, configured keys or an SSH agent, and trusted host keys.
- Bun **1.4.4+** on PATH for the managed worker. Set `AGENT_SSH_BUN` to a different Bun executable if needed.
- Node **22.19+** for Node-based pi. The host process never imports the Bun-only engine.

No omp checkout is required. Published `@oh-my-pi/pi-utils` and `pi-natives` packages provide process management and native helpers. Installation does not start SSH connections.

## Install

```sh
# omp
omp plugin install git:github.com/ObsaSiyo/agent-ssh

# pi
pi install git:github.com/ObsaSiyo/agent-ssh
```

Restart the host after installation. Both package manifests point to the checked-in `dist/extensions.js`; no build step is needed for installation from Git.

For a local checkout:

```sh
git clone https://github.com/ObsaSiyo/agent-ssh.git
cd agent-ssh
npm ci
npm run build
# Explicit one-session loading, without changing installed packages:
omp --no-extensions --extension ./dist/extensions.js
pi -e ./dist/extensions.js
```

## Tools

| Tool                               | Operation                                                          |
| ---------------------------------- | ------------------------------------------------------------------ |
| `ssh_read`                         | Bounded UTF-8/base64 read; checksum only for complete reads        |
| `ssh_write`                        | Write complete content; optional atomic replacement                |
| `ssh_edit`                         | Replace content only when the supplied read checksum still matches |
| `ssh_list`, `ssh_stat`, `ssh_home` | Directory entries, path kind, remote HOME                          |
| `ssh_exec`                         | Execute a command in the remote native login shell                 |
| `ssh_upload`, `ssh_download`       | Bounded-memory SFTP streams with progress                          |

Every tool takes `host`, an OpenSSH alias or hostname. Optional `username`, `port`, and `keyPath` override connection details. `configFile` selects a validated JSON host configuration; relative identity paths in it resolve relative to that file. Otherwise, OpenSSH reads its usual configuration. No passwords or private keys are stored by this package.

Remote paths are absolute: `/home/user/file` or `/C:/Users/user/file`. Local upload/download paths resolve against the tool's current working directory. `ssh_edit` takes the **complete replacement content**, not a patch, plus the checksum from a complete `ssh_read`. Keep the same host and transport for the read and edit.

Tools default to `hostKeyPolicy: "strict"`. Establish trust with OpenSSH first; use `accept-new` only when accepting an unknown key is intended. `ssh-config` delegates policy to OpenSSH. Authentication is noninteractive.

File tools use the shell backend by default, selecting PowerShell on Windows. Set `transport: "sftp"` to avoid command-shell requirements. Upload/download always use SFTP. `ssh_exec` uses native login-shell syntax; it does not translate POSIX commands into PowerShell.

These tools do **not** replace built-in tools or add `ssh://` support to pi's built-in `read`. omp's native SSH URL integration remains separate.

## Failure boundaries

- Cancellation and timeouts propagate to SSH. The default deadline is 30 seconds; tools accept 1–300000 ms. Worker response cleanup has an additional five-second bound.
- Only eligible buffered reads may retry once. Commands, writes and streams are never automatically replayed.
- Worker crashes reject outstanding requests. Cancellation/disconnection **does not undo remote effects**. Inspect remote state before retrying a mutation.
- Reads and command output are capped at 1 MiB; larger files use streaming tools. Client and worker each cap pending requests at 32.
- Guarded edits coordinate cooperating writers with exclusive `.omp-lock` markers. Unrelated writers and hard-link aliases are outside this guarantee. Hard crashes can leave markers; never remove one without investigating the abandoned operation.
- Atomic remote replacement is opt-in and can change identity or metadata. Unsupported servers fail closed. Downloads stage privately in the destination directory before local replacement.
- Host approval behavior still applies. The omp adapter declares read/write/exec approval tiers; pi's own approval controls determine its behavior.

## Development

```sh
npm ci
npm run build
npm run check
npm test
npm run test:client
```

Opt-in live integration, using an existing trusted OpenSSH alias:

```sh
AGENT_SSH_TEST_HOST=linux-host npm run test:live
AGENT_SSH_TEST_HOST=windows-host AGENT_SSH_TEST_PLATFORM=windows npm run test:live
```

Live tests create and remove their own unique remote directory. They never edit existing remote files. Default tests do not establish real-host compatibility.

[Feature documentation](docs/README.md) describes boundaries and guarantees. `index.ts` composes the Bun engine and worker; root `extensions.ts` composes the Node-facing adapter. Features depend on injected contracts, not sibling implementations.
