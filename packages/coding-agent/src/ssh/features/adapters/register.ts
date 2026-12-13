import { Type, type TSchema } from "@sinclair/typebox";
import { z } from "zod";
import { operationSchemas, type Operation } from "../../contracts/worker-schema";
import type { SSHClient } from "../../contracts/worker";

interface ToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: unknown;
}
export interface ExtensionHost {
	registerTool(tool: {
		name: string;
		label: string;
		description: string;
		parameters: TSchema;
		approval: "read" | "write" | "exec";
		execute(
			id: string,
			params: Record<string, unknown>,
			signal: AbortSignal | undefined,
			onUpdate: ((result: ToolResult) => void) | undefined,
			ctx: { cwd: string },
		): Promise<ToolResult>;
	}): void;
	on(event: "session_shutdown", handler: () => Promise<void>): void;
}
const tools: Record<Operation, { description: string; approval: "read" | "write" | "exec" }> = {
	read: {
		approval: "read",
		description:
			"Read a bounded remote file over OpenSSH. Returns content and a checksum for ssh_edit only when not truncated. Use base64 for binary files; Windows paths use /C:/... .",
	},
	write: {
		approval: "write",
		description:
			"Write a remote file, without a concurrency check. Use ssh_edit with the checksum from ssh_read to avoid overwriting another writer. Atomic replacement is opt-in and changes file identity.",
	},
	edit: {
		approval: "write",
		description:
			"Replace a remote regular file only if its checksum still matches a complete ssh_read. Refuses conflicts, symlinks and non-regular files. Sends the complete new content, not a patch.",
	},
	list: {
		approval: "read",
		description: "List a remote directory over OpenSSH, using POSIX, PowerShell or opt-in SFTP.",
	},
	stat: { approval: "read", description: "Classify a remote path as file, directory, other or missing." },
	home: { approval: "read", description: "Resolve the remote account home directory." },
	exec: {
		approval: "exec",
		description:
			"Execute a command in the remote native login shell. Commands are never retried; errors, cancellation and output limits do not undo remote effects. Use PowerShell syntax on Windows hosts configured with PowerShell.",
	},
	upload: {
		approval: "write",
		description:
			"Stream a local regular file to the remote path using SFTP. Paths are relative to the current local working directory. Never retries an uncertain transfer.",
	},
	download: {
		approval: "write",
		description:
			"Stream a remote file using SFTP into a private local staging file, then atomically replace localPath. Leaves an existing local file unchanged when transfer fails.",
	},
};

/** Registration is synchronous and side-effect free; the worker starts on the first tool call. */
export function registerSSH(host: ExtensionHost, client: SSHClient): void {
	for (const op of Object.keys(tools) as Operation[]) {
		const spec = tools[op];
		host.registerTool({
			name: `ssh_${op}`,
			label: `SSH ${op}`,
			...spec,
			parameters: Type.Unsafe(z.toJSONSchema(operationSchemas[op], { target: "draft-7", io: "input" })),
			async execute(_id, params, signal, onUpdate, ctx) {
				const result = await client.call(op, params, {
					cwd: ctx.cwd,
					signal,
					timeoutMs: typeof params.timeoutMs === "number" ? params.timeoutMs : undefined,
					onProgress: progress =>
						onUpdate?.({
							content: [
								{
									type: "text",
									text: `Transferred ${progress.bytesTransferred} bytes${progress.totalBytes === undefined ? "" : ` of ${progress.totalBytes}`}`,
								},
							],
							details: progress,
						}),
				});
				return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
			},
		});
	}
	host.on("session_shutdown", () => client.close());
}
