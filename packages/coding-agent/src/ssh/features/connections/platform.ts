import type { SshPlatform } from "../../contracts/connections";

export function supportsSshControlMaster(platform: SshPlatform = process.platform): boolean {
	return platform !== "win32";
}
