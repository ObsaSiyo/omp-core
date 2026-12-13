# Host configuration

## Responsibility

[host-config/](../features/host-config/) reads and updates local SSH JSON configuration. It does not open connections, select backends, or parse OpenSSH's own configuration files.

Public operations are `readSSHConfigFile`, `writeSSHConfigFile`, `addSSHHost`, `removeSSHHost`, and `validateHostName`. TypeScript configuration types are inferred from the Zod schemas.

## Validation

A configuration may contain a `hosts` record. Each host requires a nonblank string `host`; optional fields are `username`, `port`, `keyPath`, `description`, and `compat`.

- Ports must be integers from 1 through 65535.
- Boolean and numeric fields are not coerced from strings.
- Host names contain 1–100 letters, digits, dots, underscores, or dashes.
- Own `__proto__` keys are rejected rather than silently stripped.
- Unknown extension metadata is preserved at configuration and host level.

Missing files read as an empty host configuration. Malformed JSON or invalid schema values are rejected. Adding a duplicate name or removing a missing host fails without overwriting the existing configuration.

## Persistence guarantees

Updates use the existing OS-backed `withFileLock` around the complete read–modify–write operation. Paths are canonicalized so existing symlink aliases share a lock. `write-file-atomic` handles temporary-file replacement and cleanup. New parent directories use mode 0700; written configuration files use mode 0600 where supported.

The lock coordinates cooperating writers; it cannot prevent an unrelated application from ignoring the lock. `writeSSHConfigFile` deliberately replaces the whole configuration—it is not a merge API. Locks are released on errors, and parsing failures do not overwrite the invalid input.

## Verification

See [host configuration tests](../tests/host-config/) for concurrent updates across processes, duplicate races, symlink aliases, failure cleanup, permissions, schema rejection, and metadata preservation.
