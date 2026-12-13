import type { RemoteOperationOptions } from "./transport";

export interface RemoteFileReadOptions extends RemoteOperationOptions {
	/** Maximum bytes to materialize; the helper fetches one extra byte to detect truncation. */
	maxBytes: number;
}

export interface RemoteFileReadResult {
	/** Raw file bytes, capped at `maxBytes`. */
	bytes: Uint8Array;
	/** True when the remote file was larger than `maxBytes` (`bytes` is the prefix). */
	truncated: boolean;
}

export interface RemoteFileWriteOptions extends RemoteOperationOptions {
	/** Replace atomically instead of preserving file identity; unsupported servers fail closed. */
	atomic?: boolean;
}

/** Classification of a remote path, used by the read handler's directory dispatch. */
export type RemotePathKind = "file" | "directory" | "other" | "missing";

export interface RemoteTransferProgress {
	bytesTransferred: number;
	totalBytes?: number;
}

export interface RemoteStreamOptions extends Omit<RemoteOperationOptions, "transport"> {
	onProgress?: (progress: RemoteTransferProgress) => void;
}

export interface RemoteUploadOptions extends RemoteStreamOptions {
	atomic?: boolean;
	/** When supplied, a short or oversized source is rejected before committing. */
	size?: number;
}
