import type { RemoteCommandRunner } from "../../contracts/transport";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteFileWriteOptions } from "../../contracts/files";
import { exitCode } from "./powershell";
import { nativePath } from "./paths";
import { quotePowerShellLiteral } from "@ssh/utils/powershell-quote";
import { EDIT_GUARD } from "./edit-guard";
import { RemoteEditPathError, RemoteFileChangedError, RemoteFileBusyError } from "../../contracts/errors";
import {
	REMOTE_MISSING_EXIT as MISSING,
	REMOTE_CHANGED_EXIT as CHANGED,
	REMOTE_SYMLINK_EXIT as SYMLINK,
	REMOTE_DIRECTORY_EXIT as DIRECTORY,
	REMOTE_SPECIAL_EXIT as SPECIAL,
	REMOTE_BUSY_EXIT as BUSY,
} from "../../contracts/errors";

/** Stage complete bytes privately, lock cooperating writers, and optionally replace atomically. */
export async function windowsWrite(
	run: RemoteCommandRunner,
	target: SSHConnectionTarget,
	path: string,
	content: Uint8Array,
	opts: RemoteFileWriteOptions,
	checksum?: string,
): Promise<void> {
	if (path.endsWith("/") || path.endsWith("\\")) throw new Error("ssh://: destination is a directory path");
	const p = nativePath(path);
	const token = crypto.randomUUID();
	const tmp = `${p}.omp-tmp.${token}`;
	const check =
		checksum === undefined
			? ""
			: `
${EDIT_GUARD}
$hash = [Security.Cryptography.SHA256]::Create()
try { $actual = [BitConverter]::ToString($hash.ComputeHash($dest)).Replace('-', '').ToLowerInvariant() }
finally { $hash.Dispose() }
if ($actual -ne ${quotePowerShellLiteral(checksum.replace(/^sha256:/, ""))}) { exit ${CHANGED} }
$dest.Position = 0
`;
	const body = `
$p = ${quotePowerShellLiteral(p)}
$t = ${quotePowerShellLiteral(tmp)}
$l = "$p.omp-lock"
$lockCreated = $false
$lockStream = $null
${checksum === undefined ? "[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p)) | Out-Null" : EDIT_GUARD}
$created = $false
try {
	# Create staging with owner-only access, even in a shared destination directory.
	$acl = [Security.AccessControl.FileSecurity]::new()
	$acl.SetAccessRuleProtection($true, $false)
	$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
		[Security.Principal.WindowsIdentity]::GetCurrent().User,
		[Security.AccessControl.FileSystemRights]::FullControl,
		[Security.AccessControl.AccessControlType]::Allow))
	$f = [IO.FileStream]::new($t, [IO.FileMode]::CreateNew,
		[Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None,
		65536, [IO.FileOptions]::None, $acl)
	$created = $true
	try {
		[Console]::OpenStandardInput().CopyTo($f)
		if ($f.Length -ne ${content.length}) { throw 'ssh://: incomplete transfer; destination unchanged' }
	} finally { $f.Dispose() }
	try { $lockStream = [IO.File]::Open($l, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read) }
	catch [IO.IOException] { if ([IO.File]::Exists($l)) { exit ${BUSY} }; throw }
	$lockCreated = $true
	$token = [Text.Encoding]::UTF8.GetBytes(${quotePowerShellLiteral(token)})
	$lockStream.Write($token, 0, $token.Length)
	$lockStream.Flush()
	${checksum === undefined ? "" : EDIT_GUARD}
	$item = Get-Entry $p
	if ($null -ne $item -and $item.PSIsContainer) { throw 'ssh://: destination is a directory' }
	${opts.atomic ? `if ($null -ne $item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit ${SYMLINK} }` : ""}
	if ($null -ne $item -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
		$dest = [IO.File]::Open($p, [IO.FileMode]::Open,
			[IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
		try {
			${check}
			${
				opts.atomic
					? ""
					: `
			$source = [IO.File]::OpenRead($t)
			try { $dest.SetLength(0); $source.CopyTo($dest) } finally { $source.Dispose() }
			`
			}
		} finally { $dest.Dispose() }
		${opts.atomic ? "[IO.File]::Replace($t, $p, [System.Management.Automation.Language.NullString]::Value)" : ""}
	} else {
		if ($null -ne $item) { $item.Delete() }
		[IO.File]::Move($t, $p)
	}
} finally {
	if ($null -ne $lockStream) { $lockStream.Dispose() }
	if ($lockCreated -and [IO.File]::Exists($l) -and [IO.File]::ReadAllText($l) -eq ${quotePowerShellLiteral(token)}) { [IO.File]::Delete($l) }
	if ($created -and [IO.File]::Exists($t)) { [IO.File]::Delete($t) }
}
`;
	using child = await run(target, body, opts, content);
	const out = await child.bytes();
	const code = await exitCode(child, [BUSY, CHANGED, MISSING, DIRECTORY, SYMLINK, SPECIAL]);
	if (code === 0) return;
	if (code === BUSY) throw new RemoteFileBusyError(path);
	if (code === SYMLINK && opts.atomic) throw new RemoteEditPathError("symlink");
	if (checksum !== undefined) {
		if (code === CHANGED) throw new RemoteFileChangedError(path);
		if (code === MISSING) throw new RemoteEditPathError("missing");
		if (code === DIRECTORY) throw new RemoteEditPathError("directory");
		if (code === SYMLINK) throw new RemoteEditPathError("symlink", new TextDecoder().decode(out) || undefined);
		if (code === SPECIAL) throw new RemoteEditPathError("special");
	}
	throw new Error(`ssh://: Windows write failed (exit ${code}): ${path}`);
}
