import type { ShellFsDirEntry } from "@oh-my-pi/pi-natives";
import type { SSHConnectionTarget } from "./connections";
import type { RemoteFileReadOptions, RemoteFileReadResult, RemoteFileWriteOptions, RemotePathKind } from "./files";
import type { RemoteOperationOptions } from "./transport";

/** Every backend implements file semantics without selecting or owning a connection. */
export interface RemoteFileBackend {
	home(target: SSHConnectionTarget, opts: RemoteOperationOptions): Promise<string>;
	read(target: SSHConnectionTarget, path: string, opts: RemoteFileReadOptions): Promise<RemoteFileReadResult>;
	write(target: SSHConnectionTarget, path: string, content: Uint8Array, opts: RemoteFileWriteOptions): Promise<void>;
	readForEdit(target: SSHConnectionTarget, path: string, opts: RemoteFileReadOptions): Promise<RemoteFileReadResult>;
	updateIfUnchanged(
		target: SSHConnectionTarget,
		path: string,
		content: Uint8Array,
		checksum: string,
		opts: RemoteFileWriteOptions,
	): Promise<void>;
	stat(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions): Promise<RemotePathKind>;
	list(target: SSHConnectionTarget, path: string, opts: RemoteOperationOptions): Promise<ShellFsDirEntry[]>;
}

/** `opts` carries the operation's outer signal into connection setup and host probing. */
export type BackendResolver = (
	target: SSHConnectionTarget,
	opts?: RemoteOperationOptions,
) => Promise<RemoteFileBackend>;
