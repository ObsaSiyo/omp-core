import { expect, it } from "bun:test";
import { shellCrashProbe, shellTargetProbe, verifyCrashTarget } from "../src/features/target-verification/target-verification";

it("checks stable process identity and crash counter across the whole window", async () => {
	let now = 0;
	let checks = 0;
	const result = await verifyCrashTarget(
		"check-target",
		25,
		{
			now: () => now,
			wait: async ms => {
				now += ms;
			},
			probe: async command => {
				expect(command).toBe("check-target");
				checks++;
				return { target: "game", generation: "start-1", crashes: 3 };
			},
		},
		10,
	);
	expect(result).toMatchObject({
		checks: 4,
		observedMs: 25,
		startedAt: 0,
		endedAt: 25,
		target: "game",
		generation: "start-1",
		crashBaseline: 3,
	});
	expect(result.probeSha256).toMatch(/^[a-f0-9]{64}$/);
	expect(checks).toBe(4);
});

it("rejects both a crash between probes and a replacement process", async () => {
	for (const changed of [
		{ generation: "start-2", crashes: 3 },
		{ generation: "start-1", crashes: 4 },
	]) {
		let now = 0;
		await expect(
			verifyCrashTarget(
				"check-target",
				30,
				{
					now: () => now,
					wait: async ms => {
						now += ms;
					},
					probe: async () => ({
						target: "game",
						generation: now < 20 ? "start-1" : changed.generation,
						crashes: now < 20 ? 3 : changed.crashes,
					}),
				},
				10,
			),
		).rejects.toThrow("changed or crashed after 2 passing checks");
	}
});

it("requires structured target identity, not a successful shell exit or text claim", async () => {
	expect(await shellTargetProbe("true")).toBe(true);
	expect(await shellTargetProbe("echo 'TARGET VERIFIED'; false")).toBe(false);
	await expect(shellCrashProbe("true")).rejects.toThrow("crash-aware JSON");
	await expect(shellCrashProbe("echo 'TARGET VERIFIED'; false")).rejects.toThrow("failed");
	expect(await shellCrashProbe('printf \'%s\\n\' \'{"target":"game","generation":"start-1","crashes":3}\'')).toEqual({
		target: "game",
		generation: "start-1",
		crashes: 3,
	});
});
