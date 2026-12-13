import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { createHash } from "node:crypto";
import { ptree } from "@oh-my-pi/pi-utils";
import { buildRemoteCommand, buildPowerShellCommand, quotePowerShellLiteral } from "../../src/ssh";
import {
	listRemoteDir,
	readRemoteFile,
	readRemoteFileForEdit,
	remoteHomeDirectory,
	RemoteEditPathError,
	RemoteFileChangedError,
	RemoteFileBusyError,
	statRemotePath,
	updateRemoteFileIfUnchanged,
	writeRemoteFile,
} from "../../src/ssh";
import { parseInternalUrl } from "../../src/internal-urls/parse";
import { SshProtocolHandler } from "../../src/internal-urls/ssh-protocol";
import { RemoteEditConflictError } from "../../src/internal-urls/remote-edit";

// Explicit opt-in: creates and removes only a unique directory under the remote TEMP folder.
const host = process.env.OMP_TEST_WINDOWS_SSH;
const target = { name: host ?? "unused", host: host ?? "unused" };
const checksum = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const native = (value: string) => value.slice(1).replaceAll("/", "\\");
const bytes = (value: string) => Buffer.from(value);

async function powershell(script: string): Promise<string> {
	const args = await buildRemoteCommand(target, buildPowerShellCommand(`$ErrorActionPreference='Stop'; ${script}`));
	const result = await ptree.exec(["ssh", ...args], { timeout: 10_000 });
	return result.stdout.trim();
}

describe.skipIf(!host)("live Windows SSH file operations", () => {
	let root: string;
	let home: string;
	const handler = new SshProtocolHandler();
	const file = (name: string) => `${root}/${name}`;
	const url = (path: string) => parseInternalUrl(`ssh://${host}${path.split("/").map(encodeURIComponent).join("/")}`);

	beforeAll(async () => {
		home = await remoteHomeDirectory(target);
		const folder = `omp-ssh-regression-${crypto.randomUUID()}`;
		const created = await powershell(
			`$p=Join-Path $env:TEMP ${quotePowerShellLiteral(folder)}; [IO.Directory]::CreateDirectory($p) | Out-Null; [Console]::Write($p)`,
		);
		root = `/${created.replaceAll("\\", "/")}`;
	}, 30_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		if (root) {
			await powershell(`Remove-Item -LiteralPath ${quotePowerShellLiteral(native(root))} -Recurse -Force`);
			expect(await statRemotePath(target, root)).toBe("missing");
		}
	}, 15_000);

	it("resolves root, drive roots and remote HOME through ssh://", async () => {
		expect(await statRemotePath(target, home)).toBe("directory");
		const drives = await listRemoteDir(target, "/");
		expect(drives.some(entry => entry.name === home.slice(1, 3) && entry.fileType === "dir")).toBe(true);
		expect(await statRemotePath(target, `/${home.slice(1, 3)}`)).toBe("directory");
		expect((await handler.resolve(parseInternalUrl(`ssh://${host}/`))).isDirectory).toBe(true);
		const located = await handler.edit.locate(parseInternalUrl(`ssh://${host}/~/test.txt`));
		expect(located?.path).toBe(`${home}/test.txt`);
	}, 10_000);

	it("preserves Unicode, BOM, CRLF and quoted filenames through URI read/write/edit", async () => {
		const path = file("quote' [literal] $; é.txt");
		const value = "\uFEFF  héllo\r\n\t終\r\n";
		await handler.write(url(path), value);
		expect((await readRemoteFile(target, path, { maxBytes: 1024 })).bytes).toEqual(bytes(value));
		expect((await handler.resolve(url(path))).content).toContain("héllo");
		const fetched = await handler.edit.fetch(url(path));
		expect(fetched.content).toBe(value);
		await handler.edit.update(url(path), "new\r\n", fetched.checksum);
		expect((await handler.edit.fetch(url(path))).content).toBe("new\r\n");
		await expect(handler.edit.update(url(path), "bad", fetched.checksum)).rejects.toBeInstanceOf(
			RemoteEditConflictError,
		);
		expect((await listRemoteDir(target, root)).some(entry => entry.name === "quote' [literal] $; é.txt")).toBe(true);
	}, 15_000);

	it.each([0, 64, 65, 65537])(
		"round-trips %i bytes and reports exact truncation boundaries",
		async size => {
			const path = file(`bytes-${size}`);
			const content = Buffer.alloc(size, 0x61);
			await writeRemoteFile(target, path, content, {});
			const full = await readRemoteFile(target, path, { maxBytes: size });
			expect(full.bytes).toEqual(content);
			expect(full.truncated).toBe(false);
			const limited = await readRemoteFile(target, path, { maxBytes: 64 });
			expect(limited.bytes).toEqual(content.subarray(0, 64));
			expect(limited.truncated).toBe(size > 64);
		},
		10_000,
	);

	it("rejects missing files and directories without creating an edit destination", async () => {
		expect(await statRemotePath(target, file("missing"))).toBe("missing");
		await expect(readRemoteFile(target, file("missing"), { maxBytes: 10 })).rejects.toMatchObject({ code: "ENOENT" });
		await expect(readRemoteFileForEdit(target, root, { maxBytes: 10 })).rejects.toMatchObject({ kind: "directory" });
		await expect(writeRemoteFile(target, root, bytes("bad"), {})).rejects.toThrow(/directory/i);
		await expect(
			updateRemoteFileIfUnchanged(target, file("missing-parent/missing"), bytes("bad"), checksum(bytes("old")), {}),
		).rejects.toMatchObject({ kind: "missing" });
		expect(await statRemotePath(target, file("missing-parent"))).toBe("missing");
	}, 12_000);

	it("rejects reparse-point edits and keeps their target intact", async () => {
		const actual = file("real-directory");
		const link = file("directory-link");
		await powershell(
			`[IO.Directory]::CreateDirectory(${quotePowerShellLiteral(native(actual))}) | Out-Null; New-Item -ItemType Junction -Path ${quotePowerShellLiteral(native(link))} -Target ${quotePowerShellLiteral(native(actual))} | Out-Null`,
		);
		try {
			await expect(readRemoteFileForEdit(target, link, { maxBytes: 10 })).rejects.toBeInstanceOf(
				RemoteEditPathError,
			);
			await expect(
				updateRemoteFileIfUnchanged(target, link, bytes("bad"), checksum(bytes("old")), {}),
			).rejects.toMatchObject({ kind: "symlink" });
			expect(await statRemotePath(target, actual)).toBe("directory");
		} finally {
			await powershell(`[IO.Directory]::Delete(${quotePowerShellLiteral(native(link))})`);
		}
	}, 10_000);

	it("preserves read-only files and exposes the remote failure", async () => {
		const path = file("readonly.txt");
		await writeRemoteFile(target, path, bytes("old"), {});
		await powershell(
			`[IO.File]::SetAttributes(${quotePowerShellLiteral(native(path))}, [IO.FileAttributes]::ReadOnly)`,
		);
		try {
			await expect(writeRemoteFile(target, path, bytes("new"), {})).rejects.toThrow(/denied|read.only/i);
			expect((await readRemoteFile(target, path, { maxBytes: 64 })).bytes).toEqual(bytes("old"));
		} finally {
			await powershell(
				`[IO.File]::SetAttributes(${quotePowerShellLiteral(native(path))}, [IO.FileAttributes]::Normal)`,
			);
		}
	}, 10_000);

	it("rejects an incomplete payload without touching the destination", async () => {
		const path = file("interrupted.txt");
		await writeRemoteFile(target, path, bytes("old"), {});
		const original = ptree.spawn;
		const spy = vi.spyOn(ptree, "spawn").mockImplementation((command, options) => {
			if (command[0] === "ssh" && options?.stdin instanceof Uint8Array) {
				const truncated = { ...options, stdin: Uint8Array.of(options.stdin[0]) } as typeof options;
				return original(command, truncated);
			}
			return original(command, options);
		});
		try {
			await expect(writeRemoteFile(target, path, bytes("new payload"), {})).rejects.toThrow(/incomplete transfer/);
		} finally {
			spy.mockRestore();
		}
		expect((await readRemoteFile(target, path, { maxBytes: 64 })).bytes).toEqual(bytes("old"));
		expect((await listRemoteDir(target, root)).filter(entry => entry.name.includes(".omp-tmp."))).toEqual([]);
	}, 10_000);

	it("allows only one concurrent update against the same checksum", async () => {
		const path = file("concurrent.txt");
		await writeRemoteFile(target, path, bytes("old"), {});
		const expected = checksum(bytes("old"));
		const updates = await Promise.allSettled([
			updateRemoteFileIfUnchanged(target, path, bytes("first"), expected, {}),
			updateRemoteFileIfUnchanged(target, path, bytes("second"), expected, {}),
		]);
		expect(updates.filter(result => result.status === "fulfilled")).toHaveLength(1);
		const rejected = updates.find(result => result.status === "rejected");
		expect(
			rejected?.status === "rejected" &&
				(rejected.reason instanceof RemoteFileChangedError || rejected.reason instanceof RemoteFileBusyError),
		).toBe(true);
		const value = Buffer.from((await readRemoteFile(target, path, { maxBytes: 64 })).bytes).toString();
		expect(["first", "second"]).toContain(value);
		expect((await listRemoteDir(target, root)).filter(entry => entry.name.includes(".omp-tmp."))).toEqual([]);
	}, 10_000);

	it("atomically replaces existing files and commits guarded replacements", async () => {
		const path = file("atomic.txt");
		await writeRemoteFile(target, path, bytes("old"), {});
		await writeRemoteFile(target, path, bytes("new"), { atomic: true });
		expect((await readRemoteFile(target, path, { maxBytes: 64 })).bytes).toEqual(bytes("new"));
		await updateRemoteFileIfUnchanged(target, path, bytes("guarded"), checksum(bytes("new")), { atomic: true });
		expect((await readRemoteFile(target, path, { maxBytes: 64 })).bytes).toEqual(bytes("guarded"));
		expect((await listRemoteDir(target, root)).filter(entry => entry.name.includes(".omp-"))).toEqual([]);
	}, 15_000);

	it("leaves locked and read-only destinations unchanged during atomic writes", async () => {
		const path = file("atomic-protected.txt");
		await writeRemoteFile(target, path, bytes("old"), {});
		await writeRemoteFile(target, `${path}.omp-lock`, bytes("owner"), {});
		await expect(writeRemoteFile(target, path, bytes("new"), { atomic: true })).rejects.toBeInstanceOf(
			RemoteFileBusyError,
		);
		expect((await readRemoteFile(target, `${path}.omp-lock`, { maxBytes: 64 })).bytes).toEqual(bytes("owner"));
		await powershell(
			`[IO.File]::Delete(${quotePowerShellLiteral(native(`${path}.omp-lock`))}); [IO.File]::SetAttributes(${quotePowerShellLiteral(native(path))}, [IO.FileAttributes]::ReadOnly)`,
		);
		try {
			await expect(writeRemoteFile(target, path, bytes("new"), { atomic: true })).rejects.toThrow();
			expect((await readRemoteFile(target, path, { maxBytes: 64 })).bytes).toEqual(bytes("old"));
		} finally {
			await powershell(
				`[IO.File]::SetAttributes(${quotePowerShellLiteral(native(path))}, [IO.FileAttributes]::Normal)`,
			);
		}
	}, 15_000);
});
