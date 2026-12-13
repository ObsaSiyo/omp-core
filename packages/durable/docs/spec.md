# Spec integration

`features/spec` delegates requirement coverage and read-only migration plans to `ledger_db` using `readProjectSpecReport(invoke, root, "coverage" | "migrate")`. Specs remain in the ledger's `spec/**/*.md`; no second parser or spec authority is created in durable. Coverage text is diagnostic, not proof that a requirement passed.
