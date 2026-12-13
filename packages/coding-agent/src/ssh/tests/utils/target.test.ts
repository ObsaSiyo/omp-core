import { describe, expect, it } from "bun:test";
import { buildRemoteCommand, buildSshTarget } from "../../index";

describe("buildSshTarget argument-injection guard", () => {
	it.each([
		[undefined, "-host"],
		["-user", "host"],
	])("rejects option-like destinations (%s, %s)", (user, host) => {
		expect(() => buildSshTarget(user, host)).toThrow(/must not begin with/);
	});

	it("includes the username only when supplied", () => {
		expect(buildSshTarget("user", "host")).toBe("user@host");
		expect(buildSshTarget(undefined, "host")).toBe("host");
	});

	it("rejects a dash-leading host through the real buildRemoteCommand path", async () => {
		await expect(buildRemoteCommand({ name: "x", host: "-oProxyCommand=x" }, "cat")).rejects.toThrow(
			/must not begin with/,
		);
	});
});
