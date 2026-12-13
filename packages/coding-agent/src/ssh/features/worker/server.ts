import type { SSHWorkerServerDependencies } from "../../contracts/worker";
import { LineFrames, MAX_FRAME } from "../../utils/line-frames";
import { requestSchema } from "../../contracts/worker-schema";

export function runSSHWorker({ runOperation, closeConnections }: SSHWorkerServerDependencies): void {
	const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
	let stopping = false;
	function send(message: unknown): void {
		const line = JSON.stringify(message);
		if (line.length > MAX_FRAME) throw new Error("SSH result exceeds the worker frame limit");
		process.stdout.write(`${line}\n`);
	}
	function failure(id: string, error: unknown): void {
		const e = error instanceof Error ? error : new Error(String(error));
		send({
			type: "error",
			id,
			error: { name: e.name, message: e.message.slice(0, 8192), code: "code" in e ? String(e.code) : undefined },
		});
	}
	async function shutdown(): Promise<void> {
		if (stopping) return;
		stopping = true;
		process.stdin.destroy();
		for (const request of active.values()) request.controller.abort(new Error("SSH worker shutting down"));
		await Promise.allSettled([...active.values()].map(request => request.done));
		await closeConnections();
	}
	function fatal(error: unknown): void {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exitCode = 1;
		void shutdown();
	}
	const frames = new LineFrames(value => {
		const request = requestSchema.parse(value);
		if (request.type === "cancel") {
			active.get(request.id)?.controller.abort(new Error("SSH operation cancelled"));
			return;
		}
		if (stopping) throw new Error("SSH worker is shutting down");
		if (active.has(request.id)) throw new Error("Duplicate SSH worker request id");
		if (active.size >= 32) {
			failure(request.id, new Error("SSH worker request queue is full (32 pending)"));
			return;
		}
		const controller = new AbortController();
		let lastProgress = 0;
		const done = runOperation(request.op, request.params, request.cwd, controller.signal, progress => {
			const now = Date.now();
			if (now - lastProgress >= 100 || progress.bytesTransferred === progress.totalBytes) {
				lastProgress = now;
				send({ type: "progress", id: request.id, progress });
			}
		})
			.then(result => send({ type: "result", id: request.id, result }))
			.catch(error => failure(request.id, error))
			.finally(() => active.delete(request.id));
		active.set(request.id, { controller, done });
	});
	process.stdout.on("error", fatal);
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (chunk: string) => {
		try {
			frames.push(chunk);
		} catch (error) {
			fatal(error);
		}
	});
	process.stdin.on("end", () => {
		try {
			frames.finish();
		} catch (error) {
			fatal(error);
		}
		void shutdown();
	});
	process.stdin.on("error", fatal);
	process.on("SIGTERM", () => void shutdown());
	process.on("SIGINT", () => void shutdown());
	send({ type: "ready", version: 1 });
}
