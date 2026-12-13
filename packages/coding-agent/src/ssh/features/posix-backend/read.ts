import type { PosixBackendDependencies } from "./dependencies";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { quotePosixArgument } from "../../utils/shell-quote";
import { wrapInPosixShell } from "@ssh/utils/posix-shell";
import { resolvePosixShell } from "./shell";
import { ptree } from "@oh-my-pi/pi-utils";
import type { RemoteFileReadOptions, RemoteFileReadResult } from "../../contracts/files";
import { REMOTE_MISSING_EXIT } from "../../contracts/errors";

/**
 * Read a remote file's raw bytes. Fetches `maxBytes + 1` so the caller can
 * distinguish an exactly-`maxBytes` file from a larger (truncated) one.
 *
 * Throws an `ENOENT`-coded error when nothing exists at the path (the exit status
 * says so, which login-shell stdout noise cannot fake), and `ptree.NonZeroExitError`
 * (carrying the remote stderr tail) when the file is unreadable or the host is unreachable.
 */
export async function readRemoteFile(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	remotePath: string,
	opts: RemoteFileReadOptions,
): Promise<RemoteFileReadResult> {
	const shell = await resolvePosixShell(deps, target, opts);
	const p = quotePosixArgument(remotePath);
	// On a failed read, nothing at the path (not even a dangling symlink) exits with the reserved status;
	// `head`'s own stderr stays the message either way.
	const command =
		`head -c ${opts.maxBytes + 1} ${p} || { s=$?; ` +
		`if [ ! -e ${p} ] && [ ! -L ${p} ]; then exit ${REMOTE_MISSING_EXIT}; fi; exit $s; }`;
	using child = await deps.spawn(target, wrapInPosixShell(shell, command), opts);
	// Drain stdout before awaiting exit so a full pipe can't deadlock the child.
	const raw = await child.bytes();
	try {
		await child.exitedCleanly;
	} catch (error) {
		if (error instanceof ptree.NonZeroExitError && error.exitCode === REMOTE_MISSING_EXIT) {
			throw Object.assign(new Error(error.message, { cause: error }), { code: "ENOENT" });
		}
		throw error;
	}
	const truncated = raw.length > opts.maxBytes;
	return { bytes: truncated ? raw.subarray(0, opts.maxBytes) : raw, truncated };
}
