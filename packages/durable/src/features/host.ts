export interface DurableBudgetSnapshot {
	workflowId: string;
	unit: string | null;
	ceiling: number;
	remaining: number;
	status: string;
	spent: number;
	reserved: number;
	unknown: number;
	measured: number;
	estimated: number;
	bySession: Record<string, number>;
	operations: readonly { sessionId?: string | null; state: string }[];
}

export type DurableBudgetRead =
	| { state: "known"; envelope: { status: string; ceiling: number; approvedBy?: string } }
	| { state: "unknown"; reason: string };

export interface DurableFeatureHost {
	readonly budgetCreateKind: string;
	readonly budgetRaiseKind: string;
	createEnvelope(spec: { workflowId: string; owner: string; scope: "workflow"; unit: "usd"; ceiling: number }, proof: { approvalId: string }, approvals: { consume(id: string, kind: string): boolean }, session: { linkWorkflow(id: string): void }, dir: string): Promise<unknown>;
	raiseEnvelope(id: string, ceiling: number, proof: { approvalId: string }, approvals: { consume(id: string, kind: string): boolean }, dir: string): Promise<unknown>;
	readEnvelope(id: string, dir: string): Promise<DurableBudgetRead>;
	budgetsDir(): string;
	budgetSnapshot(id: string): Promise<DurableBudgetSnapshot>;
	formatBudgetAmount(amount: number, unit: string | null): string;
	formatCost(amount: number): string;
	redactPayload(value: unknown): unknown;
}

let installed: DurableFeatureHost | undefined;
export function configureDurableFeatureHost(host: DurableFeatureHost): void { installed = host; }
export function durableFeatureHost(): DurableFeatureHost {
	if (!installed) throw new Error("Durable feature host is not configured");
	return installed;
}

