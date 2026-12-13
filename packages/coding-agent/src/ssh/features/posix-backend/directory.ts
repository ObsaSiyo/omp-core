import type { PosixBackendDependencies } from "./dependencies";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { quotePosixArgument } from "../../utils/shell-quote";
import { resolvePosixShell } from "./shell";
import { type ShellFsDirEntry, ShellFsFileType } from "@oh-my-pi/pi-natives";
import { ConcatSink } from "@oh-my-pi/pi-utils";

/** Refuse rather than silently truncate a directory's searchable scope. */
const DIRECTORY_MAX_BYTES = 1024 * 1024;
const REMOTE_FILE_TYPES = new Set<string>(Object.values(ShellFsFileType));

/**
 * List immediate children as NUL-delimited type/name pairs, including dotfiles
 * and preserving whitespace/newlines in names. POSIX find's prune expression
 * limits traversal to one level; -exec passes names as argv, never shell text.
 * Read at most 1 MiB and refuse oversized listings instead of searching only
 * part of a directory. A find/cd failure propagates, not an empty listing.
 */
export async function listRemoteDir(
	deps: PosixBackendDependencies,
	target: SSHConnectionTarget,
	remotePath: string,
	opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ShellFsDirEntry[]> {
	const shell = await resolvePosixShell(deps, target, opts);
	const classify =
		`for p do ` +
		`if [ -L "$p" ]; then t=symlink; elif [ -d "$p" ]; then t=dir; ` +
		`elif [ -f "$p" ]; then t=file; elif [ -p "$p" ]; then t=fifo; ` +
		`elif [ -S "$p" ]; then t=socket; elif [ -c "$p" ]; then t=char; ` +
		`elif [ -b "$p" ]; then t=block; else continue; fi; ` +
		`printf '%s\\000%s\\000' "$t" "\${p#./}"; done`;
	const script =
		`cd ${quotePosixArgument(remotePath)} && ` +
		`LC_ALL=C find . ! -name . -prune -exec ${shell} -c ${quotePosixArgument(classify)} ${shell} {} +\n`;
	// The script goes over stdin: as a `-c` argument its nested quoting passes through the login shell first, which
	// fish and csh parse differently from POSIX shells.
	using child = await deps.spawn(target, `${shell} -s`, opts, new TextEncoder().encode(script));
	const buffer = new ConcatSink();
	let size = 0;
	for await (const chunk of child.proc.stdout) {
		size += chunk.length;
		if (size > DIRECTORY_MAX_BYTES) {
			throw new Error("ssh://: directory listing exceeds the 1 MiB limit; use a narrower directory scope");
		}
		buffer.append(chunk);
	}
	await child.exitedCleanly;
	const fields = new TextDecoder("utf-8", { fatal: true }).decode(buffer.flush()).split("\0");
	if (fields.pop() !== "" || fields.length % 2 !== 0) {
		throw new Error("ssh://: malformed directory listing (expected NUL-delimited type/name pairs)");
	}
	const entries: ShellFsDirEntry[] = [];
	for (let index = 0; index < fields.length; index += 2) {
		const fileType = fields[index];
		const name = fields[index + 1];
		if (!REMOTE_FILE_TYPES.has(fileType) || !name || name.includes("/") || name === "." || name === "..") {
			throw new Error("ssh://: invalid directory entry");
		}
		entries.push({ name, fileType: fileType as ShellFsFileType });
	}
	// JS sort is the order contract (mirrors buildDirectoryResource): dirs first, then by name.
	entries.sort(
		(a, b) =>
			Number(b.fileType === ShellFsFileType.Dir) - Number(a.fileType === ShellFsFileType.Dir) ||
			a.name.localeCompare(b.name),
	);
	return entries;
}
