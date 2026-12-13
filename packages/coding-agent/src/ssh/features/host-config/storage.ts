import * as fs from "node:fs";
import { isEnoent } from "@oh-my-pi/pi-utils";
import writeFileAtomic from "write-file-atomic";
import { withSSHConfigLock } from "./locking";
import { sshConfigFileSchema } from "./schema";
import type { SSHConfigFile } from "./types";

/**
 * Read an SSH config file.
 * Returns empty config if file doesn't exist.
 */
export async function readSSHConfigFile(filePath: string): Promise<SSHConfigFile> {
	try {
		const content = await fs.promises.readFile(filePath, "utf-8");
		return sshConfigFileSchema.parse(JSON.parse(content));
	} catch (error) {
		if (isEnoent(error)) {
			// File doesn't exist, return empty config
			return { hosts: {} };
		}
		if (error instanceof SyntaxError) {
			throw new Error(`Failed to parse SSH config file ${filePath}: ${error.message}`);
		}
		throw error;
	}
}

/**
 * Write an SSH config file atomically.
 * Creates parent directories if they don't exist.
 */
export async function writeSSHConfigFile(filePath: string, config: SSHConfigFile): Promise<void> {
	const parsed = sshConfigFileSchema.parse(config);
	await withSSHConfigLock(filePath, canonicalPath => writeConfig(canonicalPath, parsed));
}

/** Keep the read, mutation, and replacement under the same cross-process lock. */
export async function updateSSHConfigFile(
	filePath: string,
	update: (existing: SSHConfigFile) => SSHConfigFile,
): Promise<void> {
	await withSSHConfigLock(filePath, async canonicalPath => {
		const existing = await readSSHConfigFile(canonicalPath);
		await writeConfig(canonicalPath, update(existing));
	});
}

async function writeConfig(filePath: string, config: SSHConfigFile): Promise<void> {
	await writeFileAtomic(filePath, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
}
