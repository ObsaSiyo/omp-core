/**
 * Bot workspaces: an isolated working tree per bot behind {@link WorkspaceAdapter}.
 * The default adapter is a git worktree on branch `bot/<name>`.
 */
import * as path from "node:path";
import { $ } from "bun";

export interface WorkspaceCreateInput {
	botId: string;
	name: string;
	/** Source git repository. */
	repo: string;
	/** Where the working tree goes. */
	dir: string;
}

export interface WorkspaceAdapter {
	kind: string;
	create(input: WorkspaceCreateInput): Promise<{ cwd: string }>;
	remove(input: { cwd: string; repo: string }): Promise<void>;
}

export const gitWorktreeAdapter: WorkspaceAdapter = {
	kind: "git-worktree",
	async create({ name, repo, dir }) {
		const cwd = path.resolve(dir);
		const branch = `bot/${name}`;
		const existing = await $`git -C ${repo} show-ref --verify --quiet ${`refs/heads/${branch}`}`.quiet().nothrow();
		if (existing.exitCode === 0) {
			await $`git -C ${repo} worktree add -q ${cwd} ${branch}`.quiet();
		} else if (existing.exitCode === 1) {
			await $`git -C ${repo} worktree add -q -b ${branch} ${cwd}`.quiet();
		} else {
			throw new Error(`Cannot inspect bot branch in ${repo}: ${existing.stderr.toString()}`);
		}
		return { cwd };
	},
	async remove({ cwd, repo }) {
		if (!repo) throw new Error("Removing a bot workspace requires its owner repository");
		await $`git -C ${repo} worktree remove --force ${cwd}`.quiet();
	},
};
