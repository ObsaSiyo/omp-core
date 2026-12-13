# Connections

## Responsibility

[connections/](../features/connections/) owns OpenSSH argument construction, managed connection lifecycle, host probing, cached host metadata, and connection failure classification. It does not register application settings, implement file operations, or persist host configuration.

Public entry points include `buildRemoteCommand`, `ensureConnection`, `ensureHostInfo`, `invalidateHostMetadata`, `closeConnection`, and `closeAllConnections`. The injected transport starts OpenSSH with an argument array through the existing `ptree` library; it does not invoke a local command shell.

## Trust and connection sharing

Set `SSHConnectionTarget.hostKeyPolicy` or the core library's `PI_SSH_HOST_KEY_POLICY` fallback. Extension tools default to `strict`; the library preserves its existing `accept-new` default.

| Policy       | Behavior                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accept-new` | Default. Accept unknown host keys; reject changed keys.                                                                                                         |
| `strict`     | Require trusted keys. Force `StrictHostKeyChecking=yes`, `ControlMaster=no`, and `ControlPath=none` so a previously accepted master cannot bypass verification. |
| `ssh-config` | Leave host-key verification and connection sharing to OpenSSH configuration.                                                                                    |

An explicit target policy takes precedence over the validated environment fallback. omp's native SSH URL handler resolves its scoped application settings into the target; those settings are not part of this standalone package.

`SSHConnectionTarget.multiplexing: false` turns off managed sharing without prohibiting OpenSSH's own sharing. Strict policy takes precedence and disables sharing.

Configured user-owned control sockets are not stopped by omp. Verification is cached for 30 seconds, with the trust policy included in the target fingerprint. Concurrent setup requests for a changed target or policy must not reuse the previous verification result.

Connection setup accepts cancellation options through the shared connection contract. Callers waiting on the same setup retain independent signals: cancelling one caller must not cancel surviving callers, while cancellation of the last waiter cancels the underlying setup.

## Probing and errors

OS detection and transfer-shell verification are distinct. A reported login shell is not proof that POSIX transfer snippets work. Connection failures must propagate rather than being reported as unsupported shells.

`SSHConnectionError` exposes `kind`, `host`, `stderr`, `exitCode`, and the original cause when available. Kinds are authentication, host-key, timeout, network, unavailable, and unknown. OpenSSH diagnostic classification is heuristic; unrecognized/localized messages retain their stderr and use unknown.

The composition root applies transfer-error classification. Ordinary remote file errors and explicit cancellation retain their original identity. The separate resilience feature decides whether a read may be retried; this feature supplies failure classification and connection recovery without importing that policy.

File operations carry one deadline signal through setup, probing, and transfer. Pre-command helpers retain a bounded safety timeout; a helper's timeout never extends the caller's overall budget. Local key-file checks enforce restrictive permissions on Unix, while accounting for Windows permission semantics.

Transient transport failures invalidate cached connection verification without discarding host capabilities. Recovery coalesces concurrent requests, stops only an omp-owned master, and keeps new setup behind shutdown. Configured user-owned masters are never stopped. Authentication and host-key failures are not classified as transient.

## Verification

See [connection tests](../tests/connections/) for OpenSSH argument/configuration evaluation, setup cancellation, timeouts, and typed failures. Application-specific settings and URI tests stay in omp. These fixtures do not establish connectivity to a live remote host.
