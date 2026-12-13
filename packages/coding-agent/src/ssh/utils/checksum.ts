const CKSUM_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let byte = 0; byte < 256; byte++) {
		let crc = byte << 24;
		for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
		table[byte] = crc >>> 0;
	}
	return table;
})();

function updateCrc(crc: number, bytes: Uint8Array): number {
	for (const byte of bytes) crc = ((crc << 8) ^ CKSUM_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
	return crc;
}

function finishCrc(crc: number, size: number): string {
	for (let length = size; length > 0; length = Math.floor(length / 256)) {
		crc = ((crc << 8) ^ CKSUM_TABLE[((crc >>> 24) ^ (length & 0xff)) & 0xff]) >>> 0;
	}
	return `${~crc >>> 0} ${size}`;
}

/** POSIX cksum output for stdin, including its byte length. */
export function posixCksum(bytes: Uint8Array): string {
	return finishCrc(updateCrc(0, bytes), bytes.length);
}

/** Incremental checksum for bounded-memory guarded transfers. */
export class PosixChecksum {
	#crc = 0;
	#size = 0;
	update(bytes: Uint8Array): void {
		this.#crc = updateCrc(this.#crc, bytes);
		this.#size += bytes.length;
	}
	digest(): string {
		return finishCrc(this.#crc, this.#size);
	}
}
