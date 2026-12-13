import type {} from "../../contracts/ssh2-streams";
import { posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { RemoteAtomicWriteUnsupportedError, RemoteEditPathError } from "../../contracts/errors";
import type { RemoteTransferProgress, RemoteUploadOptions } from "../../contracts/files";
import type { SftpSession } from "./session";
import { canonicalDestination, ensureDirectory, guardFile, lstat, missing, validatePath } from "./metadata";
import { withWriteLock } from "./lock";
import { verifyChecksum } from "./checksum";
import { progressMeter } from "./progress";

const sizeSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

async function replaceAtomically(session: SftpSession, temporary: string, path: string): Promise<void> {
	try {
		await session.call(() => session.api.atomicRename(temporary, path));
	} catch (error) {
		if (
			error instanceof Error &&
			(("code" in error && error.code === 8) || error.message === "Server does not support this extended request")
		) {
			throw new RemoteAtomicWriteUnsupportedError({ cause: error });
		}
		throw error;
	}
}

/** Staging bounds memory and keeps source/size/progress failures from changing the destination. */
export async function upload(
	session: SftpSession,
	path: string,
	source: Readable,
	options: RemoteUploadOptions,
	checksum?: string,
): Promise<RemoteTransferProgress> {
	validatePath(path);
	const size = options.size === undefined ? undefined : sizeSchema.parse(options.size);
	if (path.endsWith("/") || [".", ".."].includes(posix.basename(path)))
		throw new Error("SFTP destination must be a file path");
	if (checksum === undefined) await ensureDirectory(session, posix.dirname(path));
	else await guardFile(session, path);
	const destination = await canonicalDestination(session, path);
	const temporary = `${destination}.omp-tmp.${crypto.randomUUID()}`;
	const handle = await session.call(() => session.api.open(temporary, "wx", { mode: 0o600 }));
	let committed = false;
	let stageStreamOwnsHandle = false;
	await using cleanup = new AsyncDisposableStack();
	cleanup.defer(async () => {
		if (!committed) {
			try {
				await session.call(() => session.api.unlink(temporary), true);
			} catch (error) {
				if (!missing(error)) throw error;
			}
		}
	});
	cleanup.defer(async () => {
		if (!stageStreamOwnsHandle) await session.call(() => session.api.close(handle), true);
	});
	const meter = progressMeter(options, size);
	await session.call(() => {
		const sink = session.stream.createWriteStream(temporary, { handle, autoClose: true });
		stageStreamOwnsHandle = true;
		return pipeline(source, meter.stream, sink, { signal: session.signal });
	});
	const result = meter.result();
	if (size !== undefined && result.bytesTransferred !== size)
		throw new Error("ssh://: incomplete or oversized transfer; destination unchanged");
	await withWriteLock(session, destination, async () => {
		const stats = checksum === undefined ? await lstat(session, destination) : await guardFile(session, destination);
		if (stats?.isDirectory()) throw new RemoteEditPathError("directory");
		if (stats && !stats.isFile() && !stats.isSymbolicLink()) throw new RemoteEditPathError("special");
		if (options.atomic && stats?.isSymbolicLink()) throw new RemoteEditPathError("symlink");
		if (checksum !== undefined) await verifyChecksum(session, destination, checksum);
		if (stats?.isFile()) {
			// Opening without truncation checks the original file's write permission for both commit modes.
			const destinationHandle = await session.call(() => session.api.open(destination, "r+", {}));
			if (options.atomic) {
				await session.call(() => session.api.close(destinationHandle), true);
				await session.call(() => session.api.setstat(temporary, { mode: stats.mode & 0o777 }));
				await replaceAtomically(session, temporary, destination);
			} else {
				let streamOwnsHandle = false;
				try {
					await session.call(() => session.api.fsetstat(destinationHandle, { size: 0 }));
					await session.call(() => {
						const sink = session.stream.createWriteStream(destination, {
							handle: destinationHandle,
							autoClose: true,
						});
						streamOwnsHandle = true;
						return pipeline(session.stream.createReadStream(temporary), sink, { signal: session.signal });
					});
				} finally {
					if (!streamOwnsHandle) await session.call(() => session.api.close(destinationHandle), true);
				}
			}
		} else if (options.atomic) {
			await replaceAtomically(session, temporary, destination);
		} else {
			if (stats?.isSymbolicLink()) await session.call(() => session.api.unlink(destination));
			await session.call(() => session.api.rename(temporary, destination));
		}
		committed = Boolean(options.atomic) || !stats?.isFile();
	});
	return result;
}
