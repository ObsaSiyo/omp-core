import { describe, expect, it } from "bun:test";
import type { RemoteFileBackend } from "../../contracts/backend";
import type { SSHConnectionTarget, SSHHostInfo } from "../../contracts/connections";
import type { RemoteConnections, RemoteOperationOptions } from "../../contracts/transport";
import { createFileOperations } from "../../features/file-operations/operations";

const target: SSHConnectionTarget = { name: "deadline-host", host: "deadline.invalid" };
const linux: SSHHostInfo = { version: 4, os: "linux", shell: "sh", transferShell: "sh", compatEnabled: false };

/** Resolve after `ms`, or reject with the signal's reason as soon as it aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		signal?.throwIfAborted();
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

function harness(setupMs = 0) {
	const calls = { ensureConnection: 0, ensureHostInfo: 0, home: 0, read: 0 };
	const seen: { transferStartedAt?: number; transferAbortedAt?: number } = {};
	const connections: RemoteConnections = {
		async ensureConnection(_target, opts?: RemoteOperationOptions) {
			calls.ensureConnection++;
			await sleep(setupMs / 2, opts?.signal);
		},
		async ensureHostInfo(_target, opts?: RemoteOperationOptions) {
			calls.ensureHostInfo++;
			await sleep(setupMs / 2, opts?.signal);
			return linux;
		},
	};
	const posix = {
		async home() {
			calls.home++;
			return "/home/me";
		},
		async read(_t: SSHConnectionTarget, _p: string, opts: RemoteOperationOptions & { maxBytes: number }) {
			calls.read++;
			seen.transferStartedAt = performance.now();
			// A transfer that never finishes on its own: only the operation deadline can end it.
			await sleep(10_000, opts.signal).catch(error => {
				seen.transferAbortedAt = performance.now();
				throw error;
			});
			return { bytes: new Uint8Array(), truncated: false };
		},
	} as unknown as RemoteFileBackend;
	const sftp = {
		...posix,
		async home() {
			calls.home++;
			return "/chroot";
		},
	};
	const operations = createFileOperations({ connections, posix, powershell: posix, sftp });
	return { calls, seen, operations };
}

describe("ssh file operation deadlines", () => {
	it("charges connection setup against the transfer's timeout budget", async () => {
		const { operations, seen } = harness(200);
		const startedAt = performance.now();
		const failure = await operations
			.readRemoteFile(target, "/x", { maxBytes: 10, timeoutMs: 500 })
			.catch((error: unknown) => error);
		const total = performance.now() - startedAt;
		expect(failure).toMatchObject({ name: "AbortError" });
		expect(((failure as Error).cause as Error).name).toBe("TimeoutError");
		// A fresh per-phase timer would give the transfer the whole 500ms after ~200ms of setup.
		expect(seen.transferStartedAt! - startedAt).toBeGreaterThanOrEqual(190);
		expect(seen.transferAbortedAt! - seen.transferStartedAt!).toBeLessThan(400);
		expect(total).toBeLessThan(650);
	});

	it("cancels before any work when the request is already aborted", async () => {
		const { operations, calls } = harness();
		const controller = new AbortController();
		const reason = new Error("stop");
		controller.abort(reason);
		const failure = await operations
			.statRemotePath(target, "/x", { signal: controller.signal })
			.catch((error: unknown) => error);
		expect(failure).toMatchObject({ name: "AbortError", cause: reason });
		expect(
			await operations.readRemoteFile(target, "/x", { maxBytes: 1, signal: controller.signal }).catch(e => e),
		).toMatchObject({
			cause: reason,
		});
		expect(calls).toEqual({ ensureConnection: 0, ensureHostInfo: 0, home: 0, read: 0 });
	});

	it("does not start the transfer when cancelled during setup", async () => {
		const { operations, calls } = harness(400);
		const controller = new AbortController();
		const reason = new Error("user cancelled");
		const pending = operations.readRemoteFile(target, "/x", { maxBytes: 1, signal: controller.signal });
		setTimeout(() => controller.abort(reason), 50);
		expect(await pending.catch((error: unknown) => error)).toMatchObject({ name: "AbortError", cause: reason });
		await sleep(450);
		expect(calls.read).toBe(0);
		expect(calls.ensureHostInfo).toBe(0);
	});

	it("refuses a cached HOME once the request is aborted", async () => {
		const { operations, calls } = harness();
		expect(await operations.remoteHomeDirectory(target)).toBe("/home/me");
		const controller = new AbortController();
		controller.abort(new Error("late"));
		const failure = await operations
			.remoteHomeDirectory(target, { signal: controller.signal })
			.catch((error: unknown) => error);
		expect(failure).toMatchObject({ name: "AbortError" });
		expect(operations.peekRemoteHomeDirectory(target)).toBe("/home/me");
		expect(calls.home).toBe(1);
	});

	it("keeps timeoutMs=0 as no deadline for the whole operation", async () => {
		const { operations, calls } = harness(120);
		expect(await operations.remoteHomeDirectory(target, { timeoutMs: 0 })).toBe("/home/me");
		expect(calls.ensureHostInfo).toBe(1);
	});
	it("supports SFTP-only accounts and keeps chroot HOME separate from shell HOME", async () => {
		const { operations, calls } = harness();
		expect(await operations.remoteHomeDirectory(target, { transport: "sftp" })).toBe("/chroot");
		expect(calls.ensureConnection).toBe(0);
		expect(calls.ensureHostInfo).toBe(0);
		expect(await operations.remoteHomeDirectory(target)).toBe("/home/me");
		expect(await operations.remoteHomeDirectory(target, { transport: "sftp" })).toBe("/chroot");
		expect(operations.peekRemoteHomeDirectory(target)).toBe("/home/me");
		expect(operations.peekRemoteHomeDirectory(target, { transport: "sftp" })).toBe("/chroot");
		expect(calls.home).toBe(2);
	});
});
