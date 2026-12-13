import { $which, ptree } from "@oh-my-pi/pi-utils";
import { AbortError } from "@oh-my-pi/pi-utils/abortable";
import { SSHConnectionError } from "../../contracts/connection-error";

/**
 * Per-call timeout for the pre-command SSH setup/probe helpers. These sit on
 * the `ensureHostInfo` → `probeHostInfo` / `ensureConnection` path that runs
 * *before* `SshTool.execute` applies the user-provided command timeout, so an
 * unreachable host or wedged control-master would otherwise hang forever
 * (#4232). `allowNonZero`/`allowAbort` keep the "return a failure result"
 * contract that these helpers had under `.quiet().nothrow()`.
 *
 * The limit bounds one process. An outer `signal` bounds the whole operation and is
 * never extended by it: the earlier of the two ends the process.
 */
const SSH_HELPER_TIMEOUT_MS = 30_000;

/** Outcome of an ssh process that ran to completion, failed, or was cut short; stderr is trimmed. */
export type SshResult = Pick<ptree.ExecResult, "exitCode" | "stderr" | "exitError">;
/** {@link SshResult} plus the trimmed stdout. */
export type SshCaptureResult = Pick<ptree.ExecResult, "exitCode" | "stdout" | "stderr" | "exitError">;

/** Throw the same `AbortError` shape `untilAborted` produces when `signal` has already aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw new AbortError(signal);
}

function execSsh(args: string[], timeoutMs: number, signal: AbortSignal | undefined): Promise<ptree.ExecResult> {
	// Never launch for a caller that has already gone away.
	throwIfAborted(signal);
	return ptree.exec(["ssh", ...args], {
		timeout: timeoutMs,
		signal,
		allowNonZero: true,
		allowAbort: true,
		stderr: "full",
	});
}

export async function runSshSync(
	args: string[],
	timeoutMs = SSH_HELPER_TIMEOUT_MS,
	signal?: AbortSignal,
): Promise<SshResult> {
	const result = await execSsh(args, timeoutMs, signal);
	return { exitCode: result.exitCode, stderr: result.stderr.trim(), exitError: result.exitError };
}

export async function runSshCaptureSync(
	args: string[],
	timeoutMs = SSH_HELPER_TIMEOUT_MS,
	signal?: AbortSignal,
): Promise<SshCaptureResult> {
	const result = await execSsh(args, timeoutMs, signal);
	return {
		exitCode: result.exitCode,
		stdout: result.stdout.trim(),
		stderr: result.stderr.trim(),
		exitError: result.exitError,
	};
}

export function ensureSshBinary(host: string): void {
	if (!$which("ssh")) {
		throw new SSHConnectionError("unavailable", host, "ssh binary not found on PATH", "", null);
	}
}
