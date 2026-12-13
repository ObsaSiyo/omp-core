import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteOperationOptions } from "../../contracts/transport";
import { wrapInPosixShell } from "@ssh/utils/posix-shell";
import type { PosixBackendDependencies } from "./dependencies";
import { resolvePosixShell } from "./shell";

export async function remoteHomeDirectory(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	opts: RemoteOperationOptions,
): Promise<string> {
	const shell = await resolvePosixShell(deps, target, opts);
	using child = await deps.spawn(target, wrapInPosixShell(shell, `printf '%s' "$HOME"`), opts);
	const home = new TextDecoder("utf-8", { fatal: true }).decode(await child.bytes());
	await child.exitedCleanly;
	if (!home.startsWith("/") || home.includes("\0")) {
		throw new Error(`ssh://: ${target.name} did not return an absolute remote HOME`);
	}
	return home;
}
