import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import type { LivePhase } from "../modes/view-model/apps/live-visualizer";
import { toError } from "@oh-my-pi/pi-utils";
import type { AgentSessionEvent } from "../session/agent-session-events";
import { STTController, type SttCallbacks, type SttState, type SttTarget } from "../stt";
import { Vocalizer, resolveLocalSpeechModelId, type VocalizerModelSource, vocalizer } from "../tts/vocalizer";
import { SpeakableStream } from "../tts/speakable";
import { LiveSessionController, type LiveSessionControllerOptions } from "./controller";
const MAX_SPOKEN_CHARS = 240;
const TIMING_CHANNEL = "omp:local-live-timing";

/** Select the first useful sentence from a normal assistant reply for local speech. */
export function summarizeLocalReply(reply: string): string {
	const stream = new SpeakableStream();
	const segments = [...stream.push(reply), ...stream.flush()];
	const spoken = segments.join(" ").replace(/\s+/g, " ").trim();
	if (!spoken) return "";
	const boundary = spoken.search(/[.!?…](?=\s|$)/);
	const firstSentence = boundary >= 0 ? spoken.slice(0, boundary + 1) : spoken;
	return firstSentence.slice(0, MAX_SPOKEN_CHARS).trim();
}

export interface LocalLiveCapture {
	readonly state: SttState;
	start(target: SttTarget, callbacks: SttCallbacks): Promise<void>;
	stop(): Promise<void>;
	dispose(): void;
}

export interface LocalLiveSpeaker {
	setModelSource(source: VocalizerModelSource): void;
	speakLocal(text: string, voice?: string): void;
	idle(): Promise<void>;
	clear(): void;
}

export interface LocalLiveSessionDependencies {
	createCapture?(options: LiveSessionControllerOptions): LocalLiveCapture;
	createSpeaker?(): LocalLiveSpeaker;
	/** Interactive hosts can preserve the draft when a spoken user message is delivered. */
	submitPrompt?(text: string): Promise<boolean>;
	/** Test seam; production validates both configured speech roles before capture. */
	validateModels?: boolean;
}

/** Local /live session: local Nemotron STT, normal AgentSession turns, and local Phonon TTS. */
export class LocalLiveSessionController extends LiveSessionController {
	readonly #options: LiveSessionControllerOptions;
	readonly #speaker: LocalLiveSpeaker;
	readonly #createCapture: (options: LiveSessionControllerOptions) => LocalLiveCapture;
	readonly #submitPrompt: (text: string) => Promise<boolean>;
	readonly #validateModels: boolean;
	#stt: LocalLiveCapture | undefined;
	#unsubscribe: (() => void) | undefined;
	#resumeGlobalVocalizer: (() => void) | undefined;
	#captureStart: Promise<void> | undefined;
	#captureStop: Promise<void> | undefined;
	#capturePause: Promise<void> | undefined;
	#captureGeneration = 0;
	#captureAccepting = false;
	#localStarted = false;
	#stopped = false;
	#muted = false;
	#busy = false;
	#voiceTiming: { firstTextAt?: number } | undefined;
	#voiceTurnActive = false;
	#externalTurnActive = false;
	#externalTurnGeneration = 0;
	#externalEndHandled = false;
	readonly #steering = new Set<Promise<boolean>>();
	#speechTail: Promise<void> = Promise.resolve();
	#audible = false;
	#speechGeneration = 0;
	#terminalEmitted = false;
	#turn = 0;
	#phase: LivePhase = "connecting";
	#startFailure: Error | undefined;
	#startingCapture = false;
	#replyFromTurn: string | undefined;
	constructor(options: LiveSessionControllerOptions, dependencies: LocalLiveSessionDependencies = {}) {
		if (options.sdpOffer !== undefined) throw new Error("Local live mode does not support sdpOffer/live_connect");
		super(options);
		this.#options = options;
		this.#speaker = dependencies.createSpeaker?.() ?? new Vocalizer();
		this.#submitPrompt =
			dependencies.submitPrompt ?? (text => options.session.prompt(text, { streamingBehavior: "steer" }));
		this.#validateModels = dependencies.validateModels ?? true;
		this.#createCapture =
			dependencies.createCapture ??
			(localOptions =>
				new STTController({
					settings: localOptions.session.settings,
					registry: localOptions.session.modelRegistry,
					getSessionId: () => localOptions.session.sessionId,
					getSessionProvider: () => localOptions.session.model?.provider,
					localOnly: true,
				}));
	}

	override get phase(): LivePhase {
		return this.#phase;
	}

	override get muted(): boolean {
		return this.#muted;
	}

	override get sdpAnswer(): string | undefined {
		return undefined;
	}

	override async start(): Promise<void> {
		if (this.#stopped) throw new Error("This live session has already stopped");
		if (this.#localStarted) return;
		this.#localStarted = true;
		this.#emitPhase("connecting");
		this.#resumeGlobalVocalizer = vocalizer.suspend();
		try {
			const source: VocalizerModelSource = {
				settings: this.#options.session.settings,
				registry: this.#options.session.modelRegistry,
				getSessionProvider: () => this.#options.session.model?.provider,
				requireLocalSpeech: true,
			};
			if (this.#validateModels) resolveLocalSpeechModelId(source);
			this.#speaker.setModelSource(source);
			if (this.#options.session.isStreaming || this.#options.session.hasPendingWake) {
				throw new Error("Cannot start local live while the session is busy");
			}
			this.#stt = this.#createCapture(this.#options);
			this.#unsubscribe = this.#options.session.subscribe(event => this.#handleSessionEvent(event));
			await this.#listen();
			if (this.#startFailure) throw this.#startFailure;
			if (this.#stopped) throw new Error("The local live session stopped while starting");
		} catch (cause) {
			const error = toError(cause);
			this.#fail(error);
			await this.stop();
			throw error;
		}
	}

	override toggleMute(): void {
		if (this.#stopped) return;
		this.#muted = !this.#muted;
		if (this.#muted) {
			this.#emitPhase("muted");
			void this.#pauseCapture().catch(error => this.#fail(toError(error)));
		} else {
			const capturePause = this.#capturePause;
			const captureStop = this.#captureStop;
			void Promise.all([capturePause ?? Promise.resolve(), captureStop ?? Promise.resolve()])
				.then(() => this.#listen())
				.catch(error => this.#fail(toError(error)));
		}
	}

	override async stop(): Promise<void> {
		if (this.#stopped) return;
		this.#stopped = true;
		this.#captureAccepting = false;
		this.#captureGeneration += 1;
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
		this.#speaker.clear();
		const captureStart = this.#captureStart;
		const capturePause = this.#capturePause;
		const captureStop = this.#captureStop;
		await captureStart?.catch(() => {});
		await capturePause?.catch(() => {});
		await captureStop?.catch(() => {});
		await this.#stopCapture().catch(() => {});
		this.#stt?.dispose();
		this.#stt = undefined;
		this.#resumeGlobalVocalizer?.();
		this.#resumeGlobalVocalizer = undefined;
		this.#emitTerminal();
	}

	async #listen(): Promise<void> {
		const stt = this.#stt;
		if (this.#stopped || this.#muted || this.#capturePause || this.#captureStop || this.#captureStart || !stt) return;
		if (this.#captureAccepting) {
			this.#emitCapturePhase();
			return;
		}
		const generation = ++this.#captureGeneration;
		let lastPartialAt: number | undefined;
		const target: SttTarget = {
			setVolatileText: text => {
				if (generation !== this.#captureGeneration || !this.#captureAccepting || this.#stopped || this.#muted)
					return;
				const partial = text.trim();
				if (partial) {
					lastPartialAt = performance.now();
					this.#interruptPlayback();
				}
				this.#options.callbacks.onTranscript({ role: "user", turn: this.#turn + 1, text: partial, final: false });
			},
			clearVolatileText: () => {},
			commitVolatileText: () => {},
			submit: () => {},
			deleteBeforeCursor: () => {},
		};
		const callbacks: SttCallbacks = {
			manualSubmit: true,
			onLevel: level => {
				if (generation === this.#captureGeneration && this.#captureAccepting && !this.#stopped && !this.#muted)
					this.#options.callbacks.onLevels(level, 0);
			},
			showWarning: message => {
				const error = new Error(message);
				this.#startFailure = error;
				if (!this.#startingCapture) this.#fail(error);
			},
			showStatus: () => {},
			// This capture reports its state through live phases, not a dictation status row.
			clearStatus: () => {},
			onStateChange: state => {
				if (state === "recording" && generation === this.#captureGeneration && !this.#stopped && !this.#muted)
					this.#emitCapturePhase();
			},
			onSegment: text => {
				if (generation !== this.#captureGeneration || !this.#captureAccepting || this.#stopped || this.#muted)
					return;
				const request = text.replace(/\s+/g, " ").trim();
				if (!request) return;
				this.#interruptPlayback();
				const partialAt = lastPartialAt;
				lastPartialAt = undefined;
				const finalizedAt = performance.now();
				this.#turn += 1;
				this.#options.callbacks.onTranscript({ role: "user", turn: this.#turn, text: request, final: true });
				if (this.#busy || this.#externalTurnActive || this.#options.session.isStreaming) {
					this.#steer(request);
				} else {
					void this.#handleSegment(request, finalizedAt, partialAt).catch(error => this.#fail(toError(error)));
				}
			},
		};
		this.#startingCapture = true;
		const captureStart = Promise.resolve().then(() => stt.start(target, callbacks));
		this.#captureStart = captureStart;
		try {
			await captureStart;
		} catch (cause) {
			const error = toError(cause);
			this.#startFailure = error;
			throw error;
		} finally {
			if (this.#captureStart === captureStart) this.#captureStart = undefined;
			this.#startingCapture = false;
		}
		if (this.#stopped || this.#muted || generation !== this.#captureGeneration) {
			await this.#stopCapture();
			return;
		}
		if (this.#startFailure) throw this.#startFailure;
		if (stt.state !== "recording") throw new Error("Local live microphone did not start recording");
		this.#captureAccepting = true;
	}

	#pauseCapture(): Promise<void> {
		this.#captureAccepting = false;
		this.#captureGeneration += 1;
		if (this.#capturePause) return this.#capturePause;
		const captureStart = this.#captureStart;
		const capturePause = captureStart ? captureStart.then(() => this.#stopCapture()) : this.#stopCapture();
		this.#capturePause = capturePause;
		void capturePause.then(
			() => {
				if (this.#capturePause === capturePause) this.#capturePause = undefined;
			},
			() => {
				if (this.#capturePause === capturePause) this.#capturePause = undefined;
			},
		);
		return capturePause;
	}

	#stopCapture(): Promise<void> {
		this.#captureAccepting = false;
		this.#captureGeneration += 1;
		const stt = this.#stt;
		if (!stt || (stt.state !== "recording" && stt.state !== "transcribing")) return Promise.resolve();
		if (!this.#captureStop) {
			const stop = stt.stop();
			const captureStop = stop.finally(() => {
				if (this.#captureStop === captureStop) this.#captureStop = undefined;
			});
			this.#captureStop = captureStop;
		}
		return this.#captureStop;
	}

	#steer(text: string): void {
		const pending = this.#submitPrompt(text);
		this.#steering.add(pending);
		void pending.then(
			() => this.#steering.delete(pending),
			error => {
				this.#steering.delete(pending);
				this.#fail(toError(error));
			},
		);
	}

	async #waitForSteering(): Promise<void> {
		// A spoken correction can still be entering the normal steering queue when a run ends.
		do {
			await Promise.all(this.#steering);
			await this.#options.session.waitForIdle();
		} while (!this.#stopped && this.#steering.size > 0);
	}

	async #handleSegment(request: string, finalizedAt: number, partialAt: number | undefined): Promise<void> {
		const session = this.#options.session;
		const bus = session.extensionEvents;
		const timing: { firstTextAt?: number } | undefined = bus?.hasListeners(TIMING_CHANNEL) ? {} : undefined;
		let submittedAt: number | undefined;
		this.#busy = true;
		this.#emitPhase("working");
		try {
			this.#replyFromTurn = undefined;
			this.#voiceTurnActive = true;
			if (timing) {
				this.#voiceTiming = timing;
				submittedAt = performance.now();
				bus?.emit(TIMING_CHANNEL, {
					phase: "submitted",
					sessionId: session.sessionId,
					partialAt,
					finalizedAt,
					submittedAt,
				});
			}
			const forwarded = await this.#submitPrompt(request);
			if (this.#stopped || this.#muted || (!forwarded && this.#steering.size === 0)) return;
			await this.#waitForSteering();
			this.#voiceTurnActive = false;
			if (this.#stopped || this.#muted) return;
			const reply = this.#replyFromTurn ?? this.#lastAssistantText(this.#options.session.agent.state.messages);
			const summary = summarizeLocalReply(reply);
			if (!summary || this.#stopped || this.#muted) return;
			await this.#speakSummary(summary);
		} catch (cause) {
			if (!this.#stopped) this.#fail(toError(cause));
			return;
		} finally {
			this.#voiceTiming = undefined;
			if (submittedAt !== undefined) {
				bus?.emit(TIMING_CHANNEL, { phase: "settled", sessionId: session.sessionId, submittedAt, ...timing });
			}
			this.#voiceTurnActive = false;
			this.#busy = false;
			if (!this.#externalEndHandled) await this.#listen();
		}
	}

	async #finishExternalTurn(generation: number, replyFromEvent: string): Promise<void> {
		try {
			await this.#waitForSteering();
			if (this.#stopped || generation !== this.#externalTurnGeneration) return;
			const summary = summarizeLocalReply(replyFromEvent);
			if (!summary || this.#muted) {
				await this.#speechTail;
				return;
			}
			await this.#speakSummary(summary);
		} catch (cause) {
			if (!this.#stopped) this.#fail(toError(cause));
		} finally {
			if (generation !== this.#externalTurnGeneration) {
				if (!this.#externalEndHandled) await this.#listen();
			} else {
				this.#externalTurnActive = false;
				this.#externalEndHandled = false;
				if (!this.#stopped && !this.#muted && !this.#busy) await this.#listen();
			}
		}
	}

	#interruptPlayback(): void {
		if (!this.#audible) return;
		this.#audible = false;
		this.#speechGeneration += 1;
		this.#speaker.clear();
		this.#emitPhase("listening");
	}

	async #speakSummary(summary: string): Promise<void> {
		const generation = this.#speechGeneration;
		const previous = this.#speechTail;
		const speech = previous.then(async () => {
			if (generation !== this.#speechGeneration || this.#stopped || this.#muted) return;
			await this.#captureStart;
			try {
				await this.#listen();
				if (this.#stopped || this.#muted) return;
				this.#audible = true;
				this.#emitPhase("speaking");
				this.#speaker.speakLocal(summary, this.#options.voice);
				await this.#speaker.idle();
			} finally {
				this.#audible = false;
			}
		});
		this.#speechTail = speech.catch(() => {});
		await speech;
	}

	#lastAssistantText(messages: readonly AgentMessage[]): string {
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index];
			if (message?.role !== "assistant") continue;
			return this.#options.extractAssistantText(message as AssistantMessage);
		}
		return "";
	}

	#handleSessionEvent(event: AgentSessionEvent): void {
		if (event.type === "message_update") {
			if (this.#voiceTiming && event.assistantMessageEvent.type === "text_delta") {
				this.#voiceTiming.firstTextAt ??= performance.now();
			}
			return;
		}
		if (event.type === "agent_start") {
			if (this.#voiceTurnActive) return;
			if (!this.#externalTurnActive || this.#externalEndHandled) {
				this.#externalTurnActive = true;
				this.#externalTurnGeneration += 1;
				this.#externalEndHandled = false;
				if (!this.#audible) this.#emitPhase(this.#muted ? "muted" : "working");
			}
			return;
		}
		if (event.type === "agent_end") {
			if (this.#voiceTurnActive) {
				this.#replyFromTurn = this.#lastAssistantText(event.messages);
			} else if (this.#externalTurnActive && !this.#externalEndHandled) {
				this.#externalEndHandled = true;
				const replyFromEvent = this.#lastAssistantText(event.messages);
				const generation = this.#externalTurnGeneration;
				void this.#finishExternalTurn(generation, replyFromEvent).catch(error => this.#fail(toError(error)));
			}
			return;
		}
		if (
			event.type === "model_changed" &&
			(this.#busy || this.#externalTurnActive) &&
			this.#options.session.model?.provider === undefined
		) {
			this.#fail(new Error("Local live mode requires a selected session model"));
		}
	}

	#emitCapturePhase(): void {
		if (this.#audible) {
			this.#emitPhase("speaking");
			return;
		}
		this.#emitPhase(
			this.#busy || this.#externalTurnActive || this.#options.session.isStreaming ? "working" : "listening",
		);
	}

	#emitPhase(phase: LivePhase): void {
		if (this.#stopped) return;
		this.#phase = phase;
		this.#options.callbacks.onPhase(phase);
	}
	#emitTerminal(error?: Error): void {
		if (this.#terminalEmitted) return;
		this.#terminalEmitted = true;
		this.#options.callbacks.onTerminal(error);
	}

	#fail(error: Error): void {
		if (this.#stopped) return;
		this.#emitPhase("error");
		this.#emitTerminal(error);
		void this.stop();
	}
}
