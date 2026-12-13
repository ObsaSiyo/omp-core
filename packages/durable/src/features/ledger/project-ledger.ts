import type { ProjectToolInvoker } from "../../contracts/project-tools";
import { projectToolText } from "../../utils/project-tool-result";

/** Return native ledger reports unchanged: ledger_db owns card parsing, evidence and completion checks. */
export async function readProjectLedgerReport(
	invoke: ProjectToolInvoker,
	root: string,
	op: "cards" | "ready" | "check" | "close",
): Promise<string> {
	return projectToolText("ledger_db", await invoke("ledger_db", { op, root }));
}
