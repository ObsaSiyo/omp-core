import type { RemoteFileBackend } from "../../contracts/backend";
import type { RemoteCommandRunner } from "../../contracts/transport";
import { windowsList } from "./directory";
import { windowsHome } from "./home";
import { run } from "./powershell";
import { windowsRead } from "./read";
import { windowsStat } from "./stat";
import { windowsWrite } from "./write";

export function createPowerShellBackend(spawn: RemoteCommandRunner) {
	const execute = run.bind(undefined, spawn);
	const windows = {
		home: windowsHome.bind(undefined, execute),
		read: windowsRead.bind(undefined, execute),
		write: windowsWrite.bind(undefined, execute),
		stat: windowsStat.bind(undefined, execute),
		list: windowsList.bind(undefined, execute),
	};
	const backend: RemoteFileBackend = {
		home: windows.home,
		read: (target, path, opts) => windows.read(target, path, opts.maxBytes, opts),
		write: windows.write,
		readForEdit: (target, path, opts) => windows.read(target, path, opts.maxBytes, opts, true),
		updateIfUnchanged: (target, path, content, checksum, opts) =>
			windows.write(target, path, content, opts, checksum),
		stat: windows.stat,
		list: windows.list,
	};
	return { backend, windows };
}
