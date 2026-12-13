import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { TempDir } from "@oh-my-pi/pi-utils";
import { addSSHHost, readSSHConfigFile, removeSSHHost } from "../../index";

describe("SSH host configuration", () => {
	let dir: TempDir;
	let config: string;
	beforeEach(() => {
		dir = TempDir.createSync("omp-ssh-config-");
		config = dir.join("nested", "ssh.json");
	});
	afterEach(async () => {
		await dir.remove();
	});

	it("persists additions and removals without losing other hosts or config fields", async () => {
		await addSSHHost(config, "first", { host: "one", username: "user", port: 2222 });
		const initial = await readSSHConfigFile(config);
		await fs.writeFile(config, JSON.stringify({ ...initial, metadata: "preserve" }));
		await addSSHHost(config, "second", { host: "two", compat: false });
		await removeSSHHost(config, "first");
		expect(await readSSHConfigFile(config)).toEqual({
			metadata: "preserve",
			hosts: { second: { host: "two", compat: false } },
		});
	});

	it("rejects duplicate names and unknown removals without modifying the config", async () => {
		await addSSHHost(config, "existing", { host: "one" });
		const before = await fs.readFile(config, "utf8");
		await expect(addSSHHost(config, "existing", { host: "two" })).rejects.toThrow(/already exists/);
		await expect(removeSSHHost(config, "absent")).rejects.toThrow(/not found/);
		expect(await fs.readFile(config, "utf8")).toBe(before);
	});

	it("does not overwrite malformed JSON when adding a host", async () => {
		config = dir.join("ssh.json");
		await fs.writeFile(config, "{broken");
		await expect(addSSHHost(config, "host", { host: "remote" })).rejects.toThrow(/Failed to parse/);
		expect(await fs.readFile(config, "utf8")).toBe("{broken");
		await fs.writeFile(config, '{"hosts":{}}');
		await addSSHHost(config, "recovered", { host: "remote" });
		expect(await readSSHConfigFile(config)).toEqual({ hosts: { recovered: { host: "remote" } } });
	});

	it.each(["", "../escape", "has space"])("rejects invalid host name %j before creating files", async name => {
		await expect(addSSHHost(config, name, { host: "remote" })).rejects.toThrow(/Host name/);
		expect(await fs.readdir(dir.path())).toEqual([]);
	});
});
