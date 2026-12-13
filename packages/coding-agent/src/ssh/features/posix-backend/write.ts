import type { PosixBackendDependencies } from "./dependencies";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { ptree } from "@oh-my-pi/pi-utils";
import {
	RemoteFileBusyError,
	RemoteEditPathError,
	REMOTE_BUSY_EXIT,
	REMOTE_SYMLINK_EXIT,
} from "../../contracts/errors";
import { stageWrite, commitRegularFile } from "./write-script";
import { wrapInPosixShell } from "@ssh/utils/posix-shell";
import { resolvePosixShell } from "./shell";
import type { RemoteFileWriteOptions } from "../../contracts/files";

/** Stage complete bytes privately; serialize cooperating writers and preserve identity unless atomic replacement is requested. */
export async function writeRemoteFile(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	remotePath: string,
	content: Uint8Array,
	opts: RemoteFileWriteOptions,
): Promise<void> {
	const shell = await resolvePosixShell(deps, target, opts);
	if (remotePath.endsWith("/")) {
		throw new Error("ssh://: destination is a directory path (trailing '/'); ssh:// write requires a file path");
	}
	const command =
		stageWrite(remotePath, content.length, true) +
		(opts.atomic ? `if [ -L "$p" ]; then exit ${REMOTE_SYMLINK_EXIT}; fi; ` : "") +
		`if [ -d "$p" ]; then echo 'ssh://: destination is a directory' >&2; exit 1; ` +
		`elif [ -f "$p" ] && [ ! -L "$p" ]; then ${commitRegularFile(opts.atomic)}; ` +
		`elif [ -e "$p" ] && [ ! -L "$p" ]; then echo 'ssh://: destination is a special file (not a regular file)' >&2; exit 1; ` +
		`else mv -- "$t" "$p"; fi`;
	using child = await deps.spawn(target, wrapInPosixShell(shell, command), opts, content);
	try {
		await child.exitedCleanly;
	} catch (error) {
		if (error instanceof ptree.NonZeroExitError) {
			if (error.exitCode === REMOTE_BUSY_EXIT) throw new RemoteFileBusyError(remotePath);
			if (error.exitCode === REMOTE_SYMLINK_EXIT) throw new RemoteEditPathError("symlink");
		}
		throw error;
	}
}
