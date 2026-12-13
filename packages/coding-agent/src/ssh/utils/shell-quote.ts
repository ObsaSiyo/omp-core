/** Quote exactly one POSIX shell argument; never apply this to PowerShell commands. */
export function quotePosixArgument(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}
