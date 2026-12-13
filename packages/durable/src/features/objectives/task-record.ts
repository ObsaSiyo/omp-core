/**
 * Per-bot durable task ledger. A wake creates an open task; steers append to its history.
 * Mutations serialize with the bot store lock and persist by atomic rename.
 */
import * as path from "node:path";
import { botPaths, ensurePrivateDir, readJson, withBotLock, writeJsonAtomic } from "../../lib/store";
import type { BotId, ObjectiveRequirement } from "@oh-my-pi/pi-durable/contracts/types";

export const MAX_TASK_RECORD_BYTES = 1024 * 1024;
/** A command is a read-only acceptance probe supplied by the owner, not by the child. */
export function parseObjectiveRequirements(input: unknown): ObjectiveRequirement[] {
	if (!Array.isArray(input) || input.length === 0 || input.length > 32)
		throw new Error("Owner requirements must be a nonempty JSON array of at most 32 checks");
	const seen = new Set<string>();
	return input.map((entry: unknown) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid owner requirement");
		const { id, check } = entry as Record<string, unknown>;
		if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || seen.has(id))
			throw new Error(`Invalid or duplicate owner requirement ID: ${String(id)}`);
		if (typeof check !== "string" || !check.trim() || check.length > 2048)
			throw new Error(`Owner requirement ${id} needs a bounded check command`);
		seen.add(id);
		return { id, check };
	});
}

export type TaskStatus = "pending" | "delivered" | "consumed";
export interface TaskEntry {
	id: string;
	text: string;
	kind: "wake" | "steer";
	status: TaskStatus;
	createdAt: number;
	consumedAt?: number;
	deliveredAt?: number;
	/** Present for wake entries; makes enqueue retries idempotent. */
	sourceId?: string;
	/** A steer is bound to this named later wake, not silently delivered to an active turn. */
	deferredReason?: string;
	/** Immutable owner criteria copied from the wake; not derived from child todos. */
	requirements?: ObjectiveRequirement[];
	/** Recorded by the host after running a criterion; child claims do not populate it. */
	verification?: Record<string, { passed: boolean; checkedAt: number }>;
	/** Child todos observed unfinished by the host; survive replacement of the child session. */
	openTodos?: string[];
}
export interface TaskRecord {
	version: 1;
	tasks: TaskEntry[];
}
export interface PendingTaskBatch {
	tasks: TaskEntry[];
}

export interface TaskRecordStore {
	list(): Promise<TaskEntry[]>;
	add(
		text: string,
		kind?: TaskEntry["kind"],
		sourceId?: string,
		requirements?: ObjectiveRequirement[],
		deferredReason?: string,
	): Promise<TaskEntry>;
	pending(): Promise<PendingTaskBatch>;
	markDelivered(ids: string[]): Promise<void>;
	rememberOpenTodos(ids: string[], openTodos: string[]): Promise<void>;
	consume(ids: string[]): Promise<void>;
	verify(
		ids: string[],
		probe: (check: string) => Promise<boolean>,
	): Promise<{ required: boolean; unverified: string[] }>;
}

export function openTaskRecord(
	id: BotId,
	opts: { root?: string; now?: () => number; id?: () => string } = {},
): TaskRecordStore {
	const root = opts.root;
	const now = opts.now ?? Date.now;
	const makeId = opts.id ?? (() => `${now().toString(36)}-${Math.random().toString(36).slice(2)}`);
	const file = path.join(botPaths(id, root).dir, "tasks.json");
	return {
		async list() {
			const record = await readJson<TaskRecord>(file);
			if (!record) return [];
			if (record.version !== 1 || !Array.isArray(record.tasks)) throw new Error(`Invalid task record: ${file}`);
			return record.tasks;
		},
		async add(text, kind = "steer", sourceId, requirements, deferredReason) {
			if (!text.trim()) throw new Error("Task text must not be empty");
			if (requirements) requirements = parseObjectiveRequirements(requirements);
			return withBotLock(
				id,
				async () => {
					await ensurePrivateDir(path.dirname(file));
					const record = (await readJson<TaskRecord>(file)) ?? { version: 1 as const, tasks: [] };
					if (record.version !== 1 || !Array.isArray(record.tasks))
						throw new Error(`Invalid task record: ${file}`);
					const prior = sourceId === undefined ? undefined : record.tasks.find(task => task.sourceId === sourceId);
					if (prior) {
						if (requirements && JSON.stringify(prior.requirements) !== JSON.stringify(requirements))
							throw new Error(`Task ${sourceId} already has different owner requirements`);
						if (prior.text !== text || prior.kind !== kind)
							throw new Error(`Task ${sourceId} already has different owner text`);
						return prior;
					}
					const entry: TaskEntry = {
						id: makeId(),
						text,
						kind,
						status: "pending",
						createdAt: now(),
						...(sourceId === undefined ? {} : { sourceId }),
						...(requirements ? { requirements } : {}),
						...(deferredReason ? { deferredReason } : {}),
					};
					const updated: TaskRecord = { ...record, tasks: [...record.tasks, entry] };
					if (Buffer.byteLength(JSON.stringify(updated), "utf8") > MAX_TASK_RECORD_BYTES)
						throw new Error(`Task record exceeds ${MAX_TASK_RECORD_BYTES} bytes`);
					await writeJsonAtomic(file, updated);
					return entry;
				},
				root,
			);
		},
		async pending() {
			const record = await readJson<TaskRecord>(file);
			if (!record) return { tasks: [] };
			if (record.version !== 1 || !Array.isArray(record.tasks)) throw new Error(`Invalid task record: ${file}`);
			return { tasks: record.tasks.filter(task => task.status !== "consumed") };
		},
		async markDelivered(ids) {
			if (ids.length === 0) return;
			await withBotLock(
				id,
				async () => {
					const record = await readJson<TaskRecord>(file);
					if (!record || record.version !== 1 || !Array.isArray(record.tasks))
						throw new Error(`Invalid task record: ${file}`);
					const delivered = new Set(ids);
					await writeJsonAtomic(file, {
						...record,
						tasks: record.tasks.map(task =>
							delivered.has(task.id) && task.status === "pending"
								? { ...task, status: "delivered", deliveredAt: now() }
								: task,
						),
					});
				},
				root,
			);
		},
		async rememberOpenTodos(ids, openTodos) {
			if (!ids.length) return;
			await withBotLock(
				id,
				async () => {
					const record = await readJson<TaskRecord>(file);
					if (!record || record.version !== 1 || !Array.isArray(record.tasks))
						throw new Error(`Invalid task record: ${file}`);
					const selected = new Set(ids);
					if (record.tasks.filter(task => selected.has(task.id)).length !== selected.size)
						throw new Error("Missing durable task for child todo checkpoint");
					const updated: TaskRecord = {
						...record,
						tasks: record.tasks.map(task => (selected.has(task.id) ? { ...task, openTodos } : task)),
					};
					if (Buffer.byteLength(JSON.stringify(updated), "utf8") > MAX_TASK_RECORD_BYTES)
						throw new Error(`Task record exceeds ${MAX_TASK_RECORD_BYTES} bytes`);
					await writeJsonAtomic(file, updated);
				},
				root,
			);
		},
		async consume(ids) {
			if (ids.length === 0) return;
			return withBotLock(
				id,
				async () => {
					await ensurePrivateDir(path.dirname(file));
					const record = (await readJson<TaskRecord>(file)) ?? { version: 1 as const, tasks: [] };
					if (record.version !== 1 || !Array.isArray(record.tasks))
						throw new Error(`Invalid task record: ${file}`);
					const consumed = new Set(ids);
					const timestamp = now();
					const updated: TaskRecord = {
						...record,
						tasks: record.tasks.map(task => {
							if (!consumed.has(task.id) || task.status === "consumed") return task;
							const missing = task.requirements?.find(
								requirement => !task.verification?.[requirement.id]?.passed,
							);
							if (missing) throw new Error(`Owner requirement ${missing.id} has no passing host check`);
							return { ...task, status: "consumed", consumedAt: timestamp, openTodos: [] };
						}),
					};
					await writeJsonAtomic(file, updated);
				},
				root,
			);
		},
		async verify(ids, probe) {
			const selected = new Set(ids);
			const tasks = (await this.list()).filter(task => selected.has(task.id));
			const bound = tasks.filter(task => task.requirements?.length);
			if (!bound.length) return { required: false, unverified: [] };
			const checks: { taskId: string; requirementId: string; passed: boolean }[] = [];
			for (const task of bound) {
				for (const requirement of task.requirements!) {
					if (task.verification?.[requirement.id]?.passed) continue;
					let passed = false;
					try {
						passed = await probe(requirement.check);
					} catch {
						/* A failed probe never certifies an objective. */
					}
					checks.push({ taskId: task.id, requirementId: requirement.id, passed });
				}
			}
			const latest = await withBotLock(
				id,
				async () => {
					const record = await readJson<TaskRecord>(file);
					if (!record || record.version !== 1 || !Array.isArray(record.tasks))
						throw new Error(`Invalid task record: ${file}`);
					const originals = new Map(tasks.map(task => [task.id, task] as const));
					const byTask = new Map<string, typeof checks>();
					for (const check of checks) {
						const bucket = byTask.get(check.taskId) ?? [];
						bucket.push(check);
						byTask.set(check.taskId, bucket);
					}
					const checkedAt = now();
					const updated: TaskRecord = {
						...record,
						tasks: record.tasks.map(task => {
							if (!selected.has(task.id)) return task;
							const original = originals.get(task.id);
							if (JSON.stringify(task.requirements) !== JSON.stringify(original?.requirements))
								throw new Error(`Owner criteria changed for task ${task.id}`);
							const verification: Record<string, { passed: boolean; checkedAt: number }> = Object.assign(
								Object.create(null),
								task.verification,
							);
							for (const check of byTask.get(task.id) ?? [])
								if (!verification[check.requirementId]?.passed)
									verification[check.requirementId] = { passed: check.passed, checkedAt };
							return { ...task, verification };
						}),
					};
					if (Buffer.byteLength(JSON.stringify(updated), "utf8") > MAX_TASK_RECORD_BYTES)
						throw new Error(`Task record exceeds ${MAX_TASK_RECORD_BYTES} bytes`);
					await writeJsonAtomic(file, updated);
					return updated.tasks;
				},
				root,
			);
			return {
				required: true,
				unverified: latest
					.filter(task => selected.has(task.id))
					.flatMap(task =>
						(task.requirements ?? [])
							.filter(requirement => !task.verification?.[requirement.id]?.passed)
							.map(requirement => requirement.id),
					),
			};
		},
	};
}
