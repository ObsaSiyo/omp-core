import { afterEach, describe, expect, it, vi } from "bun:test";
import { ptree } from "@oh-my-pi/pi-utils";
import { AbortError as OperationAbortError } from "@oh-my-pi/pi-utils/abortable";
import { fakeSshTransport } from "../helpers/fake-ssh-transport";
import { quotePosixArgument } from "../../utils/shell-quote";
import * as sshCommand from "../../features/connections/command";
import { probeHostInfo } from "../../features/connections/host-probe";
import { checkProbeConnection, withConnectionErrors } from "../../features/connections/errors";
import { readRemoteFile, SSHConnectionError } from "../..";
import { runSshSync, runSshCaptureSync } from "../../features/connections/process";

const target = { name: "typed-error-fixture", host: "fixture", hostKeyPolicy: "strict" as const };
afterEach(() => vi.restoreAllMocks());

const failures = [
	["Permission denied (publickey).", "authentication"],
	["WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!", "host-key"],
	["Host key verification failed.", "host-key"],
	["connect to host example port 22: Connection refused", "network"],
	["Could not resolve hostname example", "network"],
	["Connection timed out", "timeout"],
	["Unrecognized failure 日本語", "unknown"],
] as const;

describe("SSH connection diagnostics", () => {
	it.each(["direct", "shared-wait"])("classifies %s operation deadline expiry", async mode => {
		const reason = new DOMException("operation deadline expired", "TimeoutError");
		const failure = mode === "direct" ? reason : new OperationAbortError(AbortSignal.abort(reason));
		const operation = withConnectionErrors(async (_target: typeof target) => {
			throw failure;
		});
		const error = await operation(target).catch(error => error);
		expect(error).toBeInstanceOf(SSHConnectionError);
		expect(error).toMatchObject({ kind: "timeout", host: target.name, cause: failure });
	});

	it("preserves a shared-wait cancellation rather than reporting a timeout", async () => {
		const failure = new OperationAbortError(AbortSignal.abort(new Error("user cancelled")));
		const operation = withConnectionErrors(async (_target: typeof target) => {
			throw failure;
		});
		expect(await operation(target).catch(error => error)).toBe(failure);
	});

	it.each(failures)("does not hide a failed probe behind shell fallback: %s", async (stderr, kind) => {
		const cause = new ptree.NonZeroExitError(255, stderr);
		const exec = vi
			.spyOn(ptree, "exec")
			.mockResolvedValue({ exitCode: 255, stderr, stdout: "", ok: false, exitError: cause });
		const error = await probeHostInfo(target).catch(error => error);
		expect(error).toBeInstanceOf(SSHConnectionError);
		expect(error).toMatchObject({ kind, host: target.name, stderr, exitCode: 255, cause });
		expect(exec).toHaveBeenCalledTimes(1);
	});

	it.skipIf(process.platform === "win32").each(failures)(
		"classifies transfer failure without losing stderr: %s",
		async (stderr, kind) => {
			fakeSshTransport(() => "/tmp");
			vi.spyOn(sshCommand, "buildRemoteCommand").mockResolvedValue([
				"--fixture",
				`printf '%s' ${quotePosixArgument(stderr)} >&2; exit 255`,
			]);
			const error = await readRemoteFile(target, "/missing", { maxBytes: 64 }).catch(error => error);
			expect(error).toBeInstanceOf(SSHConnectionError);
			expect(error).toMatchObject({ kind, host: target.name, stderr, exitCode: 255 });
			expect(error.cause).toBeInstanceOf(ptree.NonZeroExitError);
		},
	);

	it.skipIf(process.platform === "win32")("distinguishes a transfer timeout from explicit cancellation", async () => {
		fakeSshTransport(() => "/tmp");
		vi.spyOn(sshCommand, "buildRemoteCommand").mockResolvedValue(["--fixture", "sleep 10"]);
		const timedOut = await readRemoteFile(target, "/file", { maxBytes: 64, timeoutMs: 20 }).catch(error => error);
		expect(timedOut).toBeInstanceOf(SSHConnectionError);
		expect(timedOut.kind).toBe("timeout");
		const cancelled = await readRemoteFile(target, "/file", {
			maxBytes: 64,
			signal: AbortSignal.abort(new Error("user cancelled")),
		}).catch(error => error);
		expect(cancelled).not.toBeInstanceOf(SSHConnectionError);
		expect(cancelled).toBeInstanceOf(Error);
		expect(cancelled.message).toContain("user cancelled");
	});

	it.skipIf(process.platform === "win32")("preserves remote file permission errors as process errors", async () => {
		fakeSshTransport(() => "/tmp");
		vi.spyOn(sshCommand, "buildRemoteCommand").mockResolvedValue([
			"--fixture",
			"printf 'Permission denied to file' >&2; exit 1",
		]);
		const error = await readRemoteFile(target, "/file", { maxBytes: 64 }).catch(error => error);
		expect(error).toBeInstanceOf(ptree.NonZeroExitError);
		expect(error).not.toBeInstanceOf(SSHConnectionError);
		expect(error.stderr).toBe("Permission denied to file");
	});

	it("reports a missing SSH executable without misclassifying a remote file", async () => {
		fakeSshTransport(() => "/tmp");
		const cause = Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" });
		vi.spyOn(ptree, "spawn").mockImplementation(() => {
			throw cause;
		});
		const error = await readRemoteFile(target, "/file", { maxBytes: 64 }).catch(error => error);
		expect(error).toBeInstanceOf(SSHConnectionError);
		expect(error).toMatchObject({ kind: "unavailable", cause });
	});

	it.skipIf(process.platform === "win32")("preserves a remote missing-file result", async () => {
		fakeSshTransport(() => "/tmp");
		vi.spyOn(sshCommand, "buildRemoteCommand").mockResolvedValue(["--fixture", "exit 66"]);
		const error = await readRemoteFile(target, "/file", { maxBytes: 64 }).catch(error => error);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(SSHConnectionError);
		expect(error.code).toBe("ENOENT");
	});

	it("retains helper timeout evidence for connection classification", async () => {
		const cause = new ptree.TimeoutError(20, "partial diagnostic");
		vi.spyOn(ptree, "exec").mockResolvedValue({
			exitCode: null,
			stdout: "",
			stderr: cause.stderr,
			ok: false,
			exitError: cause,
		});
		for (const helper of [runSshSync, runSshCaptureSync]) {
			const result = await helper(["fixture"]);
			expect(result.exitError).toBe(cause);
			try {
				checkProbeConnection(target, result);
				throw new Error("Expected connection failure");
			} catch (error) {
				expect(error).toBeInstanceOf(SSHConnectionError);
				expect(error).toMatchObject({ kind: "timeout", cause, stderr: "partial diagnostic" });
			}
		}
	});
});
