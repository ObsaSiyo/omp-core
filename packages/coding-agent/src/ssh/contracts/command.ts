import type { RemoteOperationOptions } from "./transport";

export interface RemoteCommandOptions extends RemoteOperationOptions {
	maxBytes?: number;
}
export interface RemoteCommandResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}
