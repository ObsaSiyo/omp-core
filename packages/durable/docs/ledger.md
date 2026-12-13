# Ledger integration

`features/ledger` delegates cards, readiness, consistency checks and closure reports to the installed `ledger_db` tool. Pass a host-authorized native-tool invoker and the repository root to `readProjectLedgerReport`. The function returns the report, not a completion verdict: use the existing ledger evidence policy to interpret `CHECK PASS` or `CLOSE PASS`, and run actual checks before closing work.

The native ledger remains the card authority and its own revision/authorization checks remain mandatory for writes. This feature never writes cards or reads the ledger SQLite database directly.
