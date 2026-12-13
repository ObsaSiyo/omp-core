# Project ledger integrity tasks

Source: [specification](../spec/features/project-ledger-integrity.md) (LI1–LI7). Code: `~/.local/share/omp-project-work/ledger`, commit cdf6fcf.

## Open tasks

- [x] **ledger-integrity-01 Card and requirement diagnostics**
  - Spec: LI2, LI5, LI6 (duplicate IDs, links, cycles, legacy skip).
  - Depends on: none
  - Done when: duplicate/missing/cyclic cards and duplicate requirement IDs fail with file:line; a legacy no-link ledger is never CHECK PASS; ready explains blockers.
  - Verify: `node --no-warnings --test ledger/tests/*.test.ts`
  - Evidence: commit cdf6fcf; diagnoseCards, blockedReasons, duplicateRequirements; 54 ledger tests pass.
  - Handoff: complete
  - Todo: #100
- [x] **ledger-integrity-02 Compare-and-swap mark with write lock**
  - Spec: LI3, LI6.
  - Depends on: none
  - Done when: stale revision or held lock returns MARK CONFLICT with file unchanged; valid mark changes only its card.
  - Verify: `node --no-warnings --test ledger/tests/ledger.test.ts`
  - Evidence: commit cdf6fcf; markFile in ledger-tool.ts; mark test passes.
  - Handoff: complete
  - Todo: #101
- [x] **ledger-integrity-03 Root binding and symlink refusal**
  - Spec: LI1, LI6.
  - Depends on: none
  - Done when: missing tasks/ folder, symlinked root/file are explicit errors.
  - Verify: `node --no-warnings --test ledger/tests/ledger.test.ts`
  - Evidence: commit cdf6fcf; runOp realpath checks; root binding test passes.
  - Handoff: complete
  - Todo: #102
- [x] **ledger-integrity-04 Host-checked closure with journal**
  - Spec: LI4, LI5, LI7.
  - Depends on: ledger-integrity-01
  - Done when: closure needs CHECK+CLOSE PASS, host allowlist, authorization, fresh revision; replay returns receipt; crash after intent is uncertain.
  - Verify: `node --no-warnings --test ledger/tests/close.test.ts`
  - Evidence: commit cdf6fcf; ledger-close.ts; 3 close tests pass.
  - Handoff: complete
  - Todo: #103
