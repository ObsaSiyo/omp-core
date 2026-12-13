import { ptree, untilAborted } from "@oh-my-pi/pi-utils";
import type { RemoteOperationOptions } from "../contracts/transport";

/** One operation deadline: `setup` bounds connection/probe work, `transfer` bounds the remote command. */
export interface OperationScope<T extends RemoteOperationOptions> {
	/** Outer signal covering the whole operation; absent only when the deadline is disabled without a caller signal. */
	signal: AbortSignal | undefined;
	/** The outer signal bounds setup; suppress additional caller-level setup timers. */
	setup: RemoteOperationOptions;
	/** Caller options with the outer signal; no fresh transfer timer is started. */
	transfer: T;
}

/**
 * Start one deadline for a public operation (30 seconds by default). Positive timeouts are armed
 * once here and never re-armed by later phases; zero or negative disables the deadline.
 */
export function scopeOperation<T extends RemoteOperationOptions>(opts: T): OperationScope<T> {
	const signal = ptree.combineSignals(opts.signal, opts.timeoutMs ?? 30_000);
	return {
		signal,
		setup: { signal, timeoutMs: 0, transport: opts.transport },
		transfer: { ...opts, signal, timeoutMs: 0 },
	};
}

/**
 * Run `operation` inside a fresh scope. An already-aborted scope rejects before `operation` starts; an abort
 * during any await rejects promptly with `AbortError` whose `cause` is the signal's reason.
 */
export function runScoped<T extends RemoteOperationOptions, R>(
	opts: T,
	operation: (scope: OperationScope<T>) => Promise<R>,
): Promise<R> {
	const scope = scopeOperation(opts);
	return untilAborted(scope.signal, () => operation(scope));
}
