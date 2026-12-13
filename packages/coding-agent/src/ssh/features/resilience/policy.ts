import PQueue from "p-queue";
import pRetry from "p-retry";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteOperationOptions } from "../../contracts/transport";
import { SSHQueueFullError } from "../../contracts/queue-error";
import { runScoped } from "../../utils/operation-scope";
import { sshTargetKey } from "../../utils/target-key";
import { parseResilienceOptions, type SSHResilienceOptions } from "./options";

interface RecoveryDependencies {
	isTransientError(error: unknown): boolean;
	invalidateConnection(target: SSHConnectionTarget): void;
	recoverConnection(target: SSHConnectionTarget, options: RemoteOperationOptions): Promise<void>;
}

/** Owns admission and retry policy, not connection implementations or backend selection. */
export function createSSHResilience(dependencies: RecoveryDependencies, options: SSHResilienceOptions = {}) {
	const config = parseResilienceOptions(options);
	const queues = new Map<string, PQueue>();

	return {
		execute<Options extends RemoteOperationOptions, Result>(
			target: SSHConnectionTarget,
			access: "read" | "write" | "stream",
			options: Options,
			operation: (options: Options) => Promise<Result>,
		): Promise<Result> {
			return runScoped(options, async ({ signal, transfer }) => {
				const key = sshTargetKey(target);
				let queue = queues.get(key);
				if (!queue) {
					queue = new PQueue({ concurrency: config.concurrency });
					queues.set(key, queue);
				}
				if (queue.pending >= config.concurrency && queue.size >= config.maxQueued) {
					throw new SSHQueueFullError(target.name, config.maxQueued);
				}
				const attempt = async () => {
					try {
						return await operation(transfer);
					} catch (error) {
						if (dependencies.isTransientError(error)) dependencies.invalidateConnection(target);
						throw error;
					}
				};
				try {
					return await queue.add(
						() =>
							access !== "read"
								? attempt()
								: pRetry(attempt, {
										retries: config.retries,
										minTimeout: config.retryDelayMs,
										maxTimeout: 1_000,
										randomize: true,
										signal,
										shouldRetry: async ({ error }) => {
											if (!dependencies.isTransientError(error)) return false;
											await dependencies.recoverConnection(target, { signal, timeoutMs: 0 });
											return true;
										},
									}),
						{ signal },
					);
				} finally {
					if (queue.pending === 0 && queue.size === 0 && queues.get(key) === queue) queues.delete(key);
				}
			});
		},
	};
}
