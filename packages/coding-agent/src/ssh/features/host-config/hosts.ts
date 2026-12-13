import type { SSHHostConfig } from "./types";
import { updateSSHConfigFile } from "./storage";
import { sshHostConfigSchema } from "./schema";
import { validateHostName } from "./validation";

/**
 * Add an SSH host to a config file.
 *
 * @throws Error if host name already exists or validation fails
 */
export async function addSSHHost(filePath: string, name: string, hostConfig: SSHHostConfig): Promise<void> {
	// Validate host name
	const nameError = validateHostName(name);
	if (nameError) {
		throw new Error(nameError);
	}

	const parsedHost = sshHostConfigSchema.parse(hostConfig);

	await updateSSHConfigFile(filePath, existing => {
		if (existing.hosts && Object.hasOwn(existing.hosts, name)) {
			throw new Error(`Host "${name}" already exists in ${filePath}`);
		}
		return {
			...existing,
			hosts: { ...existing.hosts, [name]: parsedHost },
		};
	});
}

/**
 * Remove an SSH host from a config file.
 *
 * @throws Error if host doesn't exist
 */
export async function removeSSHHost(filePath: string, name: string): Promise<void> {
	await updateSSHConfigFile(filePath, existing => {
		if (!existing.hosts || !Object.hasOwn(existing.hosts, name)) {
			throw new Error(`Host "${name}" not found in ${filePath}`);
		}
		const { [name]: _removed, ...remaining } = existing.hosts;
		return { ...existing, hosts: remaining };
	});
}
