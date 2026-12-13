import { isEnoent, ptree } from "@oh-my-pi/pi-utils";
import type { RemoteSubsystemRunner } from "../../contracts/transport";
import { SSHConnectionError } from "../../contracts/connection-error";
import { buildRemoteCommand, resolveControlPathOwner } from "./command";
import { ensureSshControlDir } from "./control-directory";
import { throwIfAborted } from "./process";

/** Keep ssh_config, known_hosts, agent authentication and trust policy in OpenSSH. */
export const spawnSftpSubsystem: RemoteSubsystemRunner = async (target, opts) => {
	const signal = ptree.combineSignals(opts.signal, opts.timeoutMs ?? 30_000);
	const owner = await resolveControlPathOwner(target, undefined, signal);
	if (owner === "omp") ensureSshControlDir();
	const args = await buildRemoteCommand(target, "sftp", { allowStdin: true, signal });
	throwIfAborted(signal);
	try {
		// Reuse an existing omp master, but do not create an untracked persistent master from a subsystem.
		return ptree.spawn(["ssh", "-s", ...(owner === "omp" ? ["-o", "ControlMaster=no"] : []), ...args], {
			stdin: "pipe",
			signal,
		});
	} catch (error) {
		if (isEnoent(error))
			throw new SSHConnectionError("unavailable", target.name, "ssh binary not found on PATH", "", null, {
				cause: error,
			});
		throw error;
	}
};
