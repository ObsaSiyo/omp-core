import { posix } from "node:path";
import { ShellFsFileType, type ShellFsDirEntry } from "@oh-my-pi/pi-natives";
import type { Stats } from "ssh2-streams";
import { RemoteEditPathError } from "../../contracts/errors";
import type { RemotePathKind } from "../../contracts/files";
import type { SftpSession } from "./session";

export function validatePath(path: string): string {
	if (!path || path.includes("\0")) throw new TypeError("SFTP paths must be nonempty and contain no NUL bytes");
	return path;
}

export function missing(error: unknown): boolean {
	return error instanceof Error && "code" in error && (error.code === 2 || error.code === "ENOENT");
}

export async function lstat(session: SftpSession, path: string): Promise<Stats | undefined> {
	try {
		return await session.call(() => session.api.lstat(validatePath(path)));
	} catch (error) {
		if (missing(error)) return undefined;
		throw error;
	}
}

export async function guardFile(session: SftpSession, path: string): Promise<Stats> {
	const stats = await lstat(session, path);
	if (!stats) throw new RemoteEditPathError("missing");
	if (stats.isSymbolicLink())
		throw new RemoteEditPathError("symlink", await session.call(() => session.api.readlink(path)));
	if (stats.isDirectory()) throw new RemoteEditPathError("directory");
	if (!stats.isFile()) throw new RemoteEditPathError("special");
	return stats;
}

export async function ensureDirectory(session: SftpSession, path: string): Promise<void> {
	try {
		const stats = await session.call(() => session.api.stat(path));
		if (!stats.isDirectory()) throw new Error(`SFTP parent is not a directory: ${path}`);
		return;
	} catch (error) {
		if (!missing(error)) throw error;
	}
	const parent = posix.dirname(path);
	if (parent === path) throw new Error(`SFTP root is unavailable: ${path}`);
	await ensureDirectory(session, parent);
	try {
		await session.call(() => session.api.mkdir(path, { mode: 0o700 }));
	} catch (error) {
		// Another cooperating writer may have created the directory first.
		if (!(await session.call(() => session.api.stat(path))).isDirectory()) throw error;
	}
}

export async function canonicalDestination(session: SftpSession, path: string): Promise<string> {
	validatePath(path);
	if (path.endsWith("/") || [".", ".."].includes(posix.basename(path)))
		throw new Error("SFTP destination must be a file path");
	const directory = await session.call(() => session.api.realpath(posix.dirname(path)));
	return `${directory.replace(/\/$/, "")}/${posix.basename(path)}`;
}

export async function statPath(session: SftpSession, path: string): Promise<RemotePathKind> {
	try {
		const stats = await session.call(() => session.api.stat(validatePath(path)));
		return stats.isFile() ? "file" : stats.isDirectory() ? "directory" : "other";
	} catch (error) {
		if (missing(error)) return "missing";
		throw error;
	}
}

function fileType(stats: Stats): ShellFsFileType {
	if (stats.isSymbolicLink()) return ShellFsFileType.Symlink;
	if (stats.isDirectory()) return ShellFsFileType.Dir;
	if (stats.isFile()) return ShellFsFileType.File;
	if (stats.isFIFO()) return ShellFsFileType.Fifo;
	if (stats.isSocket()) return ShellFsFileType.Socket;
	if (stats.isCharacterDevice()) return ShellFsFileType.Char;
	if (stats.isBlockDevice()) return ShellFsFileType.Block;
	throw new Error("SFTP server returned an unsupported file type");
}

export async function listDirectory(session: SftpSession, path: string): Promise<ShellFsDirEntry[]> {
	const handle = await session.call(() => session.api.opendir(validatePath(path)));
	const entries: ShellFsDirEntry[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const batch = await session.call(() => session.api.readdir(handle));
			if (batch === false || batch.length === 0) break;
			for (const entry of batch) {
				if (entry.filename === "." || entry.filename === "..") continue;
				if (!entry.filename || /[\0/]/.test(entry.filename))
					throw new Error("SFTP server returned an invalid directory entry");
				bytes += Buffer.byteLength(entry.filename) + 16;
				if (bytes > 1024 * 1024)
					throw new Error("ssh://: directory listing exceeds the 1 MiB limit; use a narrower directory scope");
				entries.push({ name: entry.filename, fileType: fileType(entry.attrs) });
			}
		}
	} finally {
		await session.call(() => session.api.close(handle), true);
	}
	return entries.sort(
		(a, b) =>
			Number(b.fileType === ShellFsFileType.Dir) - Number(a.fileType === ShellFsFileType.Dir) ||
			a.name.localeCompare(b.name),
	);
}
