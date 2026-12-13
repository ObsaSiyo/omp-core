import { expect, it } from "bun:test";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runBun } from "./helpers/Ucodingagen30";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const cliEntry = path.join(repoRoot, "packages/coding-agent/src/cli.ts");

it("prints the OMP license with the CLI and native addon notices on the exact top-level flag path", async () => {
	const [{ exitCode, stdout, stderr }, license, cliNotices, nativeNotices] = await Promise.all([
		runBun([cliEntry, "--license"], repoRoot),
		Bun.file(path.join(repoRoot, "packages/coding-agent/LICENSE")).text(),
		Bun.file(path.join(repoRoot, "packages/coding-agent/THIRD-PARTY-NOTICES.txt")).text(),
		Bun.file(fileURLToPath(import.meta.resolve("@oh-my-pi/pi-natives/THIRD-PARTY-NOTICES.txt"))).text(),
	]);

	expect(exitCode).toBe(0);
	expect(stderr).toBe("");
	const sections = [license, cliNotices, nativeNotices].map(text => text.trimEnd());
	expect(stdout).toBe(`OMP License and Third-Party Notices\n\n${sections.join("\n\n")}\n`);
});
