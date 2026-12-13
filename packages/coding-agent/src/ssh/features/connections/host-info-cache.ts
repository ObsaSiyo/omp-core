import * as fs from "node:fs";
import * as path from "node:path";
import { getRemoteHostDir, isEnoent, logger } from "@oh-my-pi/pi-utils";
import { sanitizeHostName } from "@ssh/utils/host-name";
import type { SSHConnectionTarget, SSHHostInfo } from "../../contracts/connections";
import { HOST_INFO_VERSION, parseHostInfo, applyCompatOverride } from "./host-info-parser";

const HOST_INFO_DIR = getRemoteHostDir();

export const hostInfoCache = new Map<string, SSHHostInfo>();

function getHostInfoPath(name: string): string {
	return path.join(HOST_INFO_DIR, `${sanitizeHostName(name)}.json`);
}

export async function deleteHostInfoFromDisk(hostName: string): Promise<void> {
	const path = getHostInfoPath(hostName);
	try {
		await fs.promises.unlink(path);
	} catch (err) {
		if (isEnoent(err)) return;
		logger.warn("Failed to delete SSH host info", { host: hostName, error: String(err) });
	}
}

/** Parse persisted host-info JSON, apply `host`'s compat override, and cache it; undefined when it is not host info. */
function cachePersistedHostInfo(host: SSHConnectionTarget, raw: string): SSHHostInfo | undefined {
	const parsed = parseHostInfo(JSON.parse(raw));
	if (!parsed) return undefined;
	const resolved = applyCompatOverride(host, parsed);
	hostInfoCache.set(host.name, resolved);
	return resolved;
}

/** Treat a failed host-info cache read as a miss: silent for a missing file, logged otherwise. */
function hostInfoLoadFailed(hostName: string, err: unknown): undefined {
	if (!isEnoent(err)) logger.warn("Failed to load SSH host info", { host: hostName, error: String(err) });
	return undefined;
}

export async function loadHostInfoFromDisk(host: SSHConnectionTarget): Promise<SSHHostInfo | undefined> {
	try {
		return cachePersistedHostInfo(host, await fs.promises.readFile(getHostInfoPath(host.name), "utf-8"));
	} catch (err) {
		return hostInfoLoadFailed(host.name, err);
	}
}

export async function persistHostInfo(host: SSHConnectionTarget, info: SSHHostInfo): Promise<void> {
	try {
		const path = getHostInfoPath(host.name);
		const payload = { ...info, version: HOST_INFO_VERSION };
		hostInfoCache.set(host.name, payload);
		await Bun.write(path, JSON.stringify(payload, null, 2), { createPath: true });
	} catch (err) {
		logger.warn("Failed to persist SSH host info", { host: host.name, error: String(err) });
	}
}
