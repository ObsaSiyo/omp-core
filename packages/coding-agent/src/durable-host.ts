import { installedBuildStamp } from "./bot/build-stamp";
import { requestBot } from "./bot/local-endpoint";
import { appendObservationEvent, botObservationJournalDir, readObservationEvents } from "./bot/observation";
import { decideBotApproval } from "./bot/observe-control";
import { redactPayload } from "./bot/redact";
import { evaluateAdmission } from "./budget/admission";
import { BUDGET_CREATE_KIND, BUDGET_RAISE_KIND, closeEnvelope, createEnvelope, raiseEnvelope } from "./budget/decisions";
import { budgetsDir, readEnvelope } from "./budget/envelope-store";
import { bundledModels, envelopePolicy, frugalConfigText } from "./budget/frugal";
import { BudgetLedger } from "./budget/ledger";
import { budgetSnapshot, formatBudgetAmount } from "./budget/visibility";
import { cfgModelRoles } from "./config/model-settings";
import { Settings } from "./config/settings";
import { spawnManagedChild } from "./daemon/children";
import { daemonClient } from "./daemon/client";
import { BOTS_MODULE_KIND, BOTS_SUPERVISOR_KEY } from "./daemon/modules/bots";
import { configureDurableFeatureHost } from "@oh-my-pi/pi-durable/features/host";
import { configureDurableStoreHost } from "@oh-my-pi/pi-durable/lib/host";
import { configureHostPorts } from "@oh-my-pi/pi-durable/src/host-ports";
import { formatCost } from "./modes/view-model/overlays/agent-hub-renderer";

/** Bind coding-agent services to the package's explicit host interfaces once per process. */
export function installDurableHost(): void {
	configureDurableStoreHost({
		budgetsDir,
		botObservationJournalDir,
		appendObservationEvent,
		readObservationEvents,
	});
	configureDurableFeatureHost({
		budgetCreateKind: BUDGET_CREATE_KIND,
		budgetRaiseKind: BUDGET_RAISE_KIND,
		createEnvelope,
		raiseEnvelope,
		readEnvelope,
		budgetsDir,
		budgetSnapshot,
		formatBudgetAmount,
		formatCost,
		redactPayload,
	});
	configureHostPorts({
		requestBot,
		evaluateAdmission,
		spawnManagedChild,
		bundledModels,
		envelopePolicy: value => envelopePolicy(value as Parameters<typeof envelopePolicy>[0]),
		frugalConfigText: (models, options) =>
			frugalConfigText(models as ReturnType<typeof bundledModels>, options as Parameters<typeof frugalConfigText>[1]),
		readEnvelope,
		async currentSettings() {
			const settings = await Settings.loadReadOnly();
			return {
				getModelRole: role => settings.getModelRole(role),
				modelRolesExplicit: Object.keys(cfgModelRoles.get(settings)).length > 0,
			};
		},
		budgetsDir,
		readBudgetLedger: (id, dir) => new BudgetLedger(id, dir).entries(),
		closeEnvelope: async (id, dir) => { await closeEnvelope(id, dir); },
		budgetSnapshot,
		installedBuildStamp,
		decideBotApproval: (id, approve, by) => decideBotApproval(id, approve, by ?? "owner"),
		daemonClient,
		botsModuleKind: BOTS_MODULE_KIND,
		botsSupervisorKey: BOTS_SUPERVISOR_KEY,
		redactAuditPayload: redactPayload,
	});
}
