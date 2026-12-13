import type { BotState } from "@oh-my-pi/pi-durable/contracts/types";
import type { EnqueueInput } from "../../lib/wakes";

const MAX_AUTO_RESUMES = 3;
/** Only tools without externally observable effects permit unattended replay. */
const SAFE_RESUME_TOOLS: Record<string, true> = {
	read: true,
	grep: true,
	glob: true,
	lsp: true,
	todo: true,
	web_search: true,
};

/** Host-observed evidence of what a run did to the todos it inherited from its preceding wake. */
export interface ContinuationProgress {
	/** Todos the run inherited unfinished. Empty or absent means there is nothing to measure against. */
	carried: readonly string[];
	/** Todos still unfinished when the run ended; explicitly completed todos are absent. */
	unfinished: readonly string[];
}

/** True when the run inherited unfinished todos and completed none of them. */
function stalled(progress: ContinuationProgress): boolean {
	if (!progress.carried.length) return false;
	const unfinished = new Set(progress.unfinished);
	return progress.carried.every(item => unfinished.has(item));
}

/**
 * Decide whether an incomplete run queues its own follow-up wake.
 * Without `progress` only the depth limit bounds the chain; the first resume (`resumeDepth` 0)
 * never claims "no progress" because no automatic resume has run yet.
 */
export function planAutomaticContinuation(input: {
	status: string;
	open?: readonly string[];
	hasDurableTasks: boolean;
	blocked: boolean;
	botState?: BotState;
	toolMix: Readonly<Record<string, number>>;
	resumeDepth: number;
	progress?: ContinuationProgress;
	wakeId: string;
	requestId: string;
	now: number;
}): { reason?: string; wake?: EnqueueInput } {
	if (
		input.status !== "incomplete" ||
		!input.open?.length ||
		!input.hasDurableTasks ||
		input.blocked ||
		input.botState === "paused" ||
		input.botState === "waiting_approval"
	)
		return {};
	if (Object.keys(input.toolMix).some(name => SAFE_RESUME_TOOLS[name] !== true))
		return { reason: "unsafe tool effects need reconciliation before automatic continuation" };
	// A run that is itself an automatic resume and closed none of the todos it inherited gains nothing from another.
	if (input.resumeDepth > 0 && input.progress && stalled(input.progress))
		return { reason: "automatic continuation made no progress: the resumed run completed none of its open todos" };
	if (input.resumeDepth >= MAX_AUTO_RESUMES) return { reason: "automatic continuation limit reached" };
	return {
		wake: {
			dueAt: input.now,
			source: { kind: "goal", ref: input.wakeId },
			priority: "resume",
			requestId: `${input.requestId}:auto-resume-${input.resumeDepth + 1}`,
			resumeDepth: input.resumeDepth + 1,
			prompt: `Continue open work from durable history: ${input.open.join("; ")}. Reconcile artifacts before repeating any effect.`,
		},
	};
}
