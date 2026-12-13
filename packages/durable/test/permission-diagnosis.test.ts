import { expect, it } from "bun:test";
import { permissionDiagnoses, permissionFailure } from "@oh-my-pi/pi-durable/features/approvals/permission-diagnosis";
import type { BotEvent } from "@oh-my-pi/pi-durable/contracts/types";

const failure = (text: string) => ({ content: [{ type: "text", text }] });

it("distinguishes SSH authentication rejection from unresolved local access without granting permissions", () => {
	expect(permissionFailure(failure("ssh: Permission denied (publickey)."), true)).toEqual({
		gate: "ssh_authentication",
		evidence: "tool output reported SSH authentication rejection",
	});
	expect(permissionFailure(failure("open /private/path: Operation not permitted"), true)).toEqual({
		gate: "local_access_unresolved",
		evidence: "tool reported an access denial; TCC versus filesystem policy is unresolved",
	});
	expect(permissionFailure(failure("EACCES: denied /private/path"), true)?.gate).toBe("local_access_unresolved");
	expect(permissionFailure(failure("Permission denied (publickey)"), false)).toBeUndefined();
	expect(permissionFailure(failure("Host key verification failed"), true)).toBeUndefined();
	expect(permissionFailure(failure("Permission denied"), true)).toBeUndefined();
});

it("reports host probes only for observed tool denials, not an omp approval decision", () => {
	const event = (gate: string): BotEvent => ({
		botId: "b1",
		ts: 42,
		type: "permission_denied",
		data: { gate, tool: "bash", evidence: "observed" },
	});
	expect(permissionDiagnoses([event("omp_approval")])).toEqual([]);
	expect(permissionDiagnoses([event("local_access_unresolved")])).toEqual([
		{
			gate: "local_access_unresolved",
			observedAt: 42,
			tool: "bash",
			evidence: "observed",
			probe: "From the bot's actual macOS process identity, retry the owner-designated file operation; inspect OS privacy consent and filesystem ACLs separately. An omp approval cannot grant either.",
		},
	]);
});
