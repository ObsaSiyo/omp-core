import type { RemoteCommandRunner } from "../../contracts/transport";
import type { SSHConnectionTarget } from "../../contracts/connections";

export async function windowsHome(
	run: RemoteCommandRunner,
	target: SSHConnectionTarget,
	opts: { signal?: AbortSignal; timeoutMs?: number },
): Promise<string> {
	using child = await run(target, "Write-Utf8 $env:USERPROFILE", opts);
	const home = new TextDecoder("utf-8", { fatal: true }).decode(await child.bytes());
	await child.exitedCleanly;
	if (!/^[A-Za-z]:[\\/]/.test(home)) throw new Error("ssh://: Windows host did not return an absolute USERPROFILE");
	return `/${home.replaceAll("\\", "/")}`;
}
