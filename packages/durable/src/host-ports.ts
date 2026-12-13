import type { DurableBudgetSnapshot } from "./features/host";

/** Services supplied by the embedding host; durable owns the contract, not the implementation. */
export interface DurableHostPorts {
	requestBot(request: BotRequest, options?: { pid?: number }): Promise<BotResult<unknown>>;
	evaluateAdmission(input: { workflowId: string }): Promise<{ ok: boolean; reason?: string }>;
	spawnManagedChild(spec: ChildSpawn): ManagedChild;
	bundledModels(): unknown[];
	envelopePolicy(envelope: unknown): unknown;
	frugalConfigText(models: unknown[], options: Record<string, unknown>): string | undefined;
	readEnvelope(workflowId: string): Promise<{ state: "known"; envelope: unknown } | { state: "unknown"; reason: string }>;
	currentSettings(): Promise<SettingsPort | undefined>;
	budgetsDir(): string;
	readBudgetLedger(workflowId: string, directory: string): Promise<LedgerEntry[]>;
	closeEnvelope(envelopeId: string, directory: string): Promise<void>;
	budgetSnapshot(workflowId: string): Promise<DurableBudgetSnapshot>;
	installedBuildStamp(): string | undefined;
	decideBotApproval(id: string, approve: boolean, by?: string): Promise<{ approvalId: string; state: string }>;
	daemonClient(): Promise<DaemonClientPort>;
	botsModuleKind: string;
	botsSupervisorKey: string;
	redactAuditPayload<T>(value: T): T;
}

export interface SettingsPort {
	getModelRole(role: string): string | undefined;
	modelRolesExplicit: boolean;
}

export type LedgerEntry =
	| { kind: "reserve"; operationId: string; amount: number; at: string; sessionId?: string; parentOperationId?: string }
	| { kind: "settle"; operationId: string; amount: number; at: string; provenance: string }
	| { kind: "release"; operationId: string; at: string };

export interface ChildSpawn {
	application: string;
	args: string[];
	env: Record<string, string>;
	cwd: string;
}
export interface ManagedChildState {
	pid: number;
	startedAt: number;
	stdin: number;
	stdout: number;
	stderr: number;
}
export interface ManagedChild {
	readonly pid: number;
	write(data: string | Uint8Array): boolean;
	drained(): Promise<void>;
	closeInput(): void;
	onStdout(sink: (chunk: Uint8Array) => void): void;
	onStderr(sink: (chunk: Uint8Array) => void): void;
	readonly exited: Promise<{ exitCode?: number; signal?: number }>;
	kill(signal?: NodeJS.Signals): void;
	pauseOutput(): Promise<void>;
	resumeOutput(): void;
	state(): ManagedChildState;
}
export type BotRequest = { op: string } & Record<string, unknown>;
export type BotResult<T> = { ok: true; value: T } | { ok: false; error: string; message: string };
export interface DaemonClientPort {
	open(input: { kind: string; scope: { kind: "global" }; key: string; lease: boolean }): Promise<{ unit: { id: string }; created: boolean }>;
}

let ports: DurableHostPorts | undefined;
export function configureHostPorts(value: DurableHostPorts): void {
	ports = value;
}
export function getHostPorts(): DurableHostPorts {
	if (!ports) throw new Error("Durable host ports are not configured");
	return ports;
}
