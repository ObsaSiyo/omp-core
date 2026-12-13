import type { BotEventType, BotId } from "@oh-my-pi/pi-durable/contracts/types";

export interface DurableStoreHost {
	budgetsDir(): string;
	botObservationJournalDir(): string;
	appendObservationEvent(sessionId: string, type: BotEventType, data: Record<string, unknown>, ids: { botId: BotId }, options: { dir: string; now?: () => number; maxJournalBytes?: number }): void;
	readObservationEvents(options: { dir: string; botId: BotId; limit?: number }): Array<{ at: number; sequence: number; sessionId: string; type: string; data?: unknown; ids?: { botId?: BotId } }>;
}

let installed: DurableStoreHost | undefined;
export function configureDurableStoreHost(host: DurableStoreHost): void { installed = host; }
export function durableStoreHost(): DurableStoreHost {
	if (!installed) throw new Error("Durable store host is not configured");
	return installed;
}
