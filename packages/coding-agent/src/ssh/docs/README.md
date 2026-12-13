# SSH feature documentation

The public API and composition point is [index.ts](../index.ts). Import it rather than constructing feature dependencies in callers.

## Features

- [Connections](connections.md): OpenSSH execution, connection reuse, host identity policy, probing, and diagnostics.
- [Host configuration](host-config.md): validated local configuration and safe updates.
- [File operations](file-operations.md): backend selection and account HOME caching.
- [POSIX backend](posix-backend.md): file operations through a verified POSIX shell.
- [PowerShell backend](powershell-backend.md): Windows file operations through PowerShell.
- [Resilience](resilience.md): bounded per-account queues, safe read retries, and recovery coordination.
- [SFTP backend](sftp-backend.md): shell-independent transfers, Node streams, progress, and optional atomic replacement.
- [Command execution](command-execution.md): bounded native-shell output without command retries.
- [Worker](worker.md): managed Bun execution, request transport, and operation dispatch.
- [Adapters](adapters.md): injected omp/pi tool registration, composed by root `extensions.ts`.

## Dependency rules

Features do not import other feature implementations, the composition root, or tests. Shared interfaces and errors live in [contracts/](../contracts/); stateless quoting, encoding, and identity helpers live in [utils/](../utils/). Neither shared folder imports features.

The composition root supplies connection services and backend implementations through contracts. Backend selection belongs to file operations, not to either backend. Keep feature-specific state inside its owning feature; do not put connection caches or retry policy in utilities.

[tsconfig.json](../tsconfig.json) defines aliases for features, contracts, utilities, and tests. Aliases do not relax these dependency rules.

Each feature exposes its public surface through its own `index.ts`. [features/index.ts](../features/index.ts) aggregates those surfaces for composition and external consumers only; feature implementations must not import that aggregate or another feature's barrel. Inside a feature, use leaf imports rather than its own barrel to avoid cycles.

[contracts/index.ts](../contracts/index.ts) and [utils/index.ts](../utils/index.ts) expose the shared source folders. Exact `@ssh/features`, `@ssh/contracts`, and `@ssh/utils` aliases complement the subpath aliases. Host application settings registration stays outside this package. Documentation and test directories have no code barrels; importing a barrel must not execute test suites.

## Verification

From the repository root:

```sh
npm ci
npm run build
npm run check
npm test
npm run test:client
```

Live tests require explicit opt-in; see the PowerShell and SFTP documents. The default test command does not prove a live remote host works.
