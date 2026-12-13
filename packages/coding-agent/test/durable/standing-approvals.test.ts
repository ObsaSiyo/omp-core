import { afterEach, beforeEach, describe, expect, it } from "./host-setup";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { decide, openInboxItem } from "@oh-my-pi/pi-durable/features/inbox/inbox";
import {
	findStandingApproval,
	listStandingApprovals,
	rememberStandingApproval,
	revokeStandingApproval,
} from "@oh-my-pi/pi-durable/features/approvals/standing-approvals";
import { openBotStore } from "@oh-my-pi/pi-durable/lib/store";
import type { InboxItem } from "@oh-my-pi/pi-durable/contracts/types";

let root: string;
let botId: string;
beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "bot-standing-approval-"));
	botId = (await openBotStore(root).create({ name: "alpha", role: "testing", cwd: root })).id;
});
afterEach(async () => fs.rm(root, { recursive: true, force: true }));

describe("exact owner confirmation grants", () => {
	it("reuses only an exact target and effect across fresh store reads; revocation closes the scope", async () => {
		const item = await openInboxItem(
			botId,
			{
				kind: "confirm",
				title: "Owner approval: safe fixture",
				effect: "touch fixture-a",
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		const decided = await decide(item.id, true, "owner", { root });
		const grant = await rememberStandingApproval(decided, "owner", root);
		expect(await findStandingApproval(botId, decided.title, decided.effect, root)).toEqual(grant);
		expect(await findStandingApproval(botId, decided.title, "touch fixture-b", root)).toBeUndefined();
		expect(await findStandingApproval(botId, "Owner approval: different", decided.effect, root)).toBeUndefined();
		const otherBot = (await openBotStore(root).create({ name: "beta", role: "testing", cwd: root })).id;
		expect(await findStandingApproval(otherBot, decided.title, decided.effect, root)).toBeUndefined();
		expect(await listStandingApprovals(botId, root)).toEqual([grant]);
		expect(await revokeStandingApproval(botId, grant.id, root)).toBe(true);
		expect(await findStandingApproval(botId, decided.title, decided.effect, root)).toBeUndefined();
	});

	it("refuses denied, truncated, non-owner and non-confirmation decisions", async () => {
		const denied = await openInboxItem(
			botId,
			{
				kind: "confirm",
				title: "Owner approval: denied",
				effect: "fixture",
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		await expect(
			rememberStandingApproval(await decide(denied.id, false, "owner", { root }), "owner", root),
		).rejects.toThrow("Only an exact owner-approved");
		const truncated = await openInboxItem(
			botId,
			{
				kind: "confirm",
				title: "Owner approval: truncated",
				effect: "x".repeat(4001),
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		expect(truncated.grantable).toBeUndefined();
		await expect(
			rememberStandingApproval(await decide(truncated.id, true, "owner", { root }), "owner", root),
		).rejects.toThrow("Only an exact owner-approved");
		const delegate = await openInboxItem(
			botId,
			{
				kind: "confirm",
				title: "Owner approval: delegate",
				effect: "fixture",
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		await expect(
			rememberStandingApproval(await decide(delegate.id, true, "bot", { root }), "bot", root),
		).rejects.toThrow("Only an exact owner-approved");
		const routine = await openInboxItem(
			botId,
			{
				kind: "routine",
				title: "Routine",
				effect: "fixture",
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		await expect(
			rememberStandingApproval(await decide(routine.id, true, "owner", { root }), "owner", root),
		).rejects.toThrow("Only an exact owner-approved");
		const longTitle = await openInboxItem(
			botId,
			{
				kind: "confirm",
				title: "x".repeat(201),
				effect: "fixture",
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		expect(longTitle.grantable).toBeUndefined();
		expect(await listStandingApprovals(botId, root)).toEqual([]);
	});

	it("a revoked scope cannot be resurrected by replaying the older approval, and ignores forged entries", async () => {
		const item = await openInboxItem(
			botId,
			{
				kind: "confirm",
				title: "Owner approval: replay",
				effect: "touch fixture-r",
				grantable: true,
				ttlMs: 60_000,
			},
			{ root },
		);
		const decided = await decide(item.id, true, "owner", { root });
		const grant = await rememberStandingApproval(decided, "owner", root);
		expect(await revokeStandingApproval(botId, grant.id, root)).toBe(true);
		await expect(rememberStandingApproval(decided, "owner", root)).rejects.toThrow("revoked");
		expect(await findStandingApproval(botId, decided.title, decided.effect, root)).toBeUndefined();
		// A genuinely newer owner approval of the same scope may grant again.
		const again = await openInboxItem(
			botId,
			{ kind: "confirm", title: decided.title, effect: decided.effect, grantable: true, ttlMs: 60_000 },
			{ root },
		);
		await new Promise(resolve => setTimeout(resolve, 5));
		const newer = await decide(again.id, true, "owner", { root });
		expect((await rememberStandingApproval(newer, "owner", root)).id).toBe(grant.id);
		expect(await revokeStandingApproval(botId, grant.id, root)).toBe(true);

		const file = path.join(root, botId, "standing-approvals.json");
		const forged = {
			id: "x",
			kind: "confirm",
			title: "Owner approval: forged",
			effect: "rm -rf",
			approvalId: "a",
			approvedAt: 1,
		};
		await Bun.write(file, JSON.stringify({ version: 1, grants: [null, forged, { ...forged, id: grant.id }] }));
		expect(await findStandingApproval(botId, forged.title, forged.effect, root)).toBeUndefined();
		expect(await listStandingApprovals(botId, root)).toEqual([]);
	});

	it("keeps rejecting an old approval after more revocations than the tombstone cap", async () => {
		const approved = (n: number, decidedAt: number): InboxItem => ({
			id: `approval-${n}`,
			botId,
			kind: "confirm",
			title: `Owner approval: scope ${n}`,
			effect: `touch fixture-${n}`,
			grantable: true,
			createdAt: 1,
			expiresAt: Number.MAX_SAFE_INTEGER,
			status: "approved",
			decidedAt,
			decidedBy: "owner",
		});
		const old = approved(0, 1);
		for (let n = 0; n <= 130; n++) {
			const grant = await rememberStandingApproval(
				n === 0 ? old : approved(n, Date.now() + 1_000_000),
				"owner",
				root,
			);
			expect(await revokeStandingApproval(botId, grant.id, root)).toBe(true);
		}
		await expect(rememberStandingApproval(old, "owner", root)).rejects.toThrow("revoked");
		expect(await listStandingApprovals(botId, root)).toEqual([]);
	});

	it("fails closed on malformed revocation evidence and non-finite approval times", async () => {
		const file = path.join(root, botId, "standing-approvals.json");
		const item: InboxItem = {
			id: "approval-m",
			botId,
			kind: "confirm",
			title: "Owner approval: malformed",
			effect: "touch fixture-m",
			grantable: true,
			createdAt: 1,
			expiresAt: Number.MAX_SAFE_INTEGER,
			status: "approved",
			decidedAt: 1,
			decidedBy: "owner",
		};
		const id = (await rememberStandingApproval(item, "owner", root)).id;
		await revokeStandingApproval(botId, id, root);
		const valid = JSON.parse(await Bun.file(file).text());
		for (const bad of [
			{ ...valid, revoked: { [id]: null } },
			{ ...valid, revoked: { [id]: "9" } },
			{ ...valid, revoked: { [id]: -1 } },
			{ ...valid, revoked: [] },
			{ ...valid, revoked: null },
			{ ...valid, revokedBefore: null },
			{ ...valid, revokedBefore: -5 },
		]) {
			await Bun.write(file, JSON.stringify(bad));
			await expect(rememberStandingApproval(item, "owner", root)).rejects.toThrow(
				"Invalid standing approval record",
			);
			await expect(findStandingApproval(botId, item.title, item.effect, root)).rejects.toThrow("Invalid");
		}
		const grant = { id, kind: "confirm", title: item.title, effect: item.effect, approvalId: "a" };
		for (const approvedAt of [null, -1, "1"]) {
			await Bun.write(file, JSON.stringify({ version: 1, grants: [{ ...grant, approvedAt }] }));
			expect(await findStandingApproval(botId, item.title, item.effect, root)).toBeUndefined();
		}
	});
});
