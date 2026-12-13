import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { replaceTabs } from "@oh-my-pi/pi-tui/text/width";
import { $which, sanitizeText } from "@oh-my-pi/pi-utils";
import { resolveToCwd } from "../tools/path-utils";
import { shortenPath } from "../utils/render-utils";
import type { MoveDirectorySource, MoveDirectoryEntry } from "./view-model/overlays/move-overlay";

/** TTL for the directory listing cache (ms). */
const DIR_CACHE_TTL = 500;
const dirCache = new Map<string, { time: number; entries: fs.Dirent[] }>();

function readDirCached(dir: string): fs.Dirent[] {
	const now = Date.now();
	const cached = dirCache.get(dir);
	if (cached && now - cached.time < DIR_CACHE_TTL) return cached.entries;
	try {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		dirCache.set(dir, { time: now, entries });
		return entries;
	} catch {
		return [];
	}
}

/**
 * `Dirent.isDirectory()` reports the entry type, not the link target, so a
 * `statSync` fallback is still needed for symlinks that point at a directory.
 * Some filesystems (NFS, FUSE, older SMB) report `UV_DIRENT_UNKNOWN` — every
 * `isX()` returns false — so those entries also fall back to `statSync` rather
 * than being silently dropped from the results.
 */
function entryIsDirectory(dir: string, entry: fs.Dirent): boolean {
	if (entry.isDirectory()) return true;
	// Fast reject only for entry types we can confidently identify as non-directory.
	if (entry.isFile() || entry.isBlockDevice() || entry.isCharacterDevice() || entry.isFIFO() || entry.isSocket()) {
		return false;
	}
	// Symlink (need target type) or unknown (filesystem didn't provide a type) — stat to find out.
	try {
		return fs.statSync(path.join(dir, entry.name)).isDirectory();
	} catch {
		return false;
	}
}

/** Resolve a user-typed path (`~`, absolute, or relative to `cwd`) to an absolute path. */
export function resolveMovePath(input: string, cwd: string): string {
	const trimmed = input.trim();
	if (trimmed === "~") return os.homedir();
	if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
	if (path.isAbsolute(trimmed)) return path.normalize(trimmed);
	return path.resolve(cwd, trimmed);
}

/** If `input` resolves to an existing directory, return it; otherwise `null`. */
export function resolveExistingDirectory(input: string, cwd: string): string | null {
	const resolved = resolveMovePath(input, cwd);
	try {
		return fs.statSync(resolved).isDirectory() ? resolved : null;
	} catch {
		return null;
	}
}

function listChildDirectories(dirPath: string, max: number, includeHidden = false): MoveDirectoryEntry[] {
	const results: MoveDirectoryEntry[] = [];
	const entries = readDirCached(dirPath);
	for (const entry of entries) {
		if (results.length >= max) break;
		const { name } = entry;
		if (!includeHidden && name.startsWith(".")) continue;
		if (!entryIsDirectory(dirPath, entry)) continue;
		results.push({ value: path.join(dirPath, name), label: `${name}/` });
	}
	results.sort((a, b) => a.label.localeCompare(b.label));
	return results;
}

function searchDirectories(prefix: string, cwd: string, max: number): MoveDirectoryEntry[] {
	if (!prefix) return listChildDirectories(cwd, max);

	// Split into base dir + query so dot-prefixed segments can reveal hidden directories.
	const norm = prefix.replace(/\\/g, "/");
	const slashIdx = norm.lastIndexOf("/");
	let baseDir: string;
	let query: string;
	if (slashIdx === -1) {
		baseDir = cwd;
		query = prefix;
	} else {
		const base = norm.slice(0, slashIdx + 1);
		query = norm.slice(slashIdx + 1);
		baseDir = resolveMovePath(base, cwd);
	}

	const includeHidden = query.startsWith(".");

	// If the prefix already resolves to an existing directory, list its children.
	// A dot-prefixed query is treated as a filter so hidden directories become reachable.
	const resolved = includeHidden ? null : resolveExistingDirectory(prefix, cwd);
	if (resolved) return listChildDirectories(resolved, max);

	const lower = query.toLowerCase();
	const results: MoveDirectoryEntry[] = [];
	const entries = readDirCached(baseDir);
	for (const entry of entries) {
		if (results.length >= max) break;
		const { name } = entry;
		if (!includeHidden && name.startsWith(".")) continue;
		if (query && !name.toLowerCase().includes(lower)) continue;
		if (!entryIsDirectory(baseDir, entry)) continue;
		results.push({ value: path.join(baseDir, name), label: `${name}/` });
	}
	return results;
}

/** Filesystem-backed directory suggestions for the move dialog. */
export const moveDirectorySource: MoveDirectorySource = { search: searchDirectories };

function isZoxideQuery(input: string): boolean {
	return !/^[.~@"]|[\\/]/.test(input) && !path.parse(input).root;
}

async function queryZoxide(cwd: string, args: string[]): Promise<string> {
	const executable = $which("zoxide");
	if (!executable) return "";
	try {
		const child = Bun.spawn([executable, "query", ...args], {
			cwd,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "ignore",
			signal: AbortSignal.timeout(1_000),
			windowsHide: true,
		});
		const [output, exitCode] = await Promise.all([child.stdout.text(), child.exited]);
		return exitCode === 0 ? output.replace(/\r?\n$/, "") : "";
	} catch {
		return "";
	}
}

/** Literal paths win; otherwise let zoxide resolve bare keywords. */
export async function resolveMoveTarget(
	input: string,
	cwd: string,
): Promise<{
	directory: string;
	kind: "directory" | "file" | "missing";
}> {
	const directory = resolveToCwd(input, cwd);
	const stat = await fs.promises.stat(directory).catch(() => undefined);
	if (stat) return { directory, kind: stat.isDirectory() ? "directory" : "file" };
	if (isZoxideQuery(input)) {
		const match = await queryZoxide(cwd, ["--", ...input.split(/\s+/)]);
		if (path.isAbsolute(match) && (await fs.promises.stat(match).catch(() => undefined))?.isDirectory()) {
			return { directory: match, kind: "directory" };
		}
	}
	return { directory, kind: "missing" };
}

/** Snapshot zoxide's ranked history once so typing never launches subprocesses. */
export async function loadMoveDirectorySource(cwd: string): Promise<MoveDirectorySource> {
	const listing = await queryZoxide(cwd, ["--list", "--exclude", cwd]);
	if (!listing) return moveDirectorySource;
	const history = listing.split(/\r?\n/).filter(directory => path.isAbsolute(directory));
	return {
		search(prefix, cwd, max) {
			const results = searchDirectories(prefix, cwd, max);
			const query = prefix.trim();
			if (query && (!isZoxideQuery(query) || resolveExistingDirectory(query, cwd))) return results;
			const matches = query ? results : [];
			const seen = new Set(matches.map(entry => entry.value));
			const keywords = query ? query.toLowerCase().split(/\s+/) : [];
			for (const directory of history) {
				if (matches.length >= max) break;
				if (seen.has(directory)) continue;
				const key = directory.toLowerCase();
				if (keywords.some(keyword => !key.includes(keyword))) continue;
				matches.push({ value: directory, label: replaceTabs(sanitizeText(shortenPath(directory))) });
				seen.add(directory);
			}
			if (!query) {
				for (const entry of results) {
					if (matches.length >= max) break;
					if (!seen.has(entry.value)) matches.push(entry);
				}
			}
			return matches;
		},
	};
}
