import type { PosixBackendDependencies } from "./dependencies";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { quotePosixArgument } from "../../utils/shell-quote";
import { wrapInPosixShell } from "@ssh/utils/posix-shell";
import { resolvePosixShell } from "./shell";
import type { RemotePathKind } from "../../contracts/files";

/**
 * Classify a remote path with POSIX `test` (portable across Linux/BSD/macOS):
 * `directory`, regular `file`, `other` (special file), or `missing`.
 */
export async function statRemotePath(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	remotePath: string,
	opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<RemotePathKind> {
	const shell = await resolvePosixShell(deps, target, opts);
	const p = quotePosixArgument(remotePath);
	const command = `if [ -d ${p} ]; then echo directory; elif [ -f ${p} ]; then echo file; elif [ -e ${p} ]; then echo other; else echo missing; fi`;
	using child = await deps.spawn(target, wrapInPosixShell(shell, command), opts);
	const out = new TextDecoder().decode(await child.bytes()).trim();
	await child.exitedCleanly;
	return out === "directory" || out === "file" || out === "other" ? out : "missing";
}
