import type { RemoteCommandRunner } from "../../contracts/transport";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { type ShellFsDirEntry, ShellFsFileType } from "@oh-my-pi/pi-natives";
import { ConcatSink } from "@oh-my-pi/pi-utils";
import { nativePath } from "./paths";
import { quotePowerShellLiteral } from "@ssh/utils/powershell-quote";

const LIMIT = 1024 * 1024;

const REMOTE_FILE_TYPES = new Set<string>(Object.values(ShellFsFileType));

export async function windowsList(
	run: RemoteCommandRunner,
	target: SSHConnectionTarget,
	path: string,
	opts: { signal?: AbortSignal; timeoutMs?: number },
): Promise<ShellFsDirEntry[]> {
	const pipeline =
		path === "/"
			? `[IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady } | ` +
				`ForEach-Object { [pscustomobject]@{ Name = $_.Name.Substring(0,2); Type = 'dir' } }`
			: `Get-ChildItem -LiteralPath ${quotePowerShellLiteral(nativePath(path))} -Force | ForEach-Object { ` +
				`$type = if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { 'symlink' } ` +
				`elseif ($_.PSIsContainer) { 'dir' } else { 'file' }; ` +
				`[pscustomobject]@{ Name = $_.Name; Type = $type } }`;
	const script =
		`$out = [Console]::OpenStandardOutput(); $utf8 = [Text.UTF8Encoding]::new($false); $size = 0; ` +
		`${pipeline} | ForEach-Object { ` +
		`$bytes = $utf8.GetBytes($_.Type + [char]0 + $_.Name + [char]0); $size += $bytes.Length; ` +
		`if ($size -gt ${LIMIT}) { throw 'ssh://: directory listing exceeds the 1 MiB limit' }; ` +
		`$out.Write($bytes, 0, $bytes.Length) }`;
	using child = await run(target, script, opts);
	const buffer = new ConcatSink();
	let size = 0;
	for await (const chunk of child.proc.stdout) {
		size += chunk.length;
		if (size > LIMIT) throw new Error("ssh://: directory listing exceeds the 1 MiB limit");
		buffer.append(chunk);
	}
	await child.exitedCleanly;
	const fields = new TextDecoder("utf-8", { fatal: true }).decode(buffer.flush()).split("\0");
	if (fields.pop() !== "" || fields.length % 2) throw new Error("ssh://: malformed directory listing");
	const entries: ShellFsDirEntry[] = [];
	for (let i = 0; i < fields.length; i += 2) {
		const type = fields[i];
		const name = fields[i + 1];
		if (
			!name ||
			name === "." ||
			name === ".." ||
			name.includes("/") ||
			name.includes("\\") ||
			!REMOTE_FILE_TYPES.has(type)
		)
			throw new Error("ssh://: invalid directory entry");
		entries.push({ name, fileType: type as ShellFsFileType });
	}
	entries.sort(
		(a, b) =>
			Number(b.fileType === ShellFsFileType.Dir) - Number(a.fileType === ShellFsFileType.Dir) ||
			a.name.localeCompare(b.name),
	);
	return entries;
}
