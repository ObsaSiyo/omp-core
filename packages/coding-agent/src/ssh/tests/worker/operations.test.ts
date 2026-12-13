import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runSSHOperation as runOperation } from "../..";
import { fakeSshTransport } from "../helpers/fake-ssh-transport";
let directory: string;
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "agent-ssh-worker-"));
	fakeSshTransport(() => directory);
});
afterEach(async () => {
	vi.restoreAllMocks();
	await fs.rm(directory, { recursive: true, force: true });
});
const signal = () => new AbortController().signal;
const progress = () => {};

it("preserves BOM and truncates a partial UTF-8 suffix without fabricating a checksum", async () => {
	const file = path.join(directory, "text");
	await fs.writeFile(file, "\uFEFFa😀");
	const result = (await runOperation(
		"read",
		{ host: "fixture", path: file, maxBytes: 6 },
		directory,
		signal(),
		progress,
	)) as { content: string; truncated: boolean; checksum?: string };
	expect(result.content).toBe("\uFEFFa");
	expect(result.truncated).toBe(true);
	expect(result.checksum).toBeUndefined();
});

it("guards a complete read against intervening writes", async () => {
	const file = path.join(directory, "text");
	await fs.writeFile(file, "before");
	const result = (await runOperation("read", { host: "fixture", path: file }, directory, signal(), progress)) as {
		checksum: string;
	};
	await runOperation(
		"edit",
		{ host: "fixture", path: file, content: "after", checksum: result.checksum },
		directory,
		signal(),
		progress,
	);
	expect(await fs.readFile(file, "utf8")).toBe("after");
	await expect(
		runOperation(
			"edit",
			{ host: "fixture", path: file, content: "stale", checksum: result.checksum },
			directory,
			signal(),
			progress,
		),
	).rejects.toThrow();
	expect(await fs.readFile(file, "utf8")).toBe("after");
});
