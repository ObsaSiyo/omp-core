import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, withFileLock } from "@oh-my-pi/pi-utils";

/** Share one lock across relative paths and symlink aliases, including first writes. */
export async function withSSHConfigLock<T>(
	filePath: string,
	action: (canonicalPath: string) => Promise<T>,
): Promise<T> {
	const directory = path.dirname(filePath);
	await fs.mkdir(directory, { recursive: true, mode: 0o700 });
	let canonicalPath: string;
	try {
		canonicalPath = await fs.realpath(filePath);
	} catch (error) {
		if (!isEnoent(error)) throw error;
		canonicalPath = path.join(await fs.realpath(directory), path.basename(filePath));
	}
	return withFileLock(canonicalPath, () => action(canonicalPath));
}
