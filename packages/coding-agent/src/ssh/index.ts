import type { Readable, Writable } from "node:stream";
import type {
	RemoteFileReadOptions,
	RemoteCommandOptions,
	RemoteFileWriteOptions,
	RemoteOperationOptions,
	RemoteStreamOptions,
	RemoteUploadOptions,
	SSHConnectionTarget,
} from "./contracts";
import {
	createFileOperations,
	executeCommand,
	createWorkerOperations,
	runSSHWorker,
	readSSHConfigFile,
	createPosixBackend,
	createPowerShellBackend,
	createSSHResilience,
	createSftpBackend,
	spawnSftpSubsystem,
	spawnSshCommand,
	withConnectionErrors,
} from "./features";
import * as connections from "./features/connections";
const resilience = createSSHResilience({
	isTransientError: connections.isTransientConnectionError,
	invalidateConnection: target => connections.invalidateConnection(target),
	recoverConnection: (target, options) => connections.recoverConnection(target, options),
});

const posix = createPosixBackend({
	spawn: spawnSshCommand,
	getHostInfo: (target, opts) => connections.ensureHostInfo(target, opts),
});
const { backend: powershell, windows } = createPowerShellBackend(spawnSshCommand);
const sftp = createSftpBackend(spawnSftpSubsystem);
const operations = createFileOperations({ connections, posix, powershell, sftp: sftp.backend });

export const executeRemoteCommand = withConnectionErrors(
	(target: SSHConnectionTarget, command: string, opts: RemoteCommandOptions = {}) =>
		resilience.execute(target, "write", opts, options => executeCommand(spawnSshCommand, target, command, options)),
);

export const remoteHomeDirectory = withConnectionErrors(
	(target: SSHConnectionTarget, opts: RemoteOperationOptions = {}) =>
		resilience.execute(target, "read", opts, options => operations.remoteHomeDirectory(target, options)),
);
export const peekRemoteHomeDirectory = operations.peekRemoteHomeDirectory;
export const readRemoteFile = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, opts: RemoteFileReadOptions) =>
		resilience.execute(target, "read", opts, options => operations.readRemoteFile(target, path, options)),
);
export const writeRemoteFile = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, content: Uint8Array, opts: RemoteFileWriteOptions) =>
		resilience.execute(target, "write", opts, options => operations.writeRemoteFile(target, path, content, options)),
);
export const readRemoteFileForEdit = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, opts: RemoteFileReadOptions) =>
		resilience.execute(target, "read", opts, options => operations.readRemoteFileForEdit(target, path, options)),
);
export const updateRemoteFileIfUnchanged = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, content: Uint8Array, checksum: string, opts: RemoteFileWriteOptions) =>
		resilience.execute(target, "write", opts, options =>
			operations.updateRemoteFileIfUnchanged(target, path, content, checksum, options),
		),
);
export const statRemotePath = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions = {}) =>
		resilience.execute(target, "read", opts, options => operations.statRemotePath(target, path, options)),
);
export const listRemoteDir = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions = {}) =>
		resilience.execute(target, "read", opts, options => operations.listRemoteDir(target, path, options)),
);

/** SFTP streaming operations consume their streams once and are never automatically replayed. */
export const downloadRemoteFile = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, destination: Writable, opts: RemoteStreamOptions = {}) =>
		resilience.execute(target, "stream", opts, options => sftp.download(target, path, destination, options)),
);
export const uploadRemoteFile = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, source: Readable, opts: RemoteUploadOptions = {}) =>
		resilience.execute(target, "stream", opts, options => sftp.upload(target, path, source, options)),
);

// Direct Windows operations get the same single outer deadline as the composed operations.
export const windowsHome = withConnectionErrors((target: SSHConnectionTarget, opts: RemoteOperationOptions) =>
	resilience.execute(target, "read", opts, options => windows.home(target, options)),
);
export const windowsRead = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, maxBytes: number, opts: RemoteOperationOptions, forEdit?: boolean) =>
		resilience.execute(target, "read", opts, options => windows.read(target, path, maxBytes, options, forEdit)),
);
export const windowsWrite = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, content: Uint8Array, opts: RemoteFileWriteOptions, checksum?: string) =>
		resilience.execute(target, "write", opts, options => windows.write(target, path, content, options, checksum)),
);
export const windowsStat = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions) =>
		resilience.execute(target, "read", opts, options => windows.stat(target, path, options)),
);
export const windowsList = withConnectionErrors(
	(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions) =>
		resilience.execute(target, "read", opts, options => windows.list(target, path, options)),
);

export type {
	RemoteCommandOptions,
	RemoteCommandResult,
	RemoteFileReadOptions,
	RemoteFileReadResult,
	RemoteFileWriteOptions,
	RemoteOperationOptions,
	RemoteStreamOptions,
	RemoteUploadOptions,
	RemoteTransferProgress,
	RemotePathKind,
	SSHConnectionErrorKind,
	SSHConnectionTarget,
	SSHHostInfo,
	SSHHostKeyPolicy,
	SSHHostOs,
	SSHHostShell,
	SshPlatform,
} from "./contracts";
export {
	RemoteEditPathError,
	RemoteFileChangedError,
	RemoteFileBusyError,
	RemoteAtomicWriteUnsupportedError,
	SSHConnectionError,
	SSHQueueFullError,
} from "./contracts";
export type { SSHConfigFile, SSHHostConfig } from "./features";
export {
	addSSHHost,
	buildRemoteCommand,
	closeAllConnections,
	closeConnection,
	controlPathFitsBudget,
	ensureConnection,
	ensureHostInfo,
	ensureSshControlDir,
	extractProbePayload,
	findProbeMarker,
	getControlPathTemplate,
	HOST_PROBE_MARKER,
	invalidateHostMetadata,
	osFromUname,
	parseHostInfo,
	readSSHConfigFile,
	removeSSHHost,
	resolveSshControlDir,
	sshControlFallbackDir,
	supportsSshControlMaster,
	TRANSFER_PROBE_MARKER,
	validateHostName,
	writeSSHConfigFile,
} from "./features";
export {
	buildPowerShellCommand,
	buildSshTarget,
	quotePowerShellLiteral,
	sanitizeHostName,
	sshTargetKey,
	wrapInPosixShell,
} from "./utils";

export const runSSHOperation = createWorkerOperations({
	readSSHConfigFile,
	readRemoteFile,
	writeRemoteFile,
	updateRemoteFileIfUnchanged,
	listRemoteDir,
	statRemotePath,
	remoteHomeDirectory,
	ensureHostInfo: (target, options) => connections.ensureHostInfo(target, options),
	executeRemoteCommand,
	uploadRemoteFile,
	downloadRemoteFile,
});

export function startSSHWorker(): void {
	runSSHWorker({ runOperation: runSSHOperation, closeConnections: connections.closeAllConnections });
}
