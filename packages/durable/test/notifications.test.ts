import { expect, it } from "bun:test";
import { BotNotifier, type CursorData, type NotifierDeps } from "../src/features/notifications/notifications";
import type { BotEvent, BotRecord } from "../src/contracts/types";

it("retries notices after delivery rejects without poisoning the cursor", async () => {
	const bot = { id: "bot-1", name: "helper", cwd: "/tmp", state: "idle" } as BotRecord;
	const event: BotEvent = {
		botId: bot.id,
		sessionId: bot.id,
		seq: 1,
		ts: 10,
		type: "approval_open",
		data: { title: "Review this" },
	};
	let saved: CursorData = { seqs: { [bot.id]: 0 } };
	let fail = true;
	const delivered: string[][] = [];
	const deps: NotifierDeps = {
		root: "/tmp",
		anyBots: async () => true,
		listBots: async () => [bot],
		readEvents: async () => [event],
		usageCost: () => undefined,
		cursor: {
			load: () => saved,
			save: data => {
				saved = data;
			},
		},
		deliver: batch => {
			delivered.push(batch.map(item => item.text));
			if (fail) {
				fail = false;
				throw new Error("delivery unavailable");
			}
		},
	};
	const notifier = new BotNotifier(deps);

	await expect(notifier.poll()).rejects.toThrow("delivery unavailable");
	const retried = await notifier.poll();

	expect(retried).toHaveLength(1);
	expect(delivered).toHaveLength(2);
	expect(delivered[0]).toEqual(delivered[1]);
	expect(saved.seqs[bot.id]).toBe(1);
});

it("persists the delivered sequence beyond its bounded seen-identity history", async () => {
	const bot = { id: "bot-1", name: "helper", cwd: "/tmp", state: "idle" } as BotRecord;
	const events: BotEvent[] = Array.from({ length: 55 }, (_, index) => ({
		botId: bot.id,
		sessionId: bot.id,
		seq: index + 1,
		ts: index + 1,
		type: "approval_open",
		data: { title: `Review ${index}` },
	}));
	let saved: CursorData = { seqs: { [bot.id]: 0 } };
	let deliveries = 0;
	const deps: NotifierDeps = {
		root: "/tmp",
		anyBots: async () => true,
		listBots: async () => [bot],
		readEvents: async () => events,
		usageCost: () => undefined,
		cursor: {
			load: () => saved,
			save: data => {
				saved = data;
			},
		},
		deliver: () => {
			deliveries++;
		},
	};
	await new BotNotifier(deps).poll();
	expect(saved.seqs[bot.id]).toBe(55);
	expect(await new BotNotifier(deps).poll()).toEqual([]);
	expect(deliveries).toBe(1);
});
