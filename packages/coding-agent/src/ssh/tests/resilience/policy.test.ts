import { afterEach, describe, expect, it, vi } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import { SSHConnectionError, SSHQueueFullError, readRemoteFile } from "../..";
import { createSSHResilience, type SSHResilienceOptions } from "../../features/resilience";
import { isTransientConnectionError } from "../../features/connections/errors";
import * as sshCommand from "../../features/connections/command";
import { fakeSshTransport } from "../helpers/fake-ssh-transport";

const target = { name: "resilience-fixture", host: "resilience.invalid", hostKeyPolicy: "strict" as const };
const networkError = () => new SSHConnectionError("network", target.name, "connection reset", "", 255);

function harness(options: SSHResilienceOptions = {}) {
	const invalidateConnection = vi.fn(() => {});
	const recoverConnection = vi.fn(async () => {});
	return {
		invalidateConnection,
		recoverConnection,
		policy: createSSHResilience(
			{ isTransientError: isTransientConnectionError, invalidateConnection, recoverConnection },
			{ retryDelayMs: 0, ...options },
		),
	};
}

afterEach(() => vi.restoreAllMocks());

describe("SSH resilience", () => {
	it("bounds one account's running and queued operations while another account proceeds", async () => {
		const { policy } = harness({ concurrency: 1, maxQueued: 1 });
		const gate = Promise.withResolvers<string>();
		const started = Promise.withResolvers<void>();
		const order: string[] = [];
		const first = policy.execute(target, "read", {}, () => {
			order.push("first");
			started.resolve();
			return gate.promise;
		});
		await started.promise;
		const second = policy.execute(
			{ ...target, name: "alias", host: target.host.toUpperCase() },
			"read",
			{},
			async () => {
				order.push("second");
				return "second";
			},
		);
		try {
			expect(await policy.execute(target, "read", {}, async () => "overflow").catch(error => error)).toBeInstanceOf(
				SSHQueueFullError,
			);
			expect(await policy.execute({ ...target, username: "other" }, "read", {}, async () => "independent")).toBe(
				"independent",
			);
			expect(order).toEqual(["first"]);
		} finally {
			gate.resolve("first");
		}
		expect(await Promise.all([first, second])).toEqual(["first", "second"]);
		expect(order).toEqual(["first", "second"]);
	});

	it("removes a cancelled queued operation without executing it or blocking its replacement", async () => {
		const { policy } = harness({ concurrency: 1, maxQueued: 1 });
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const first = policy.execute(target, "write", {}, () => {
			started.resolve();
			return gate.promise;
		});
		await started.promise;
		const controller = new AbortController();
		const cancelledWork = vi.fn(async () => "must not run");
		const cancelled = policy
			.execute(target, "write", { signal: controller.signal }, cancelledWork)
			.catch(error => error);
		controller.abort(new Error("cancel queued write"));
		await cancelled;
		const replacement = policy.execute(target, "write", {}, async () => "replacement");
		gate.resolve();
		await first;
		expect(await replacement).toBe("replacement");
		expect(cancelledWork).not.toHaveBeenCalled();
	});

	it("charges queue waiting against the same deadline and never dispatches an expired write", async () => {
		const { policy } = harness({ concurrency: 1 });
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const first = policy.execute(target, "write", { timeoutMs: 0 }, () => {
			started.resolve();
			return gate.promise;
		});
		await started.promise;
		const write = vi.fn(async () => "late write");
		try {
			const error = await policy.execute(target, "write", { timeoutMs: 20 }, write).catch(error => error);
			expect(error.cause.name).toBe("TimeoutError");
		} finally {
			gate.resolve();
			await first;
		}
		expect(write).not.toHaveBeenCalled();
	});

	it("recovers and retries a transient read once", async () => {
		const { policy, invalidateConnection, recoverConnection } = harness();
		let attempts = 0;
		const result = await policy.execute(target, "read", {}, async () => {
			if (++attempts === 1) throw networkError();
			return "recovered bytes";
		});
		expect(result).toBe("recovered bytes");
		expect(attempts).toBe(2);
		expect(invalidateConnection).toHaveBeenCalledTimes(1);
		expect(recoverConnection).toHaveBeenCalledTimes(1);
	});

	it.each(["write", "stream"] as const)("never replays a %s with an uncertain outcome", async access => {
		const { policy, invalidateConnection, recoverConnection } = harness();
		const failure = networkError();
		const write = vi.fn(async () => {
			throw failure;
		});
		expect(await policy.execute(target, access, {}, write).catch(error => error)).toBe(failure);
		expect(write).toHaveBeenCalledTimes(1);
		expect(invalidateConnection).toHaveBeenCalledTimes(1);
		expect(recoverConnection).not.toHaveBeenCalled();
	});

	it.each(["authentication", "host-key", "unknown", "unavailable"] as const)(
		"does not retry %s errors",
		async kind => {
			const { policy, recoverConnection } = harness();
			const failure = new SSHConnectionError(kind, target.name, kind, "", 255);
			const read = vi.fn(async () => {
				throw failure;
			});
			expect(await policy.execute(target, "read", {}, read).catch(error => error)).toBe(failure);
			expect(read).toHaveBeenCalledTimes(1);
			expect(recoverConnection).not.toHaveBeenCalled();
		},
	);

	it("stops at the retry limit and preserves the final failure", async () => {
		const { policy, recoverConnection } = harness();
		const failures = [networkError(), networkError()];
		let attempts = 0;
		expect(
			await policy
				.execute(target, "read", {}, async () => {
					throw failures[attempts++];
				})
				.catch(error => error),
		).toBe(failures[1]);
		expect(attempts).toBe(2);
		expect(recoverConnection).toHaveBeenCalledTimes(1);
	});

	it("does not extend the operation deadline for retry backoff", async () => {
		const { policy } = harness({ retryDelayMs: 1_000 });
		const read = vi.fn(async () => {
			throw networkError();
		});
		const failure = await policy.execute(target, "read", { timeoutMs: 20 }, read).catch(error => error);
		expect(failure.cause.name).toBe("TimeoutError");
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("cancels recovery without starting another attempt", async () => {
		const entered = Promise.withResolvers<void>();
		const controller = new AbortController();
		const policy = createSSHResilience(
			{
				isTransientError: isTransientConnectionError,
				invalidateConnection: () => {},
				recoverConnection: async (_target, { signal }) => {
					entered.resolve();
					await delay(10_000, undefined, { signal });
				},
			},
			{ retryDelayMs: 0 },
		);
		const read = vi.fn(async () => {
			throw networkError();
		});
		const pending = policy.execute(target, "read", { signal: controller.signal }, read).catch(error => error);
		await entered.promise;
		const reason = new Error("cancel recovery");
		controller.abort(reason);
		expect((await pending).cause).toBe(reason);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it.skipIf(process.platform === "win32")(
		"recovers a public file read after a real subprocess connection failure",
		async () => {
			fakeSshTransport(() => "/tmp");
			const command = vi
				.spyOn(sshCommand, "buildRemoteCommand")
				.mockResolvedValueOnce(["--fixture", "printf 'Connection reset by peer' >&2; exit 255"])
				.mockResolvedValue(["--fixture", "printf recovered"]);
			const result = await readRemoteFile(target, "/file", { maxBytes: 64 });
			expect(new TextDecoder().decode(result.bytes)).toBe("recovered");
			expect(result.truncated).toBe(false);
			expect(command).toHaveBeenCalledTimes(2);
		},
	);
});
