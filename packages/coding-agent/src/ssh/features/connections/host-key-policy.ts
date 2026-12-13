import type { SSHConnectionTarget, SSHHostKeyPolicy } from "../../contracts/connections";
import { z } from "zod";

const policy = z.enum(["accept-new", "strict", "ssh-config"]);

export function resolveHostKeyPolicy(target: SSHConnectionTarget): SSHHostKeyPolicy {
	return (
		target.hostKeyPolicy ??
		(process.env.PI_SSH_HOST_KEY_POLICY ? policy.parse(process.env.PI_SSH_HOST_KEY_POLICY) : "accept-new")
	);
}
