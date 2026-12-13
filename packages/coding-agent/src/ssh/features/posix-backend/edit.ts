import type { PosixBackendDependencies } from "./dependencies";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { quotePosixArgument } from "../../utils/shell-quote";
import { wrapInPosixShell } from "@ssh/utils/posix-shell";
import { resolvePosixShell } from "./shell";
import { ptree } from "@oh-my-pi/pi-utils";
import type { RemoteFileReadOptions, RemoteFileReadResult, RemoteFileWriteOptions } from "../../contracts/files";
import { stageWrite, commitRegularFile } from "./write-script";
import {
	RemoteEditPathError,
	RemoteFileChangedError,
	REMOTE_MISSING_EXIT,
	REMOTE_CHANGED_EXIT,
	REMOTE_SYMLINK_EXIT,
	REMOTE_DIRECTORY_EXIT,
	REMOTE_SPECIAL_EXIT,
	RemoteFileBusyError,
	REMOTE_BUSY_EXIT,
} from "../../contracts/errors";

/**
 * Shell prelude for edit transfers on `$p`: exit with a reserved status unless
 * it names an existing regular file that is not a symbolic link (a link prints
 * its target first).
 */
const EDIT_REGULAR_FILE_GUARD =
	`if [ -L "$p" ]; then readlink -- "$p" 2>/dev/null; exit ${REMOTE_SYMLINK_EXIT}; fi; ` +
	`[ -e "$p" ] || exit ${REMOTE_MISSING_EXIT}; ` +
	`if [ -d "$p" ]; then exit ${REMOTE_DIRECTORY_EXIT}; fi; ` +
	`[ -f "$p" ] || exit ${REMOTE_SPECIAL_EXIT}; `;

/**
 * Map an edit transfer's reserved exit status to a {@link RemoteEditPathError} or,
 * for a checksum mismatch, a {@link RemoteFileChangedError}; other failures pass through.
 */
async function awaitEditTransfer(
	child: { exitedCleanly: Promise<unknown> },
	stdout: Uint8Array,
	remotePath: string,
): Promise<void> {
	try {
		await child.exitedCleanly;
	} catch (error) {
		if (!(error instanceof ptree.NonZeroExitError)) throw error;
		switch (error.exitCode) {
			case REMOTE_MISSING_EXIT:
				throw new RemoteEditPathError("missing");
			case REMOTE_SYMLINK_EXIT: {
				const target = new TextDecoder().decode(stdout).replace(/\n$/, "");
				throw new RemoteEditPathError("symlink", target || undefined);
			}
			case REMOTE_DIRECTORY_EXIT:
				throw new RemoteEditPathError("directory");
			case REMOTE_SPECIAL_EXIT:
				throw new RemoteEditPathError("special");
			case REMOTE_CHANGED_EXIT:
				throw new RemoteFileChangedError(remotePath);
			case REMOTE_BUSY_EXIT:
				throw new RemoteFileBusyError(remotePath);
		}
		throw error;
	}
}

/**
 * Fetch an existing regular file's bytes for an edit, refusing symbolic links,
 * directories, and special files ({@link RemoteEditPathError}) in the same
 * remote command that reads it. Fetches `maxBytes + 1` to detect truncation.
 */
export async function readRemoteFileForEdit(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	remotePath: string,
	opts: RemoteFileReadOptions,
): Promise<RemoteFileReadResult> {
	const shell = await resolvePosixShell(deps, target, opts);
	const command = `p=${quotePosixArgument(remotePath)}; ${EDIT_REGULAR_FILE_GUARD}exec head -c ${opts.maxBytes + 1} "$p"`;
	using child = await deps.spawn(target, wrapInPosixShell(shell, command), opts);
	const raw = await child.bytes();
	await awaitEditTransfer(child, raw, remotePath);
	const truncated = raw.length > opts.maxBytes;
	return { bytes: truncated ? raw.subarray(0, opts.maxBytes) : raw, truncated };
}

/**
 * Rewrite an existing regular file in place with `content`, only while its POSIX
 * `cksum` still equals `checksum`, in one remote command: stdin is staged into a
 * temp beside the file first, then the guard, the checksum comparison, and the
 * in-place copy run together. A mismatch ({@link RemoteFileChangedError}), a
 * symbolic link, or a non-regular path ({@link RemoteEditPathError}) leaves the
 * file untouched. The temp is created under `umask 077`, so the new contents of a
 * private file are never readable by other users while staged; the in-place copy
 * keeps the file's own mode.
 */
export async function updateRemoteFileIfUnchanged(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	remotePath: string,
	content: Uint8Array,
	checksum: string,
	opts: RemoteFileWriteOptions,
): Promise<void> {
	const shell = await resolvePosixShell(deps, target, opts);
	const command =
		stageWrite(remotePath, content.length, false) +
		EDIT_REGULAR_FILE_GUARD +
		// `read` splits the fields in every shell; `set -- $c` would not under zsh.
		`c=$(cksum < "$p" | { read -r crc size && printf '%s %s' "$crc" "$size"; }) || exit 1; ` +
		`[ "$c" = ${quotePosixArgument(checksum)} ] || exit ${REMOTE_CHANGED_EXIT}; ` +
		commitRegularFile(opts.atomic);
	using child = await deps.spawn(target, wrapInPosixShell(shell, command), opts, content);
	const out = await child.bytes();
	await awaitEditTransfer(child, out, remotePath);
}
