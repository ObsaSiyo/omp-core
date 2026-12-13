import { build } from "esbuild";
import { fileURLToPath } from "node:url";

await build({
	absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
	entryPoints: { extensions: "extensions.ts", client: "features/worker/client.ts" },
	outdir: "dist",
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	external: ["zod", "@sinclair/typebox"],
	legalComments: "linked",
});
