import type { ProjectToolInvoker } from "../../contracts/project-tools";
import { projectToolText } from "../../utils/project-tool-result";

export interface TodoProjectScope {
	root: string;
	project: string;
}

/** Read the native todo authority in a host-approved linked folder; no second task database. */
export async function readProjectTodos(
	invoke: ProjectToolInvoker,
	scope: TodoProjectScope,
	status?: string,
): Promise<string> {
	const report = projectToolText(
		"todo_db",
		await invoke("todo_db", {
			op: "list",
			path: scope.root,
			project: scope.project,
			...(status ? { status } : {}),
		}),
	);
	const footer = /\n\(\d+ open · here: ([^)]+)\)$/.exec(report);
	if (!footer || footer[1] !== scope.project) throw new Error("todo_db returned a different or unbound project");
	return report.slice(0, footer.index);
}
