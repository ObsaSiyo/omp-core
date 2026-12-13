import type { ProjectToolInvoker } from "../../contracts/project-tools";
import { projectToolText } from "../../utils/project-tool-result";

/** Delegate spec coverage and migration plans to ledger_db's existing spec implementation. */
export async function readProjectSpecReport(
	invoke: ProjectToolInvoker,
	root: string,
	op: "coverage" | "migrate",
): Promise<string> {
	return projectToolText("ledger_db", await invoke("ledger_db", { op, root }));
}
