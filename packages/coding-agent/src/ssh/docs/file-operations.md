# File operations

## Responsibility

[file-operations/](../features/file-operations/) coordinates backend-independent file APIs. It receives connection services and backend implementations through [shared contracts](../contracts/backend.ts); it imports neither connection nor backend implementations.

`createFileOperations` is constructed in [index.ts](../index.ts). Callers use the public composed functions:

- `readRemoteFile` and `writeRemoteFile`
- `readRemoteFileForEdit` and `updateRemoteFileIfUnchanged`
- `statRemotePath` and `listRemoteDir`
- `remoteHomeDirectory` and `peekRemoteHomeDirectory`

## Selection and state

By default, operations ensure the connection and inspect host metadata. Windows hosts use the injected PowerShell backend; other hosts use the POSIX backend, which requires a verified transfer shell. `transport: "sftp"` selects the injected SFTP backend without probing a command shell.

Successful HOME lookups are cached per host/account identity and transport, since a chrooted SFTP HOME can differ from shell HOME. Hostname casing and alias labels do not create separate entries; username, port, and key path participate in the key. The cache belongs to the constructed file-operations instance. A cached lookup is not a fresh connection or trust check.

## Contracts

Reads return bounded bytes plus a truncation flag. Writes receive a complete byte buffer. The public operation's timeout covers queue waiting, recovery/backoff, backend selection, connection setup, host probing, and transfer together; later phases do not restart that budget. The default is 30 seconds, and `timeoutMs: 0` disables the operation deadline. Explicit cancellation remains available without a deadline, including before a cached HOME lookup. Directory listing failures propagate instead of becoming empty results.

Guarded edits refuse missing, symbolic-link, directory, or special-file targets and detect checksum mismatches. All backends use exclusive `.omp-lock` markers to serialize cooperating writers to the same path; contention raises `RemoteFileBusyError`. Markers are never automatically stolen. Investigate an abandoned operation before manually removing its stale marker. Unrelated writers and hard-link aliases are outside this guarantee.

Existing-file writes remain in-place by default. `atomic: true` opts into replacement, changing identity and potentially metadata; unsupported atomic operations fail instead of falling back. Consult each backend's document for its filesystem requirements and guarantees.

The composition root wraps these APIs with [resilience](resilience.md), including bounded queues and eligible read retries. Writes and guarded updates are never replayed automatically. Neither resilience nor connection implementations are imported into this feature. The root also exposes `uploadRemoteFile` and `downloadRemoteFile` through the [SFTP backend](sftp-backend.md); streams are consumed once and never automatically replayed.

## Verification

See [file-operation tests](../tests/file-operations/) for directory handling, backend selection, and deadlines, plus [worker tests](../tests/worker/) for guarded editing. omp-specific URI, scoped-setting, and edit-hook tests stay in the host application.
