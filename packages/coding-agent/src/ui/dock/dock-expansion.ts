/**
 * The "dock expanded" state the subagents HUD and the durable bots HUD share. `app.tools.expand`
 * (Ctrl+O) and either panel's click expander flip it. The bots panel's side is the saved
 * `display.botsPanel` (expanded | compact | hidden; default expanded), read and written through
 * {@link BotsPanelStore} so the choice survives refreshes and restarts. The subagents side follows
 * `display.pinnedAgents` until a key press or click sets it; folded, it shows only its header line.
 */
import { batch } from "@oh-my-pi/pi-tui";
import type { DurableBotsHudModel } from "./durable-bots";
import type { SubagentHudModel } from "./subagents";

export type BotsPanelMode = "expanded" | "compact" | "hidden";

/** Where `display.botsPanel` lives. */
export interface BotsPanelStore {
	get(): BotsPanelMode;
	set(mode: BotsPanelMode): void;
}

export class DockExpansion {
	readonly #subagents: SubagentHudModel;
	readonly #bots: DurableBotsHudModel;
	readonly #defaultFull: () => boolean;
	readonly #panel: BotsPanelStore;
	/** Undefined until a key press or click sets it; a `display.pinnedAgents` change resets it. */
	#state: boolean | undefined;

	/** Wires both panels' click expanders to {@link toggle}. */
	constructor(
		subagents: SubagentHudModel,
		bots: DurableBotsHudModel,
		defaultFull: () => boolean,
		panel: BotsPanelStore,
	) {
		this.#subagents = subagents;
		this.#bots = bots;
		this.#defaultFull = defaultFull;
		this.#panel = panel;
		subagents.onToggle = () => this.toggle();
		bots.onToggle = () => this.toggle();
		this.apply();
	}

	/** Whether the subagent dock shows everything now. */
	get expanded(): boolean {
		return this.#state ?? this.#defaultFull();
	}

	/** Expand or compact both panels; a hidden bots panel stays hidden unless this expands it. */
	set(expanded: boolean): void {
		this.#state = expanded;
		if (expanded || this.#panel.get() !== "hidden") this.#panel.set(expanded ? "expanded" : "compact");
		this.apply();
	}

	/** Flip the bots panel between expanded and compact (hidden → expanded); returns whether it is expanded now. */
	toggle(): boolean {
		this.set(this.#panel.get() !== "expanded");
		return this.#panel.get() === "expanded";
	}

	/** Back to the subagent default and the saved bots panel (an explicit setting change wins over the key and clicks). */
	reset(): void {
		this.#state = undefined;
		this.apply();
	}

	/** Push the state into both models (also after the subagent list or a setting changed). */
	apply(): void {
		const mode = this.#panel.get();
		batch(() => {
			this.#subagents.expanded.set(this.expanded);
			this.#subagents.folded.set(this.#state === false);
			this.#bots.expanded.set(mode === "expanded");
			this.#bots.hidden.set(mode === "hidden");
			this.#bots.folded.set(false);
		});
	}
}
