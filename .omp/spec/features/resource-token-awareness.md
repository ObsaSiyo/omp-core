# Token-aware omp execution

**Status:** implemented. Evidence: omp-durable-agents commits ee4e325556; cards in tasks/resource-token-awareness.md. no model calls, tokenizer installation or limits are authorized. Reconcile the installed runtime (v19.4.11 when drafted) with matching source before implementation.

## Boundary

Tokens are provider/model-specific usage units, not dollars, rate-limit quota, or the context-window limit. Installed omp already records model usage and supports a goal token budget (new input, output and cache-write tokens, excluding cache reads); that budget does not cover every descendant or represent provider-wide remaining allowance. Extend attribution and host admission instead of duplicating goal accounting. [Budget policy](resource-budget-awareness.md) governs admission, [cost accounting](resource-cost-awareness.md) translates priced usage, and [context policy](resource-context-awareness.md) handles fit and maintenance.

- **T1. Measurement provenance.** Reuse reported usage already recorded by omp; add stable request/parent attribution for input, output, reasoning and cache-related tokens across session, descendants and side requests where providers supply it. Keep provider-reported counts distinct from tokenizer estimates, cached usage and unknown fields; do not infer a provider-wide or rolling-week remaining balance from incomplete local records.
- **T2. Preflight.** Estimate the next request using its effective system/developer/user content, tool outputs, images and projected response/reasoning allowance with the selected model's tokenizer/metadata. Treat unsupported modalities, opaque replay data and unknown provider semantics as uncertainty, not a precise count. Avoid repeating tokenization when the same immutable input/model result is reusable.
- **T3. Bounds.** Add owner-approved per-operation and workflow token envelopes that include inherited descendants and auxiliary calls without borrowing across provider allocations; preserve the existing goal budget's separate counting semantics. Preflight fails closed only when a hard admission policy was explicitly approved. Estimates cannot guarantee actual provider token use; reserve in-flight requests before admitting more and report overrun.
- **T4. Reconciliation.** On settlement attach the provider's reported usage and model identity to the original operation; mark missing metrics unknown. Retry and resume reuse stable identities and do not double-count duplicate receipts. Preserve the distinction between usage history, a live five-hour quota view, and a rolling weekly planning target.
- **T5. API.** A session-bound read returns measured/estimated/unknown tokens, scope and provenance; control requests return an explicit blocked/allowed decision and reason. Do not expose account identifiers or automatically switch models/accounts to avoid a token stop.

## Acceptance

- **T6. Tests:** existing goal token accounting remains unchanged; reported reasoning/cache tokens remain visible; missing token breakdown is unknown, not zero; two concurrent children share the new envelope; duplicate settlement is idempotent; resumed work retains prior usage; a model switch recalculates estimates; image/opaque context is not labeled an exact text-token count. Check provider mappings against recorded response fixtures without a paid call.
- **T7. Limits:** provider billing and model window are not enforced by a token estimate. Live quota refresh and provider requests need separate scope and authorization; no test should consume real quota by default.
