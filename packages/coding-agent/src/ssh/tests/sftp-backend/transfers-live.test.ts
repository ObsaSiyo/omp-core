import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { ConcatSink } from "@oh-my-pi/pi-utils";
import {
	downloadRemoteFile,
	uploadRemoteFile,
	readRemoteFile,
	writeRemoteFile,
	updateRemoteFileIfUnchanged,
	remoteHomeDirectory,
	listRemoteDir,
	RemoteAtomicWriteUnsupportedError,
} from "../..";
import { withSftpSession } from "../../features/sftp-backend";
import { spawnSftpSubsystem } from "../../features/connections";

// Explicit opt-in, comma-separated OpenSSH aliases. Only unique fixture directories are removed.
const hosts = (process.env.OMP_TEST_SFTP_SSH ?? "")
	.split(",")
	.map(host => host.trim())
	.filter(Boolean);
for (const host of hosts.length ? hosts : [""]) {
	describe.skipIf(!host)(`live SFTP (${host || "not configured"})`, () => {
		const target = { name: host, host };
		let root: string;
		const options = { transport: "sftp" as const, timeoutMs: 15_000 };
		beforeAll(async () => {
			const home = await remoteHomeDirectory(target, options);
			root = `${home.replace(/\/$/, "")}/omp-sftp-test-${crypto.randomUUID()}`;
			await writeRemoteFile(target, `${root}/initial`, Buffer.from("fixture"), options);
		}, 30_000);
		afterAll(async () => {
			if (!root) return;
			await withSftpSession(spawnSftpSubsystem, target, { signal: AbortSignal.timeout(15_000) }, async session => {
				const entries = await session.call(() => promisify(session.stream.readdir.bind(session.stream))(root));
				for (const entry of entries) {
					if (entry.filename === "." || entry.filename === "..") continue;
					if (entry.filename.includes("/")) throw new Error("Invalid fixture cleanup entry");
					await session.call(() => session.api.unlink(`${root}/${entry.filename}`));
				}
				await session.call(() => promisify(session.stream.rmdir.bind(session.stream))(root));
			});
		}, 20_000);

		it("round-trips quoted binary paths and guarded edits", async () => {
			const path = `${root}/quote' é.bin`;
			const bytes = Buffer.from([0, 255, 13, 10, 39, 0]);
			await writeRemoteFile(target, path, bytes, options);
			expect(await readRemoteFile(target, path, { ...options, maxBytes: bytes.length })).toEqual({
				bytes,
				truncated: false,
			});
			const checksum = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
			await updateRemoteFileIfUnchanged(target, path, Buffer.from("edited"), checksum, options);
			expect(Buffer.from((await readRemoteFile(target, path, { ...options, maxBytes: 20 })).bytes).toString()).toBe(
				"edited",
			);
		}, 30_000);

		it("streams payloads with progress through the public APIs", async () => {
			const path = `${root}/stream`;
			const bytes = Buffer.alloc(32 * 1024, 0xa7);
			let progress = 0;
			expect(
				(
					await uploadRemoteFile(target, path, Readable.from([bytes]), {
						timeoutMs: 15_000,
						size: bytes.length,
						onProgress: event => {
							progress = event.bytesTransferred;
						},
					})
				).bytesTransferred,
			).toBe(bytes.length);
			const chunks = new ConcatSink();
			const sink = new Writable({
				write(chunk: Buffer, _encoding, callback) {
					chunks.append(chunk);
					callback();
				},
			});
			expect((await downloadRemoteFile(target, path, sink, { timeoutMs: 15_000 })).bytesTransferred).toBe(
				bytes.length,
			);
			expect(chunks.flush()).toEqual(bytes);
			expect(progress).toBe(bytes.length);
		}, 30_000);

		it("atomically replaces or explicitly refuses unsupported atomic replacement without fallback", async () => {
			const path = `${root}/atomic`;
			await writeRemoteFile(target, path, Buffer.from("old"), options);
			let expected = "new";
			try {
				await writeRemoteFile(target, path, Buffer.from("new"), { ...options, atomic: true });
			} catch (error) {
				expect(error).toBeInstanceOf(RemoteAtomicWriteUnsupportedError);
				expected = "old";
				console.info(`${host}: atomic SFTP replacement unsupported; destination preserved`);
			}
			expect(Buffer.from((await readRemoteFile(target, path, { ...options, maxBytes: 20 })).bytes).toString()).toBe(
				expected,
			);
			expect((await listRemoteDir(target, root, options)).filter(entry => entry.name.includes(".omp-"))).toEqual([]);
		}, 30_000);
	});
}
