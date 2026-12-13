import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

type Sample = {
	submittedAt: number;
	finalizedAt: number;
	partialAt?: number;
	requestAt?: number;
	firstTextAt?: number;
};

export default function voiceLatency(pi: ExtensionAPI) {
	const samples: Sample[] = [];
	let active: Sample | undefined;
	let unsubscribe: (() => void) | undefined;

	pi.registerCommand("voice-latency", {
		description: "Measure local /live voice-to-model latency without recording speech or text",
		handler: async (args, ctx) => {
			const action = args.trim();
			let content: string;
			if (action === "on") {
				const sessionId = ctx.sessionManager.getSessionId();
				unsubscribe ??= pi.events.on("omp:local-live-timing", data => {
					if (!data || typeof data !== "object" || !("sessionId" in data) || data.sessionId !== sessionId) return;
					if (!("phase" in data) || !("submittedAt" in data) || typeof data.submittedAt !== "number") return;
					if (data.phase === "submitted" && "finalizedAt" in data && typeof data.finalizedAt === "number") {
						active = {
							submittedAt: data.submittedAt,
							finalizedAt: data.finalizedAt,
							partialAt: "partialAt" in data && typeof data.partialAt === "number" ? data.partialAt : undefined,
						};
					} else if (data.phase === "settled" && active?.submittedAt === data.submittedAt) {
						if ("firstTextAt" in data && typeof data.firstTextAt === "number") {
							active.firstTextAt = data.firstTextAt;
						}
						if (samples.length === 10) samples.shift();
						samples.push(active);
						active = undefined;
					}
				});
				content = "Voice latency timing on. Say a short prompt while local /live is idle, then run /voice-latency.";
			} else if (action === "off") {
				unsubscribe?.();
				unsubscribe = undefined;
				active = undefined;
				content = "Voice latency timing off.";
			} else if (!action || action === "status") {
				const elapsed = (start?: number, end?: number) =>
					start === undefined || end === undefined ? "not observed" : `${Math.round(end - start)} ms`;
				const lines = samples.map((sample, index) => [
					`${index + 1}. Last transcript update → final: ${elapsed(sample.partialAt, sample.finalizedAt)}`,
					`final → submit: ${elapsed(sample.finalizedAt, sample.submittedAt)}`,
					`submit → provider request hook: ${elapsed(sample.submittedAt, sample.requestAt)}`,
					`request hook → first streamed text: ${elapsed(sample.requestAt, sample.firstTextAt)}`,
				].join(" · "));
				content = [`Voice latency timing ${unsubscribe ? "on" : "off"}${active ? " (sample in progress)" : ""}.`,
					...(lines.length ? lines : ["No completed local voice samples."])].join("\n");
			} else {
				content = "Usage: /voice-latency [on|off|status]";
			}
			pi.sendMessage({ customType: "local.voice-latency", content, display: true, excludeFromContext: true }, {
				triggerTurn: false,
			});
		},
	});

	pi.on("before_provider_request", () => {
		if (active) active.requestAt ??= performance.now();
	});
	const reset = () => {
		unsubscribe?.();
		unsubscribe = undefined;
		active = undefined;
		samples.length = 0;
	};
	pi.on("session_switch", reset);
	pi.on("session_clear", reset);
	pi.on("session_shutdown", reset);
}
