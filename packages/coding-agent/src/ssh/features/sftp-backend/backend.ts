import { Readable, type Writable } from "node:stream";
import type { RemoteFileBackend } from "../../contracts/backend";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteStreamOptions, RemoteUploadOptions, RemoteTransferProgress } from "../../contracts/files";
import type { RemoteSubsystemRunner } from "../../contracts/transport";
import { withSftpSession } from "./session";
import { listDirectory, statPath } from "./metadata";
import { download, readBytes } from "./read";
import { upload } from "./write";

export interface SftpBackend {
	backend: RemoteFileBackend;
	download(
		target: SSHConnectionTarget,
		path: string,
		destination: Writable,
		options: RemoteStreamOptions,
	): Promise<RemoteTransferProgress>;
	upload(
		target: SSHConnectionTarget,
		path: string,
		source: Readable,
		options: RemoteUploadOptions,
	): Promise<RemoteTransferProgress>;
}

export function createSftpBackend(run: RemoteSubsystemRunner): SftpBackend {
	return {
		backend: {
			home: (target, options) =>
				withSftpSession(run, target, options, async session => {
					const home = await session.call(() => session.api.realpath("."));
					return /^[A-Za-z]:\//.test(home) ? `/${home}` : home;
				}),
			read: (target, path, options) =>
				withSftpSession(run, target, options, session => readBytes(session, path, options)),
			readForEdit: (target, path, options) =>
				withSftpSession(run, target, options, session => readBytes(session, path, options, true)),
			write: (target, path, content, options) =>
				withSftpSession(run, target, options, async session => {
					await upload(session, path, Readable.from([content]), { ...options, size: content.length });
				}),
			updateIfUnchanged: (target, path, content, checksum, options) =>
				withSftpSession(run, target, options, async session => {
					await upload(session, path, Readable.from([content]), { ...options, size: content.length }, checksum);
				}),
			stat: (target, path, options) => withSftpSession(run, target, options, session => statPath(session, path)),
			list: (target, path, options) =>
				withSftpSession(run, target, options, session => listDirectory(session, path)),
		},
		download: (target, path, destination, options) =>
			withSftpSession(run, target, options, session => download(session, path, destination, options)),
		upload: (target, path, source, options) =>
			withSftpSession(run, target, options, session => upload(session, path, source, options)),
	};
}
