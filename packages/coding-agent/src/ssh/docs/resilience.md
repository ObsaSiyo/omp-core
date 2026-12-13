# Resilience

## Responsibility

[resilience/](../features/resilience/) owns bounded operation admission and read-retry policy. It uses `p-queue` and `p-retry`, not custom scheduling or backoff implementations. The composition root injects transient-error classification, verification invalidation, and connection recovery. No feature implementation is imported by this feature.

## Admission

Public file APIs, including the direct Windows APIs, share a queue per host/account identity. Alias labels and hostname casing do not bypass the limit. The default is four running operations and at most 32 waiting operations per identity. Excess work rejects with `SSHQueueFullError`; it is not silently dropped or retained indefinitely. Empty queues are removed.

The factory accepts Zod-validated `concurrency`, `maxQueued`, `retries`, and `retryDelayMs` options. These are composition options, not new CLI/settings keys. Explicit cancellation removes queued work. The outer operation deadline includes queue waiting, recovery and retry delays. Running operations must honor their signal; these are operation limits, not a hard OS process-count quota during asynchronous teardown.

## Retry and recovery

Reads, metadata queries, directory listings, and edit snapshots may retry once after a positively classified network or connection-timeout failure. The initial retry delay is randomized between 100 and 200 milliseconds. Authentication, host-key, unavailable-executable, unknown, ordinary file errors, and explicit cancellation are not retried. An expired operation deadline prevents further attempts.

Transient failures invalidate cached connection verification. Before a read retry, the injected recovery service retires an omp-owned master; the next attempt establishes a fresh connection. Concurrent recovery is coalesced by the connections feature. User-owned masters and host-key policy remain under their existing rules.

Writes, guarded updates, uploads, and streaming downloads are never replayed, even if the remote outcome is uncertain. A download's destination may already contain bytes. Their connection verification is invalidated after a transient failure so later operations recheck it. This policy does not itself provide transactional writes or resolve concurrent edits.

## Verification

[Policy regressions](../tests/resilience/policy.test.ts) cover queue overflow, account isolation, cancellation, queue deadlines, retry limits, forbidden retries, recovery cancellation, and a public read recovering from a real local subprocess failure. [Connection regressions](../tests/connections/connection-cancellation.test.ts) cover coalesced recovery and setup/shutdown ordering.
