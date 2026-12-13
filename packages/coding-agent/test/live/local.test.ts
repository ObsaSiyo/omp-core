import { afterEach, describe, expect, test, vi } from "bun:test";
import { setImmediate } from "node:timers/promises";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { LiveSessionControllerOptions } from "@oh-my-pi/pi-coding-agent/live/controller";
import {
	LocalLiveSessionController,
	type LocalLiveCapture,
	type LocalLiveSessionDependencies,
	type LocalLiveSpeaker,
	summarizeLocalReply,
} from "@oh-my-pi/pi-coding-agent/live/local";
import type { SttCallbacks, SttState, SttTarget } from "@oh-my-pi/pi-coding-agent/stt";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { EventBus } from "@oh-my-pi/pi-coding-agent/utils/event-bus";
import voiceLatency from "../../examples/extensions/voice-latency";

const controllers: LocalLiveSessionController[] = [];
afterEach(async () => {
	await Promise.all(controllers.splice(0).map(controller => controller.stop()));
});

// Yield one event-loop turn so the resolved fake capture/prompt/playback chains drain; no elapsed-time assumption.
const settle = setImmediate;

class FakeCapture implements LocalLiveCapture {
	state: SttState = "idle";
	starts = 0;
	stops = 0;
	startFailure: Error | undefined;
	#target: SttTarget | undefined;
	#callbacks: SttCallbacks | undefined;
	#startGate = Promise.resolve();
	#stopGate = Promise.resolve();

	setStartGate(gate: Promise<void>): void {
		this.#startGate = gate;
	}
	setStopGate(gate: Promise<void>): void {
		this.#stopGate = gate;
	}

	async start(target: SttTarget, callbacks: SttCallbacks): Promise<void> {
		this.starts += 1;
		if (this.startFailure) throw this.startFailure;
		await this.#startGate;
		this.#target = target;
		this.#callbacks = callbacks;
		this.state = "recording";
		callbacks.onStateChange("recording");
	}

	async stop(): Promise<void> {
		this.stops += 1;
		this.state = "transcribing";
		await this.#stopGate;
		this.state = "idle";
	}

	dispose(): void {
		this.state = "idle";
	}

	emitPartial(text: string): void {
		this.#target?.setVolatileText(text);
	}

	emitSegment(text: string): void {
		this.#callbacks?.onSegment?.(text);
	}
}

class FakeSpeaker implements LocalLiveSpeaker {
	speaks: string[] = [];
	voices: Array<string | undefined> = [];
	#idle = Promise.resolve();

	setIdle(gate: Promise<void>): void {
		this.#idle = gate;
	}

	setModelSource(): void {}

	speakLocal(text: string, voice?: string): void {
		this.speaks.push(text);
		this.voices.push(voice);
	}

	idle(): Promise<void> {
		return this.#idle;
	}

	clear = vi.fn(() => {});
}

type TestSession = AgentSession & { emit(event: AgentSessionEvent): void };

function fakeSession(
	options: {
		isStreaming?: boolean;
		hasPendingWake?: boolean;
		prompt?: (text: string) => Promise<boolean>;
		waitForIdle?: () => Promise<void>;
		messages?: AgentMessage[];
		extensionEvents?: EventBus;
	} = {},
): TestSession {
	const settings = Settings.isolated({ "speech.enabled": false });
	const listeners = new Set<(event: AgentSessionEvent) => void>();
	return {
		settings,
		modelRegistry: { getAvailable: () => [] },
		model: undefined,
		isStreaming: options.isStreaming ?? false,
		hasPendingWake: options.hasPendingWake ?? false,
		sessionId: "local-live-test",
		extensionEvents: options.extensionEvents,
		subscribe: (listener: (event: AgentSessionEvent) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		waitForIdle: options.waitForIdle ?? (async () => {}),
		prompt: options.prompt ?? (async () => true),
		agent: { state: { messages: options.messages ?? [] } },
		emit: (event: AgentSessionEvent) => {
			for (const listener of listeners) listener(event);
		},
	} as unknown as TestSession;
}

function controllerHarness(
	session: AgentSession = fakeSession(),
	onTranscript: LiveSessionControllerOptions["callbacks"]["onTranscript"] = () => {},
): {
	controller: LocalLiveSessionController;
	capture: FakeCapture;
	speaker: FakeSpeaker;
	phases: string[];
	terminal: Array<Error | undefined>;
} {
	const capture = new FakeCapture();
	const speaker = new FakeSpeaker();
	const phases: string[] = [];
	const terminal: Array<Error | undefined> = [];
	const options: LiveSessionControllerOptions = {
		session,
		extractAssistantText: message =>
			message.content
				.filter(content => content.type === "text")
				.map(content => content.text)
				.join(" "),
		callbacks: {
			onPhase: phase => phases.push(phase),
			onLevels: () => {},
			onTranscript,
			onTerminal: error => terminal.push(error),
		},
	};
	const dependencies: LocalLiveSessionDependencies = {
		createCapture: () => capture,
		createSpeaker: () => speaker,
		validateModels: false,
	};
	const controller = new LocalLiveSessionController(options, dependencies);
	controllers.push(controller);
	return { controller, capture, speaker, phases, terminal };
}

describe("local live reply summary", () => {
	test("speaks the first useful sentence and drops code-heavy detail", () => {
		expect(
			summarizeLocalReply(
				"Implemented the fix.\n\n```ts\nconst internalDetail = true;\n```\nThe full implementation is in the transcript.",
			),
		).toBe("Implemented the fix.");
	});

	test("bounds a long unpunctuated reply for speech", () => {
		const summary = summarizeLocalReply("A ".repeat(300));
		expect(summary.length).toBeLessThanOrEqual(240);
		expect(summary.length).toBeGreaterThan(0);
		expect(summary.endsWith(" ")).toBe(false);
	});
});

test("local live rejects caller-owned SDP instead of selecting a remote transport", () => {
	expect(
		() => new LocalLiveSessionController({ sdpOffer: "offer" } as unknown as LiveSessionControllerOptions),
	).toThrow("does not support sdpOffer");
});

test("submits finalized phrases automatically and treats send as ordinary speech", async () => {
	const prompt = vi.fn(async (_text: string, _options?: { streamingBehavior: "steer" }) => true);
	const onTranscript = vi.fn<LiveSessionControllerOptions["callbacks"]["onTranscript"]>();
	const h = controllerHarness(fakeSession({ prompt }), onTranscript);
	await h.controller.start();
	h.capture.emitPartial("Send");
	expect(onTranscript).toHaveBeenLastCalledWith({ role: "user", turn: 1, text: "Send", final: false });
	expect(prompt).not.toHaveBeenCalled();
	h.capture.emitSegment("Send!");
	expect(onTranscript).toHaveBeenLastCalledWith({ role: "user", turn: 1, text: "Send!", final: true });
	await settle();
	h.capture.emitSegment("Please check it first.");
	expect(prompt.mock.calls).toEqual([
		["Send!", { streamingBehavior: "steer" }],
		["Please check it first.", { streamingBehavior: "steer" }],
	]);
});

test("voice latency reports only timing and does not reuse a prior segment's partial", async () => {
	const bus = new EventBus();
	const reports: string[] = [];
	let beforeRequest: (() => void) | undefined;
	let command!: Parameters<ExtensionAPI["registerCommand"]>[1]["handler"];
	const session = fakeSession({
		extensionEvents: bus,
		prompt: async (): Promise<boolean> => {
			beforeRequest?.();
			session.emit({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "private reply" },
			} as AgentSessionEvent);
			return true;
		},
	});
	voiceLatency({
		events: bus,
		registerCommand: (_name, entry) => {
			command = entry.handler;
		},
		on: (name: string, callback: () => void) => {
			if (name === "before_provider_request") beforeRequest = callback;
		},
		sendMessage: (message: { content: string }) => {
			reports.push(message.content);
		},
	} as ExtensionAPI);
	const ctx = { sessionManager: { getSessionId: () => session.sessionId } } as Parameters<typeof command>[1];
	const h = controllerHarness(session);
	await command("on", ctx);
	await h.controller.start();
	h.capture.emitPartial("private");
	h.capture.emitSegment("private transcript");
	await settle();
	h.capture.emitSegment("next private transcript");
	await settle();
	await command("status", ctx);
	const report = reports.at(-1);
	expect(report).toMatch(/1\. Last transcript update → final: \d+ ms/);
	expect(report).toMatch(/2\. Last transcript update → final: not observed/);
	expect(report).toMatch(/request hook → first streamed text: \d+ ms/);
	expect(report).not.toContain("private");
	await command("off", ctx);
	h.capture.emitSegment("unmeasured");
	await settle();
	await command("status", ctx);
	expect(reports.at(-1)).not.toContain("3. Last transcript");
});

describe("local live lifecycle", () => {
	test("releases resources when stopped while capture starts", async () => {
		const h = controllerHarness();
		const startGate = Promise.withResolvers<void>();
		h.capture.setStartGate(startGate.promise);
		const starting = h.controller.start();
		await Promise.resolve();
		const stopping = h.controller.stop();
		startGate.resolve();
		await stopping;
		await starting.then(
			() => {
				throw new Error("expected startup to reject after stop");
			},
			error => expect(error.message).toContain("stopped while starting"),
		);
		expect(h.terminal).toHaveLength(1);
	});
	test("serializes mute and unmute while capture is still starting", async () => {
		const h = controllerHarness();
		const startGate = Promise.withResolvers<void>();
		h.capture.setStartGate(startGate.promise);
		const starting = h.controller.start();
		await Promise.resolve();
		h.controller.toggleMute();
		h.controller.toggleMute();
		h.controller.toggleMute();
		h.controller.toggleMute();
		startGate.resolve();
		await starting;
		await settle();
		expect(h.capture.starts).toBe(2);
		expect(h.capture.stops).toBe(1);
	});

	test("does not submit a stale segment from capture shutdown", async () => {
		const prompt = vi.fn(async () => true);
		const h = controllerHarness(fakeSession({ prompt }));
		const flush = Promise.withResolvers<void>();
		h.capture.setStopGate(flush.promise);
		await h.controller.start();
		h.capture.emitPartial("unfinished speech");
		const stopping = h.controller.stop();
		h.capture.emitSegment("stale transcript");
		flush.resolve();
		await stopping;
		expect(prompt).not.toHaveBeenCalled();
		expect(h.terminal).toHaveLength(1);
	});

	test("does not submit a segment finalized after microphone mute", async () => {
		const prompt = vi.fn(async () => true);
		const h = controllerHarness(fakeSession({ prompt }));
		const flush = Promise.withResolvers<void>();
		h.capture.setStopGate(flush.promise);
		await h.controller.start();
		h.capture.emitPartial("unfinished speech");
		h.controller.toggleMute();
		h.capture.emitSegment("muted transcript");
		flush.resolve();
		await settle();
		expect(prompt).not.toHaveBeenCalled();
	});

	test("does not speak or resume listening after stop during the prompt", async () => {
		const prompt = Promise.withResolvers<boolean>();
		const h = controllerHarness(fakeSession({ prompt: () => prompt.promise }));
		await h.controller.start();
		h.capture.emitSegment("stop me");
		await settle();
		await h.controller.stop();
		prompt.resolve(true);
		await settle();
		expect(h.speaker.speaks).toHaveLength(0);
		expect(h.capture.starts).toBe(1);
	});

	test("keeps one capture open after a local spoken summary", async () => {
		const h = controllerHarness(
			fakeSession({
				messages: [{ role: "assistant", content: [{ type: "text", text: "Done." }] } as AgentMessage],
			}),
		);
		await h.controller.start();
		h.capture.emitSegment("summarize this");
		await settle();
		expect(h.speaker.speaks).toEqual(["Done."]);
		expect(h.capture.starts).toBe(1);
	});
	test("does not double-speak or restart capture for a voice-owned agent lifecycle", async () => {
		const session = fakeSession({
			prompt: async () => {
				session.emit({ type: "agent_start" });
				session.emit({
					type: "agent_end",
					messages: [{ role: "assistant", content: [{ type: "text", text: "Voice turn done." }] } as AgentMessage],
				});
				return true;
			},
		});
		const h = controllerHarness(session);
		await h.controller.start();
		h.capture.emitSegment("say this");
		await settle();
		expect(h.speaker.speaks).toEqual(["Voice turn done."]);
		expect(h.capture.starts).toBe(1);
		expect(h.capture.stops).toBe(0);
	});

	test("steers a typed turn with each completed spoken phrase", async () => {
		const prompt = vi.fn(async (_text: string, _options?: { streamingBehavior: "steer" }) => true);
		const session = fakeSession({ prompt });
		const h = controllerHarness(session);
		await h.controller.start();
		session.emit({ type: "agent_start" });
		h.capture.emitSegment("also explain the change");
		h.capture.emitSegment("include the test result");
		expect(prompt.mock.calls).toEqual([
			["also explain the change", { streamingBehavior: "steer" }],
			["include the test result", { streamingBehavior: "steer" }],
		]);
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "Done." }] } as AgentMessage],
		});
		await settle();
		expect(h.speaker.speaks).toEqual(["Done."]);
		expect(h.capture.state).toBe("recording");
	});

	test("waits for capture startup before speaking an external turn", async () => {
		const session = fakeSession();
		const h = controllerHarness(session);
		const startGate = Promise.withResolvers<void>();
		h.capture.setStartGate(startGate.promise);
		const starting = h.controller.start();
		await Promise.resolve();
		session.emit({ type: "agent_start" });
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "Startup turn done." }] } as AgentMessage],
		});
		await settle();
		expect(h.speaker.speaks).toEqual([]);
		startGate.resolve();
		await starting;
		await settle();
		expect(h.speaker.speaks).toEqual(["Startup turn done."]);
		expect(h.capture.starts).toBe(1);
	});

	test("serializes replies from separate turns without stopping capture", async () => {
		const session = fakeSession();
		const h = controllerHarness(session);
		const playback = Promise.withResolvers<void>();
		h.speaker.setIdle(playback.promise);
		await h.controller.start();
		session.emit({ type: "agent_start" });
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "First turn." }] } as AgentMessage],
		});
		await settle();
		expect(h.speaker.speaks).toEqual(["First turn."]);
		session.emit({ type: "agent_start" });
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "Second turn." }] } as AgentMessage],
		});
		await settle();
		expect(h.speaker.speaks).toEqual(["First turn."]);
		expect(h.capture.starts).toBe(1);
		playback.resolve();
		await settle();
		expect(h.speaker.speaks).toEqual(["First turn.", "Second turn."]);
		expect(h.capture.stops).toBe(0);
	});
	test("keeps speaking status when a later turn has no speakable reply", async () => {
		const session = fakeSession();
		const h = controllerHarness(session);
		const playback = Promise.withResolvers<void>();
		h.speaker.setIdle(playback.promise);
		await h.controller.start();
		session.emit({ type: "agent_start" });
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "First turn." }] } as AgentMessage],
		});
		await settle();
		session.emit({ type: "agent_start" });
		session.emit({ type: "agent_end", messages: [] });
		await settle();
		expect(h.speaker.speaks).toEqual(["First turn."]);
		expect(h.controller.phase).toBe("speaking");
		playback.resolve();
		await settle();
		expect(h.controller.phase).toBe("listening");
	});

	test("steers a voice-started turn and waits for the new reply before speaking", async () => {
		const first = Promise.withResolvers<boolean>();
		const correction = Promise.withResolvers<boolean>();
		const prompt = vi.fn((text: string) => (text === "first request" ? first.promise : correction.promise));
		const session = fakeSession({ prompt });
		const h = controllerHarness(session);
		await h.controller.start();
		h.capture.emitSegment("first request");
		session.emit({ type: "agent_start" });
		h.capture.emitSegment("actually do this");
		expect(prompt).toHaveBeenLastCalledWith("actually do this", { streamingBehavior: "steer" });
		first.resolve(true);
		await settle();
		expect(h.speaker.speaks).toEqual([]);
		expect(h.capture.state).toBe("recording");
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "Correction applied." }] } as AgentMessage],
		});
		correction.resolve(true);
		await settle();
		expect(h.speaker.speaks).toEqual(["Correction applied."]);
		expect(h.capture.state).toBe("recording");
	});
	test("rejects startup while the normal session is busy", async () => {
		const h = controllerHarness(fakeSession({ isStreaming: true }));
		const start = h.controller.start();
		await start.then(
			() => {
				throw new Error("expected startup to reject");
			},
			error => expect(error.message).toContain("session is busy"),
		);
		expect(h.capture.starts).toBe(0);
	});

	test("terminates with the capture error instead of staying falsely active", async () => {
		const h = controllerHarness();
		h.capture.startFailure = new Error("microphone unavailable");
		const start = h.controller.start();
		await start.then(
			() => {
				throw new Error("expected startup to reject");
			},
			error => expect(error.message).toContain("microphone unavailable"),
		);
		expect(h.phases).toContain("error");
		expect(h.terminal).toHaveLength(1);
	});

	test("resumes listening when a reply contains only code", async () => {
		const h = controllerHarness(
			fakeSession({
				messages: [
					{
						role: "assistant",
						content: [{ type: "text", text: "```ts\nconst result = 1;\n```" }],
					} as AgentMessage,
				],
			}),
		);
		await h.controller.start();
		h.capture.emitSegment("show the code");
		await settle();
		expect(h.speaker.speaks).toEqual([]);
		expect(h.capture.starts).toBe(1);
		expect(h.capture.state).toBe("recording");
	});

	test("cuts off playback on a partial and submits the interruption when finalized", async () => {
		const prompt = vi.fn(async (_text: string, _options?: { streamingBehavior: "steer" }) => {
			session.emit({ type: "agent_start" });
			session.emit({
				type: "agent_end",
				messages: [{ role: "assistant", content: [{ type: "text", text: "Got it." }] } as AgentMessage],
			});
			return true;
		});
		const session = fakeSession({ prompt });
		const h = controllerHarness(session);
		const playback = Promise.withResolvers<void>();
		h.speaker.setIdle(playback.promise);
		h.speaker.clear.mockImplementationOnce(() => playback.resolve());
		await h.controller.start();
		session.emit({ type: "agent_start" });
		session.emit({
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "Original reply." }] } as AgentMessage],
		});
		await settle();
		expect(h.speaker.speaks).toEqual(["Original reply."]);
		expect(h.capture.state).toBe("recording");
		h.capture.emitPartial("Actually");
		expect(h.speaker.clear).toHaveBeenCalledTimes(1);
		expect(prompt).not.toHaveBeenCalled();
		h.capture.emitSegment("Actually, do this instead.");
		await settle();
		expect(prompt.mock.calls).toEqual([["Actually, do this instead.", { streamingBehavior: "steer" }]]);
		expect(h.speaker.speaks).toEqual(["Original reply.", "Got it."]);
		expect(h.capture.stops).toBe(0);
	});

	test("does not drop speech if a normal turn starts during capture", async () => {
		const prompt = vi.fn(async (_text: string, _options?: { streamingBehavior: "steer" }) => true);
		const session = fakeSession({ prompt });
		const h = controllerHarness(session);
		await h.controller.start();
		Object.defineProperty(session, "isStreaming", { value: true });
		h.capture.emitSegment("also explain the change");
		await settle();
		expect(prompt).toHaveBeenCalledWith("also explain the change", { streamingBehavior: "steer" });
	});
});
