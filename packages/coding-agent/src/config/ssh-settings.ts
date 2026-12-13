import { register } from "./registry";

export const cfgSshMultiplexing = register({
	id: "ssh.multiplexing",
	type: "boolean",
	default: true,
	env: "PI_SSH_MULTIPLEXING",
	ui: {
		tab: "tools",
		group: "Execution",
		label: "SSH Multiplexing",
		description:
			"Share one OpenSSH ControlMaster connection per host for ssh:// reads, writes and probes. Disable to leave sharing to OpenSSH configuration. Strict host-key policy always disables sharing.",
	},
});

export const cfgSshHostKeyPolicy = register({
	id: "ssh.hostKeyPolicy",
	type: "enum",
	values: ["accept-new", "strict", "ssh-config"] as const,
	default: "accept-new",
	env: "PI_SSH_HOST_KEY_POLICY",
	ui: {
		tab: "tools",
		group: "Execution",
		label: "SSH Host-Key Policy",
		description:
			"Control how SSH verifies host identity. Strict mode requires known keys and disables connection sharing so an existing master cannot bypass verification.",
		options: [
			{
				value: "accept-new",
				label: "Accept new keys",
				description: "Trust previously unknown hosts; reject changed keys.",
			},
			{
				value: "strict",
				label: "Require known keys",
				description: "Reject unknown or changed keys; verify every new connection.",
			},
			{
				value: "ssh-config",
				label: "Use OpenSSH config",
				description: "Let OpenSSH control host-key verification and connection sharing.",
			},
		],
	},
});
