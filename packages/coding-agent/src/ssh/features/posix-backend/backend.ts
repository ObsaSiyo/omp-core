import type { RemoteFileBackend } from "../../contracts/backend";
import type { PosixBackendDependencies } from "./dependencies";
import { listRemoteDir } from "./directory";
import { readRemoteFileForEdit, updateRemoteFileIfUnchanged } from "./edit";
import { remoteHomeDirectory } from "./home";
import { readRemoteFile } from "./read";
import { statRemotePath } from "./stat";
import { writeRemoteFile } from "./write";

export function createPosixBackend(deps: PosixBackendDependencies): RemoteFileBackend {
	return {
		home: remoteHomeDirectory.bind(undefined, deps),
		read: readRemoteFile.bind(undefined, deps),
		write: writeRemoteFile.bind(undefined, deps),
		readForEdit: readRemoteFileForEdit.bind(undefined, deps),
		updateIfUnchanged: updateRemoteFileIfUnchanged.bind(undefined, deps),
		stat: statRemotePath.bind(undefined, deps),
		list: listRemoteDir.bind(undefined, deps),
	};
}
