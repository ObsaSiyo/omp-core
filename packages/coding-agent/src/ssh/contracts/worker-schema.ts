import { z } from "zod";

const common = z.object({
	host: z.string().min(1).max(255).describe("OpenSSH host alias or hostname"),
	username: z.string().min(1).optional(),
	port: z.number().int().min(1).max(65535).optional(),
	keyPath: z.string().min(1).optional(),
	configFile: z.string().min(1).optional().describe("Optional agent-ssh JSON host configuration file"),
	hostKeyPolicy: z.enum(["strict", "accept-new", "ssh-config"]).default("strict"),
	transport: z.enum(["shell", "sftp"]).default("shell"),
	timeoutMs: z.number().int().min(1).max(300000).default(30000),
});
const remotePath = z.string().regex(/^\/[^\0]*$/, "Use an absolute remote path, including /C:/... for Windows");
const encoding = z.enum(["utf8", "base64"]).default("utf8");
export const operationSchemas = {
	read: common
		.extend({ path: remotePath, maxBytes: z.number().int().min(0).max(1048576).default(65536), encoding })
		.strict(),
	write: common
		.extend({ path: remotePath, content: z.string().max(1398104), encoding, atomic: z.boolean().default(false) })
		.strict(),
	edit: common
		.extend({
			path: remotePath,
			content: z.string().max(1398104),
			encoding,
			checksum: z.string().min(1),
			atomic: z.boolean().default(false),
		})
		.strict(),
	list: common.extend({ path: remotePath }).strict(),
	stat: common.extend({ path: remotePath }).strict(),
	home: common.strict(),
	exec: common
		.extend({ command: z.string().min(1).max(32768), maxBytes: z.number().int().min(1).max(1048576).default(65536) })
		.strict(),
	upload: common
		.extend({ path: remotePath, localPath: z.string().min(1), atomic: z.boolean().default(false) })
		.strict(),
	download: common.extend({ path: remotePath, localPath: z.string().min(1) }).strict(),
};
export type Operation = keyof typeof operationSchemas;
export const requestSchema = z.discriminatedUnion("type", [
	z
		.object({
			type: z.literal("call"),
			id: z.string().min(1),
			op: z.enum(["read", "write", "edit", "list", "stat", "home", "exec", "upload", "download"]),
			params: z.unknown(),
			cwd: z.string().min(1),
		})
		.strict(),
	z.object({ type: z.literal("cancel"), id: z.string().min(1) }).strict(),
]);

export const operationRequestSchema = z.discriminatedUnion("op", [
	z.object({ op: z.literal("read"), params: operationSchemas.read }),
	z.object({ op: z.literal("write"), params: operationSchemas.write }),
	z.object({ op: z.literal("edit"), params: operationSchemas.edit }),
	z.object({ op: z.literal("list"), params: operationSchemas.list }),
	z.object({ op: z.literal("stat"), params: operationSchemas.stat }),
	z.object({ op: z.literal("home"), params: operationSchemas.home }),
	z.object({ op: z.literal("exec"), params: operationSchemas.exec }),
	z.object({ op: z.literal("upload"), params: operationSchemas.upload }),
	z.object({ op: z.literal("download"), params: operationSchemas.download }),
]);
