/** Windows paths in SSH URLs use /C:/...; / is the virtual drive listing. */
export function nativePath(path: string): string {
	if (/^\/[A-Za-z]:$/.test(path)) return `${path.slice(1)}\\`;
	if (/^[A-Za-z]:[\\/]/.test(path)) return path.replaceAll("/", "\\");
	if (/^\/[A-Za-z]:(?:\/|$)/.test(path)) return path.slice(1).replaceAll("/", "\\");
	throw new Error(`ssh://: Windows path must start with a drive, e.g. /C:/Users (received ${path})`);
}
