import { ConcatSink } from "@oh-my-pi/pi-utils";
import { z } from "zod";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteCommandOptions, RemoteCommandResult } from "../../contracts/command";
import type { RemoteCommandRunner } from "../../contracts/transport";

const limitSchema = z
	.number()
	.int()
	.min(1)
	.max(1024 * 1024);

/** Commands run in the remote login shell and are never replayed after an uncertain outcome. */
export async function executeCommand(
	run: RemoteCommandRunner,
	target: SSHConnectionTarget,
	command: string,
	options: RemoteCommandOptions,
): Promise<RemoteCommandResult> {
	const limit = limitSchema.parse(options.maxBytes ?? 64 * 1024);
	const chunks = new ConcatSink();
	let size = 0;
	using child = await run(target, command, options);
	for await (const chunk of child.proc.stdout) {
		size += chunk.length;
		if (size > limit)
			throw new Error(
				"SSH command exceeded the output limit and was interrupted; remote effects may already have occurred",
			);
		chunks.append(chunk);
	}
	await child.exitedCleanly;
	return { stdout: new TextDecoder().decode(chunks.flush()), stderr: child.peekStderr(), exitCode: 0 };
}
