/**
 * Todos waiting on the owner (D28): blocked items (`todo_db block`: kept open in backlog with an
 * owner) owned by `you` in the todo project whose path is the bot's workspace or source repo.
 */
import { Database } from "bun:sqlite";
import * as os from "node:os";
import * as path from "node:path";
import { logger } from "@oh-my-pi/pi-utils";
import type { BotRecord } from "@oh-my-pi/pi-durable/contracts/types";

/** The owner's own todo database. */
export function defaultTodosDb(): string {
	return path.join(os.homedir(), ".agents", "databases", "todos", "todos.sqlite");
}

/** Open blocked items owned by `you` in the bot's project; 0 when the database or project is missing. */
export function ownerBlockedTodos(bot: Pick<BotRecord, "cwd" | "repo">, dbPath: string = defaultTodosDb()): number {
	let db: Database | undefined;
	try {
		db = new Database(dbPath, { readonly: true });
		const paths = [bot.cwd, bot.repo].filter((p): p is string => !!p);
		const marks = paths.map(() => "?").join(",");
		const row = db
			.query<{ n: number }, string[]>(
				`SELECT count(*) AS n FROM items JOIN projects ON projects.id = items.project_id
				 WHERE items.status = 'backlog' AND lower(items.owner) = 'you' AND projects.path IN (${marks})`,
			)
			.get(...paths);
		return row?.n ?? 0;
	} catch (err) {
		logger.debug("Owner todos unreadable", { dbPath, error: String(err) });
		return 0;
	} finally {
		db?.close();
	}
}
