import { untilAborted } from "@oh-my-pi/pi-utils";

const ignore = () => {};

/**
 * One piece of work shared by concurrent callers.
 *
 * Each waiter leaves on its own signal without disturbing the others. The work
 * itself is cancelled only when its last waiter leaves before it settles, so a
 * shorter-lived caller cannot cut short setup that another caller still needs.
 * A cancelled flight is {@link abandoned}: new callers must not join it, but may
 * wait for {@link settled}, which includes any cleanup the work performs.
 */
export class SharedFlight<T> {
	readonly #controller = new AbortController();
	#waiters = 0;
	#done = false;
	/** The shared outcome. Every waiter observes it through {@link join}. */
	readonly promise: Promise<T>;
	/** Resolves once the work has finished, however it ended; never rejects. */
	readonly settled: Promise<void>;

	constructor(work: (signal: AbortSignal) => Promise<T>) {
		this.promise = this.#run(work);
		this.settled = this.promise.then(ignore, ignore);
	}

	async #run(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
		try {
			return await work(this.#controller.signal);
		} finally {
			this.#done = true;
		}
	}

	/** True once the last waiter left an unfinished flight; its work was told to stop. */
	get abandoned(): boolean {
		return this.#controller.signal.aborted;
	}

	/**
	 * Wait for the shared outcome. `signal` ends only this wait, rejecting with the
	 * abort error from `untilAborted` (its `cause` is the signal's reason).
	 */
	async join(signal?: AbortSignal): Promise<T> {
		this.#waiters++;
		try {
			return await untilAborted(signal, this.promise);
		} finally {
			if (--this.#waiters === 0 && !this.#done) this.#controller.abort(signal?.reason);
		}
	}
}
