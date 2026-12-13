# PowerShell backend

## Responsibility and dependencies

[powershell-backend/](../features/powershell-backend/) implements Windows file operations using an injected command runner. It does not import connections, file operations, or the POSIX backend.

The factory provides the common backend interface and bound Windows operations used by the public API. Shared contracts supply types, reserved exit statuses, and edit errors.

## Paths and command transport

SSH URL paths use `/C:/...` drive syntax. The virtual root `/` lists ready drives. Native paths are validated and converted inside the backend.

Data is quoted with `quotePowerShellLiteral`, not POSIX escaping. `buildPowerShellCommand` encodes scripts as UTF-16LE Base64 and compresses long scripts to reduce command-line size. File bytes travel separately on stdin; Base64 encoding is not a replacement for quoting interpolated data.

File operations use literal-path APIs. Output uses explicit UTF-8 or raw bytes rather than depending on console encoding. Listings are bounded to 1 MiB and reject invalid records.

## Write and edit behavior

Writes stage bytes into a unique temporary file with an owner-only ACL and verify the received byte count before committing. Exclusive `.omp-lock` creation serializes cooperating writers across backends. Existing files are updated in place by default; new or replaceable entries are moved into place. Normal failure cleanup removes owned artifacts. Hard crashes or disconnects can leave stale markers; investigate the abandoned operation before removing one.

Guarded edits reject reparse points and nonregular targets. SHA-256 comparison and an in-place update occur while holding the destination with `FileShare.None`, in addition to the marker. This protects against conflicting opens that honor Windows sharing rules; unrelated writers and hard-link aliases remain outside the marker guarantee. In-place writes can still fail partway through a commit.

`atomic: true` uses .NET `File.Replace` for an existing regular file and `File.Move` for a new one. It checks original write access and rejects reparse points. The filesystem must support replacement; failures propagate without an in-place fallback. Replacement changes identity, and full metadata preservation or power-loss durability is not promised.

## Verification

See [PowerShell backend tests](../tests/powershell-backend/). Local fixtures cover output parsing, failure propagation, cancellation, and timeouts; they do not execute a Windows PowerShell interpreter.

From the repository root, explicitly opt into live verification against a configured SSH host:

```sh
AGENT_SSH_TEST_HOST=windows-host AGENT_SSH_TEST_PLATFORM=windows npm run test:live
```

The standalone live suite creates and removes a unique directory under the remote HOME directory. It exercises native command execution, PowerShell reads/writes, guarded atomic edits, and SFTP streaming. It is skipped without the host variable. The more extensive Windows URI integration suite stays in omp.
