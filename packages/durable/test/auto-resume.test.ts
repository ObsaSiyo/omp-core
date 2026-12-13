import { expect, it } from "bun:test";
import { planAutomaticContinuation } from "../src/features/continuation/auto-resume";

const base = {
	status: "incomplete",
	open: ["finish fixture"],
	hasDurableTasks: true,
	blocked: false,
	botState: "idle" as const,
	toolMix: { todo: 1 },
	resumeDepth: 0,
	wakeId: "wake-initial",
	requestId: "owner-1",
	now: 42,
};
const NO_PROGRESS = "automatic continuation made no progress: the resumed run completed none of its open todos";
const LIMIT = "automatic continuation limit reached";
const UNSAFE = "unsafe tool effects need reconciliation before automatic continuation";

it("binds safe continuation to a named bounded follow-up wake", () => {
	expect(planAutomaticContinuation(base).wake).toMatchObject({
		dueAt: 42,
		source: { kind: "goal", ref: "wake-initial" },
		priority: "resume",
		requestId: "owner-1:auto-resume-1",
		resumeDepth: 1,
	});
});

it("queues three automatic resumes and stops the fourth chain link at the depth boundary", () => {
	for (const depth of [0, 1, 2]) {
		expect(planAutomaticContinuation({ ...base, resumeDepth: depth }).wake).toMatchObject({
			requestId: `owner-1:auto-resume-${depth + 1}`,
			resumeDepth: depth + 1,
		});
	}
	for (const depth of [3, 4])
		expect(planAutomaticContinuation({ ...base, resumeDepth: depth })).toEqual({ reason: LIMIT });
});

it("allows the first resume without progress evidence, and never calls it stalled", () => {
	// No evidence at all: only the depth limit bounds the chain.
	expect(planAutomaticContinuation({ ...base, resumeDepth: 2 }).wake?.resumeDepth).toBe(3);
	// An empty carried set has nothing to measure against.
	expect(
		planAutomaticContinuation({
			...base,
			resumeDepth: 2,
			progress: { carried: [], unfinished: ["finish fixture"] },
		}).wake?.resumeDepth,
	).toBe(3);
	// A run that is not itself an automatic resume has no earlier resume to have failed.
	const stalledEvidence = { carried: ["finish fixture"], unfinished: ["finish fixture"] };
	expect(planAutomaticContinuation({ ...base, progress: stalledEvidence }).wake?.resumeDepth).toBe(1);
});

it("stops a resumed run that completed none of the todos it inherited", () => {
	expect(
		planAutomaticContinuation({
			...base,
			resumeDepth: 1,
			progress: { carried: ["finish fixture"], unfinished: ["finish fixture"] },
		}),
	).toEqual({ reason: NO_PROGRESS });
	// Extra todos appearing alongside an untouched one do not count as progress.
	expect(
		planAutomaticContinuation({
			...base,
			open: ["finish fixture", "added later"],
			resumeDepth: 2,
			progress: { carried: ["finish fixture", "second"], unfinished: ["second", "finish fixture", "added later"] },
		}),
	).toEqual({ reason: NO_PROGRESS });
});

it("keeps resuming while each resumed run completes at least one inherited todo", () => {
	const plan = planAutomaticContinuation({
		...base,
		open: ["second"],
		resumeDepth: 1,
		progress: { carried: ["finish fixture", "second"], unfinished: ["second"] },
	});
	expect(plan.reason).toBeUndefined();
	expect(plan.wake).toMatchObject({ requestId: "owner-1:auto-resume-2", resumeDepth: 2 });
	// Progress still never lifts the depth limit.
	expect(
		planAutomaticContinuation({
			...base,
			open: ["second"],
			resumeDepth: 3,
			progress: { carried: ["finish fixture", "second"], unfinished: ["second"] },
		}),
	).toEqual({ reason: LIMIT });
});

it("does not automatically replay unsafe, blocked, or owner-held work", () => {
	expect(planAutomaticContinuation({ ...base, toolMix: { bash: 1 } })).toEqual({ reason: UNSAFE });
	// Effects need reconciliation whether or not the resumed run made progress.
	for (const progress of [
		{ carried: ["finish fixture"], unfinished: ["finish fixture"] },
		{ carried: ["finish fixture"], unfinished: [] },
	])
		expect(planAutomaticContinuation({ ...base, resumeDepth: 1, toolMix: { edit: 1, read: 2 }, progress })).toEqual({
			reason: UNSAFE,
		});
	expect(planAutomaticContinuation({ ...base, blocked: true })).toEqual({});
	expect(planAutomaticContinuation({ ...base, botState: "waiting_approval" })).toEqual({});
	expect(planAutomaticContinuation({ ...base, botState: "paused" })).toEqual({});
	expect(planAutomaticContinuation({ ...base, hasDurableTasks: false })).toEqual({});
	expect(planAutomaticContinuation({ ...base, status: "completed" })).toEqual({});
	expect(planAutomaticContinuation({ ...base, open: [] })).toEqual({});
});

it("resumes a run that used no tools at all", () => {
	expect(planAutomaticContinuation({ ...base, toolMix: {} }).wake).toMatchObject({ resumeDepth: 1 });
});
