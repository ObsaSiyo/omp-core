import type { BackendResolver } from "../../contracts/backend";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteOperationOptions } from "../../contracts/transport";
import { runScoped } from "../../utils/operation-scope";
import { sshTargetKey } from "@ssh/utils/target-key";

export function createHomeCache(resolveBackend: BackendResolver) {
	const homes = new Map<string, string>();
	return {
		// Scoped first: an aborted request must not be answered from the cache or start work.
		remoteHomeDirectory(target: SSHConnectionTarget, opts: RemoteOperationOptions = {}): Promise<string> {
			return runScoped(opts, async ({ setup, transfer }) => {
				const key = `${opts.transport ?? "shell"}:${sshTargetKey(target)}`;
				const cached = homes.get(key);
				if (cached !== undefined) return cached;
				const home = await (await resolveBackend(target, setup)).home(target, transfer);
				transfer.signal?.throwIfAborted();
				homes.set(key, home);
				return home;
			});
		},
		peekRemoteHomeDirectory(
			target: SSHConnectionTarget,
			opts: Pick<RemoteOperationOptions, "transport"> = {},
		): string | undefined {
			return homes.get(`${opts.transport ?? "shell"}:${sshTargetKey(target)}`);
		},
	};
}
