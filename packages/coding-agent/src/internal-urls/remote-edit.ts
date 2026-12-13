/** Shared errors for remote mirror edits. */

/** The remote file changed between the edit's fetch and its write; nothing was written. */
export class RemoteEditConflictError extends Error {
	constructor(readonly url: string) {
		super(`${url} changed on the remote host after this edit fetched it; nothing was written.`);
		this.name = "RemoteEditConflictError";
	}
}

/** Nothing exists at the remote path; mirror edits only update existing files. */
export class RemoteEditMissingError extends Error {
	constructor(readonly url: string) {
		super(`${url} does not exist`);
		this.name = "RemoteEditMissingError";
	}
}
