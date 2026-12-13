import { untilAborted } from "@oh-my-pi/pi-utils";
import type { RemoteFileBackend } from "../../contracts/backend";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteFileReadOptions, RemoteFileWriteOptions } from "../../contracts/files";
import type { RemoteConnections, RemoteOperationOptions } from "../../contracts/transport";
import { runScoped } from "../../utils/operation-scope";
import { createHomeCache } from "./home";

interface FileOperationDependencies {
	connections: RemoteConnections;
	posix: RemoteFileBackend;
	powershell: RemoteFileBackend;
	sftp: RemoteFileBackend;
}

export function createFileOperations({ connections, posix, powershell, sftp }: FileOperationDependencies) {
	/** `opts` is the setup scope: only the outer signal, so every phase shares one deadline. */
	async function resolveBackend(target: SSHConnectionTarget, opts: RemoteOperationOptions = {}) {
		if (opts.transport === "sftp") return sftp;
		await untilAborted(opts.signal, () => connections.ensureConnection(target, opts));
		const info = await untilAborted(opts.signal, () => connections.ensureHostInfo(target, opts));
		opts.signal?.throwIfAborted();
		return info.os === "windows" ? powershell : posix;
	}
	return {
		...createHomeCache(resolveBackend),
		readRemoteFile(target: SSHConnectionTarget, path: string, opts: RemoteFileReadOptions) {
			return runScoped(opts, async ({ setup, transfer }) =>
				(await resolveBackend(target, setup)).read(target, path, transfer),
			);
		},
		writeRemoteFile(target: SSHConnectionTarget, path: string, content: Uint8Array, opts: RemoteFileWriteOptions) {
			return runScoped(opts, async ({ setup, transfer }) =>
				(await resolveBackend(target, setup)).write(target, path, content, transfer),
			);
		},
		readRemoteFileForEdit(target: SSHConnectionTarget, path: string, opts: RemoteFileReadOptions) {
			return runScoped(opts, async ({ setup, transfer }) =>
				(await resolveBackend(target, setup)).readForEdit(target, path, transfer),
			);
		},
		updateRemoteFileIfUnchanged(
			target: SSHConnectionTarget,
			path: string,
			content: Uint8Array,
			checksum: string,
			opts: RemoteFileWriteOptions,
		) {
			return runScoped(opts, async ({ setup, transfer }) =>
				(await resolveBackend(target, setup)).updateIfUnchanged(target, path, content, checksum, transfer),
			);
		},
		statRemotePath(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions = {}) {
			return runScoped(opts, async ({ setup, transfer }) =>
				(await resolveBackend(target, setup)).stat(target, path, transfer),
			);
		},
		listRemoteDir(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions = {}) {
			return runScoped(opts, async ({ setup, transfer }) =>
				(await resolveBackend(target, setup)).list(target, path, transfer),
			);
		},
	};
}
