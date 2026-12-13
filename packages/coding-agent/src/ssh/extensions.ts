import { registerSSH, type ExtensionHost } from "./features/adapters";
import { SSHWorkerClient } from "./features/worker/client";

/** Node-safe composition: never import the Bun engine into the host process. */
export default function extensions(host: ExtensionHost): void {
	registerSSH(host, new SSHWorkerClient());
}
