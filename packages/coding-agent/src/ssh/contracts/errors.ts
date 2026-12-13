/** Remote exit status `readRemoteFile` reserves for "nothing at the path" (sysexits `EX_NOINPUT`). */
export const REMOTE_MISSING_EXIT = 66;
/** Edit transfers: the file's checksum no longer matches the fetched bytes (sysexits `EX_DATAERR`). */
export const REMOTE_CHANGED_EXIT = 65;
/** Edit transfers: the path is a symbolic link; stdout carries its target (80s: no sysexits meaning). */
export const REMOTE_SYMLINK_EXIT = 81;
/** Edit transfers: the path is a directory. */
export const REMOTE_DIRECTORY_EXIT = 82;
/** Edit transfers: the path is a special file (FIFO, socket, device). */
export const REMOTE_SPECIAL_EXIT = 83;
/** Another cooperating writer owns the destination's lock marker. */
export const REMOTE_BUSY_EXIT = 84;

/** Why an edit transfer refused its path. `linkTarget` is set for `symlink` when the host reported it. */
export class RemoteEditPathError extends Error {
	constructor(
		readonly kind: "missing" | "symlink" | "directory" | "special",
		readonly linkTarget?: string,
	) {
		super(`remote edit refused: ${kind}`);
		this.name = "RemoteEditPathError";
	}
}

/** A guarded update found the file's checksum no longer matches the expected one; nothing was written. */
export class RemoteFileChangedError extends Error {
	constructor(readonly remotePath: string) {
		super(`${remotePath} changed on the remote host; nothing was written`);
		this.name = "RemoteFileChangedError";
	}
}

export class RemoteFileBusyError extends Error {
	constructor(readonly remotePath: string) {
		super(
			`${remotePath} is locked by another writer; retry after it finishes. A stale .omp-lock marker must be investigated before removal.`,
		);
		this.name = "RemoteFileBusyError";
	}
}

export class RemoteAtomicWriteUnsupportedError extends Error {
	constructor(options?: ErrorOptions) {
		super("The SFTP server does not support atomic replacement; no non-atomic fallback was attempted", options);
		this.name = "RemoteAtomicWriteUnsupportedError";
	}
}
