import {
	REMOTE_MISSING_EXIT as MISSING,
	REMOTE_SYMLINK_EXIT as SYMLINK,
	REMOTE_DIRECTORY_EXIT as DIRECTORY,
	REMOTE_SPECIAL_EXIT as SPECIAL,
} from "../../contracts/errors";

export const EDIT_GUARD = `
$item = Get-Entry $p
if ($null -eq $item) { exit ${MISSING} }
if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { Write-Utf8 ($item.Target -join ', '); exit ${SYMLINK} }
if ($item.PSIsContainer) { exit ${DIRECTORY} }
if ($item.Attributes -band [IO.FileAttributes]::Device) { exit ${SPECIAL} }
`;
