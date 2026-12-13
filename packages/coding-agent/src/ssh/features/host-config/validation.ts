import { sshHostNameSchema } from "./schema";

/**
 * Validate host name.
 * @returns Error message if invalid, undefined if valid
 */
export function validateHostName(name: string): string | undefined {
	const result = sshHostNameSchema.safeParse(name);
	return result.success ? undefined : result.error.issues[0].message;
}
