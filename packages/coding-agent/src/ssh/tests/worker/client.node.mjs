import test from "node:test";
import assert from "node:assert/strict";
import { SSHWorkerClient } from "../../dist/client.js";
const worker = new URL("./fixture.mjs", import.meta.url);

test("correlates out-of-order responses and preserves split UTF-8 bytes", async () => {
	const client = new SSHWorkerClient({ worker });
	try {
		const [read, stat] = await Promise.all([client.call("read", {}), client.call("stat", {})]);
		assert.deepEqual(read, { content: "雪😀", truncated: false });
		assert.deepEqual(stat, { kind: "file" });
	} finally {
		await client.close();
	}
});

test("cancelling one request leaves another request usable", async () => {
	const client = new SSHWorkerClient({ worker });
	const controller = new AbortController();
	try {
		const pending = client.call("read", { mode: "hold" }, { signal: controller.signal });
		const rejected = assert.rejects(pending, { name: "AbortError" });
		controller.abort();
		await rejected;
		assert.deepEqual(await client.call("stat", {}), { kind: "file" });
	} finally {
		await client.close();
	}
});

for (const mode of ["disconnect", "malformed"])
	test(`fails pending operations without replay after ${mode}`, async () => {
		const client = new SSHWorkerClient({ worker });
		try {
			await assert.rejects(client.call("write", { mode }));
		} finally {
			await client.close();
		}
	});

test("bounds pending requests and rejects all waiters on shutdown", async () => {
	const client = new SSHWorkerClient({ worker });
	const pending = Array.from({ length: 32 }, () =>
		client.call("read", { mode: "hold" }).then(
			() => null,
			error => error,
		),
	);
	await assert.rejects(client.call("stat", {}), /queue is full/);
	await client.close();
	for (const error of await Promise.all(pending)) assert.match(error.message, /client closed/);
	await assert.rejects(client.call("stat", {}), /client is closed/);
});

test("pre-aborted calls never start a missing runtime; startup errors are actionable", async () => {
	const client = new SSHWorkerClient({ bun: "/nonexistent/agent-ssh-bun", worker });
	try {
		await assert.rejects(client.call("read", {}, { signal: AbortSignal.abort() }), { name: "AbortError" });
		await assert.rejects(client.call("read", {}), /Install Bun/);
	} finally {
		await client.close();
	}
});

test("a failing progress callback cancels its operation", async () => {
	const client = new SSHWorkerClient({ worker });
	try {
		await assert.rejects(
			client.call(
				"upload",
				{ mode: "progress" },
				{
					onProgress() {
						throw new Error("consumer failed");
					},
				},
			),
			/consumer failed/,
		);
	} finally {
		await client.close();
	}
});

test("the actual worker rejects invalid parameters without executing SSH", async () => {
	const client = new SSHWorkerClient();
	try {
		await assert.rejects(client.call("read", { host: "fixture", path: "/x", maxBytes: -1 }), { name: "ZodError" });
		await assert.rejects(
			client.call("write", { host: "fixture", path: "/x", content: "!", encoding: "base64" }),
			/Invalid base64/,
		);
		await assert.rejects(client.call("read", { host: "fixture", path: "relative" }), /absolute remote path/);
	} finally {
		await client.close();
	}
});

test("a wedged worker request hits the bounded response deadline", { timeout: 8000 }, async () => {
	const client = new SSHWorkerClient({ worker });
	try {
		await assert.rejects(client.call("read", { mode: "hold" }, { timeoutMs: 1 }), { name: "TimeoutError" });
	} finally {
		await client.close();
	}
});
