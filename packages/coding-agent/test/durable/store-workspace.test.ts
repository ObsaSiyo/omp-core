import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { $ } from "bun";
import { gitWorktreeAdapter } from "@oh-my-pi/pi-durable/features/workspace/workspace";

let tmp: string;
let repo: string;
beforeEach(async () => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-ws-")));
	repo = path.join(tmp, "repo");
	fs.mkdirSync(repo);
	await $`git init -q -b main && git -c user.email=a@b -c user.name=t commit -q --allow-empty -m init`.cwd(repo);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("git worktree workspace", () => {
	it("creates a worktree on a bot branch and removes it", async () => {
		const ws = await gitWorktreeAdapter.create({ botId: "bot-abc", name: "alpha", repo, dir: path.join(tmp, "ws") });
		expect(ws.cwd).toBe(path.join(tmp, "ws"));
		expect(fs.existsSync(path.join(ws.cwd, ".git"))).toBe(true);
		const branch = (await $`git branch --show-current`.cwd(ws.cwd).text()).trim();
		expect(branch).toBe("bot/alpha");
		await gitWorktreeAdapter.remove({ cwd: ws.cwd, repo });
		expect(fs.existsSync(ws.cwd)).toBe(false);
		expect(await $`git worktree list`.cwd(repo).text()).not.toContain(ws.cwd);
	});

	it("reattaches a retained bot branch after removing and recreating its workspace", async () => {
		const input = { botId: "bot-abc", name: "alpha", repo, dir: path.join(tmp, "ws") };
		const first = await gitWorktreeAdapter.create(input);
		await $`git -c user.email=a@b -c user.name=t commit -q --allow-empty -m retained`.cwd(first.cwd);
		const commit = (await $`git rev-parse HEAD`.cwd(first.cwd).text()).trim();
		await gitWorktreeAdapter.remove({ cwd: first.cwd, repo });
		const second = await gitWorktreeAdapter.create(input);
		expect((await $`git rev-parse HEAD`.cwd(second.cwd).text()).trim()).toBe(commit);
		expect((await $`git branch --show-current`.cwd(second.cwd).text()).trim()).toBe("bot/alpha");
	});

	it("refuses removal without an owner repository or of the main checkout", async () => {
		await expect(gitWorktreeAdapter.remove({ cwd: repo, repo: undefined as unknown as string })).rejects.toThrow(
			/owner repository/,
		);
		await expect(gitWorktreeAdapter.remove({ cwd: repo, repo })).rejects.toThrow();
		expect(fs.existsSync(path.join(repo, ".git"))).toBe(true);
	});

	it("rejects a non-git source", async () => {
		await expect(
			gitWorktreeAdapter.create({ botId: "bot-abc", name: "alpha", repo: tmp + "/none", dir: path.join(tmp, "ws") }),
		).rejects.toThrow();
	});
});
