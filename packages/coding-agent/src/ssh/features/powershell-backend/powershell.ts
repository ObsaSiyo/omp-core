import type { SSHConnectionTarget } from "../../contracts/connections";
import { buildPowerShellCommand } from "@ssh/utils/powershell-command";
import { ptree } from "@oh-my-pi/pi-utils";
import type { RemoteCommandRunner } from "../../contracts/transport";

// Only absence is treated as missing; access and provider errors must survive.
const PRELUDE = `
$ErrorActionPreference = 'Stop'
function Get-Entry([string] $path) {
	try { Get-Item -LiteralPath $path -Force -ErrorAction Stop }
	catch [System.Management.Automation.ItemNotFoundException] { return $null }
}
function Write-Utf8([string] $value) {
	$bytes = [Text.UTF8Encoding]::new($false).GetBytes($value)
	[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
}
`;

export async function run(
	spawn: RemoteCommandRunner,
	target: SSHConnectionTarget,
	body: string,
	opts: { signal?: AbortSignal; timeoutMs?: number },
	stdin?: Uint8Array,
): Promise<ptree.ChildProcess> {
	opts.signal?.throwIfAborted();
	const script = `${PRELUDE}\ntry { ${body} } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`;
	const command = buildPowerShellCommand(script);
	return spawn(target, command, opts, stdin);
}

export async function exitCode(child: ptree.ChildProcess, reserved: readonly number[]): Promise<number> {
	try {
		await child.exitedCleanly;
		return 0;
	} catch (error) {
		if (error instanceof ptree.NonZeroExitError && reserved.includes(error.exitCode)) return error.exitCode;
		throw error;
	}
}
