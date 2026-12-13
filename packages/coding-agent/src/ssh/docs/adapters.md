# Adapters

[adapters/](../features/adapters/) registers the shared `ssh_*` tool surface with omp or pi. It accepts the narrow `SSHClient` contract and never constructs or imports a worker implementation.

Root [extensions.ts](../extensions.ts) composes the adapter and worker client. This entrypoint is separate from the Bun engine composition so Node-based pi never loads Bun-only dependencies. The build produces the checked-in `dist/extensions.js` used by both package manifests.

Registration performs no process or network operations. Tool calls forward the host's cancellation signal, working directory and progress callback. `session_shutdown` closes the injected client. Built-in tools remain untouched; the adapter does not teach pi's built-in reader about SSH URLs.

Parameter schemas come from shared Zod contracts and are converted to JSON Schema for host registration. omp approval tiers are explicit; pi retains its own approval behavior. Tool errors propagate rather than being turned into successful-looking output.
