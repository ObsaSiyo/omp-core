/** The embedding host invokes the installed native tools with their normal authorization and project binding. */
export type ProjectToolName = "todo_db" | "ledger_db";
export interface ProjectToolResult {
	content: readonly { type: string; text?: string }[];
	isError?: boolean;
}
export type ProjectToolInvoker = (
	name: ProjectToolName,
	params: Readonly<Record<string, unknown>>,
) => Promise<ProjectToolResult>;
