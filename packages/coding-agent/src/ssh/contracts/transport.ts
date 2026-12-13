import type { ptree } from "@oh-my-pi/pi-utils";
import type { SSHConnectionTarget, SSHHostInfo } from "./connections";

export interface RemoteOperationOptions {
	/** Shell transfers remain the default; SFTP does not require a remote command shell. */
	transport?: "shell" | "sftp";
	/** Cancels the operation, including any work it started. */
	signal?: AbortSignal;
	/**
	 * Deadline for the whole operation. `undefined` uses the operation's default bound;
	 * zero or negative disables this timer (nested helper limits still apply).
	 */
	timeoutMs?: number;
}

export type RemoteCommandRunner = (
	target: SSHConnectionTarget,
	command: string,
	opts: RemoteOperationOptions,
	stdin?: Uint8Array,
) => Promise<ptree.ChildProcess>;

/** OpenSSH owns authentication/configuration; the consumer owns the SFTP protocol stream. */
export type RemoteSubsystemRunner = (
	target: SSHConnectionTarget,
	opts: RemoteOperationOptions,
) => Promise<ptree.ChildProcess<"pipe">>;

export interface RemoteConnections {
	/** Setup is shared between callers: `opts` ends only this caller's wait, never another caller's setup. */
	ensureConnection(target: SSHConnectionTarget, opts?: RemoteOperationOptions): Promise<void>;
	ensureHostInfo(target: SSHConnectionTarget, opts?: RemoteOperationOptions): Promise<SSHHostInfo>;
}
