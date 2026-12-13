/** Quote a PowerShell string literal; not an escape function for POSIX shells or cmd.exe. */
export function quotePowerShellLiteral(value: string): string {
	return `'${value.replaceAll("'", "''")}'`;
}
