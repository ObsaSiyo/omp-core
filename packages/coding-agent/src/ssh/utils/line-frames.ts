export const MAX_FRAME = 4 * 1024 * 1024;

/** Callers set stream encoding to utf8 so split multibyte characters remain intact. */
export class LineFrames {
	#buffer = "";
	constructor(private readonly consume: (value: unknown) => void) {}
	push(chunk: string): void {
		this.#buffer += chunk;
		let end: number;
		while ((end = this.#buffer.indexOf("\n")) !== -1) {
			if (end > MAX_FRAME) throw new Error("SSH worker frame exceeds 4 MiB characters");
			const line = this.#buffer.slice(0, end);
			this.#buffer = this.#buffer.slice(end + 1);
			this.consume(JSON.parse(line));
		}
		if (this.#buffer.length > MAX_FRAME) throw new Error("SSH worker frame exceeds 4 MiB characters");
	}
	finish(): void {
		if (this.#buffer.length) throw new Error("SSH worker ended with an incomplete frame");
	}
}
