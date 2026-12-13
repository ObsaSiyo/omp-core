import { ptree } from "@oh-my-pi/pi-utils";
import { AbortError as OperationAbortError } from "@oh-my-pi/pi-utils/abortable";
import { SSHConnectionError, type SSHConnectionErrorKind } from "../../contracts/connection-error";
import type { SSHConnectionTarget } from "../../contracts/connections";

type ConnectionResult = Pick<ptree.ExecResult, "exitCode" | "stderr" | "exitError">;

function isTimeout(error: unknown): boolean {
	return (
		error instanceof ptree.TimeoutError ||
		(error instanceof ptree.AbortError && error.reason instanceof Error && error.reason.name === "TimeoutError") ||
		(error instanceof DOMException && error.name === "TimeoutError") ||
		(error instanceof OperationAbortError &&
			error.cause instanceof DOMException &&
			error.cause.name === "TimeoutError")
	);
}

function failureKind(result: ConnectionResult): SSHConnectionErrorKind {
	if (isTimeout(result.exitError)) return "timeout";
	// OpenSSH has no structured diagnostic codes beyond its exit status.
	// Unrecognized or localized messages remain unknown, with stderr intact.
	if (
		/host key verification failed|remote host identification has changed|no .*host key is known|offending .*key/i.test(
			result.stderr,
		)
	)
		return "host-key";
	if (
		/permission denied \(|authentication failed|too many authentication failures|no supported authentication methods/i.test(
			result.stderr,
		)
	)
		return "authentication";
	if (/connection timed out|operation timed out/i.test(result.stderr)) return "timeout";
	if (
		/connection refused|connection reset|connection closed|could not resolve hostname|no route to host|network is unreachable|connection unexpectedly closed/i.test(
			result.stderr,
		)
	)
		return "network";
	return "unknown";
}

/** Only positively identified transport failures qualify for replaying a read. */
export function isTransientConnectionError(error: unknown): boolean {
	if (error instanceof SSHConnectionError) return error.kind === "network" || error.kind === "timeout";
	if (isTimeout(error)) return true;
	if (!(error instanceof ptree.NonZeroExitError) || error.exitCode !== 255) return false;
	const kind = failureKind({ exitCode: error.exitCode, stderr: error.stderr, exitError: error });
	return kind === "network" || kind === "timeout";
}

export function connectionFailure(
	target: SSHConnectionTarget,
	result: ConnectionResult,
	message?: string,
): SSHConnectionError {
	return new SSHConnectionError(
		failureKind(result),
		target.name,
		message ??
			result.exitError?.message ??
			`SSH connection to ${target.name} failed${result.stderr ? `: ${result.stderr}` : ""}`,
		result.stderr,
		result.exitCode,
		{ cause: result.exitError },
	);
}

/** Do not misreport a failed connection as an unsupported remote shell. */
export function checkProbeConnection(target: SSHConnectionTarget, result: ConnectionResult): void {
	if (result.exitCode === 255 || isTimeout(result.exitError)) throw connectionFailure(target, result);
	if (result.exitError?.aborted) throw result.exitError;
}

/** Apply at composition boundaries; file errors and explicit cancellation keep their original identity. */
export function withConnectionErrors<Args extends [SSHConnectionTarget, ...unknown[]], Result>(
	operation: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
	return async (...args) => {
		try {
			return await operation(...args);
		} catch (error) {
			if (error instanceof Error && isTimeout(error)) {
				const processError = error instanceof ptree.Exception ? error : undefined;
				throw new SSHConnectionError(
					"timeout",
					args[0].name,
					error.message,
					processError?.stderr ?? "",
					processError?.exitCode ?? null,
					{ cause: error },
				);
			}
			if (error instanceof ptree.NonZeroExitError && error.exitCode === 255) {
				throw connectionFailure(args[0], { exitCode: error.exitCode, stderr: error.stderr, exitError: error });
			}
			throw error;
		}
	};
}
