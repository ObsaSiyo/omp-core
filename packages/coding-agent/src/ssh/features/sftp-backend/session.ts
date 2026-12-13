import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { untilAborted, type ptree } from "@oh-my-pi/pi-utils";
import { SFTPStream, type Stats, type InputAttributes, type FileEntry } from "ssh2-streams";
import type { SSHConnectionTarget } from "../../contracts/connections";
import type { RemoteOperationOptions, RemoteSubsystemRunner } from "../../contracts/transport";

// Wire-decoded attributes are Stats instances; upstream FileEntry types omit their methods.
interface SftpFileEntry extends Omit<FileEntry, "attrs"> {
	attrs: Stats;
}

export interface SftpApi {
	open(path: string, flags: string, attributes: InputAttributes): Promise<Buffer>;
	close(handle: Buffer): Promise<void>;
	stat(path: string): Promise<Stats>;
	lstat(path: string): Promise<Stats>;
	fsetstat(handle: Buffer, attributes: InputAttributes): Promise<void>;
	setstat(path: string, attributes: InputAttributes): Promise<void>;
	realpath(path: string): Promise<string>;
	readlink(path: string): Promise<string>;
	mkdir(path: string, attributes: InputAttributes): Promise<void>;
	unlink(path: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	atomicRename(from: string, to: string): Promise<void>;
	opendir(path: string): Promise<Buffer>;
	readdir(handle: Buffer): Promise<SftpFileEntry[] | false>;
	write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number): Promise<void>;
	read(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number): Promise<number>;
}

function methods(sftp: SFTPStream): SftpApi {
	const readdir = promisify(sftp.readdir.bind(sftp));
	return {
		open: promisify(sftp.open.bind(sftp)),
		close: promisify(sftp.close.bind(sftp)),
		stat: promisify(sftp.stat.bind(sftp)),
		lstat: promisify(sftp.lstat.bind(sftp)),
		fsetstat: promisify(sftp.fsetstat.bind(sftp)),
		setstat: promisify(sftp.setstat.bind(sftp)),
		realpath: promisify(sftp.realpath.bind(sftp)),
		readlink: promisify(sftp.readlink.bind(sftp)),
		mkdir: promisify(sftp.mkdir.bind(sftp)),
		unlink: promisify(sftp.unlink.bind(sftp)),
		rename: promisify(sftp.rename.bind(sftp)),
		atomicRename: promisify(sftp.ext_openssh_rename.bind(sftp)),
		opendir: promisify(sftp.opendir.bind(sftp)),
		readdir: async handle => {
			try {
				return (await readdir(handle)) as SftpFileEntry[];
			} catch (error) {
				// Handle-based READDIR reports SSH_FX_EOF as status 1, unlike the path convenience API.
				if (error instanceof Error && "code" in error && error.code === 1) return false;
				throw error;
			}
		},
		write: promisify(sftp.writeData.bind(sftp)),
		read: promisify(sftp.readData.bind(sftp)),
	};
}

export interface SftpSession {
	stream: SFTPStream;
	api: SftpApi;
	signal?: AbortSignal;
	/** Cleanup gets a separate, shared five-second bound so cancellation can release owned artifacts. */
	call<T>(operation: () => Promise<T>, cleanup?: boolean): Promise<T>;
}

/** The library handles SFTP packets; this adapter only connects it to managed OpenSSH stdio. */
export async function withSftpSession<T>(
	run: RemoteSubsystemRunner,
	target: SSHConnectionTarget,
	opts: RemoteOperationOptions,
	operation: (session: SftpSession) => Promise<T>,
): Promise<T> {
	opts.signal?.throwIfAborted();
	const lifetime = new AbortController();
	const cancelHandshake = () => lifetime.abort(opts.signal?.reason);
	opts.signal?.addEventListener("abort", cancelHandshake, { once: true });
	let child: ptree.ChildProcess<"pipe">;
	try {
		child = await run(target, { signal: lifetime.signal, timeoutMs: 0 });
	} catch (error) {
		opts.signal?.removeEventListener("abort", cancelHandshake);
		throw error;
	}
	using _managed = child;
	const protocol = new SFTPStream();
	const input = Readable.from(child.stdout, { objectMode: false });
	const output = new Writable({
		write(chunk, _encoding, callback) {
			try {
				child.stdin.write(chunk);
				Promise.resolve(child.stdin.flush()).then(() => callback(), callback);
			} catch (error) {
				callback(error as Error);
			}
		},
		final(callback) {
			try {
				Promise.resolve(child.stdin.end()).then(() => callback(), callback);
			} catch (error) {
				callback(error as Error);
			}
		},
	});
	const failure = Promise.withResolvers<never>();
	// Keep background failure observed even between requests; each request races the original promise.
	void failure.promise.catch(() => {});
	let closing = false;
	const fail = (error: Error) => {
		failure.reject(error);
		if (!closing) lifetime.abort(error);
	};
	protocol.on("error", fail);
	input.on("error", fail);
	output.on("error", fail);
	const exited = child.exitedCleanly;
	void exited.then(() => {
		if (!closing) fail(new Error("SFTP subsystem closed unexpectedly"));
	}, fail);
	let completed = false;
	let cancellationTimer: NodeJS.Timeout | undefined;
	const cancelInFlight = () => {
		// Let an already-sent RPC report its handle/commit before cleanup; never keep a cancelled session alive indefinitely.
		cancellationTimer = setTimeout(() => lifetime.abort(opts.signal?.reason), 5_000);
		cancellationTimer.unref();
	};
	await using cleanup = new AsyncDisposableStack();
	cleanup.defer(async () => {
		closing = true;
		opts.signal?.removeEventListener("abort", cancelHandshake);
		opts.signal?.removeEventListener("abort", cancelInFlight);
		try {
			output.end();
			await untilAborted(AbortSignal.timeout(5_000), exited);
		} catch (error) {
			// A shutdown error must not replace the operation's original failure.
			if (completed) throw error;
		} finally {
			clearTimeout(cancellationTimer);
			lifetime.abort();
			input.destroy();
			output.destroy();
			protocol.destroy();
		}
	});
	const ready = once(protocol, "ready");
	protocol.pipe(output);
	input.pipe(protocol);
	await untilAborted(opts.signal, () => Promise.race([ready, failure.promise]));
	opts.signal?.removeEventListener("abort", cancelHandshake);
	opts.signal?.throwIfAborted();
	opts.signal?.addEventListener("abort", cancelInFlight, { once: true });
	let cleanupSignal: AbortSignal | undefined;
	const session: SftpSession = {
		stream: protocol,
		api: methods(protocol),
		signal: opts.signal,
		call: (request, cleanup = false) => {
			if (cleanup)
				return untilAborted((cleanupSignal ??= AbortSignal.timeout(5_000)), () =>
					Promise.race([request(), failure.promise]),
				);
			opts.signal?.throwIfAborted();
			return Promise.race([request(), failure.promise]);
		},
	};
	const result = await operation(session);
	completed = true;
	return result;
}
