import type { ToolSession } from "../../src/tools";
import { afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import { ptree, TempDir } from "@oh-my-pi/pi-utils";
import { Settings } from "../../src/config/settings";
import { parseInternalUrl } from "../../src/internal-urls/parse";
import { SshProtocolHandler } from "../../src/internal-urls/ssh-protocol";
import { buildRemoteCommand, closeConnection, type SSHHostKeyPolicy } from "../../src/ssh";

const previousPolicy = process.env.PI_SSH_HOST_KEY_POLICY;
afterEach(() => {
	vi.restoreAllMocks();
	if (previousPolicy === undefined) delete process.env.PI_SSH_HOST_KEY_POLICY;
	else process.env.PI_SSH_HOST_KEY_POLICY = previousPolicy;
});

describe("SSH host-key policy", () => {
	it.each(["linux", "win32"] as const)("strict mode overrides connection sharing on %s", async platform => {
		for (const multiplexing of [true, false]) {
			const args = await buildRemoteCommand(
				{ name: "policy", host: "policy.invalid", hostKeyPolicy: "strict", multiplexing },
				"true",
				{ platform },
			);
			expect(args).toContain("StrictHostKeyChecking=yes");
			expect(args).toContain("ControlPath=none");
			expect(args).toContain("ControlMaster=no");
			expect(args).not.toContain("ControlMaster=auto");
		}
	});

	it.each(["accept-new", "strict", "ssh-config"] as const)(
		"OpenSSH receives the effective %s policy",
		async (hostKeyPolicy: SSHHostKeyPolicy) => {
			using dir = TempDir.createSync("ssh-trust-config-");
			const config = dir.join("config");
			await fs.writeFile(
				config,
				"Host *\n  StrictHostKeyChecking no\n  ControlMaster auto\n  ControlPath /tmp/existing-user-master\n",
			);
			const args = await buildRemoteCommand(
				{ name: "policy", host: "policy.invalid", hostKeyPolicy, multiplexing: false },
				"true",
			);
			const result = await ptree.exec(["ssh", "-G", "-F", config, ...args.slice(0, -1)], { timeout: 2000 });
			const expected =
				hostKeyPolicy === "strict"
					? /stricthostkeychecking (true|yes)/
					: hostKeyPolicy === "accept-new"
						? /stricthostkeychecking accept-new/
						: /stricthostkeychecking (false|no)/;
			expect(result.stdout).toMatch(expected);
			if (hostKeyPolicy === "ssh-config")
				expect(args.some(arg => arg.startsWith("StrictHostKeyChecking=") || arg.startsWith("Control"))).toBe(false);
		},
	);

	it("honors the environment while an explicit target policy takes precedence", async () => {
		process.env.PI_SSH_HOST_KEY_POLICY = "strict";
		const target = { name: "environment-policy", host: "policy.invalid" };
		expect(await buildRemoteCommand(target, "true")).toContain("StrictHostKeyChecking=yes");
		expect(
			(await buildRemoteCommand({ ...target, hostKeyPolicy: "ssh-config" }, "true")).some(arg =>
				arg.startsWith("StrictHostKeyChecking="),
			),
		).toBe(false);
	});

	it.skipIf(process.platform === "win32")(
		"applies the scoped policy to actual SSH URI read and write commands",
		async () => {
			using dir = TempDir.createSync("ssh-policy-uri-");
			const fake = dir.join("ssh");
			const file = dir.join("payload");
			await fs.writeFile(file, "before");
			await fs.writeFile(
				fake,
				`#!/usr/bin/env bash
case " $* " in
  *" StrictHostKeyChecking=yes "*) ;;
  *) echo 'Host key verification failed' >&2; exit 255 ;;
esac
case " $* " in
  *" ControlPath=none "*) ;;
  *) echo 'Host key verification failed: shared master' >&2; exit 255 ;;
esac
exec bash -c "\${!#}"
`,
				{ mode: 0o755 },
			);
			const realExec = ptree.exec;
			const realSpawn = ptree.spawn;
			vi.spyOn(ptree, "exec").mockImplementation((cmd, opts) =>
				realExec(cmd[0] === "ssh" ? [fake, ...cmd.slice(1)] : cmd, opts),
			);
			vi.spyOn(ptree, "spawn").mockImplementation((cmd, opts) =>
				realSpawn(cmd[0] === "ssh" ? [fake, ...cmd.slice(1)] : cmd, opts),
			);
			const name = `policy-${crypto.randomUUID()}`;
			const url = parseInternalUrl(`ssh://${name}${file}`);
			const context = { settings: Settings.isolated({ "ssh.hostKeyPolicy": "strict" }) };
			const handler = new SshProtocolHandler();
			try {
				expect((await handler.resolve(url, context)).content).toBe("before");
				await handler.write(url, "after", { session: { settings: context.settings } as ToolSession });
				expect(await fs.readFile(file, "utf8")).toBe("after");
			} finally {
				await closeConnection(name);
			}
		},
	);
});
