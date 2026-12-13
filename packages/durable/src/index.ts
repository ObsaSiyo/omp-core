export { configureHostPorts, getHostPorts } from "./host-ports";
import { actions as inboxActions } from "./cli/inbox";
import { actions as surfacesActions } from "./cli/surfaces";
import { actions as storeActions } from "./cli/store";
import { actions as supervisorActions } from "./cli/supervisor";
import { actions as wakesActions } from "./cli/wakes";
import type { BotAction } from "@oh-my-pi/pi-durable/contracts/types";

/** CLI composition root: feature implementations remain independent and action collisions are checked by the command. */
export const durableActionTables: Record<string, Record<string, BotAction>> = {
	store: storeActions,
	wakes: wakesActions,
	supervisor: supervisorActions,
	inbox: inboxActions,
	surfaces: surfacesActions,
};
export * from "./contracts/types";
export * from "./utils/bot-state";
export * from "./features/continuation";
export * from "./features/target-verification";
export * from "./lib/wakes";
