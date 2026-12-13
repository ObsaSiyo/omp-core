import { logger, untilAborted } from "@oh-my-pi/pi-utils";
import { buildSshTarget } from "@ssh/utils/target";
import type { SSHConnectionTarget, SSHArgsOptions, SshPlatform, ControlPathOwner } from "../../contracts/connections";
import { CONTROL_PATH } from "./control-directory";
import { supportsSshControlMaster } from "./platform";
import { runSshCaptureSync, throwIfAborted, type SshCaptureResult } from "./process";
import { SharedFlight } from "./shared-flight";
import { validateKeyPermissions } from "./key-permissions";
import { resolveHostKeyPolicy } from "./host-key-policy";

export function buildCommonArgs(
	host: SSHConnectionTarget,
	owner: ControlPathOwner,
	options?: SSHArgsOptions,
): string[] {
	const args = options?.allowStdin ? [] : ["-n"];
	const policy = resolveHostKeyPolicy(host);

	if (owner !== "none" && policy === "accept-new") {
		args.push("-o", "ControlMaster=auto");
		// A config-owned socket keeps the user's ControlPath and ControlPersist.
		if (owner === "omp") args.push("-o", `ControlPath=${CONTROL_PATH}`, "-o", "ControlPersist=3600");
	}

	args.push("-o", "BatchMode=yes");
	if (policy === "strict") {
		// Never reuse a master that may have accepted this host under a weaker policy.
		args.push("-o", "StrictHostKeyChecking=yes", "-o", "ControlMaster=no", "-o", "ControlPath=none");
	} else if (policy === "accept-new") {
		args.push("-o", "StrictHostKeyChecking=accept-new");
	}

	if (host.port) {
		args.push("-p", String(host.port));
	}
	if (host.keyPath) {
		args.push("-i", host.keyPath);
	}

	return args;
}

/** Per `user@host:port`: the settled {@link resolveControlPathOwner} answer. A cancelled lookup leaves no entry. */
const controlPathOwners = new Map<string, ControlPathOwner>();

/** Per `user@host:port`: the lookup in flight, shared by concurrent callers. */
const pendingOwnerLookups = new Map<string, SharedFlight<ControlPathOwner>>();

/**
 * Decide whose ControlPath socket `host` uses.
 *
 * When the user's ssh_config resolves a `ControlPath` (`ssh -G` reports one
 * other than `none`), omp defers to it instead of injecting its own, so a
 * master the user already authenticated — e.g. interactively on an MFA host
 * that `BatchMode=yes` can never reach — serves omp too (#15974). Cached per
 * destination for the process lifetime; a failed lookup keeps omp's socket.
 * Without ControlMaster support or with `host.multiplexing === false` nobody
 * owns a socket and commands run unmultiplexed.
 *
 * `signal` ends only this caller's wait: concurrent callers share one lookup,
 * which is cancelled once none of them is left. Cancellation is never reported
 * as a failed lookup, so it neither selects omp's socket nor is remembered.
 *
 * Throws when the username or host would be parsed as an ssh option.
 */
export async function resolveControlPathOwner(
	host: SSHConnectionTarget,
	platform?: SshPlatform,
	signal?: AbortSignal,
): Promise<ControlPathOwner> {
	throwIfAborted(signal);
	if (
		resolveHostKeyPolicy(host) !== "accept-new" ||
		host.multiplexing === false ||
		!supportsSshControlMaster(platform)
	) {
		return "none";
	}
	const target = buildSshTarget(host.username, host.host);
	const key = `${target}:${host.port ?? ""}`;
	for (;;) {
		const known = controlPathOwners.get(key);
		if (known) return known;
		throwIfAborted(signal);
		const pending = pendingOwnerLookups.get(key);
		if (!pending) return startOwnerLookup(key, target, host.port).join(signal);
		if (!pending.abandoned) return pending.join(signal);
		// Its last waiter left; wait for it to wind down rather than join work that is being cancelled.
		await untilAborted(signal, pending.settled);
	}
}

function startOwnerLookup(key: string, target: string, port?: number): SharedFlight<ControlPathOwner> {
	const flight = new SharedFlight<ControlPathOwner>(async signal => {
		const owner = await lookupControlPathOwner(target, port, signal);
		throwIfAborted(signal);
		controlPathOwners.set(key, owner);
		return owner;
	});
	pendingOwnerLookups.set(key, flight);
	void flight.settled.then(() => {
		if (pendingOwnerLookups.get(key) === flight) pendingOwnerLookups.delete(key);
	});
	return flight;
}

async function lookupControlPathOwner(
	target: string,
	port: number | undefined,
	signal: AbortSignal,
): Promise<ControlPathOwner> {
	const args = port ? ["-G", "-p", String(port), target] : ["-G", target];
	let result: SshCaptureResult;
	try {
		result = await runSshCaptureSync(args, undefined, signal);
	} catch (err) {
		// A cancelled lookup says nothing about the user's config; never fall back to omp's socket for it.
		throwIfAborted(signal);
		logger.debug("ssh -G failed; using omp ControlPath", { target, error: String(err) });
		return "omp";
	}
	throwIfAborted(signal);
	const { exitCode, stdout, stderr } = result;
	if (exitCode !== 0) {
		logger.debug("ssh -G failed; using omp ControlPath", { target, error: stderr });
		return "omp";
	}
	for (const line of stdout.split("\n")) {
		if (!line.startsWith("controlpath ")) continue;
		const value = line.slice("controlpath ".length).trim();
		return value && value !== "none" ? "config" : "omp";
	}
	return "omp";
}

export async function buildRemoteCommand(
	host: SSHConnectionTarget,
	command: string,
	options?: SSHArgsOptions,
): Promise<string[]> {
	const signal = options?.signal;
	throwIfAborted(signal);
	await validateKeyPermissions(host.keyPath, options?.platform);
	const target = buildSshTarget(host.username, host.host);
	const owner = await resolveControlPathOwner(host, options?.platform, signal);
	// A cached owner returns without consulting `signal`; the caller is about to launch a process.
	throwIfAborted(signal);
	return [...buildCommonArgs(host, owner, options), target, command];
}
