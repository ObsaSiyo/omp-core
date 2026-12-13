# POSIX backend

## Responsibility and dependencies

[posix-backend/](../features/posix-backend/) implements the [file backend contract](../contracts/backend.ts) using remote POSIX commands. Its factory receives a command runner and a host-information function. It does not import connections, file operations, or another backend.

A verified `sh`, `bash`, or `zsh` transfer shell is required. Remote arguments use the existing POSIX quoting helper; commands are wrapped in the verified shell rather than assuming the login shell understands POSIX syntax. Directory scripts travel on stdin to avoid nested login-shell quoting differences.

## Reads and listings

Reads fetch one byte beyond the requested limit to distinguish exact-size files from truncated results. A missing file uses a reserved exit status, not stderr text matching.

Directory listings include immediate children and dotfiles, preserve whitespace/newlines through NUL-delimited records, and refuse malformed or oversized output. The limit is 1 MiB; entries sort directories first, then by name.

## Writes and guarded edits

Writes exclusively stage stdin in a private temporary file beside the destination and verify the complete byte count before acquiring a `.omp-lock` marker. Directory targets and special files are refused. Existing regular files are updated in place by default to preserve identity and metadata; new paths and eligible symlinks use rename-based replacement. Normal exit and handled termination clean owned artifacts.

An in-place commit is not atomic: a remote I/O failure can leave partial contents. Guarded edits check the expected POSIX `cksum` while holding the exclusive marker and reject symlinks and nonregular targets. All backends share the marker convention; they serialize cooperating writers to the same path, not arbitrary external writers or hard-link aliases. A killed process or disconnect can leave a stale marker; writes fail closed until the abandoned operation is investigated.

`atomic: true` renames the staged file into place. Existing-file write permission is still required; ordinary mode bits are retained, but identity, ownership, ACLs, extended attributes, and hard-link relationships are not preserved. Atomic writes reject symlinks. This guarantees replacement visibility on supported filesystems, not power-loss durability or a transaction against unrelated writers.

## Verification

The [file-operation integration tests](../tests/file-operations/) exercise this backend through the public API. [Utility property tests](../tests/utils/properties.test.ts) exercise real nested POSIX shells with Unicode and shell metacharacters. POSIX execution tests may skip on Windows.
