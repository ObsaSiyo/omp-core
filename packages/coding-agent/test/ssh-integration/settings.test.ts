import { afterEach, describe, expect, it } from "bun:test";
import { Settings } from "../../src/config/settings";
import { buildRemoteCommand } from "../../src/ssh";
import { cfgSshMultiplexing } from "../../src/config/ssh-settings";

const previous = process.env.PI_SSH_MULTIPLEXING;
afterEach(() => {
	if (previous === undefined) delete process.env.PI_SSH_MULTIPLEXING;
	else process.env.PI_SSH_MULTIPLEXING = previous;
});

describe("SSH multiplexing setting", () => {
	it("honors the environment opt-out when building SSH arguments", async () => {
		process.env.PI_SSH_MULTIPLEXING = "0";
		const scope = Settings.isolated();
		const args = await buildRemoteCommand(
			{ name: "settings-fixture", host: "settings-fixture", multiplexing: cfgSshMultiplexing.get(scope) },
			"true",
		);
		expect(args.some(arg => arg.startsWith("Control"))).toBe(false);
		expect(args).toContain("BatchMode=yes");
	});

	it("keeps runtime overrides scoped and restores the environment decision on clear", () => {
		process.env.PI_SSH_MULTIPLEXING = "0";
		const first = Settings.isolated();
		const second = Settings.isolated();
		cfgSshMultiplexing.override(first, true);
		expect(cfgSshMultiplexing.get(first)).toBe(true);
		expect(cfgSshMultiplexing.get(second)).toBe(false);
		cfgSshMultiplexing.clearOverride(first);
		expect(cfgSshMultiplexing.get(first)).toBe(false);
	});
});
