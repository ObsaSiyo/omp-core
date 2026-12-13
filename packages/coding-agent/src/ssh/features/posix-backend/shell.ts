import type { SSHConnectionTarget } from "../../contracts/connections";
import type { PosixBackendDependencies } from "./dependencies";

/** Require a verified POSIX shell without importing a connection implementation. */
export async function resolvePosixShell(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	opts: { signal?: AbortSignal } = {},
): Promise<"sh" | "bash" | "zsh"> {
	const info = await deps.getHostInfo(target, { signal: opts.signal, timeoutMs: 0 });
	if (info.os === "windows") throw new Error("ssh://: Windows transfer must use the PowerShell backend");
	if (!info.transferShell) {
		throw new Error(
			`ssh://: ${target.name} has no verified POSIX shell for ssh:// read/write — none of sh/bash/zsh round-tripped a capability probe (use \`bash\` with a remote SSH command for this host)`,
		);
	}
	return info.transferShell;
}
