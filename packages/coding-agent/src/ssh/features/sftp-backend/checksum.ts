import { createHash } from "node:crypto";
import { addAbortSignal } from "node:stream";
import { PosixChecksum } from "../../utils/checksum";
import { RemoteFileChangedError } from "../../contracts/errors";
import type { SftpSession } from "./session";

/** Match existing edit tokens without holding an unbounded remote file in memory. */
export async function verifyChecksum(session: SftpSession, path: string, expected: string): Promise<void> {
	const sha256 = expected.startsWith("sha256:");
	const checksum = sha256 ? createHash("sha256") : new PosixChecksum();
	await session.call(async () => {
		const source = session.stream.createReadStream(path);
		if (session.signal) addAbortSignal(session.signal, source);
		for await (const chunk of source) checksum.update(chunk);
	});
	const actual = checksum instanceof PosixChecksum ? checksum.digest() : `sha256:${checksum.digest("hex")}`;
	if (actual !== expected) throw new RemoteFileChangedError(path);
}
