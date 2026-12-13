import { quotePosixArgument } from "../../utils/shell-quote";
import { REMOTE_BUSY_EXIT } from "../../contracts/errors";

/** Stage privately, verify the byte count, then acquire an exclusive cooperating-writer marker. */
export function stageWrite(path: string, bytes: number, createParents: boolean): string {
	const token = crypto.randomUUID();
	const temporary = `${path}.omp-tmp.${token}`;
	return (
		`p=${quotePosixArgument(path)}; t=${quotePosixArgument(temporary)}; l="$p.omp-lock"; owned=; staged=; ` +
		`cleanup() { if [ "$staged" = yes ]; then rm -f -- "$t"; fi; ` +
		`if [ "$owned" = yes ] && [ "$(cat "$l" 2>/dev/null)" = ${quotePosixArgument(token)} ]; then rm -f -- "$l"; fi; }; ` +
		`trap cleanup 0; trap 'exit 130' 1 2 15; umask 077; ` +
		(createParents ? `mkdir -p -- "$(dirname "$p")" || exit 1; ` : "") +
		`(set -C; : > "$t") || exit 1; staged=yes; cat > "$t" || exit 1; ` +
		`[ "$(wc -c < "$t" | tr -d '[:space:]')" = '${bytes}' ] || { echo 'ssh://: incomplete transfer; destination unchanged' >&2; exit 1; }; ` +
		`if [ -e "$l" ] || [ -L "$l" ]; then echo 'ssh://: destination is locked' >&2; exit ${REMOTE_BUSY_EXIT}; fi; ` +
		`(set -C; printf '%s' ${quotePosixArgument(token)} > "$l") 2>/dev/null || { echo 'ssh://: destination is locked' >&2; exit ${REMOTE_BUSY_EXIT}; }; owned=yes; `
	);
}

/** Atomic replacement preserves ordinary mode bits, but intentionally changes file identity. */
export function commitRegularFile(atomic: boolean | undefined): string {
	if (!atomic) return `cat "$t" > "$p"`;
	return (
		`[ -w "$p" ] || { echo 'ssh://: destination is not writable' >&2; exit 1; }; ` +
		`mode=$(stat -c '%a' -- "$p" 2>/dev/null || stat -f '%Lp' "$p") || exit 1; ` +
		`chmod "$(printf '%03o' "$((0$mode & 0777))")" "$t" || exit 1; mv -f -- "$t" "$p"`
	);
}
