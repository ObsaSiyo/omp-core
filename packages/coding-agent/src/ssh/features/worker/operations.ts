import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { scopeOperation } from "../../utils/operation-scope";
import type { SSHWorkerDependencies, SSHOperationExecutor } from "../../contracts/worker";
import type { SSHConnectionTarget } from "../../contracts/connections";
import { posixCksum } from "../../utils/checksum";
import { operationRequestSchema } from "../../contracts/worker-schema";

function localPath(value: string, cwd: string): string {
	return value === "~"
		? homedir()
		: value.startsWith("~/")
			? path.join(homedir(), value.slice(2))
			: path.resolve(cwd, value);
}

export function createWorkerOperations(ssh: SSHWorkerDependencies): SSHOperationExecutor {
	return async (op, input, cwd, signal, onProgress) => {
		if (!path.isAbsolute(cwd)) throw new Error("Worker cwd must be absolute");
		const request = operationRequestSchema.parse({ op, params: input });
		const params = request.params;
		const scope = scopeOperation({ signal, timeoutMs: params.timeoutMs, transport: params.transport });
		signal = scope.transfer.signal!;
		signal.throwIfAborted();
		const configPath = params.configFile ? localPath(params.configFile, cwd) : undefined;
		const configured = configPath ? (await ssh.readSSHConfigFile(configPath)).hosts?.[params.host] : undefined;
		if (configPath && !configured)
			throw new Error(`Host ${params.host} is not defined in the selected configuration`);
		const key = params.keyPath ?? configured?.keyPath;
		const target: SSHConnectionTarget = {
			name: params.host,
			host: configured?.host ?? params.host,
			username: params.username ?? configured?.username,
			port: params.port ?? configured?.port,
			keyPath: key ? localPath(key, params.keyPath || !configPath ? cwd : path.dirname(configPath)) : undefined,
			compat: configured?.compat,
			hostKeyPolicy: params.hostKeyPolicy,
		};
		const options = scope.transfer;
		switch (request.op) {
			case "read": {
				const p = request.params;
				const result = await ssh.readRemoteFile(target, p.path, { ...options, maxBytes: p.maxBytes });
				const windows =
					!result.truncated &&
					p.transport !== "sftp" &&
					(await ssh.ensureHostInfo(target, options)).os === "windows";
				const checksum = result.truncated
					? undefined
					: windows
						? `sha256:${createHash("sha256").update(result.bytes).digest("hex")}`
						: posixCksum(result.bytes);
				return {
					content:
						p.encoding === "base64"
							? Buffer.from(result.bytes).toString("base64")
							: new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(result.bytes, {
									stream: result.truncated,
								}),
					encoding: p.encoding,
					bytes: result.bytes.length,
					truncated: result.truncated,
					checksum,
				};
			}
			case "write":
			case "edit": {
				const p = request.params;
				if (
					p.encoding === "base64" &&
					!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(p.content)
				)
					throw new Error("Invalid base64 content");
				const bytes = Buffer.from(p.content, p.encoding === "base64" ? "base64" : "utf8");
				if (bytes.length > 1048576) throw new Error("Content exceeds 1 MiB; use ssh_upload instead");
				if ("checksum" in p)
					await ssh.updateRemoteFileIfUnchanged(target, p.path, bytes, p.checksum, {
						...options,
						atomic: p.atomic,
					});
				else await ssh.writeRemoteFile(target, p.path, bytes, { ...options, atomic: p.atomic });
				return { bytesWritten: bytes.length, atomic: p.atomic };
			}
			case "list":
				return ssh.listRemoteDir(target, request.params.path, options);
			case "stat":
				return { kind: await ssh.statRemotePath(target, request.params.path, options) };
			case "home":
				return { path: await ssh.remoteHomeDirectory(target, options) };
			case "exec": {
				const p = request.params;
				return ssh.executeRemoteCommand(target, p.command, { ...options, maxBytes: p.maxBytes });
			}
			case "upload": {
				const p = request.params;
				await using file = await fs.open(localPath(p.localPath, cwd), "r");
				const info = await file.stat();
				if (!info.isFile()) throw new Error("Upload source must be a regular file");
				const source = file.createReadStream({ autoClose: false });
				try {
					await ssh.uploadRemoteFile(target, p.path, source, {
						signal,
						timeoutMs: 0,
						atomic: p.atomic,
						size: info.size,
						onProgress,
					});
				} finally {
					source.destroy();
				}
				return { bytesWritten: info.size, atomic: p.atomic };
			}
			case "download": {
				const p = request.params;
				let bytesWritten = 0;
				const destination = localPath(p.localPath, cwd);
				const staging = await fs.mkdtemp(path.join(path.dirname(destination), ".agent-ssh-"));
				const temporary = path.join(staging, "download");
				try {
					{
						await using file = await fs.open(temporary, "wx", 0o600);
						const output = file.createWriteStream({ autoClose: false });
						try {
							await ssh.downloadRemoteFile(target, p.path, output, {
								signal,
								timeoutMs: 0,
								onProgress: progress => {
									bytesWritten = progress.bytesTransferred;
									onProgress(progress);
								},
							});
						} finally {
							output.destroy();
						}
					}
					signal.throwIfAborted();
					await fs.rename(temporary, destination);
					return { localPath: destination, bytesWritten };
				} finally {
					await fs.rm(staging, { recursive: true, force: true });
				}
			}
		}
	};
}
