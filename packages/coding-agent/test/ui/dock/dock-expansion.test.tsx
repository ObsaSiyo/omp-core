/** @jsxImportSource @oh-my-pi/pi-tui */
import "../../../src/ui/styles/dock";
import { describe, expect, test, vi } from "../../durable/host-setup";
import { createRoot, type JSXNode, resolveChildren, type UiNode } from "@oh-my-pi/pi-tui";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { stripEscapes } from "@oh-my-pi/pi-tui/text/ansi";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { KeybindingsManager } from "../../../src/config/keybindings/keybindings";
import type { BotPanelRow } from "@oh-my-pi/pi-durable/src/panel";
import { InputController } from "../../../src/modes/controllers/input-controller";
import type { InteractiveModeContext } from "../../../src/modes/types";
import {
	type BotsPanelMode,
	DockExpansion,
	DurableBotsHud,
	DurableBotsHudModel,
	type SubagentEntry,
	SubagentHudModel,
} from "../../../src/ui/dock";

const NOW = 1_700_000_000_000;
const env = staticEnvironment(loadThemeSync("dark"), { now: NOW });

function paint(factory: () => JSXNode): string[] {
	return createRoot(dispose => {
		try {
			const root: UiNode | undefined = resolveChildren(factory())()[0];
			return root ? paintNode(env, root, 100).rows.map(row => stripEscapes(row).trimEnd()) : [];
		} finally {
			dispose();
		}
	});
}

const ZERO = { runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 };
const bot = (id: string): BotPanelRow => ({
	id,
	name: id,
	state: "running",
	totals: ZERO,
	pendingApprovals: 0,
	runStartedAt: NOW - 5_000,
	activity: "▸ bash ls",
});
const agent = (id: string): SubagentEntry => ({ id, description: `work ${id}` });

function models(defaultFull = false, initial: BotsPanelMode = "expanded") {
	const subagents = new SubagentHudModel();
	const bots = new DurableBotsHudModel();
	subagents.entries.set(["A", "B", "C", "D"].map(agent));
	bots.rows.set(["b1", "b2", "b3", "b4"].map(bot));
	let mode = initial;
	const saved: BotsPanelMode[] = [];
	const dock = new DockExpansion(subagents, bots, () => defaultFull, {
		get: () => mode,
		set: next => {
			mode = next;
			saved.push(next);
		},
	});
	return { subagents, bots, dock, saved };
}

describe("dock expansion", () => {
	test("expanded by default: every bot with its basics line and no expand row; compact folds back", () => {
		const { bots, dock, saved } = models();
		const expanded = paint(() => <DurableBotsHud model={bots} />);
		expect(expanded).toHaveLength(2 + 4 * 2);
		expect(expanded.some(row => row.includes("expand"))).toBe(false);
		expect(expanded.filter(row => row.includes("▸ bash ls"))).toHaveLength(4);
		dock.set(false);
		expect(saved).toEqual(["compact"]);
		const compact = paint(() => <DurableBotsHud model={bots} />);
		expect(compact.at(-1)).toBe("  … 1 more — expand");
		expect(compact.some(row => row.includes("b4"))).toBe(false);
	});

	test("hidden draws nothing; a running bot never folds to the header", () => {
		const { bots, dock } = models(false, "compact");
		expect(paint(() => <DurableBotsHud model={bots} />).length).toBeGreaterThan(2);
		const hidden = models(false, "hidden");
		expect(paint(() => <DurableBotsHud model={hidden.bots} />)).toEqual([]);
		expect(dock.expanded).toBe(false);
	});

	test("the key and both click expanders flip the saved bots panel; hidden expands, never compacts", () => {
		const { subagents, bots, dock, saved } = models();
		bots.onToggle?.();
		expect([saved, bots.expanded.peek(), subagents.folded.peek()]).toEqual([["compact"], false, true]);
		subagents.onToggle?.();
		expect([saved, bots.expanded.peek(), subagents.folded.peek()]).toEqual([["compact", "expanded"], true, false]);
		const hidden = models(false, "hidden");
		hidden.dock.set(false);
		expect(hidden.saved).toEqual([]);
		expect(hidden.bots.hidden.peek()).toBe(true);
		expect(hidden.dock.toggle()).toBe(true);
		expect(hidden.saved).toEqual(["expanded"]);
		expect(dock.toggle()).toBe(false);
	});

	test("Ctrl+O toggles both panels and the tool output, and says so", () => {
		const { subagents, bots, dock } = models();
		const showStatus = vi.fn();
		const ctx = {
			toolActivity: "detailed",
			toolOutputExpanded: false,
			keybindings: KeybindingsManager.inMemory(),
			showStatus,
			toggleDockExpanded: () => dock.toggle(),
		} as unknown as InteractiveModeContext;
		const controller = new InputController(ctx);
		controller.toggleToolOutputExpansion();
		expect(ctx.toolOutputExpanded).toBe(true);
		expect([bots.expanded.peek(), subagents.folded.peek()]).toEqual([false, true]);
		expect(showStatus).toHaveBeenLastCalledWith(
			"Tool output expansion: enabled · Durable bots and subagents: folded",
		);
		controller.toggleToolOutputExpansion();
		expect([bots.expanded.peek(), subagents.expanded.peek()]).toEqual([true, true]);
		expect(showStatus).toHaveBeenLastCalledWith(
			"Tool output expansion: disabled · Durable bots and subagents: expanded",
		);
	});
});
