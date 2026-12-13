import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteOperationOptions } from "../../contracts/transport";
import { isEnoent, ptree } from "@oh-my-pi/pi-utils";
import { SSHConnectionError } from "../../contracts/connection-error";
import { buildRemoteCommand } from "./command";
import { throwIfAborted } from "./process";

/** Per-operation timeout for remote transfers (matches the ssh tool's grep window). */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Spawn `remoteCommand` on `target` over ssh, piping `stdin` when given, bounded by the caller's signal
 * and timeout (default {@link DEFAULT_TIMEOUT_MS}; zero or negative disables the timer).
 *
 * One deadline covers everything: it starts before the command is built, so key validation and the ControlPath
 * lookup count against it, and the same signal then ends the ssh process.
 */
export async function spawnSshCommand(
	target: SSHConnectionTarget,
	remoteCommand: string,
	opts: RemoteOperationOptions,
	stdin?: Uint8Array,
): Promise<ptree.ChildProcess> {
	const signal = ptree.combineSignals(opts.signal, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const args = await buildRemoteCommand(target, remoteCommand, { ...(stdin ? { allowStdin: true } : {}), signal });
	throwIfAborted(signal);
	try {
		return ptree.spawn(["ssh", ...args], { ...(stdin ? { stdin } : {}), signal });
	} catch (error) {
		if (isEnoent(error)) {
			throw new SSHConnectionError("unavailable", target.name, "ssh binary not found on PATH", "", null, {
				cause: error,
			});
		}
		throw error;
	}
}
