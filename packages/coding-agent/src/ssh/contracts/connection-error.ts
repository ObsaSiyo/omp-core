export type SSHConnectionErrorKind = "authentication" | "host-key" | "timeout" | "network" | "unavailable" | "unknown";

/** Connection diagnostics without discarding OpenSSH's stderr or the original process error. */
export class SSHConnectionError extends Error {
	constructor(
		readonly kind: SSHConnectionErrorKind,
		readonly host: string,
		message: string,
		readonly stderr: string,
		readonly exitCode: number | null,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "SSHConnectionError";
	}
}
