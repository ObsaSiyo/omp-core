import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { executeRemoteCommand } from "../..";
import { fakeSshTransport } from "../helpers/fake-ssh-transport";
const target = { name: "command-fixture", host: "fixture", hostKeyPolicy: "strict" as const };
beforeEach(() => {
	fakeSshTransport(() => "/tmp");
});
afterEach(() => vi.restoreAllMocks());

describe("composed remote command execution", () => {
	it("returns native stdout and stderr separately", async () => {
		expect(await executeRemoteCommand(target, "printf 'hello'; printf 'warning' >&2")).toEqual({
			stdout: "hello",
			stderr: "warning",
			exitCode: 0,
		});
	});
	it("interrupts excessive output instead of silently truncating it", async () => {
		await expect(executeRemoteCommand(target, "printf '1234'", { maxBytes: 3 })).rejects.toThrow("output limit");
	});
	it("surfaces remote command failures without replaying", async () => {
		await expect(executeRemoteCommand(target, "printf 'failed-command' >&2; exit 7")).rejects.toThrow(
			"failed-command",
		);
	});
	it("rejects pre-aborted commands before execution", async () => {
		await expect(executeRemoteCommand(target, "exit 0", { signal: AbortSignal.abort() })).rejects.toThrow();
	});
});
