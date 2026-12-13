import { describe, expect, it, vi } from "bun:test";
import { settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { LiveCommandController } from "@oh-my-pi/pi-coding-agent/modes/controllers/live-command-controller";
import { LiveSessionController } from "@oh-my-pi/pi-coding-agent/live/controller";
import { STTController } from "@oh-my-pi/pi-coding-agent/stt";
import { cfgSttEnabled } from "@oh-my-pi/pi-coding-agent/stt/settings";
import { nativeShell } from "./helpers/native-shell";
import { useModeHarness } from "./helpers/tcodingagen19";

describe("InteractiveMode live mode vs. composer dictation", () => {
	const h = useModeHarness({ startTerminal: true, setup: () => cfgSttEnabled.override(settings, true) });

	it("refuses live mode while a microphone click is still loading the recognizer", async () => {
		const pendingStart = Promise.withResolvers<void>();
		// The controller stays `idle` until the recognizer finishes loading.
		vi.spyOn(STTController.prototype, "start").mockReturnValue(pendingStart.promise);
		const liveCommand = vi.spyOn(LiveCommandController.prototype, "handleCommand").mockResolvedValue(undefined);
		const showWarning = vi.spyOn(h.mode, "showWarning").mockImplementation(() => {});

		await h.mode.handleLiveCommand();
		expect(liveCommand).toHaveBeenCalledTimes(1);

		await using ui = await nativeShell(h.mode.shell);
		ui.click("row", "dictation");
		await h.mode.handleLiveCommand();

		expect(liveCommand).toHaveBeenCalledTimes(1);
		expect(showWarning).toHaveBeenCalledWith("Finish the current speech-to-text capture before starting live mode.");
		pendingStart.resolve();
	});

	it("preserves the draft while live owns the editor area and restores typing when it stops", async () => {
		vi.spyOn(LiveSessionController.prototype, "start").mockResolvedValue(undefined);
		vi.spyOn(LiveSessionController.prototype, "stop").mockResolvedValue(undefined);
		h.mode.composer.setText("typed");
		const hold = h.mode.dictationSpaceHold(h.mode.composer);
		expect(hold.enabled()).toBe(true);
		await h.mode.handleLiveCommand();
		try {
			expect(hold.enabled()).toBe(false);
			h.term.type(" ");
			expect(h.mode.composer.text()).toBe("typed");
			await h.mode.handleLiveCommand("mute");
			expect(hold.enabled()).toBe(false);
		} finally {
			await h.mode.handleLiveCommand("stop");
		}
		expect(hold.enabled()).toBe(true);
		h.term.type("more");
		expect(h.mode.composer.text()).toBe("typedmore");
	});
});
