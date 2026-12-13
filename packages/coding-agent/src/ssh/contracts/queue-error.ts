/** Reject excess queued work rather than retaining an unbounded backlog. */
export class SSHQueueFullError extends Error {
	constructor(
		readonly host: string,
		readonly limit: number,
	) {
		super(`SSH operation queue for ${host} is full (${limit} waiting operations)`);
		this.name = "SSHQueueFullError";
	}
}
