import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
	mkdtempSync,
	readFileSync,
	writeFileSync,
	rmSync,
	readdirSync,
	linkSync,
	symlinkSync,
	statSync,
	chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ptree } from "@oh-my-pi/pi-utils";
import { createPosixBackend } from "../../features/posix-backend";
import { RemoteFileBusyError, RemoteFileChangedError, RemoteEditPathError } from "../../contracts/errors";
import { posixCksum, PosixChecksum } from "../../utils/checksum";

const target = { name: "local-posix", host: "unused" };
let shortInput = false;
const backend = createPosixBackend({
	getHostInfo: async () => ({ version: 4, os: "linux", shell: "sh", transferShell: "sh", compatEnabled: false }),
	spawn: async (_target, command, options, input) =>
		ptree.spawn(["sh", "-c", command], {
			stdin: input ? (shortInput ? input.subarray(0, 1) : input) : "ignore",
			signal: options.signal ?? AbortSignal.timeout(3_000),
		}),
});

describe.skipIf(process.platform === "win32")("POSIX write transactions", () => {
	let root: string;
	let path: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "omp-posix-write-"));
		path = join(root, "quote' é.txt");
		shortInput = false;
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));
	const clean = () => expect(readdirSync(root).filter(name => name.includes(".omp-"))).toEqual([]);

	it("preserves the inode by default and atomically replaces only when requested", async () => {
		writeFileSync(path, "old", { mode: 0o640 });
		const alias = join(root, "hardlink");
		linkSync(path, alias);
		const inode = statSync(path).ino;
		await backend.write(target, path, Buffer.from("in-place"), {});
		expect(statSync(path).ino).toBe(inode);
		expect(readFileSync(alias, "utf8")).toBe("in-place");
		await backend.write(target, path, Buffer.from("atomic"), { atomic: true });
		expect(readFileSync(path, "utf8")).toBe("atomic");
		expect(readFileSync(alias, "utf8")).toBe("in-place");
		expect(statSync(path).mode & 0o777).toBe(0o640);
		clean();
	});

	it.each([false, true])("rejects short input before a commit (atomic=%s)", async atomic => {
		writeFileSync(path, "old");
		shortInput = true;
		await expect(backend.write(target, path, Buffer.from("new payload"), { atomic })).rejects.toThrow(
			"incomplete transfer",
		);
		expect(readFileSync(path, "utf8")).toBe("old");
		clean();
	});

	it("never steals a marker or follows a dangling marker symlink", async () => {
		writeFileSync(path, "old");
		writeFileSync(`${path}.omp-lock`, "another writer");
		await expect(backend.write(target, path, Buffer.from("new"), {})).rejects.toBeInstanceOf(RemoteFileBusyError);
		expect(readFileSync(`${path}.omp-lock`, "utf8")).toBe("another writer");
		rmSync(`${path}.omp-lock`);
		const unrelated = join(root, "not-created");
		symlinkSync(unrelated, `${path}.omp-lock`);
		await expect(backend.write(target, path, Buffer.from("new"), {})).rejects.toBeInstanceOf(RemoteFileBusyError);
		expect(() => statSync(unrelated)).toThrow();
		expect(readFileSync(path, "utf8")).toBe("old");
	});

	it.each([false, true])("allows exactly one same-checksum update (atomic=%s)", async atomic => {
		writeFileSync(path, "old");
		const checksum = posixCksum(Buffer.from("old"));
		const results = await Promise.allSettled(
			["first", "second"].map(value =>
				backend.updateIfUnchanged(target, path, Buffer.from(value), checksum, { atomic }),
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

	it("rejects atomic symlink replacement without changing its referent", async () => {
		const actual = join(root, "actual");
		writeFileSync(actual, "old");
		symlinkSync(actual, path);
		await expect(backend.write(target, path, Buffer.from("new"), { atomic: true })).rejects.toBeInstanceOf(
			RemoteEditPathError,
		);
		expect(readFileSync(actual, "utf8")).toBe("old");
		clean();
	});

	it.skipIf(process.getuid?.() === 0)("does not use atomic replacement to bypass a read-only file", async () => {
		writeFileSync(path, "old");
		chmodSync(path, 0o400);
		await expect(backend.write(target, path, Buffer.from("new"), { atomic: true })).rejects.toThrow();
		expect(readFileSync(path, "utf8")).toBe("old");
		clean();
	});

	it("matches the system checksum across incremental chunk boundaries", async () => {
		const data = Buffer.from("\0binary é\r\n".repeat(37));
		const incremental = new PosixChecksum();
		for (let offset = 0; offset < data.length; offset += 7) incremental.update(data.subarray(offset, offset + 7));
		using child = ptree.spawn(["cksum"], { stdin: data });
		const actual = (await child.text()).trim();
		await child.exitedCleanly;
		expect(incremental.digest()).toBe(actual);
		expect(posixCksum(data)).toBe(actual);
	});
});
