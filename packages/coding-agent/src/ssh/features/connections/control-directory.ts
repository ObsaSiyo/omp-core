import * as fs from "node:fs";
import * as path from "node:path";
import { getSshControlDir, logger } from "@oh-my-pi/pi-utils";
import { assertOwnerPrivateDir } from "../../utils/owner-private-dir";
import type { SshPlatform } from "../../contracts/connections";
import { supportsSshControlMaster } from "./platform";

/**
 * OpenSSH ControlPath sizing.
 *
 * The multiplexing master binds its listening socket at `ControlPath`, but
 * `muxserver_listen` first binds a *temporary* path — the expanded `ControlPath`
 * plus a "." and a 16-char random suffix — before atomically renaming it into
 * place. That temporary path, not the final `%C.sock`, is what OpenSSH's
 * `unix_listener()` length-checks against `sizeof(sockaddr_un.sun_path)`, so the
 * budget below reserves it (issue #9070). A path whose length reaches the
 * platform limit is rejected outright ("... too long for Unix domain socket").
 */
const CONTROL_SOCKET_BASENAME = "%C.sock";
/** Bytes `%C.sock` expands to: a 40-char connection digest plus ".sock". */
const CONTROL_SOCKET_NAME_BYTES = 40 + ".sock".length;
/** "." + 16 random chars appended by `muxserver_listen` while binding. */
const MUX_TEMP_SUFFIX_BYTES = 1 + 16;

/**
 * Whether `controlDir` leaves room for the whole `%C.sock` plus OpenSSH's mux
 * temp bind within `sun_path` (104 bytes on macOS, 108 elsewhere; OpenSSH
 * rejects lengths >= that). The worst case is dir + "/" + expanded `%C.sock`
 * (40-hex digest + ".sock") + the mux temp suffix.
 */
export function controlPathFitsBudget(controlDir: string, platform: SshPlatform): boolean {
	const sunPathLimit = platform === "darwin" ? 104 : 108;
	const worstCase = Buffer.byteLength(controlDir) + 1 + CONTROL_SOCKET_NAME_BYTES + MUX_TEMP_SUFFIX_BYTES;
	return worstCase < sunPathLimit;
}

/**
 * Deterministic, depth-bounded control directory used when the canonical
 * control directory would overflow `sun_path` (#9070). The digest keys both
 * uid and the fully resolved canonical control directory, separated by NUL so
 * their boundaries are unambiguous. This preserves isolation when the same
 * profile resolves through different XDG state roots without spending variable
 * path bytes on the decimal uid.
 */
export function sshControlFallbackDir(canonicalDir: string, uid: number, tmpBase = "/tmp"): string {
	const key = new Bun.CryptoHasher("sha256")
		.update(String(uid))
		.update("\0")
		.update(canonicalDir)
		.digest("hex")
		.slice(0, 20);
	// Only ControlMaster (POSIX) platforms reach this, so the socket dir is a POSIX path.
	return path.posix.join(tmpBase, `omp-${key}`);
}

interface ControlDirChoice {
	dir: string;
	/** True when `dir` is the shared-temp fallback and needs owner-private hardening. */
	shared: boolean;
}

/**
 * Choose the SSH control directory. Prefers the canonical profile-rooted path
 * and only relocates to {@link sshControlFallbackDir} when the canonical path
 * cannot hold the full `%C.sock` + mux temp bind within `sun_path`. Platforms
 * without ControlMaster (Windows) or without a uid keep the canonical path.
 */
export function resolveSshControlDir(opts: {
	canonicalDir: string;
	platform: SshPlatform;
	uid: number | undefined;
	tmpBase?: string;
}): ControlDirChoice {
	const { canonicalDir, platform, uid, tmpBase } = opts;
	if (!supportsSshControlMaster(platform) || uid === undefined) return { dir: canonicalDir, shared: false };
	if (controlPathFitsBudget(canonicalDir, platform)) return { dir: canonicalDir, shared: false };
	return { dir: sshControlFallbackDir(canonicalDir, uid, tmpBase), shared: true };
}

const { dir: CONTROL_DIR, shared: CONTROL_DIR_SHARED } = resolveSshControlDir({
	canonicalDir: getSshControlDir(),
	platform: process.platform,
	uid: process.getuid?.(),
});
export const CONTROL_PATH = path.join(CONTROL_DIR, CONTROL_SOCKET_BASENAME);

/**
 * Create the shared SSH ControlMaster directory and enforce its trust boundary.
 *
 * Both direct SSH connections and sshfs mounts MUST call this before launching
 * OpenSSH so the bounded `/tmp` fallback cannot bypass the symlink, owner, or
 * mode checks.
 */
export function ensureSshControlDir(): void {
	fs.mkdirSync(CONTROL_DIR, { recursive: true, mode: 0o700 });
	if (CONTROL_DIR_SHARED) {
		assertOwnerPrivateDir(CONTROL_DIR, "SSH control directory");
		return;
	}
	try {
		fs.chmodSync(CONTROL_DIR, 0o700);
	} catch (err) {
		logger.debug("SSH control dir chmod failed", { path: CONTROL_DIR, error: String(err) });
	}
}

export function getControlPathTemplate(): string {
	return CONTROL_PATH;
}
