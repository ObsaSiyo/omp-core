import type { ProjectToolName, ProjectToolResult } from "../contracts/project-tools";

/** Preserve native tool failures rather than mistaking report text for authorization or verification. */
export function projectToolText(name: ProjectToolName, result: ProjectToolResult): string {
	if (!result.content.length || result.content.some(part => part.type !== "text" || typeof part.text !== "string")) {
		throw new Error(name + " returned no complete text report");
	}
	const text = result.content.map(part => part.text).join("\n");
	if (result.isError) throw new Error(name + ": " + text);
	if (!text.trim()) throw new Error(name + " returned an empty report");
	return text;
}
