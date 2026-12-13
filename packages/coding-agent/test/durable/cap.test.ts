import { afterEach, beforeEach, describe, expect, it } from "./host-setup";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	createBotEnvelope,
	DEFAULT_BOT_CAP_USD,
	migrateBotEnvelopes,
} from "@oh-my-pi/pi-durable/features/budget-control/cap";
import { botPolicy } from "@oh-my-pi/pi-durable/contracts/types";
import { openBotStore } from "@oh-my-pi/pi-durable/lib/store";

let tmp: string;
beforeEach(async () => {
	tmp = await fs.mkdtemp(path.join(os.tmpdir(), "omp-cap-"));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe("per-bot cap", () => {
	it("migrates bots without an envelope onto $10 ones, once, leaving linked bots alone", async () => {
		const store = openBotStore(path.join(tmp, "bots"));
		await store.create({ name: "old", role: "r", cwd: tmp });
		await store.create({ name: "own", role: "r", cwd: tmp, workflowId: "custom" });
		const dir = path.join(tmp, "budgets");
		expect(await migrateBotEnvelopes(store, dir)).toEqual(["old"]);
		expect((await store.get("old"))?.workflowId).toBe("bot-old");
		expect((await store.get("own"))?.workflowId).toBe("custom");
		const envelope = JSON.parse(await Bun.file(path.join(dir, "bot-old.json")).text());
		expect(envelope).toMatchObject({ ceiling: DEFAULT_BOT_CAP_USD, unit: "usd", status: "active" });
		expect(await migrateBotEnvelopes(store, dir)).toEqual([]);
	});

	it("re-owns an envelope its own interrupted migration made, but not a foreign one", async () => {
		const store = openBotStore(path.join(tmp, "bots"));
		const dir = path.join(tmp, "budgets");
		const mine = await store.create({ name: "mine", role: "r", cwd: tmp });
		await store.create({ name: "other", role: "r", cwd: tmp });
		const stranger = await store.create({ name: "stranger", role: "r", cwd: tmp });
		// Migration made `bot-mine` then failed before linking it; `bot-other` was made for another bot id.
		await createBotEnvelope(mine, "bot-mine", DEFAULT_BOT_CAP_USD, dir);
		await createBotEnvelope(stranger, "bot-other", DEFAULT_BOT_CAP_USD, dir);
		await migrateBotEnvelopes(store, dir);
		expect((await store.get("mine"))?.ownedEnvelope).toBe("bot-mine");
		expect((await store.get("other"))?.workflowId).toBe("bot-other");
		expect((await store.get("other"))?.ownedEnvelope).toBeUndefined();
	});

	it("treats a record without a policy as frugal", () => {
		expect(botPolicy({})).toBe("frugal");
		expect(botPolicy({ policy: "standard" })).toBe("standard");
	});
});
