import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { TempDir } from "@oh-my-pi/pi-utils";
import fc from "fast-check";
import { quotePosixArgument } from "../../utils/shell-quote";
import { buildRemoteCommand, wrapInPosixShell } from "../../index";

const unicode = fc
	.integer({ min: 0x80, max: 0x10ffff })
	.filter(codePoint => codePoint < 0xd800 || codePoint > 0xdfff)
	.map(codePoint => String.fromCodePoint(codePoint));
const shellText = fc
	.array(
		fc.oneof(
			unicode,
			fc.constantFrom(
				"a",
				"0",
				" ",
				"'",
				'"',
				"$",
				"`",
				";",
				"\\",
				"\n",
				"\r",
				"(",
				")",
				"&",
				"|",
				"*",
				"?",
				"[",
				"]",
				"-",
			),
		),
		{ maxLength: 24 },
	)
	.map(characters => characters.join(""));

// Use portable filename characters; some valid Unicode scalars are rejected by APFS.
// The command argument generator above still covers the full Unicode scalar range.
const filename = fc
	.array(fc.constantFrom("中", "é", "🧪", "'", '"', "\\", "\n", "$", ";", "`", " ", "-", "a"), { maxLength: 24 })
	.map(characters => characters.join(""));

describe("SSH utility properties", () => {
	it("rejects arbitrary option-like hosts and usernames before invoking SSH", async () => {
		await fc.assert(
			fc.asyncProperty(fc.string({ unit: "grapheme", maxLength: 80 }), async suffix => {
				await expect(buildRemoteCommand({ name: "property", host: `-${suffix}` }, "true")).rejects.toThrow(
					/must not begin with/,
				);
				await expect(
					buildRemoteCommand({ name: "property", host: "host", username: `-${suffix}` }, "true"),
				).rejects.toThrow(/must not begin with/);
			}),
			{ seed: 17532, numRuns: 100 },
		);
	});

	it.skipIf(process.platform === "win32")(
		"writes arbitrary Unicode arguments to filenames containing shell syntax through nested shells",
		async () => {
			using dir = TempDir.createSync("ssh-quoting-properties-");
			await fc.assert(
				fc.asyncProperty(shellText, filename, async (text, name) => {
					const file = dir.join(`file-${name}`);
					await fs.writeFile(file, "before");
					try {
						const command = `printf '%s' ${quotePosixArgument(text)} > ${quotePosixArgument(file)}`;
						const child = Bun.spawn(["sh", "-c", wrapInPosixShell("sh", command)], {
							stdout: "pipe",
							stderr: "pipe",
						});
						const [exitCode, stdout, stderr] = await Promise.all([
							child.exited,
							new Response(child.stdout).text(),
							new Response(child.stderr).text(),
						]);
						expect({ exitCode, stdout, stderr }).toEqual({
							exitCode: 0,
							stdout: "",
							stderr: "",
						});
						expect(await fs.readFile(file, "utf8")).toBe(text);
					} finally {
						await fs.unlink(file);
					}
				}),
				{
					seed: 15974,
					numRuns: 60,
					examples: [
						["quotes'\"\\", "quotes'\"\\"],
						["$(printf injected);`printf injected`", "$(printf injected);`printf injected`"],
						["日本語 🧪\n\r", "日本語 🧪\n\r"],
						[" *?[a]&|()", " *?[a]&|()"],
						["\u{113b6}", "unicode"],
					],
				},
			);
		},
	);
});
