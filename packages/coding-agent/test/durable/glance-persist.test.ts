import { expect, it } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgDisplayBotsPanel } from "../../src/modes/settings";
import { DockExpansion, DurableBotsHudModel, SubagentHudModel } from "../../src/ui/dock";
import { useSettingsSandbox } from "../helpers/tcodingagen35-settings";

const box = useSettingsSandbox();

it("display.botsPanel set by the expander survives a re-render and a restart", async () => {
	const settings = await Settings.init({ cwd: box.cwd, agentDir: box.agentDir });
	const store = (s: Settings) => ({
		get: () => cfgDisplayBotsPanel.get(s),
		set: (mode: "expanded" | "compact" | "hidden") => cfgDisplayBotsPanel.set(s, mode),
	});
	const bots = new DurableBotsHudModel();
	const dock = new DockExpansion(new SubagentHudModel(), bots, () => false, store(settings));
	expect(bots.expanded.peek()).toBe(true); // default
	bots.onToggle?.(); // the expander
	expect(bots.expanded.peek()).toBe(false);
	dock.apply(); // re-render
	expect(bots.expanded.peek()).toBe(false);
	await settings.flush();

	const restarted = await Settings.loadIsolated({ cwd: box.cwd, agentDir: box.agentDir });
	const bots2 = new DurableBotsHudModel();
	new DockExpansion(new SubagentHudModel(), bots2, () => false, store(restarted));
	expect(cfgDisplayBotsPanel.get(restarted)).toBe("compact");
	expect(bots2.expanded.peek()).toBe(false);
});
