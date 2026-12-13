import { gzipSync } from "node:zlib";

/** Encode the script for transport; interpolate data with quotePowerShellLiteral before calling. */
export function buildPowerShellCommand(script: string): string {
	let encoded = Buffer.from(script, "utf16le").toString("base64");
	// cmd.exe limits remote command lines to 8191 characters. Compress only
	// longer scripts; stdin remains exclusively the raw file payload.
	if (encoded.length > 7500) {
		const packed = gzipSync(Buffer.from(script)).toString("base64");
		script =
			`$m = [IO.MemoryStream]::new([Convert]::FromBase64String('${packed}')); ` +
			`$g = [IO.Compression.GZipStream]::new($m, [IO.Compression.CompressionMode]::Decompress); ` +
			`$r = [IO.StreamReader]::new($g, [Text.Encoding]::UTF8); try { & ([scriptblock]::Create($r.ReadToEnd())) } finally { $r.Dispose(); $m.Dispose() }`;
		encoded = Buffer.from(script, "utf16le").toString("base64");
	}
	return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
}
