import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { memoryContext } from "../src/features/memory";
import type { BotId } from "@oh-my-pi/pi-durable/contracts/types";

describe("memory context", () => {
	let root: string | undefined;
	afterEach(() => {
		if (root) fs.rmSync(root, { recursive: true, force: true });
		root = undefined;
	});

	it("never exceeds its requested character budget, including the header", async () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "durable-memory-"));
		const botId = "bot-memory" as BotId;
		const botDir = path.join(root, botId);
		fs.mkdirSync(botDir);
		fs.writeFileSync(
			path.join(botDir, "memory.json"),
			JSON.stringify({
				entries: [
					{
						id: "note-1",
						kind: "note",
						text: "remember this",
						source: { kind: "run" },
						createdAt: 1,
						updatedAt: 1,
					},
				],
			}),
		);

		expect(await memoryContext(botId, { root, maxChars: 8 })).toHaveLength(8);
		expect(await memoryContext(botId, { root, maxChars: 0 })).toBe("");
	});
});
