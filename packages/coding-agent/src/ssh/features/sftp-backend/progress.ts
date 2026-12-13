import { Transform } from "node:stream";
import type { RemoteStreamOptions, RemoteTransferProgress } from "../../contracts/files";

export interface ProgressMeter {
	stream: Transform;
	result(): RemoteTransferProgress;
}

export function progressMeter(options: RemoteStreamOptions, totalBytes?: number): ProgressMeter {
	let bytesTransferred = 0;
	return {
		stream: new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				try {
					bytesTransferred += chunk.length;
					options.onProgress?.({ bytesTransferred, totalBytes });
					callback(null, chunk);
				} catch (error) {
					callback(error as Error);
				}
			},
		}),
		result: () => ({ bytesTransferred, totalBytes }),
	};
}
