import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ConcatSink } from "@oh-my-pi/pi-utils";
import { z } from "zod";
import type {
	RemoteFileReadOptions,
	RemoteFileReadResult,
	RemoteStreamOptions,
	RemoteTransferProgress,
} from "../../contracts/files";
import type { SftpSession } from "./session";
import { guardFile, missing, validatePath } from "./metadata";
import { progressMeter } from "./progress";

const sizeSchema = z
	.number()
	.int()
	.min(0)
	.max(Number.MAX_SAFE_INTEGER - 1);

export async function readBytes(
	session: SftpSession,
	path: string,
	options: RemoteFileReadOptions,
	forEdit = false,
): Promise<RemoteFileReadResult> {
	validatePath(path);
	const maxBytes = sizeSchema.parse(options.maxBytes);
	if (forEdit) await guardFile(session, path);
	const chunks = new ConcatSink();
	const source = session.stream.createReadStream(path, { start: 0, end: maxBytes });
	const sink = new Writable({
		write(chunk: Buffer, _encoding, callback) {
			chunks.append(chunk);
			callback();
		},
	});
	try {
		await session.call(() => pipeline(source, sink, { signal: session.signal }));
	} catch (error) {
		if (missing(error))
			throw Object.assign(new Error(`SFTP file does not exist: ${path}`, { cause: error }), { code: "ENOENT" });
		throw error;
	}
	const bytes = chunks.flush() ?? new Uint8Array(0);
	return { bytes: bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes, truncated: bytes.length > maxBytes };
}

export async function download(
	session: SftpSession,
	path: string,
	destination: Writable,
	options: RemoteStreamOptions,
): Promise<RemoteTransferProgress> {
	const stats = await session.call(() => session.api.stat(validatePath(path)));
	if (!stats.isFile()) throw new Error("SFTP downloads require a regular file");
	const meter = progressMeter(options, stats.size);
	await session.call(() =>
		pipeline(session.stream.createReadStream(path), meter.stream, destination, { signal: session.signal }),
	);
	return meter.result();
}
