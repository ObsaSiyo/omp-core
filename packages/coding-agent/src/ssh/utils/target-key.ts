import type { SSHConnectionTarget } from "../contracts/connections";

/** Account identity: aliases and DNS casing do not create separate HOME caches or edit mirrors. */
export function sshTargetKey(target: SSHConnectionTarget): string {
	return JSON.stringify([target.host.toLowerCase(), target.username, target.port, target.keyPath]);
}
