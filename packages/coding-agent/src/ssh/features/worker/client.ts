import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { LineFrames, MAX_FRAME } from "../../utils/line-frames";
import { responseSchema } from "../../contracts/worker-responses";
import type { Operation } from "../../contracts/worker-schema";
import type { SSHClient, SSHCallOptions } from "../../contracts/worker";

export interface ClientOptions {
	bun?: string;
	worker?: URL;
}
interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	progress?: SSHCallOptions["onProgress"];
	cleanup: () => void;
}
export class SSHWorkerClient implements SSHClient {
	#child?: ChildProcessWithoutNullStreams;
	#pending = new Map<string, Pending>();
	#closed = false;
	constructor(private readonly options: ClientOptions = {}) {}

	#start(): ChildProcessWithoutNullStreams {
		if (this.#child) return this.#child;
		const packageURL = import.meta.resolve("@obsasiyo/agent-ssh");
		const worker = this.options.worker ?? new URL("./worker.ts", packageURL);
		const child = spawn(
			this.options.bun ?? process.env.AGENT_SSH_BUN ?? "bun",
			["--tsconfig-override", fileURLToPath(new URL("./tsconfig.json", packageURL)), fileURLToPath(worker)],
			{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
		);
		this.#child = child;
		let ready = false;
		let stderr = "";
		const fail = (error: Error) => {
			if (this.#child !== child) return;
			this.#child = undefined;
			for (const pending of this.#pending.values()) {
				pending.cleanup();
				pending.reject(error);
			}
			this.#pending.clear();
			child.kill("SIGKILL");
		};
		const frames = new LineFrames(value => {
			const message = responseSchema.parse(value);
			if (message.type === "ready") {
				if (ready) throw new Error("Duplicate SSH worker handshake");
				ready = true;
				return;
			}
			if (!ready) throw new Error("SSH worker response arrived before its handshake");
			const pending = this.#pending.get(message.id);
			if (!pending) return;
			if (message.type === "progress") {
				try {
					pending.progress?.(message.progress);
				} catch (error) {
					this.#cancel(message.id, error instanceof Error ? error : new Error(String(error)));
				}
				return;
			}
			this.#pending.delete(message.id);
			pending.cleanup();
			if (message.type === "result") pending.resolve(message.result);
			else
				pending.reject(
					Object.assign(new Error(message.error.message), { name: message.error.name, code: message.error.code }),
				);
		});
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", chunk => {
			stderr = (stderr + chunk).slice(-8192);
		});
		child.stdout.on("data", chunk => {
			try {
				frames.push(chunk);
			} catch (error) {
				fail(error instanceof Error ? error : new Error(String(error)));
			}
		});
		child.stdin.on("error", error => fail(error));
		child.on("error", error =>
			fail(
				new Error(`Cannot start the SSH worker. Install Bun >=1.4.4 or set AGENT_SSH_BUN. ${error.message}`, {
					cause: error,
				}),
			),
		);
		child.on("close", (code, signal) => {
			fail(
				new Error(
					`SSH worker disconnected (${signal ?? code}); operations were not replayed and remote effects may already have occurred.${stderr ? `\n${stderr}` : ""}`,
				),
			);
		});
		return child;
	}

	#cancel(id: string, error: Error): void {
		const pending = this.#pending.get(id);
		if (!pending) return;
		this.#pending.delete(id);
		pending.cleanup();
		pending.reject(error);
		this.#child?.stdin.write(`${JSON.stringify({ type: "cancel", id })}\n`);
	}

	async call(op: Operation, params: unknown, options: SSHCallOptions = {}): Promise<unknown> {
		if (this.#closed) throw new Error("SSH worker client is closed");
		options.signal?.throwIfAborted();
		if (this.#pending.size >= 32) throw new Error("SSH worker client queue is full (32 pending)");
		const timeout = options.timeoutMs ?? 30000;
		if (!Number.isFinite(timeout) || timeout < 1 || timeout > 300000)
			throw new RangeError("SSH timeout must be 1–300000 ms");
		const id = randomUUID();
		const line = JSON.stringify({ type: "call", id, op, params, cwd: options.cwd ?? process.cwd() });
		if (line.length > MAX_FRAME) throw new Error("SSH request exceeds the worker frame limit");
		const child = this.#start();
		const { promise, resolve, reject } = Promise.withResolvers<unknown>();
		const abort = () =>
			this.#cancel(
				id,
				Object.assign(new Error("SSH operation cancelled; remote effects may already have occurred"), {
					name: "AbortError",
				}),
			);
		const timer = setTimeout(
			() =>
				this.#cancel(
					id,
					Object.assign(
						new Error("SSH worker response deadline exceeded; remote effects may already have occurred"),
						{ name: "TimeoutError" },
					),
				),
			timeout + 5000,
		);
		const cleanup = () => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", abort);
		};
		this.#pending.set(id, { resolve, reject, progress: options.onProgress, cleanup });
		options.signal?.addEventListener("abort", abort, { once: true });
		child.stdin.write(`${line}\n`);
		return promise;
	}

	async close(): Promise<void> {
		this.#closed = true;
		const child = this.#child;
		if (!child) return;
		for (const id of this.#pending.keys()) this.#cancel(id, new Error("SSH worker client closed"));
		const { promise, resolve } = Promise.withResolvers<void>();
		const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
		child.once("close", () => {
			clearTimeout(timer);
			resolve();
		});
		child.stdin.end();
		await promise;
	}
}
