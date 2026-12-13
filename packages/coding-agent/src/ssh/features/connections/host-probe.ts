import { buildPowerShellCommand } from "@ssh/utils/powershell-command";
import { logger } from "@oh-my-pi/pi-utils";
import type { SSHConnectionTarget, SSHHostInfo, SSHHostOs } from "../../contracts/connections";
import { buildRemoteCommand } from "./command";
import { runSshCaptureSync, throwIfAborted, type SshCaptureResult } from "./process";
import { checkProbeConnection } from "./errors";
import { HOST_INFO_VERSION, parseShell, applyCompatOverride } from "./host-info-parser";
import { hostInfoCache, persistHostInfo } from "./host-info-cache";

/**
 * Frame marker emitted by the remote OS/shell probe. The probe wraps its
 * payload in this prefix so the parser can ignore startup-file noise (banners,
 * `motd`, login messages, `Last login: …`) instead of trusting only the first
 * line of stdout. See #3719.
 */
export const HOST_PROBE_MARKER = "PI_HOST_PROBE=";

/** Marker for the transfer-shell capability probe. */
export const TRANSFER_PROBE_MARKER = "PI_TRANSFER_OK|";

/** sh / bash / zsh, in the order we'll try as `transferShell` candidates. */
const TRANSFER_SHELL_CANDIDATES = ["sh", "bash", "zsh"] as const;

/**
 * Find the first line of `stdout`/`stderr` that begins with `marker` and
 * return everything after it. Used by the SSH host probe so noisy login
 * dotfiles can't corrupt OS/shell classification by emitting text on the
 * first line of `ssh` output.
 *
 * Returns `null` when no marker line is found in either stream.
 */
export function extractProbePayload(stdout: string, stderr: string, marker = HOST_PROBE_MARKER): string | null {
	for (const blob of [stdout, stderr]) {
		if (!blob) continue;
		for (const line of blob.split("\n")) {
			const trimmed = line.trim();
			if (trimmed.startsWith(marker)) {
				return trimmed.slice(marker.length);
			}
		}
	}
	return null;
}

/**
 * Find `marker` anywhere in `stdout` or `stderr` and return everything that
 * follows it, scanning stdout first. Returns `null` when the marker is in
 * neither stream.
 *
 * Used by the transfer-shell capability probe. Some remotes have broken
 * login dotfiles that swap fd 1/2, so the marker can land on stderr even
 * though the probe ran the printf successfully (matches the host-info
 * probe's stderr fallback). See #3719.
 */
export function findProbeMarker(stdout: string, stderr: string, marker: string): string | null {
	for (const blob of [stdout, stderr]) {
		if (!blob) continue;
		const idx = blob.indexOf(marker);
		if (idx !== -1) return blob.slice(idx + marker.length);
	}
	return null;
}

/** Classify a POSIX-ish `uname -s` payload from the transfer-shell probe. */
export function osFromUname(value: string): SSHHostOs | undefined {
	const uname = value.toLowerCase();
	if (uname.includes("darwin")) return "macos";
	if (uname.includes("linux") || uname.includes("gnu")) return "linux";
	if (uname.includes("mingw") || uname.includes("msys") || uname.includes("cygwin") || uname.includes("windows")) {
		return "windows";
	}
	return undefined;
}

/** Run one probe command on `host`. `signal` covers building the command and the ssh process itself. */
async function runProbe(host: SSHConnectionTarget, command: string, signal?: AbortSignal): Promise<SshCaptureResult> {
	return runSshCaptureSync(await buildRemoteCommand(host, command, { signal }), undefined, signal);
}

async function probeTransferShell(
	host: SSHConnectionTarget,
	signal?: AbortSignal,
): Promise<{ shell: SSHHostInfo["transferShell"]; uname: string }> {
	for (const candidate of TRANSFER_SHELL_CANDIDATES) {
		// `printf` is POSIX and emits no trailing newline, so we can pin the
		// marker right against the uname output and split on it cleanly.
		const remote = `${candidate} -lc 'printf "${TRANSFER_PROBE_MARKER}"; uname -s 2>/dev/null || true'`;
		const probe = await runProbe(host, remote, signal);
		checkProbeConnection(host, probe);
		if (probe.exitCode !== 0) continue;
		const tail = findProbeMarker(probe.stdout, probe.stderr, TRANSFER_PROBE_MARKER);
		if (tail === null) continue;
		return { shell: candidate, uname: tail.trim() };
	}
	return { shell: undefined, uname: "" };
}

async function probeWindowsPowerShell(host: SSHConnectionTarget, signal?: AbortSignal): Promise<boolean> {
	const script =
		"if ([Environment]::OSVersion.Platform -eq 'Win32NT') { [Console]::Write('PI_WINDOWS_OK') } else { exit 1 }";
	const result = await runProbe(host, buildPowerShellCommand(script), signal);
	checkProbeConnection(host, result);
	return result.exitCode === 0 && result.stdout === "PI_WINDOWS_OK";
}

/**
 * Detect `host`'s OS, shell and transfer shell. `signal` stops the probe between and during its ssh commands;
 * nothing is cached or persisted unless every command ran to completion.
 */
export async function probeHostInfo(host: SSHConnectionTarget, signal?: AbortSignal): Promise<SSHHostInfo> {
	const command = `echo "${HOST_PROBE_MARKER}$OSTYPE|$SHELL|$BASH_VERSION" 2>/dev/null || echo "${HOST_PROBE_MARKER}%OS%|%COMSPEC%|"`;
	const result = await runProbe(host, command, signal);
	checkProbeConnection(host, result);
	const payload = extractProbePayload(result.stdout, result.stderr);
	if (payload === null) {
		logger.debug("SSH host probe failed", { host: host.name, error: result.stderr });
		const transferProbe = await probeTransferShell(host, signal);
		if (!transferProbe.shell && (await probeWindowsPowerShell(host, signal))) {
			const info: SSHHostInfo = {
				version: HOST_INFO_VERSION,
				os: "windows",
				shell: "unknown",
				transferShell: undefined,
				compatShell: undefined,
				compatEnabled: false,
			};
			hostInfoCache.set(host.name, info);
			await persistHostInfo(host, info);
			return info;
		}
		const fallback: SSHHostInfo = {
			version: HOST_INFO_VERSION,
			os: transferProbe.shell ? (osFromUname(transferProbe.uname) ?? "unknown") : "unknown",
			shell: "unknown",
			transferShell: transferProbe.shell,
			compatShell: undefined,
			compatEnabled: false,
		};
		hostInfoCache.set(host.name, fallback);
		return fallback;
	}

	const [rawOs = "", rawShell = "", rawBash = ""] = payload.split("|");
	const ostype = rawOs.trim();
	const shellRaw = rawShell.trim();
	const bashVersion = rawBash.trim();
	const payloadLower = payload.toLowerCase();
	const osLower = ostype.toLowerCase();
	const shellLower = shellRaw.toLowerCase();
	const unexpandedPosixVars =
		payload.includes("$OSTYPE") || payload.includes("$SHELL") || payload.includes("$BASH_VERSION");
	const windowsDetected =
		osLower.includes("windows") ||
		osLower.includes("msys") ||
		osLower.includes("cygwin") ||
		osLower.includes("mingw") ||
		payloadLower.includes("windows_nt") ||
		payloadLower.includes("comspec") ||
		shellLower.includes("cmd") ||
		shellLower.includes("powershell") ||
		unexpandedPosixVars ||
		payload.includes("%OS%");

	let os: SSHHostOs = "unknown";
	if (windowsDetected) {
		os = "windows";
	} else if (osLower.includes("darwin")) {
		os = "macos";
	} else if (osLower.includes("linux") || osLower.includes("gnu")) {
		os = "linux";
	}

	// Reuse parseShell so probe-time and cached classification stay identical.
	let shell = parseShell(shellLower) ?? "unknown";
	if (shell === "unknown" && os === "windows" && !shellLower) {
		shell = "cmd";
	}

	// For any non-Windows host (including `unknown`, which is often a misclassified
	// POSIX remote with noisy login output) verify a working transfer shell by
	// running `sh -lc` / `bash -lc` / `zsh -lc` against it. The first one whose
	// printf round-trips becomes `transferShell`; ssh:// gates on this rather
	// than the self-reported login-shell name (#3719).
	let transferShell: SSHHostInfo["transferShell"];
	if (os !== "windows") {
		const probe = await probeTransferShell(host, signal);
		transferShell = probe.shell;
		// `uname -s` from the same probe lets us recover the OS when the first
		// probe couldn't classify it (e.g. the remote silently nuked `$OSTYPE`).
		if (transferShell && os === "unknown") {
			os = osFromUname(probe.uname) ?? os;
		}
	}
	if (os === "unknown" && !transferShell && (await probeWindowsPowerShell(host, signal))) {
		os = "windows";
	}

	const hasBash = !unexpandedPosixVars && (Boolean(bashVersion) || shell === "bash");
	let compatShell: SSHHostInfo["compatShell"];
	if (os === "windows" && host.compat !== false) {
		const bashProbe = await runProbe(host, 'bash -lc "echo PI_BASH_OK"', signal);
		checkProbeConnection(host, bashProbe);
		if (bashProbe.exitCode === 0 && bashProbe.stdout.includes("PI_BASH_OK")) {
			compatShell = "bash";
		} else {
			const shProbe = await runProbe(host, 'sh -lc "echo PI_SH_OK"', signal);
			checkProbeConnection(host, shProbe);
			if (shProbe.exitCode === 0 && shProbe.stdout.includes("PI_SH_OK")) {
				compatShell = "sh";
			}
		}
	} else if (os === "windows" && hasBash) {
		compatShell = "bash";
	} else if (os === "windows" && shell === "sh") {
		compatShell = "sh";
	}
	const compatEnabled = host.compat === false ? false : os === "windows" && compatShell !== undefined;

	const info: SSHHostInfo = applyCompatOverride(host, {
		version: HOST_INFO_VERSION,
		os,
		shell,
		transferShell,
		compatShell,
		compatEnabled,
	});

	throwIfAborted(signal);
	hostInfoCache.set(host.name, info);
	await persistHostInfo(host, info);
	return info;
}
