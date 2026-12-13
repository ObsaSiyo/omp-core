import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { SSHWorkerClient } from "../../dist/client.js";
import { quotePosixArgument } from "../../utils/shell-quote.ts";
import { quotePowerShellLiteral } from "../../utils/powershell-quote.ts";
import { buildPowerShellCommand } from "../../utils/powershell-command.ts";

const host = process.env.AGENT_SSH_TEST_HOST;
const windows = process.env.AGENT_SSH_TEST_PLATFORM === "windows";
test(
	"standalone shell edits and SFTP streams preserve data and clean owned fixtures",
	{ skip: !host, timeout: 60000 },
	async () => {
		const client = new SSHWorkerClient();
		const local = await fs.mkdtemp(path.join(os.tmpdir(), "agent-ssh-live-"));
		let remote;
		const call = (op, params) =>
			client.call(op, { host, timeoutMs: 15000, ...params }, { cwd: local, timeoutMs: 15000 });
		try {
			const home = await call("home", {});
			const base = home.path.replaceAll("\\", "/");
			remote = `${/^[A-Za-z]:/.test(base) ? "/" : ""}${base.replace(/\/$/, "")}/agent-ssh-${randomUUID()}`;
			const native = windows ? remote.slice(1) : remote;
			await call("exec", {
				command: windows
					? buildPowerShellCommand(`[IO.Directory]::CreateDirectory(${quotePowerShellLiteral(native)}) | Out-Null`)
					: `mkdir -- ${quotePosixArgument(native)}`,
			});
			const file = `${remote}/text`;
			await call("write", { path: file, content: "héllo😀" });
			const original = await call("read", { path: file });
			assert.equal(original.content, "héllo😀");
			await call("edit", { path: file, checksum: original.checksum, content: "after", atomic: true });
			await assert.rejects(call("edit", { path: file, checksum: original.checksum, content: "stale" }));
			assert.equal((await call("read", { path: file })).content, "after");
			const bytes = Buffer.alloc(8192);
			for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
			await fs.writeFile(path.join(local, "source"), bytes);
			await call("upload", { path: `${remote}/binary`, localPath: "source" });
			const downloaded = await call("download", { path: `${remote}/binary`, localPath: "download" });
			assert.equal(downloaded.bytesWritten, bytes.length);
			assert.deepEqual(await fs.readFile(path.join(local, "download")), bytes);
			await assert.rejects(call("download", { path: `${remote}/missing`, localPath: "download" }));
			assert.deepEqual(await fs.readFile(path.join(local, "download")), bytes);
			assert.deepEqual((await fs.readdir(local)).sort(), ["download", "source"]);
		} finally {
			try {
				if (remote) {
					const native = windows ? remote.slice(1) : remote;
					await call("exec", {
						command: windows
							? buildPowerShellCommand(
									`if ([IO.Directory]::Exists(${quotePowerShellLiteral(native)})) { [IO.Directory]::Delete(${quotePowerShellLiteral(native)}, $true) }`,
								)
							: `rm -rf -- ${quotePosixArgument(native)}`,
					});
				}
			} finally {
				await client.close();
				await fs.rm(local, { recursive: true, force: true });
			}
		}
	},
);
