import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { TempDir } from "@oh-my-pi/pi-utils";
import { addSSHHost, readSSHConfigFile, removeSSHHost, writeSSHConfigFile } from "../../index";

describe("SSH configuration persistence", () => {
	it("preserves simultaneous additions and removals", async () => {
		using dir = TempDir.createSync("ssh-config-concurrent-");
		const file = dir.join("ssh.json");
		await addSSHHost(file, "old", { host: "old" });
		await Promise.all([
			removeSSHHost(file, "old"),
			...Array.from({ length: 4 }, (_, i) => addSSHHost(file, `host${i}`, { host: `remote${i}` })),
		]);
		expect(await readSSHConfigFile(file)).toEqual({
			hosts: {
				host0: { host: "remote0" },
				host1: { host: "remote1" },
				host2: { host: "remote2" },
				host3: { host: "remote3" },
			},
		});
		expect((await fs.readdir(dir.path())).filter(name => !name.endsWith(".lock"))).toEqual(["ssh.json"]);
	});

	it("allows exactly one concurrent addition of the same name and releases the failed operation's lock", async () => {
		using dir = TempDir.createSync("ssh-config-duplicate-");
		const file = dir.join("ssh.json");
		const results = await Promise.allSettled([
			addSSHHost(file, "same", { host: "one" }),
			addSSHHost(file, "same", { host: "two" }),
		]);
		expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
		const rejected = results.find(result => result.status === "rejected");
		expect(rejected?.status === "rejected" && rejected.reason.message).toContain("already exists");
		const winner = results[0].status === "fulfilled" ? "one" : "two";
		await addSSHHost(file, "next", { host: "three" });
		expect(await readSSHConfigFile(file)).toEqual({ hosts: { same: { host: winner }, next: { host: "three" } } });
	});

	it("does not lose updates made by separate processes", async () => {
		using dir = TempDir.createSync("ssh-config-processes-");
		const file = dir.join("ssh.json");
		const moduleUrl = new URL("../../features/host-config/hosts.ts", import.meta.url).href;
		const workers = Array.from({ length: 3 }, (_, worker) =>
			Bun.spawn(
				[
					process.execPath,
					"--eval",
					`import { addSSHHost } from ${JSON.stringify(moduleUrl)};
			await Promise.all([0, 1].map(i => addSSHHost(${JSON.stringify(file)}, 'worker${worker}-' + i, { host: 'remote' })));`,
				],
				{ stdout: "ignore", stderr: "pipe" },
			),
		);
		const results = await Promise.all(
			workers.map(async worker => ({
				exitCode: await worker.exited,
				stderr: await new Response(worker.stderr).text(),
			})),
		);
		for (const result of results) expect(result).toEqual({ exitCode: 0, stderr: "" });
		expect((await readSSHConfigFile(file)).hosts).toEqual(
			Object.fromEntries(
				Array.from({ length: 6 }, (_, i) => [`worker${Math.floor(i / 2)}-${i % 2}`, { host: "remote" }]),
			),
		);
	});

	it.skipIf(process.platform === "win32")("shares a lock through file and parent-directory symlinks", async () => {
		using dir = TempDir.createSync("ssh-config-alias-");
		const real = dir.join("real");
		const alias = dir.join("alias");
		await fs.mkdir(real);
		await fs.symlink(real, alias);
		const file = `${real}/ssh.json`;
		await Promise.all([
			addSSHHost(file, "first", { host: "one" }),
			addSSHHost(`${alias}/ssh.json`, "second", { host: "two" }),
		]);
		const link = dir.join("linked.json");
		await fs.symlink(file, link);
		await Promise.all([removeSSHHost(file, "first"), addSSHHost(link, "third", { host: "three" })]);
		expect(await readSSHConfigFile(link)).toEqual({ hosts: { second: { host: "two" }, third: { host: "three" } } });
		expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
	});

	it("preserves the destination and cleans temporary files when replacement fails", async () => {
		using dir = TempDir.createSync("ssh-config-failure-");
		const file = dir.join("ssh.json");
		await fs.mkdir(file);
		await fs.writeFile(`${file}/keep`, "original");
		await expect(writeSSHConfigFile(file, { hosts: {} })).rejects.toThrow();
		expect(await fs.readFile(`${file}/keep`, "utf8")).toBe("original");
		expect((await fs.readdir(dir.path())).filter(name => !name.endsWith(".lock"))).toEqual(["ssh.json"]);
		await fs.rm(file, { recursive: true });
		await addSSHHost(file, "recovered", { host: "remote" });
		expect(await readSSHConfigFile(file)).toEqual({ hosts: { recovered: { host: "remote" } } });
	});

	it.skipIf(process.platform === "win32")(
		"restricts configuration permissions when replacing a public file",
		async () => {
			using dir = TempDir.createSync("ssh-config-mode-");
			const file = dir.join("ssh.json");
			await fs.writeFile(file, '{"hosts":{}}');
			await fs.chmod(file, 0o644);
			await addSSHHost(file, "private", { host: "remote" });
			expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
		},
	);
});
