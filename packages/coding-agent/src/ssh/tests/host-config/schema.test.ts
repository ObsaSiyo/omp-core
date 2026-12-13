import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { TempDir } from "@oh-my-pi/pi-utils";
import {
	addSSHHost,
	readSSHConfigFile,
	removeSSHHost,
	writeSSHConfigFile,
	type SSHConfigFile,
	type SSHHostConfig,
} from "../../index";

const invalidConfigs: unknown[] = [
	null,
	[],
	{ hosts: [] },
	{ hosts: { bad: {} } },
	{ hosts: { bad: { host: " " } } },
	{ hosts: { bad: { host: "remote", port: "22" } } },
	{ hosts: { bad: { host: "remote", port: 0 } } },
	{ hosts: { bad: { host: "remote", port: 65536 } } },
	{ hosts: { bad: { host: "remote", port: 22.5 } } },
	{ hosts: { bad: { host: "remote", compat: "false" } } },
	{ hosts: { bad: { host: "remote", username: 5 } } },
	{ hosts: { "bad name": { host: "remote" } } },
	JSON.parse('{"hosts":{"__proto__":{"host":"remote"}}}'),
	JSON.parse('{"hosts":{"bad":{"host":"remote","__proto__":{}}}}'),
	JSON.parse('{"hosts":{},"__proto__":{}}'),
];

describe("SSH configuration schema boundaries", () => {
	it.each(invalidConfigs.map(value => [value]))(
		"rejects malformed configuration without overwriting it: %j",
		async value => {
			using dir = TempDir.createSync("ssh-schema-read-");
			const file = dir.join("ssh.json");
			const raw = JSON.stringify(value);
			await fs.writeFile(file, raw);
			await expect(readSSHConfigFile(file)).rejects.toThrow();
			await expect(addSSHHost(file, "new", { host: "remote" })).rejects.toThrow();
			expect(await fs.readFile(file, "utf8")).toBe(raw);
		},
	);

	it.each(invalidConfigs.map(value => [value]))(
		"rejects invalid replacement before changing a valid file: %j",
		async value => {
			using dir = TempDir.createSync("ssh-schema-write-");
			const file = dir.join("ssh.json");
			await fs.writeFile(file, '{"hosts":{"original":{"host":"keep"}}}');
			const before = await fs.readFile(file, "utf8");
			await expect(writeSSHConfigFile(file, value as SSHConfigFile)).rejects.toThrow();
			expect(await fs.readFile(file, "utf8")).toBe(before);
			expect(await fs.readdir(dir.path())).toEqual(["ssh.json"]);
		},
	);

	it("preserves extension metadata, Unicode and valid port boundaries during edits", async () => {
		using dir = TempDir.createSync("ssh-schema-metadata-");
		const file = dir.join("ssh.json");
		const original = {
			metadata: { owner: "日本語", enabled: false },
			hosts: { first: { host: "remote", port: 1, compat: false, extension: { tags: ["keep"] } } },
		};
		await writeSSHConfigFile(file, original);
		await addSSHHost(file, "second", { host: "other", port: 65535, description: "保存", custom: [1, 2] });
		expect((await readSSHConfigFile(file)).hosts?.second).toEqual({
			host: "other",
			port: 65535,
			description: "保存",
			custom: [1, 2],
		});
		await removeSSHHost(file, "second");
		expect(await readSSHConfigFile(file)).toEqual(original);
	});

	it.each([{ host: "remote", compat: "false" }, { host: "remote", port: 0 }, { host: "" }])(
		"rejects invalid additions before creating directories: %j",
		async host => {
			using dir = TempDir.createSync("ssh-schema-add-");
			await expect(addSSHHost(dir.join("nested", "ssh.json"), "host", host as SSHHostConfig)).rejects.toThrow();
			expect(await fs.readdir(dir.path())).toEqual([]);
		},
	);

	it("distinguishes actual hosts from inherited object properties", async () => {
		using dir = TempDir.createSync("ssh-schema-own-");
		const file = dir.join("ssh.json");
		await writeSSHConfigFile(file, { hosts: {} });
		await expect(removeSSHHost(file, "constructor")).rejects.toThrow(/not found/);
		await addSSHHost(file, "constructor", { host: "remote" });
		expect(Object.getOwnPropertyDescriptor((await readSSHConfigFile(file)).hosts!, "constructor")?.value).toEqual({
			host: "remote",
		});
		await removeSSHHost(file, "constructor");
		expect(await readSSHConfigFile(file)).toEqual({ hosts: {} });
		await expect(addSSHHost(file, "__proto__", { host: "remote" })).rejects.toThrow(/Host name/);
	});
});
