# Project spec management tasks

Source: [specification](../spec/features/project-spec-management.md) (SM1–SM8). Code: `~/.local/share/omp-project-work/ledger`, commit 119c958. The migration (SM6) is a dry run only; existing documents are untouched.

## Open tasks

- [x] **spec-management-01 Root resolution and both ID grammars**
  - Spec: SM1, SM3, SM7.
  - Depends on: none
  - Done when: legacy and .omp roots resolve, ambiguous/missing/symlinked fail; `**A1** x` and `**A1. Desc**` both parse with normalized ID and line; duplicates report both lines.
  - Verify: `node --no-warnings --test ledger/tests/spec.test.ts`
  - Evidence: commit 119c958; ledger-spec.ts resolveRoot, ledger-core.ts requirementRefs; spec tests pass.
  - Handoff: complete
  - Todo: #108
- [x] **spec-management-02 Lifecycle and active selection**
  - Spec: SM2, SM4, SM5.
  - Depends on: spec-management-01
  - Done when: only approved/implemented specs count; proposed-only and empty-active never CLOSE PASS; card writes stay revision-checked (ledger-integrity-02).
  - Verify: `node --no-warnings --test ledger/tests/spec.test.ts`
  - Evidence: commit 119c958; lifecycleOf, activeSpecs, close gate; tests pass.
  - Handoff: complete
  - Todo: #109
- [x] **spec-management-03 Coverage report and dry-run migration**
  - Spec: SM4, SM6, SM8.
  - Depends on: spec-management-02
  - Done when: coverage lists uncovered, multiple, blocked, claimed vs observed evidence per spec revision; migrate lists every proposal and card and changes nothing.
  - Verify: `node --no-warnings --test ledger/tests/spec.test.ts`
  - Evidence: commit 119c958; coverage and migrate ops; tests pass.
  - Handoff: complete
  - Todo: #110
