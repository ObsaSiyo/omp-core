import type { RemoteCommandRunner } from "../../contracts/transport";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { nativePath } from "./paths";
import { quotePowerShellLiteral } from "@ssh/utils/powershell-quote";

export async function windowsStat(
	run: RemoteCommandRunner,
	target: SSHConnectionTarget,
	path: string,
	opts: { signal?: AbortSignal; timeoutMs?: number },
): Promise<"file" | "directory" | "other" | "missing"> {
	opts.signal?.throwIfAborted();
	if (path === "/") return "directory";
	const body =
		`$p = ${quotePowerShellLiteral(nativePath(path))}; $item = Get-Entry $p; ` +
		`if ($null -eq $item) { [Console]::Write('missing') } ` +
		`elseif ($item.PSIsContainer) { [Console]::Write('directory') } ` +
		`elseif ($item.Attributes -band [IO.FileAttributes]::Device) { [Console]::Write('other') } ` +
		`else { [Console]::Write('file') }`;
	using child = await run(target, body, opts);
	const result = new TextDecoder().decode(await child.bytes());
	await child.exitedCleanly;
	if (result === "file" || result === "directory" || result === "other" || result === "missing") return result;
	throw new Error(`ssh://: invalid Windows stat result: ${result}`);
}
