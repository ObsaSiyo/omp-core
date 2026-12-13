import type { BotEvent } from "@oh-my-pi/pi-durable/contracts/types";

export type PermissionGate = "ssh_authentication" | "local_access_unresolved";

/** Interpret a failed tool's output without treating an omp confirmation as OS authority. */
export function permissionFailure(
	result: unknown,
	isError: boolean,
): { gate: PermissionGate; evidence: string } | undefined {
	if (!isError || !result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content))
		return undefined;
	const text = result.content
		.filter(
			(part): part is { type: "text"; text: string } =>
				!!part && typeof part === "object" && part.type === "text" && typeof part.text === "string",
		)
		.map(part => part.text)
		.join("\n")
		.slice(0, 4096);
	if (/Permission denied \((?:publickey|password|keyboard-interactive)[^)]*\)/i.test(text))
		return { gate: "ssh_authentication", evidence: "tool output reported SSH authentication rejection" };
	if (/\b(?:EPERM|EACCES|Operation not permitted)\b/i.test(text))
		return {
			gate: "local_access_unresolved",
			evidence: "tool reported an access denial; TCC versus filesystem policy is unresolved",
		};
	return undefined;
}

export interface PermissionDiagnosis {
	gate: PermissionGate;
	observedAt: number;
	tool: string;
	evidence: string;
	probe: string;
}

/** The journal provides observations, not a TCC grant or proof that SSH credentials changed. */
export function permissionDiagnoses(events: readonly BotEvent[]): PermissionDiagnosis[] {
	const diagnoses: PermissionDiagnosis[] = [];
	for (const event of events) {
		if (event.type !== "permission_denied") continue;
		const { gate, tool, evidence } = event.data;
		if (
			(gate !== "ssh_authentication" && gate !== "local_access_unresolved") ||
			typeof tool !== "string" ||
			typeof evidence !== "string"
		)
			continue;
		diagnoses.push({
			gate,
			observedAt: event.ts,
			tool,
			evidence,
			probe:
				gate === "ssh_authentication"
					? "From the bot's actual host and identity, test the owner-designated SSH destination with BatchMode and inspect the remote host's authentication decision."
					: "From the bot's actual macOS process identity, retry the owner-designated file operation; inspect OS privacy consent and filesystem ACLs separately. An omp approval cannot grant either.",
		});
	}
	return diagnoses;
}
