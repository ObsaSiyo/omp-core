import type { Readable, Writable } from "node:stream";
import type { RemoteFileBackend } from "./backend";
import type { SSHConnectionTarget } from "./connections";
import type { RemoteCommandOptions, RemoteCommandResult } from "./command";
import type { RemoteStreamOptions, RemoteUploadOptions, RemoteTransferProgress } from "./files";
import type { RemoteConnections } from "./transport";
import type { Operation } from "./worker-schema";

export interface SSHCallOptions {
	cwd?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
	onProgress?: (progress: RemoteTransferProgress) => void;
}
export interface SSHClient {
	call(op: Operation, params: unknown, options?: SSHCallOptions): Promise<unknown>;
	close(): Promise<void>;
}
export interface SSHWorkerDependencies {
	readSSHConfigFile(path: string): Promise<{
		hosts?: Record<string, Pick<SSHConnectionTarget, "host" | "username" | "port" | "keyPath" | "compat">>;
	}>;
	readRemoteFile: RemoteFileBackend["read"];
	writeRemoteFile: RemoteFileBackend["write"];
	updateRemoteFileIfUnchanged: RemoteFileBackend["updateIfUnchanged"];
	listRemoteDir: RemoteFileBackend["list"];
	statRemotePath: RemoteFileBackend["stat"];
	remoteHomeDirectory: RemoteFileBackend["home"];
	ensureHostInfo: RemoteConnections["ensureHostInfo"];
	executeRemoteCommand(
		target: SSHConnectionTarget,
		command: string,
		options: RemoteCommandOptions,
	): Promise<RemoteCommandResult>;
	uploadRemoteFile(
		target: SSHConnectionTarget,
		path: string,
		source: Readable,
		options: RemoteUploadOptions,
	): Promise<RemoteTransferProgress>;
	downloadRemoteFile(
		target: SSHConnectionTarget,
		path: string,
		destination: Writable,
		options: RemoteStreamOptions,
	): Promise<RemoteTransferProgress>;
}
export type SSHOperationExecutor = (
	op: Operation,
	input: unknown,
	cwd: string,
	signal: AbortSignal,
	onProgress: (progress: RemoteTransferProgress) => void,
) => Promise<unknown>;
export interface SSHWorkerServerDependencies {
	runOperation: SSHOperationExecutor;
	closeConnections(): Promise<void>;
}
