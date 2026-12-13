# Worker

[worker/](../features/worker/) owns the managed process client, framed request transport, operation dispatch and server lifecycle. It imports shared contracts/utilities, not adapters, connection implementations or the composition root.

`createWorkerOperations` receives the SSH APIs through `SSHWorkerDependencies`. `runSSHWorker` receives an operation executor and connection cleanup. The Bun composition in [index.ts](../index.ts) supplies both; [worker.ts](../worker.ts) only starts that composition.

The client is Node-safe and starts Bun lazily. JSON-line messages use a versioned handshake, request IDs, Zod validation, UTF-8 stream decoding and bounded frames. Progress is throttled; cancellation targets one request. There is no automatic replay after a worker failure. A later explicit call may start a new worker.

Each client and worker admits at most 32 pending requests. Operations carry one deadline through configuration, queueing and transfer. Shutdown cancels outstanding requests, closes stdin and allows five seconds for cleanup before forced termination. A killed worker or disconnected SSH session cannot promise rollback of remote effects.

Buffered reads return a backend-compatible checksum only when complete. Upload/download use SFTP streams; downloads stage in an owner-private sibling directory and replace the destination only after successful transfer.

See [worker tests](../tests/worker/) and the [adapter](adapters.md).
