/**
 * Settings declared by this domain (see `config/registry.ts`). Declaration order is the
 * settings-panel order; `config/all-settings.ts` registers every domain.
 */
import { register } from "../config/registry";

// Bot endpoint
export const cfgBotLocalEndpoint = register({
	id: "bot.localEndpoint",
	type: "boolean",
	default: false,
	ui: {
		tab: "interaction",
		group: "Bot",
		label: "Local Bot Endpoint",
		description:
			"Publish an owner-only local endpoint (omp bot) that can read and control this session's /loop and /schedule (interactive or RPC); starting a loop or scheduling a prompt asks for confirmation here",
	},
});
