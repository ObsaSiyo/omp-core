import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { configureDurableFeatureHost, type DurableFeatureHost } from "../src/features/host";
import { createAdapterHandler, tokensFile } from "../src/features/transport/http-adapter";

let root: string;
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "transport-"));
	configureDurableFeatureHost({ redactPayload: (value: unknown) => value } as DurableFeatureHost);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("HTTP adapter authentication", () => {
	it("rejects malformed stored token hashes without crashing requests", async () => {
		fs.writeFileSync(
			tokensFile(root),
			JSON.stringify([{ label: "broken", hash: "bad", bots: ["*"], ops: ["list"], createdAt: 0 }]),
		);
		const handler = createAdapterHandler({
			botsRoot: root,
			getBot: async () => undefined,
			listBots: async () => [],
			status: async () => null,
			enqueueWake: () => {
				throw new Error("unused");
			},
			pending: async () => [],
			decide: async () => {
				throw new Error("unused");
			},
			fireWebhook: () => undefined,
			now: () => 0,
		});
		const response = await handler(
			new Request("http://localhost/bots", { headers: { authorization: "Bearer arbitrary" } }),
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "invalid token" });
	});
});
