# Command execution

[command-execution/](../features/command-execution/) captures bounded stdout from an injected command runner. It imports shared contracts, not connection or resilience implementations.

The public `executeRemoteCommand` composition supplies the OpenSSH runner and non-retrying mutation policy. Successful calls return stdout, stderr and exit code zero. Nonzero exits, cancellation and output overflow reject the operation; remote effects may already have occurred.

Commands run in the remote native login shell. This feature does not translate shell languages or interpolate local shell arguments. Stdout defaults to 64 KiB and may be capped at up to 1 MiB. Process disposal interrupts an excessive-output producer rather than silently returning truncated success.

See [command tests](../tests/command-execution/).
