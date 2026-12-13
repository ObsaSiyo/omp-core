import { logger, postmortem, ptree, untilAborted } from "@oh-my-pi/pi-utils";
import type { SSHConnectionTarget, SSHHostInfo, SSHHostKeyPolicy } from "../../contracts/connections";
import type { RemoteOperationOptions } from "../../contracts/transport";
import { buildSshTarget } from "@ssh/utils/target";
import { sshTargetKey } from "@ssh/utils/target-key";
import { ensureSshControlDir } from "./control-directory";
import { buildCommonArgs, resolveControlPathOwner } from "./command";
import { ensureSshBinary, runSshSync, throwIfAborted } from "./process";
import { SharedFlight } from "./shared-flight";
import { validateKeyPermissions } from "./key-permissions";
import { applyCompatOverride, shouldRefreshHostInfo } from "./host-info-parser";
import { hostInfoCache, loadHostInfoFromDisk, deleteHostInfoFromDisk } from "./host-info-cache";
import { probeHostInfo } from "./host-probe";
import { connectionFailure } from "./errors";
import { resolveHostKeyPolicy } from "./host-key-policy";

const activeHosts = new Map<string, SSHConnectionTarget>();

/** Setup in flight per host, shared by every caller that needs the same target and trust policy. */
interface PendingConnection {
	flight: SharedFlight<void>;
	fingerprint: string;
}
const pendingConnections = new Map<string, PendingConnection>();
const pendingRecoveries = new Map<string, SharedFlight<void>>();

/**
 * Bound for one caller's whole setup when it gives no `timeoutMs`. Each ssh process also has its own
 * shorter limit; this one keeps a chain of slow-but-answering stages from running unbounded. It limits
 * the caller's wait, never the shared setup: that runs while any caller still waits for it.
 */
const SETUP_TIMEOUT_MS = 120_000;

/** Bound for stopping a master whose start was cut short; the next setup for that host queues behind it. */
const ABORT_CLEANUP_TIMEOUT_MS = 5_000;

/**
 * Host info for `host`. `opts` bounds this call (see {@link ensureConnection}); a probe that is cancelled
 * or times out stores nothing.
 */
export async function ensureHostInfo(
	host: SSHConnectionTarget,
	opts: RemoteOperationOptions = {},
): Promise<SSHHostInfo> {
	throwIfAborted(opts.signal);
	const cached = hostInfoCache.get(host.name);
	if (cached) {
		const resolved = applyCompatOverride(host, cached);
		hostInfoCache.set(host.name, resolved);
		if (!shouldRefreshHostInfo(host, resolved)) return resolved;
	}
	const signal = ptree.combineSignals(opts.signal, opts.timeoutMs ?? SETUP_TIMEOUT_MS);
	const fromDisk = await loadHostInfoFromDisk(host);
	throwIfAborted(signal);
	if (fromDisk && !shouldRefreshHostInfo(host, fromDisk)) return fromDisk;
	// The one deadline is already in `signal`; setup must not arm another.
	await ensureConnection(host, { signal, timeoutMs: 0 });
	const current = hostInfoCache.get(host.name);
	if (current && !shouldRefreshHostInfo(host, current)) return current;
	return untilAborted(signal, () => probeHostInfo(host, signal));
}

let registered = false;

/**
 * How long a successful {@link ensureConnection} stays trusted. Within this
 * window repeated ssh:// operations skip the `ssh -O check` spawn and the key
 * stat; the control-dir ownership check still runs on every call. A master
 * that died in the meantime is harmless: every command runs with
 * `ControlMaster=auto`, which opens a new connection on demand.
 */
const CONNECTION_VERIFY_TTL_MS = 30_000;

/** Per host: when the connection was last verified, and the target it was verified for. */
const verifiedConnections = new Map<string, { at: number; fingerprint: string }>();

function reuseVerifiedConnection(
	host: SSHConnectionTarget,
	policy: SSHHostKeyPolicy,
	key: string,
	fingerprint: string,
): boolean {
	const verified = verifiedConnections.get(key);
	if (
		!verified ||
		Date.now() - verified.at >= CONNECTION_VERIFY_TTL_MS ||
		verified.fingerprint !== fingerprint ||
		!activeHosts.has(key) ||
		!hostInfoCache.has(key)
	) {
		return false;
	}
	// The socket directory can be replaced after verification; never hand
	// OpenSSH an untrusted ControlPath.
	if (policy === "accept-new" && host.multiplexing !== false) ensureSshControlDir();
	return true;
}

/**
 * Make sure `host` is ready for commands, sharing one setup between concurrent callers.
 *
 * `opts.signal` and `opts.timeoutMs` (default {@link SETUP_TIMEOUT_MS}; zero or negative: none) end this
 * caller's wait with the abort error from `untilAborted`, whose `cause` is the signal's reason. They never
 * end the setup for callers that still wait: the setup is cancelled — its processes stopped — only when its
 * last caller leaves, and its outcome is never cached. A call for a different target or trust policy waits
 * for the setup in flight to finish, whatever its outcome, then sets up for itself.
 */
export async function ensureConnection(host: SSHConnectionTarget, opts: RemoteOperationOptions = {}): Promise<void> {
	throwIfAborted(opts.signal);
	const policy = resolveHostKeyPolicy(host);
	if (host.hostKeyPolicy !== policy) host = { ...host, hostKeyPolicy: policy };
	const key = host.name;
	const fingerprint = `${host.username ?? ""}@${host.host}:${host.port ?? ""}\0${host.keyPath ?? ""}\0${host.multiplexing !== false}\0${policy}`;
	const signal = ptree.combineSignals(opts.signal, opts.timeoutMs ?? SETUP_TIMEOUT_MS);
	const recovery = pendingRecoveries.get(key);
	if (recovery) await untilAborted(signal, recovery.settled);
	throwIfAborted(signal);
	if (reuseVerifiedConnection(host, policy, key, fingerprint)) return;
	for (;;) {
		const pending = pendingConnections.get(key);
		if (!pending) break;
		if (pending.fingerprint === fingerprint && !pending.flight.abandoned) return pending.flight.join(signal);
		// Another target or policy, or a setup being torn down: wait for it to finish, not for its result.
		await untilAborted(signal, pending.flight.settled);
		if (reuseVerifiedConnection(host, policy, key, fingerprint)) return;
	}

	const flight = new SharedFlight<void>(flightSignal =>
		establishConnection(host, policy, key, fingerprint, flightSignal),
	);
	const entry: PendingConnection = { flight, fingerprint };
	pendingConnections.set(key, entry);
	void flight.settled.then(() => {
		if (pendingConnections.get(key) === entry) pendingConnections.delete(key);
	});
	return flight.join(signal);
}

/** The shared setup. `signal` fires when its last caller leaves; every step stops promptly and leaves no cache entry. */
async function establishConnection(
	host: SSHConnectionTarget,
	policy: SSHHostKeyPolicy,
	key: string,
	fingerprint: string,
	signal: AbortSignal,
): Promise<void> {
	ensureSshBinary(host.name);
	if (policy === "accept-new" && host.multiplexing !== false) ensureSshControlDir();
	await validateKeyPermissions(host.keyPath);
	throwIfAborted(signal);

	if (!registered) {
		registered = true;
		postmortem.register("ssh-cleanup", async () => {
			await closeAllConnections();
		});
	}

	const target = buildSshTarget(host.username, host.host);
	const owner = await resolveControlPathOwner(host, undefined, signal);
	throwIfAborted(signal);
	if (owner === "none") {
		// Multiplexing turned off mid-session: stop the master omp started for the previous target.
		const previous = activeHosts.get(key);
		if (previous && previous.multiplexing !== false) {
			await closeConnectionInternal(previous, signal);
			throwIfAborted(signal);
		}
		activeHosts.set(key, host);
	} else {
		const commonArgs = buildCommonArgs(host, owner);
		const check = await runSshSync(["-O", "check", ...commonArgs, target], undefined, signal);
		throwIfAborted(signal);
		if (check.exitCode === 0 || owner === "config") {
			// Only omp-owned sockets need an explicit master. Configured sockets
			// use ssh_config's normal connection and ControlPersist policy.
			activeHosts.set(key, host);
		} else {
			await startMaster(host, key, commonArgs, target, signal);
		}
	}
	if (!hostInfoCache.has(key) && !(await loadHostInfoFromDisk(host))) {
		throwIfAborted(signal);
		await probeHostInfo(host, signal);
	}
	throwIfAborted(signal);
	verifiedConnections.set(key, { at: Date.now(), fingerprint });
}

/**
 * Start omp's master for `host`. A master that started is tracked at once, so it is stopped with the others
 * even when the setup is cancelled right after; one that was cut short is stopped here, since ssh may have
 * daemonized it just before it died.
 */
async function startMaster(
	host: SSHConnectionTarget,
	key: string,
	commonArgs: string[],
	target: string,
	signal: AbortSignal,
): Promise<void> {
	const start = await runSshSync(["-M", "-N", "-f", ...commonArgs, target], undefined, signal);
	if (start.exitCode === 0) {
		activeHosts.set(key, host);
	} else if (start.exitError?.aborted) {
		await closeConnectionInternal(host, undefined, ABORT_CLEANUP_TIMEOUT_MS).catch(error =>
			logger.debug("Failed to stop SSH master after an interrupted start", {
				host: host.name,
				error: String(error),
			}),
		);
	}
	throwIfAborted(signal);
	if (start.exitCode !== 0) {
		const detail = start.stderr ? `: ${start.stderr}` : "";
		throw connectionFailure(host, start, `Failed to start SSH master for ${target}${detail}`);
	}
}

/** Invalidate trust in a live connection without erasing still-valid host capabilities. */
export function invalidateConnection(host: SSHConnectionTarget): void {
	verifiedConnections.delete(host.name);
}

/** Serialize recovery and prevent a new setup from racing an old master's shutdown. */
export async function recoverConnection(host: SSHConnectionTarget, opts: RemoteOperationOptions = {}): Promise<void> {
	const signal = ptree.combineSignals(opts.signal, opts.timeoutMs ?? SETUP_TIMEOUT_MS);
	throwIfAborted(signal);
	const key = host.name;
	for (;;) {
		const pending = pendingRecoveries.get(key);
		if (!pending) break;
		if (!pending.abandoned) return pending.join(signal);
		await untilAborted(signal, pending.settled);
	}
	const recovery = new SharedFlight<void>(async recoverySignal => {
		const setup = pendingConnections.get(key);
		if (setup) await untilAborted(recoverySignal, setup.flight.settled);
		throwIfAborted(recoverySignal);
		invalidateConnection(host);
		const active = activeHosts.get(key);
		if (
			!active ||
			sshTargetKey(active) !== sshTargetKey(host) ||
			resolveHostKeyPolicy(active) !== resolveHostKeyPolicy(host)
		)
			return;
		await closeConnectionInternal(active, recoverySignal, ABORT_CLEANUP_TIMEOUT_MS);
		if (activeHosts.get(key) === active) activeHosts.delete(key);
	});
	pendingRecoveries.set(key, recovery);
	void recovery.settled.then(() => {
		if (pendingRecoveries.get(key) === recovery) pendingRecoveries.delete(key);
	});
	return recovery.join(signal);
}

export async function invalidateHostMetadata(hostNames: Iterable<string>): Promise<void> {
	const names = [...hostNames];
	for (const hostName of names) {
		verifiedConnections.delete(hostName);
		hostInfoCache.delete(hostName);
		await deleteHostInfoFromDisk(hostName);
	}
	for (const hostName of names) {
		const activeHost = activeHosts.get(hostName);
		if (activeHost) {
			await closeConnectionInternal(activeHost);
			activeHosts.delete(hostName);
			continue;
		}
		await closeConnectionInternal({ name: hostName, host: hostName });
	}
}

async function closeConnectionInternal(
	host: SSHConnectionTarget,
	signal?: AbortSignal,
	timeoutMs?: number,
): Promise<void> {
	const owner = await resolveControlPathOwner(host, undefined, signal);
	// Configured sockets may have been replaced by a user's master since the
	// last check. Never stop a socket that omp doesn't own.
	if (owner !== "omp") return;
	const target = buildSshTarget(host.username, host.host);
	// Other omp processes may still have active channels on this master
	await runSshSync(["-O", "stop", ...buildCommonArgs(host, owner), target], timeoutMs, signal);
}

export async function closeConnection(hostName: string): Promise<void> {
	await invalidateHostMetadata([hostName]);
}

export async function closeAllConnections(): Promise<void> {
	for (const [name, host] of Array.from(activeHosts.entries())) {
		await closeConnectionInternal(host);
		activeHosts.delete(name);
		verifiedConnections.delete(name);
	}
}
