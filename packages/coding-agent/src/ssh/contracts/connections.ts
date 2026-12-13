export type SSHHostKeyPolicy = "accept-new" | "strict" | "ssh-config";

export interface SSHConnectionTarget {
	name: string;
	host: string;
	username?: string;
	port?: number;
	keyPath?: string;
	compat?: boolean;
	hostKeyPolicy?: SSHHostKeyPolicy;
	/**
	 * `false` (`ssh.multiplexing` off): don't manage a master; leave sharing to
	 * ssh_config. Strict host-key policy overrides this and forces ControlPath=none.
	 */
	multiplexing?: boolean;
}

export type SSHHostOs = "windows" | "linux" | "macos" | "unknown";
export type SSHHostShell = "cmd" | "powershell" | "bash" | "zsh" | "sh" | "unknown";
export type SshPlatform = typeof process.platform;

export interface SSHHostInfo {
	version: number;
	os: SSHHostOs;
	shell: SSHHostShell;
	/**
	 * Shell name OMP verified can execute the POSIX transfer snippets
	 * (`head`/`cat`/`mv`/`test`/`ls`) `ssh://` uses. Probed by running
	 * `sh -lc` / `bash -lc` / `zsh -lc` against the remote and keeping the
	 * first one that round-trips a known marker. Independent of `shell`
	 * (the self-reported login shell), which may be noisy, exotic, or simply
	 * mis-classified — only `transferShell` gates ssh:// transfers.
	 */
	transferShell?: "sh" | "bash" | "zsh";
	compatShell?: "bash" | "sh";
	compatEnabled: boolean;
}

export interface SSHArgsOptions {
	platform?: SshPlatform;
	/** When true, omit `-n` so the remote command can read from our piped stdin. */
	allowStdin?: boolean;
	/** Cancels the key check and ControlPath lookup that precede the command; checked again before returning. */
	signal?: AbortSignal;
}

/**
 * Who owns the ControlPath socket for a host: omp's private control directory,
 * the user's ssh_config, or nobody — no multiplexing because the platform lacks
 * ControlMaster or the target opted out (see {@link resolveControlPathOwner}).
 */
export type ControlPathOwner = "omp" | "config" | "none";
