import type { RemoteCommandRunner } from "../../contracts/transport";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { exitCode } from "./powershell";
import { nativePath } from "./paths";
import { quotePowerShellLiteral } from "@ssh/utils/powershell-quote";
import { EDIT_GUARD } from "./edit-guard";
import {
	RemoteEditPathError,
	REMOTE_MISSING_EXIT as MISSING,
	REMOTE_SYMLINK_EXIT as SYMLINK,
	REMOTE_DIRECTORY_EXIT as DIRECTORY,
	REMOTE_SPECIAL_EXIT as SPECIAL,
} from "../../contracts/errors";

function readBytes(path: string, maxBytes: number, forEdit: boolean): string {
	return `
$p = ${quotePowerShellLiteral(nativePath(path))}
$item = Get-Entry $p
if ($null -eq $item) { exit ${MISSING} }
${forEdit ? EDIT_GUARD : ""}
$f = [IO.File]::Open($p, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
	${forEdit ? EDIT_GUARD : ""}
	$buffer = [byte[]]::new(65536)
	$left = ${maxBytes + 1}
	$out = [Console]::OpenStandardOutput()
	while ($left -gt 0) {
		$n = $f.Read($buffer, 0, [Math]::Min($buffer.Length, $left))
		if ($n -eq 0) { break }
		$out.Write($buffer, 0, $n)
		$left -= $n
	}
} finally { $f.Dispose() }
`;
}

export async function windowsRead(
	run: RemoteCommandRunner,
	target: SSHConnectionTarget,
	path: string,
	maxBytes: number,
	opts: { signal?: AbortSignal; timeoutMs?: number },
	forEdit = false,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	using child = await run(target, readBytes(path, maxBytes, forEdit), opts);
	const bytes = await child.bytes();
	const code = await exitCode(child, forEdit ? [MISSING, DIRECTORY, SYMLINK, SPECIAL] : [MISSING]);
	if (code !== 0) {
		if (forEdit) {
			if (code === MISSING) throw new RemoteEditPathError("missing");
			if (code === DIRECTORY) throw new RemoteEditPathError("directory");
			if (code === SYMLINK) throw new RemoteEditPathError("symlink", new TextDecoder().decode(bytes) || undefined);
			if (code === SPECIAL) throw new RemoteEditPathError("special");
		}
		if (code === MISSING) throw Object.assign(new Error(`ssh://: no such file: ${path}`), { code: "ENOENT" });
		throw new Error(`ssh://: Windows read failed (exit ${code}): ${path}`);
	}
	return { bytes: bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes, truncated: bytes.length > maxBytes };
}
