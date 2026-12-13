import { createHash } from "node:crypto";

/** A probe must report the same process generation and cumulative crash-log count on every sample. */
export interface CrashSample {
	target: string;
	generation: string;
	crashes: number;
}

export interface CrashProbeDeps {
	now(): number;
	wait(ms: number): Promise<void>;
	probe(command: string): Promise<CrashSample>;
}

function validSample(value: unknown): CrashSample {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Target probe did not return a crash-aware JSON sample");
	const sample = value as Record<string, unknown>;
	if (
		typeof sample.target !== "string" ||
		!sample.target.trim() ||
		sample.target.length > 200 ||
		typeof sample.generation !== "string" ||
		!sample.generation.trim() ||
		sample.generation.length > 200 ||
		typeof sample.crashes !== "number" ||
		!Number.isSafeInteger(sample.crashes) ||
		sample.crashes < 0
	)
		throw new Error("Target probe needs target, process generation and cumulative crash count");
	return { target: sample.target, generation: sample.generation, crashes: sample.crashes };
}

/** The host owns the receipt; a healthy replacement process cannot erase an observed crash. */
export async function verifyCrashTarget(
	command: string,
	windowMs: number,
	deps: CrashProbeDeps,
	intervalMs = 10_000,
): Promise<{
	checks: number;
	observedMs: number;
	startedAt: number;
	endedAt: number;
	target: string;
	generation: string;
	crashBaseline: number;
	probeSha256: string;
}> {
	if (!command.trim()) throw new Error("Target verification needs a probe command");
	if (!Number.isSafeInteger(windowMs) || windowMs <= 0 || !Number.isSafeInteger(intervalMs) || intervalMs <= 0)
		throw new Error("Target verification durations must be positive integer milliseconds");
	const startedAt = deps.now();
	let baseline: CrashSample | undefined;
	let checks = 0;
	for (;;) {
		const sample = validSample(await deps.probe(command));
		if (
			baseline &&
			(sample.target !== baseline.target ||
				sample.generation !== baseline.generation ||
				sample.crashes !== baseline.crashes)
		)
			throw new Error(`Target changed or crashed after ${checks} passing checks`);
		baseline ??= sample;
		checks++;
		const endedAt = deps.now();
		const observedMs = Math.max(0, endedAt - startedAt);
		if (observedMs >= windowMs)
			return {
				checks,
				observedMs,
				startedAt,
				endedAt,
				target: baseline.target,
				generation: baseline.generation,
				crashBaseline: baseline.crashes,
				probeSha256: createHash("sha256").update(command).digest("hex"),
			};
		await deps.wait(Math.min(intervalMs, windowMs - observedMs));
	}
}

/** A shell probe's exit code is not enough: capture a bounded structured sample. */
export async function shellCrashProbe(command: string): Promise<CrashSample> {
	const child = Bun.spawn(["sh", "-c", command], { stdout: "pipe", stderr: "ignore" });
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		const output = await Promise.race([
			(async () => {
				const decoder = new TextDecoder();
				let output = "";
				for await (const chunk of child.stdout) {
					if (output.length + chunk.byteLength > 4096) {
						child.kill();
						throw new Error("Target probe output exceeds 4096 bytes");
					}
					output += decoder.decode(chunk, { stream: true });
				}
				if ((await child.exited) !== 0) throw new Error("Target probe command failed or timed out");
				return output + decoder.decode();
			})(),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => {
					child.kill();
					reject(new Error("Target probe command failed or timed out"));
				}, 10_000);
			}),
		]);
		let parsed: unknown;
		try {
			parsed = JSON.parse(output);
		} catch {
			throw new Error("Target probe must print crash-aware JSON");
		}
		return validSample(parsed);
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

/** A failed or hanging probe never contributes to a crash-free receipt. */
export async function shellTargetProbe(command: string, cwd?: string): Promise<boolean> {
	const child = Bun.spawn(["sh", "-c", command], { cwd, stdout: "ignore", stderr: "ignore" });
	let timedOut = false;
	const timer = setTimeout(() => { timedOut = true; child.kill(); }, 10_000);
	try {
		return (await child.exited) === 0 && !timedOut;
	} finally {
		clearTimeout(timer);
	}
}
