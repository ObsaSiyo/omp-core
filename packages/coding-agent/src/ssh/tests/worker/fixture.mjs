import { createInterface } from "node:readline";
const input = createInterface({ input: process.stdin });
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
send({ type: "ready", version: 1 });
input.on("line", line => {
	const request = JSON.parse(line);
	if (request.type === "cancel") {
		send({ type: "error", id: request.id, error: { name: "AbortError", message: "Cancelled" } });
		return;
	}
	if (request.params.mode === "disconnect") {
		process.exit(9);
	}
	if (request.params.mode === "malformed") {
		process.stdout.write("not-json\n");
		return;
	}
	if (request.params.mode === "hold") return;
	if (request.params.mode === "progress") {
		send({ type: "progress", id: request.id, progress: { bytesTransferred: 8, totalBytes: 8 } });
		return;
	}
	if (request.op === "read") {
		const bytes = Buffer.from(
			`${JSON.stringify({ type: "result", id: request.id, result: { content: "雪😀", truncated: false } })}\n`,
		);
		setTimeout(() => {
			const split = bytes.indexOf(Buffer.from("😀")) + 1;
			process.stdout.write(bytes.subarray(0, split));
			setImmediate(() => process.stdout.write(bytes.subarray(split)));
		}, 20);
	} else send({ type: "result", id: request.id, result: { kind: "file" } });
});
