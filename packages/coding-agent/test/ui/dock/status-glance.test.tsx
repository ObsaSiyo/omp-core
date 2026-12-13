/** @jsxImportSource @oh-my-pi/pi-tui */
import "../../../src/ui/styles/dock";
import { describe, expect, test, vi } from "bun:test";
import { createRoot, resolveChildren, type UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { KeybindingsManager } from "../../../src/config/keybindings/keybindings";
import { InputController } from "../../../src/modes/controllers/input-controller";
import type { InteractiveModeContext } from "../../../src/modes/types";
import { BUILTIN_SESSION_SLASH_COMMANDS } from "../../../src/slash-commands/builtin-session";
import { DurableBotsHud, DurableBotsHudModel } from "../../../src/ui/dock";
import { ReportPanel } from "../../../src/ui/overlays/panels/report-panel";

describe("D27 requirement 4: drill-down", () => {
	test("a click on a bot row opens that bot's drill-down directly", () => {
		const model = new DurableBotsHudModel();
		const opened: string[] = [];
		model.onFocus = id => void opened.push(id);
		model.rows.set([
			{
				id: "bot-a",
				name: "A",
				state: "running",
				totals: { runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
				pendingApprovals: 0,
			},
		]);
		createRoot(dispose => {
			try {
				const root = resolveChildren(<DurableBotsHud model={model} />)()[0] as UiNode;
				root.handlers.onAction?.("durableBots.focus=bot-a", {} as never);
			} finally {
				dispose();
			}
		});
		expect(opened).toEqual(["bot-a"]);
	});

	test("Esc closes the drill-down report", () => {
		const onClose = vi.fn();
		const term = createTestTerminal(
			() => ({
				layer: (
					<ReportPanel title="Durable bot · A" body={<text>body</text>} closeKey="esc" focused={() => true} onClose={onClose} />
				),
			}),
			{ columns: 80, rows: 20 },
		);
		try {
			term.focus(term.surface.layer()[0] ?? null);
			term.press("escape");
			expect(onClose).toHaveBeenCalledTimes(1);
		} finally {
			term.dispose();
		}
	});
});

describe("D27 /status and Alt+S", () => {
	test("/status and Alt+S both open the status overview", async () => {
		const showStatusOverview = vi.fn();
		const status = BUILTIN_SESSION_SLASH_COMMANDS.find(spec => spec.name === "status");
		expect(status?.handleTui).toBeDefined();
		await status!.handleTui!({ name: "status", args: "", raw: "/status" } as never, {
			ctx: { showStatusOverview, composer: { clearDraft: () => {}, text: () => "" } },
		} as never);
		expect(showStatusOverview).toHaveBeenCalledTimes(1);

		let handler: ((key: unknown) => boolean) | undefined;
		const ctx = {
			keybindings: KeybindingsManager.inMemory(),
			session: { mentionHost: {} },
			settings: {},
			dictationSpaceHold: () => ({}),
			shell: { host: undefined, overlays: { open: () => false }, focused: () => undefined },
			showStatusOverview,
			composer: new Proxy({}, { get: (_t, name) => (name === "text" ? () => "" : () => () => {}) }),
			addGlobalKeyHandler: (fn: (key: unknown) => boolean) => {
				handler = fn;
				return () => {};
			},
			interceptInput: () => () => {},
		} as unknown as InteractiveModeContext;
		new InputController(ctx).setupKeyHandlers();
		expect(handler?.({ kind: "press", id: "alt+s", text: "", alt: true, ctrl: false, shift: false })).toBe(true);
		expect(showStatusOverview).toHaveBeenCalledTimes(2);
	});
});
