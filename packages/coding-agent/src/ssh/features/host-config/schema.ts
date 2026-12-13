import { z } from "zod";

// Zod strips __proto__; reject it before parsing rather than silently losing data.
const noPrototypeKey = z
	.unknown()
	.refine(
		value => value === null || typeof value !== "object" || !Object.hasOwn(value, "__proto__"),
		"Configuration cannot contain an own __proto__ key",
	);

export const sshHostNameSchema = z
	.string()
	.min(1, "Host name cannot be empty")
	.max(100, "Host name is too long (max 100 characters)")
	.regex(/^[a-zA-Z0-9_.-]+$/, "Host name can only contain letters, numbers, dash, underscore, and dot")
	.refine(name => name !== "__proto__", "Host name cannot be __proto__");

// Preserve extension metadata rather than silently stripping it during an edit.
export const sshHostConfigSchema = noPrototypeKey.pipe(
	z.looseObject({
		host: z.string().refine(host => host.trim().length > 0, "Host address cannot be empty"),
		username: z.string().optional(),
		port: z.number().int().min(1).max(65535).optional(),
		keyPath: z.string().optional(),
		description: z.string().optional(),
		compat: z.boolean().optional(),
	}),
);

export const sshConfigFileSchema = noPrototypeKey.pipe(
	z.looseObject({
		hosts: noPrototypeKey.pipe(z.record(sshHostNameSchema, sshHostConfigSchema)).optional(),
	}),
);
