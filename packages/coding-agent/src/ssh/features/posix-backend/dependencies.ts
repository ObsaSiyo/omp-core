import type { RemoteCommandRunner, RemoteConnections } from "../../contracts/transport";

export interface PosixBackendDependencies {
	spawn: RemoteCommandRunner;
	getHostInfo: RemoteConnections["ensureHostInfo"];
}
