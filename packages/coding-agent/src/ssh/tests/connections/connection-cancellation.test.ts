import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import { ptree, TempDir } from "@oh-my-pi/pi-utils";
import { AbortError } from "@oh-my-pi/pi-utils/abortable";
import { buildRemoteCommand, closeConnection, ensureConnection, ensureHostInfo, type SSHConnectionTarget } from "../..";
import { spawnSshCommand } from "../../features/connections/transport";
import { recoverConnection } from "../../features/connections/lifecycle";

type Stage = "G" | "check" | "master" | "probe" | "stop";

let stateDir: TempDir;
let fakeSsh: string;
const created: string[] = [];

/**
 * Fake `ssh` keyed by destination (`fx-*`). Every call is logged. A stage with a `hang-<stage>-<host>` marker
 * records its pid and blocks until `release-<host>` exists, so a test can cancel it mid-flight; otherwise `-G`
 * reports the user's ControlPath only for hosts with a `config-` marker, `-O check` succeeds only while a
 * `master-` marker exists (`-M` creates it, `-O stop` removes it), and remote commands run locally.
 */
const FAKE_SSH = `#!/usr/bin/env bash
dir="__DIR__"
host=""
for a in "$@"; do case "$a" in fx-*) host="$a"; break;; esac; done
echo "$*" >> "$dir/calls.log"
case " $* " in
	*" -G "*) stage=G ;;
	*" -O check "*) stage=check ;;
	*" -O stop "*) stage=stop ;;
	*" -M "*) stage=master ;;
	*) stage=probe ;;
esac
if [ -f "$dir/hang-$stage-$host" ]; then
	echo $$ >> "$dir/pid-$stage-$host"
	while [ ! -f "$dir/release-$host" ]; do sleep 0.02; done
fi
case "$stage" in
	G) if [ -f "$dir/config-$host" ]; then echo "controlpath /tmp/fx-user-master.sock"; fi; exit 0 ;;
	check) if [ -f "$dir/master-$host" ]; then exit 0; fi; exit 255 ;;
	stop) rm -f "$dir/master-$host"; exit 0 ;;
	master) touch "$dir/master-$host"; exit 0 ;;
esac
exec bash -c "\${!#}"
`;

const reason = new Error("user cancelled");

function fixture(kind: string): SSHConnectionTarget {
	const name = `fx-${kind}-${crypto.randomUUID().slice(0, 8)}`;
	created.push(name);
	return { name, host: name, hostKeyPolicy: "accept-new" };
}

async function mark(file: string): Promise<void> {
	await Bun.write(stateDir.join(file), "");
}

/** Make `stage` of `host` hang until {@link release}; `master` pre-creates a master so `-O check` passes. */
async function prepare(host: SSHConnectionTarget, options: { hang?: Stage; master?: boolean; config?: boolean }) {
	if (options.hang) await mark(`hang-${options.hang}-${host.name}`);
	if (options.master) await mark(`master-${host.name}`);
	if (options.config) await mark(`config-${host.name}`);
}

function release(host: SSHConnectionTarget): Promise<void> {
	return mark(`release-${host.name}`);
}

/**
 * Poll a real condition (a fake-ssh state file, a child's exit) until it holds. The child processes expose no
 * completion event to await here, and fake timers cannot advance them; the deadline only bounds a failing run.
 */
async function waitUntil(label: string, condition: () => boolean | Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await Bun.sleep(10);
	}
}

/** Pid of the first fake-ssh process that reached the hanging `stage` for `host`. */
async function hungPid(stage: Stage, host: SSHConnectionTarget): Promise<number> {
	const path = stateDir.join(`pid-${stage}-${host.name}`);
	await waitUntil(`${stage} to hang`, async () => {
		const file = Bun.file(path);
		return (await file.exists()) && (await file.text()).includes("\n");
	});
	return Number((await Bun.file(path).text()).split("\n")[0]);
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function calls(host: SSHConnectionTarget): Promise<string[]> {
	const log = await Bun.file(stateDir.join("calls.log")).text();
	return log.split("\n").filter(call => call.includes(` ${host.name}`));
}

function count(log: string[], needle: string): number {
	return log.filter(call => call.includes(needle)).length;
}

beforeAll(async () => {
	stateDir = TempDir.createSync("omp-ssh-cancel-");
	fakeSsh = stateDir.join("ssh");
	await fs.writeFile(fakeSsh, FAKE_SSH.replace("__DIR__", stateDir.path()), { mode: 0o755 });
});

afterAll(async () => {
	await stateDir.remove();
});

beforeEach(async () => {
	await Bun.write(stateDir.join("calls.log"), "");
	const realExec = ptree.exec;
	vi.spyOn(ptree, "exec").mockImplementation((cmd, options) =>
		realExec(cmd[0] === "ssh" ? [fakeSsh, ...cmd.slice(1)] : cmd, options),
	);
});

afterEach(async () => {
	// Unblock anything a failed test left hanging, then drop persisted host info and masters (still via the fake).
	for (const name of created.splice(0)) {
		await mark(`release-${name}`);
		await closeConnection(name);
	}
	vi.restoreAllMocks();
});

describe.skipIf(process.platform === "win32")("SSH setup cancellation", () => {
	type Operation = (host: SSHConnectionTarget, signal: AbortSignal) => Promise<unknown>;
	const operations: Array<[string, Operation]> = [
		["ensureConnection", (host, signal) => ensureConnection(host, { signal })],
		["ensureHostInfo", (host, signal) => ensureHostInfo(host, { signal })],
		["buildRemoteCommand", (host, signal) => buildRemoteCommand(host, "true", { signal })],
		["spawnSshCommand", (host, signal) => spawnSshCommand(host, "true", { signal })],
	];
	it.each(operations)("%s launches nothing for an already-cancelled caller", async (_name, operation) => {
		const host = fixture("pre");
		const error = await operation(host, AbortSignal.abort(reason)).catch(error => error);
		expect(error).toBeInstanceOf(AbortError);
		expect((error as AbortError).cause).toBe(reason);
		expect(await calls(host)).toEqual([]);
	});

	it.each(["signal", "timeout"] as const)(
		"stops a hung probe on %s, caches nothing, and a later call succeeds",
		async cancellation => {
			const host = fixture(`probe-${cancellation}`);
			await prepare(host, { hang: "probe", master: true });
			const controller = new AbortController();
			const options = cancellation === "signal" ? { signal: controller.signal } : { timeoutMs: 800 };
			const pending = ensureHostInfo(host, options);
			const pid = await hungPid("probe", host);
			if (cancellation === "signal") controller.abort(reason);

			const error = await pending.catch(error => error);
			expect(error).toBeInstanceOf(AbortError);
			if (cancellation === "signal") expect(error.cause).toBe(reason);
			else expect(error.cause.name).toBe("TimeoutError");
			await waitUntil("the probe to be killed", () => !alive(pid));

			await release(host);
			const info = await ensureHostInfo(host);
			expect(info.transferShell).toBe("sh");
		},
	);

	it("lets the remaining waiter finish the shared setup when one of two cancels", async () => {
		const host = fixture("one-of-two");
		await prepare(host, { hang: "probe", master: true });
		const leaving = new AbortController();
		const first = ensureConnection(host, { signal: leaving.signal });
		const second = ensureConnection(host);
		await hungPid("probe", host);

		leaving.abort(reason);
		const error = await first.catch(error => error);
		expect(error).toBeInstanceOf(AbortError);
		expect(error.cause).toBe(reason);
		// The hung probe was not killed with the departing waiter: the remaining one still gets its result.

		await release(host);
		await second;
		const log = await calls(host);
		expect(count(log, "-O check")).toBe(1);
		expect(count(log, "PI_HOST_PROBE=")).toBe(1);
	});

	it("stops the setup and an interrupted master when every waiter cancels, then runs a clean retry", async () => {
		const host = fixture("all-leave");
		await prepare(host, { hang: "master" });
		const [a, b] = [new AbortController(), new AbortController()];
		const first = ensureConnection(host, { signal: a.signal });
		const second = ensureConnection(host, { signal: b.signal });
		const pid = await hungPid("master", host);

		a.abort(reason);
		expect(await first.catch(error => error)).toBeInstanceOf(AbortError);
		// One waiter remains, so the master start is still running until the last one leaves.

		b.abort(reason);
		const error = await second.catch(error => error);
		expect(error).toBeInstanceOf(AbortError);
		expect(error.cause).toBe(reason);

		// The retry queues behind the cancelled setup's teardown instead of racing it.
		await rm(`hang-master-${host.name}`);
		await ensureConnection(host);
		expect(alive(pid)).toBe(false);
		const log = await calls(host);
		expect(count(log, "-M -N -f")).toBe(2);
		// ssh may have daemonized the interrupted master just before it died, so it is stopped.
		expect(count(log, "-O stop")).toBe(1);
	});

	it("does not turn a cancelled ssh -G lookup into omp's ControlPath or remember it", async () => {
		const host = fixture("lookup");
		await prepare(host, { hang: "G", config: true });
		const controller = new AbortController();
		const pending = buildRemoteCommand(host, "true", { signal: controller.signal });
		const pid = await hungPid("G", host);

		controller.abort(reason);
		const error = await pending.catch(error => error);
		expect(error).toBeInstanceOf(AbortError);
		expect(error.cause).toBe(reason);
		await waitUntil("the lookup to be killed", () => !alive(pid));

		await release(host);
		const args = await buildRemoteCommand(host, "true");
		// The user's configured socket is honored; a swallowed cancellation would have answered "omp".
		expect(args.some(arg => arg.startsWith("ControlPath="))).toBe(false);
	});

	it("bounds the command build with the transfer deadline", async () => {
		const host = fixture("transfer");
		await prepare(host, { hang: "G" });
		const started = Date.now();
		const error = await spawnSshCommand(host, "true", { timeoutMs: 200 }).catch(error => error);
		expect(error).toBeInstanceOf(AbortError);
		expect(error.cause.name).toBe("TimeoutError");
		expect(Date.now() - started).toBeLessThan(3_000);
		await waitUntil("the lookup to be killed", async () => !alive(await hungPid("G", host)));
	});
	it("coalesces recovery and keeps new setup behind the old master's shutdown", async () => {
		const host = fixture("recover");
		await ensureConnection(host);
		await prepare(host, { hang: "stop" });
		const first = recoverConnection(host);
		const second = recoverConnection(host);
		await hungPid("stop", host);
		const next = ensureConnection(host);
		await release(host);
		await Promise.all([first, second, next]);
		const log = await calls(host);
		expect(count(log, "-O stop")).toBe(1);
		expect(count(log, "-M -N -f")).toBe(2);
	});
});

async function rm(file: string): Promise<void> {
	await fs.rm(stateDir.join(file), { force: true });
}
