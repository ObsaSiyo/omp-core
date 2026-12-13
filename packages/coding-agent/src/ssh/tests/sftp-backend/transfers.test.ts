import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
	rmSync,
	readdirSync,
	linkSync,
	symlinkSync,
	statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { ConcatSink, ptree } from "@oh-my-pi/pi-utils";
import { ShellFsFileType } from "@oh-my-pi/pi-natives";
import { createSftpBackend } from "../../features/sftp-backend";
import { createPosixBackend } from "../../features/posix-backend";
import { RemoteFileBusyError, RemoteFileChangedError, RemoteEditPathError } from "../../contracts/errors";
import { posixCksum } from "../../utils/checksum";

const executable = [
	process.env.OMP_TEST_SFTP_SERVER,
	Bun.which("sftp-server"),
	"/usr/libexec/sftp-server",
	"/usr/lib/openssh/sftp-server",
].find(path => path && existsSync(path));
const target = { name: "local-sftp", host: "unused" };
const feature = createSftpBackend(async (_target, options) =>
	ptree.spawn([executable!], { stdin: "pipe", signal: options.signal }),
);
const backend = feature.backend;
const options = () => ({ signal: AbortSignal.timeout(3_000) });

describe.skipIf(!executable)("SFTP against the real OpenSSH subsystem", () => {
	let root: string;
	let path: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "omp-sftp-"));
		path = join(root, "quote' é.bin");
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));
	const clean = () => expect(readdirSync(root).filter(name => name.includes(".omp-"))).toEqual([]);

	it("round-trips bytes, zero/exact/truncated reads, metadata and bounded listings without a command shell", async () => {
		const data = Buffer.from([0, 255, 13, 10, 39, 36, 0]);
		await backend.write(target, path, data, options());
		for (const maxBytes of [0, data.length, data.length - 1]) {
			const result = await backend.read(target, path, { ...options(), maxBytes });
			expect(result.bytes).toEqual(data.subarray(0, maxBytes));
			expect(result.truncated).toBe(maxBytes < data.length);
		}
		expect(await backend.stat(target, path, options())).toBe("file");
		expect(await backend.stat(target, join(root, "missing"), options())).toBe("missing");
		expect(await backend.list(target, root, options())).toContainEqual({
			name: "quote' é.bin",
			fileType: ShellFsFileType.File,
		});
		await expect(backend.read(target, join(root, "missing"), { ...options(), maxBytes: 1 })).rejects.toMatchObject({
			code: "ENOENT",
		});
		clean();
	});

	it("keeps existing file identity by default and replaces atomically on request", async () => {
		writeFileSync(path, "old", { mode: 0o640 });
		const alias = join(root, "hardlink");
		linkSync(path, alias);
		const inode = statSync(path).ino;
		await backend.write(target, path, Buffer.from("in-place"), options());
		expect(statSync(path).ino).toBe(inode);
		expect(readFileSync(alias, "utf8")).toBe("in-place");
		await backend.write(target, path, Buffer.from("atomic"), { ...options(), atomic: true });
		expect(readFileSync(path, "utf8")).toBe("atomic");
		expect(readFileSync(alias, "utf8")).toBe("in-place");
		expect(statSync(path).mode & 0o777).toBe(0o640);
		clean();
	});

	it("streams through backpressure and reports exact payload progress", async () => {
		const data = Buffer.alloc(256 * 1024, 0xa5);
		const progress: number[] = [];
		const uploaded = await feature.upload(
			target,
			path,
			Readable.from(
				(function* () {
					for (let offset = 0; offset < data.length; offset += 8192) yield data.subarray(offset, offset + 8192);
				})(),
			),
			{ ...options(), atomic: true, size: data.length, onProgress: event => progress.push(event.bytesTransferred) },
		);
		expect(uploaded).toEqual({ bytesTransferred: data.length, totalBytes: data.length });
		expect(progress.at(-1)).toBe(data.length);
		expect(progress.every((count, index) => index === 0 || count > progress[index - 1]!)).toBe(true);
		const chunks = new ConcatSink();
		const sink = new Writable({
			highWaterMark: 4096,
			write(chunk: Buffer, _encoding, callback) {
				chunks.append(chunk);
				setImmediate(callback);
			},
		});
		const downloaded = await feature.download(target, path, sink, options());
		expect(downloaded).toEqual(uploaded);
		expect(chunks.flush()).toEqual(data);
		clean();
	});

	it.each([0, 99])("rejects an unexpected source size before commit (size=%s)", async size => {
		writeFileSync(path, "old");
		await expect(
			feature.upload(target, path, Readable.from([Buffer.from("new")]), { ...options(), atomic: true, size }),
		).rejects.toThrow("transfer; destination unchanged");
		expect(readFileSync(path, "utf8")).toBe("old");
		clean();
	});

	it("cleans staging after source errors and throwing progress callbacks", async () => {
		writeFileSync(path, "old");
		await expect(
			feature.upload(
				target,
				path,
				Readable.from(
					(async function* () {
						yield Buffer.from("partial");
						throw new Error("source failed");
					})(),
				),
				options(),
			),
		).rejects.toThrow("source failed");
		await expect(
			feature.upload(target, path, Readable.from([Buffer.from("new")]), {
				...options(),
				onProgress: () => {
					throw new Error("progress failed");
				},
			}),
		).rejects.toThrow("progress failed");
		expect(readFileSync(path, "utf8")).toBe("old");
		clean();
	});

	it("cleans staging on cancellation and deadline without consuming a pre-aborted source", async () => {
		writeFileSync(path, "old");
		const abort = new AbortController();
		await expect(
			feature.upload(target, path, Readable.from([Buffer.alloc(8192)]), {
				signal: abort.signal,
				onProgress: () => abort.abort(),
			}),
		).rejects.toThrow();
		clean();
		await expect(
			feature.upload(target, path, new Readable({ read() {} }), { signal: AbortSignal.timeout(60) }),
		).rejects.toThrow();
		let reads = 0;
		await expect(
			feature.upload(
				target,
				path,
				new Readable({
					read() {
						reads++;
					},
				}),
				{ signal: AbortSignal.abort() },
			),
		).rejects.toThrow();
		expect(reads).toBe(0);
		expect(readFileSync(path, "utf8")).toBe("old");
		clean();
	});

	it("fails closed on an existing marker and leaves its contents alone", async () => {
		writeFileSync(path, "old");
		writeFileSync(`${path}.omp-lock`, "owner");
		await expect(backend.write(target, path, Buffer.from("new"), options())).rejects.toBeInstanceOf(
			RemoteFileBusyError,
		);
		expect(readFileSync(path, "utf8")).toBe("old");
		expect(readFileSync(`${path}.omp-lock`, "utf8")).toBe("owner");
		expect(readdirSync(root).filter(name => name.includes(".omp-tmp."))).toEqual([]);
	});

	it.each([false, true])("serializes guarded commits with no double success (atomic=%s)", async atomic => {
		writeFileSync(path, "old");
		const expected = posixCksum(Buffer.from("old"));
		const results = await Promise.allSettled(
			["first", "second"].map(value =>
				backend.updateIfUnchanged(target, path, Buffer.from(value), expected, { ...options(), atomic }),
			),
		);
		expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
		const failed = results.find(result => result.status === "rejected");
		expect(
			failed?.status === "rejected" &&
				(failed.reason instanceof RemoteFileBusyError || failed.reason instanceof RemoteFileChangedError),
		).toBe(true);
		expect(["first", "second"]).toContain(readFileSync(path, "utf8"));
		clean();
	});

	it("accepts SHA-256 edit tokens and rejects stale tokens without changing bytes", async () => {
		writeFileSync(path, "old");
		const expected = `sha256:${createHash("sha256").update("old").digest("hex")}`;
		await backend.updateIfUnchanged(target, path, Buffer.from("new"), expected, { ...options(), atomic: true });
		await expect(
			backend.updateIfUnchanged(target, path, Buffer.from("lost update"), expected, options()),
		).rejects.toBeInstanceOf(RemoteFileChangedError);
		expect(readFileSync(path, "utf8")).toBe("new");
		clean();
	});

	it("rejects edit/atomic symlinks and replaces ordinary-write links without following them", async () => {
		const actual = join(root, "actual");
		writeFileSync(actual, "old");
		symlinkSync(actual, path);
		await expect(backend.readForEdit(target, path, { ...options(), maxBytes: 10 })).rejects.toBeInstanceOf(
			RemoteEditPathError,
		);
		await expect(
			backend.write(target, path, Buffer.from("new"), { ...options(), atomic: true }),
		).rejects.toBeInstanceOf(RemoteEditPathError);
		await backend.write(target, path, Buffer.from("replacement"), options());
		expect(readFileSync(actual, "utf8")).toBe("old");
		expect(readFileSync(path, "utf8")).toBe("replacement");
		clean();
	});

	it("does not fall back to an unsafe overwrite when atomic rename is denied", async () => {
		writeFileSync(path, "old");
		const denied = createSftpBackend(async (_target, opts) =>
			ptree.spawn([executable!, "-P", "posix-rename"], { stdin: "pipe", signal: opts.signal }),
		);
		await expect(
			denied.backend.write(target, path, Buffer.from("new"), { ...options(), atomic: true }),
		).rejects.toThrow();
		expect(readFileSync(path, "utf8")).toBe("old");
		clean();
	});

	it("shares the write lock with a separately spawned POSIX shell writer", async () => {
		writeFileSync(path, "old");
		const posix = createPosixBackend({
			getHostInfo: async () => ({ version: 4, os: "linux", shell: "sh", transferShell: "sh", compatEnabled: false }),
			spawn: async (_target, command, opts, input) =>
				ptree.spawn(["sh", "-c", command], { stdin: input ?? "ignore", signal: opts.signal }),
		});
		const expected = posixCksum(Buffer.from("old"));
		const results = await Promise.allSettled([
			backend.updateIfUnchanged(target, path, Buffer.from("sftp"), expected, options()),
			posix.updateIfUnchanged(target, path, Buffer.from("shell"), expected, options()),
		]);
		expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
		const failed = results.find(result => result.status === "rejected");
		expect(
			failed?.status === "rejected" &&
				(failed.reason instanceof RemoteFileBusyError || failed.reason instanceof RemoteFileChangedError),
		).toBe(true);
		expect(["sftp", "shell"]).toContain(readFileSync(path, "utf8"));
		clean();
	});

	it("completes empty streams and propagates destination failures", async () => {
		expect(await feature.upload(target, path, Readable.from([]), { ...options(), size: 0 })).toEqual({
			bytesTransferred: 0,
			totalBytes: 0,
		});
		const empty = new Writable({
			write(_chunk, _encoding, callback) {
				callback(new Error("unexpected bytes"));
			},
		});
		expect(await feature.download(target, path, empty, options())).toEqual({ bytesTransferred: 0, totalBytes: 0 });
		writeFileSync(path, "payload");
		const broken = new Writable({
			write(_chunk, _encoding, callback) {
				callback(new Error("destination failed"));
			},
		});
		await expect(feature.download(target, path, broken, options())).rejects.toThrow("destination failed");
		clean();
	});

	it("rejects a disconnected upload without modifying the destination", async () => {
		writeFileSync(path, "old");
		let process: ptree.ChildProcess<"pipe">;
		const disconnected = createSftpBackend(async (_target, opts) => {
			process = ptree.spawn([executable!], { stdin: "pipe", signal: opts.signal });
			return process;
		});
		await expect(
			disconnected.upload(target, path, Readable.from([Buffer.alloc(64 * 1024)]), {
				...options(),
				onProgress: () => process.proc.kill("SIGKILL"),
			}),
		).rejects.toThrow();
		expect(readFileSync(path, "utf8")).toBe("old");
	});
});
