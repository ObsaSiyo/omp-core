# Durable agents

`@oh-my-pi/pi-durable` owns unattended bot records, schedules, wakes, supervision, approvals, memory, audits, and their CLI composition. The package runs on Bun and depends on `pi-utils` and `pi-natives`; it does not depend on coding-agent internals.

## Structure

- `src/features/<capability>/`: cohesive feature implementation and barrel; features do not import each other.
- `src/contracts/`, `src/utils/`, `src/lib/`: shared contracts, pure helpers, and persistence.
- `src/worker.ts`, `src/panel.ts`, `src/cli/`: supervisor, panel assembly, and command composition.
- `src/index.ts`: action table and package entry point; use package subpath exports for individual capabilities.
- `prompts/`, `docs/`, `test/`: durable-owned assets, operational guidance, and portable tests.

Embedding hosts supply budget, bot endpoint, daemon, settings, formatting, and observation services via `configureHostPorts`, `configureDurableFeatureHost`, and `configureDurableStoreHost`. The coding-agent adapter is `packages/coding-agent/src/durable-host.ts`; invoke `installDurableHost()` before calling host-backed actions. Keep host implementation imports out of this package. Add shared contracts to the ports instead of importing another feature or reaching into an embedding host.

Project records use separate feature adapters: [todo-matrix](docs/todo-matrix.md), [ledger](docs/ledger.md), and [spec](docs/spec.md). Each takes an explicit host-authorized native-tool invoker; no bundled tool, second task database, or parser is registered by importing this package. Bot status's read-only blocked-todo projection lives in `features/todo-matrix`.

Run `bun run --cwd packages/durable check:types` and `bun test packages/durable/test` for package changes. Coding-agent integrations also run `bun run --cwd packages/coding-agent check:types` and `bun test packages/coding-agent/test/durable`. Operational details: [docs/bots.md](docs/bots.md).
