import ts from "typescript";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const configPath = path.join(root, "tsconfig.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const cache = ts.createModuleResolutionCache(root, value => value, parsed.options);
let edges = 0;
const failures = [];
for (const file of parsed.fileNames) {
	const from = path.relative(root, file).split(path.sep).join("/");
	const source = ts.createSourceFile(file, ts.sys.readFile(file), ts.ScriptTarget.Latest, true);
	function visit(node) {
		const specifier =
			ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
				? node.moduleSpecifier
				: ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
					? node.arguments[0]
					: ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
						? node.argument.literal
						: undefined;
		if (
			specifier &&
			ts.isStringLiteral(specifier) &&
			(specifier.text.startsWith(".") || specifier.text.startsWith("@ssh/"))
		) {
			const resolved = ts.resolveModuleName(specifier.text, file, parsed.options, ts.sys, cache).resolvedModule;
			if (!resolved) failures.push(`${from}: unresolved ${specifier.text}`);
			else {
				edges++;
				const to = path.relative(root, resolved.resolvedFileName).split(path.sep).join("/");
				if (to.startsWith("../")) failures.push(`${from}: private dependency outside package: ${specifier.text}`);
				const sourceParts = from.split("/");
				const targetParts = to.split("/");
				if (sourceParts[0] === "features" && sourceParts.length > 2) {
					const feature = sourceParts[1];
					if (
						targetParts[0] === "features" &&
						(targetParts[1] !== feature || (targetParts[2] === "index.ts" && sourceParts[2] !== "index.ts"))
					)
						failures.push(`${from}: feature/barrel coupling to ${to}`);
					if (targetParts[0] === "tests" || ["index.ts", "extensions.ts", "worker.ts"].includes(to))
						failures.push(`${from}: composition/test dependency ${to}`);
				}
				if (
					["contracts", "utils"].includes(sourceParts[0]) &&
					(targetParts[0] === "features" ||
						targetParts[0] === "tests" ||
						["index.ts", "extensions.ts", "worker.ts"].includes(to))
				)
					failures.push(`${from}: shared layer depends on ${to}`);
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(source);
}
if (failures.length) throw new Error(failures.join("\n"));
console.log(`Dependency boundaries passed: ${parsed.fileNames.length} modules, ${edges} local imports.`);
