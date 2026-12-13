import { RemoteFileBusyError } from "../../contracts/errors";
import type { SftpSession } from "./session";
import { lstat, missing } from "./metadata";

/** Exclusive creation interoperates with the POSIX and PowerShell marker format. Never steal locks. */
export async function withWriteLock<T>(session: SftpSession, path: string, operation: () => Promise<T>): Promise<T> {
	const marker = `${path}.omp-lock`;
	const token = Buffer.from(crypto.randomUUID());
	let handle: Buffer;
	try {
		handle = await session.call(() => session.api.open(marker, "wx", { mode: 0o600 }));
	} catch (error) {
		if (await lstat(session, marker)) throw new RemoteFileBusyError(path);
		throw error;
	}
	let tokenWritten = false;
	let closed = false;
	await using cleanup = new AsyncDisposableStack();
	cleanup.defer(async () => {
		try {
			let owned = !tokenWritten;
			if (tokenWritten) {
				const reader = await session.call(() => session.api.open(marker, "r", {}), true);
				try {
					const bytes = Buffer.alloc(token.length + 1);
					const count = await session.call(() => session.api.read(reader, bytes, 0, bytes.length, 0), true);
					owned = count === token.length && bytes.subarray(0, count).equals(token);
				} finally {
					await session.call(() => session.api.close(reader), true);
				}
			}
			if (owned) await session.call(() => session.api.unlink(marker), true);
		} catch (error) {
			if (!missing(error)) throw error;
		}
	});
	cleanup.defer(async () => {
		if (!closed) await session.call(() => session.api.close(handle), true);
	});
	await session.call(() => session.api.write(handle, token, 0, token.length, 0));
	tokenWritten = true;
	await session.call(() => session.api.close(handle), true);
	closed = true;
	return await operation();
}
