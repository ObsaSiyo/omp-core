import type { AgentSnapshot, SessionEntry, SubagentLifecyclePayload, SubagentProgressPayload } from "@oh-my-pi/pi-wire";
import { useEffect, useRef, useState } from "react";
import type { GuestClient } from "../lib/client";
import { decideTranscriptPoll } from "../lib/transcript-poll";

const POLL_MS = 1200;
/** Consecutive unchanged polls of a non-running agent before the loop stops. */
const IDLE_POLLS_BEFORE_STOP = 4;
const EMPTY_ENTRIES: readonly SessionEntry[] = [];

/** Poll the selected agent's host-side transcript; resume after new activity. */
export function useAgentTranscript(
	agent: AgentSnapshot,
	client: GuestClient,
	progress?: SubagentProgressPayload,
	lifecycle?: SubagentLifecyclePayload,
): { entries: readonly SessionEntry[]; fetchError: string | null } {
	const [entries, setEntries] = useState<readonly SessionEntry[]>(EMPTY_ENTRIES);
	const [fetchError, setFetchError] = useState<string | null>(null);
	/** Resumes a stopped poll loop; null while no loop is mounted. */
	const resumePollingRef = useRef<(() => void) | null>(null);
	const quiescentRef = useRef(false);
	quiescentRef.current = agent.status !== "running";

	// State resets when the agent changes; the interval and any in-flight reply
	// are dropped on cleanup. A frame-level host error stops polling.
	useEffect(() => {
		setEntries(EMPTY_ENTRIES);
		setFetchError(null);
		if (!agent.hasSessionFile) return;
		let disposed = false;
		let failed = false;
		let inFlight = false;
		let cursor = 0;
		let carry = "";
		let acc: readonly SessionEntry[] = [];
		let idlePolls = 0;
		let timer: Timer | null = null;
		const stopPolling = () => {
			if (timer !== null) {
				clearInterval(timer);
				timer = null;
			}
		};
		const poll = async (): Promise<void> => {
			if (disposed || failed || inFlight) return;
			inFlight = true;
			try {
				const reply = await client.fetchTranscript(agent.id, cursor);
				if (disposed) return;
				const decision = decideTranscriptPoll(reply, carry);
				switch (decision.action) {
					case "retry":
						return; // timeout/transient → keep polling from the same cursor
					case "stop":
						failed = true;
						stopPolling();
						setFetchError(decision.message);
						return;
					case "advance": {
						const grew = decision.newSize !== cursor;
						cursor = decision.newSize;
						carry = decision.carry;
						if (decision.fresh.length > 0) {
							acc = [...acc, ...decision.fresh];
							setEntries(acc);
						}
						idlePolls = grew || !quiescentRef.current ? 0 : idlePolls + 1;
						if (carry === "" && idlePolls >= IDLE_POLLS_BEFORE_STOP) stopPolling();
						return;
					}
				}
			} finally {
				inFlight = false;
			}
		};
		const startPolling = () => {
			idlePolls = 0;
			void poll();
			timer = setInterval(() => {
				void poll();
			}, POLL_MS);
		};
		resumePollingRef.current = () => {
			if (!disposed && !failed && timer === null) startPolling();
		};
		startPolling();
		return () => {
			disposed = true;
			resumePollingRef.current = null;
			stopPolling();
		};
	}, [agent.id, agent.hasSessionFile, client]);

	// Progress/lifecycle bus frames and status/activity changes restart a stopped loop.
	useEffect(() => {
		resumePollingRef.current?.();
	}, [progress, lifecycle, agent.status, agent.lastActivity]);

	return { entries, fetchError };
}
