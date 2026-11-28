import { readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

// Keep this list aligned with the scoped facade in remotion-entry.ts.
const mapped = new Set([
  "AbsoluteFill", "Composition", "Folder", "Freeze", "Sequence", "useCurrentFrame",
  "useVideoConfig", "interpolate", "spring", "Easing", "staticFile", "Img", "registerRoot",
]);
const migration: Record<string, string> = {
  Video: "Preprocess video to image frames before native rendering.",
  OffthreadVideo: "Preprocess video to image frames before native rendering.",
  Audio: "Use render({audioTracks}) with local 48 kHz stereo PCM16 WAV.",
  Loop: "Import Rendrix Loop and check its layout and iteration semantics.",
  Series: "Use Rendrix Series with Series.Item children.",
  "@remotion/media": "Convert sound to WAV and video to image frames before authoring.",
  "@remotion/transitions": "Compose overlapping Rendrix Sequences with Transition.",
  "@remotion/captions": "Adapt SRT to Rendrix parseSrt and Captions.",
  "@remotion/player": "Use rendrix/preview and rendrix/browser-player with native PNG frames.",
};
const ignored = new Set(["node_modules", ".git", "dist", "build", "target", "artifacts"]);
const root = resolve(Bun.argv[2] ?? ".");
let reports = 0;
let files = 0;

async function scan(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !ignored.has(entry.name) && !entry.name.startsWith(".")) await scan(path);
    if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
    files++;
    const source = ts.createSourceFile(path, await Bun.file(path).text(), ts.ScriptTarget.Latest, true);
    function report(node: ts.Node, api: string, reason: string) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      console.log(JSON.stringify({ file: relative(root, path), line: line + 1, api, reason }));
      reports++;
    }
    function inspectImport(node: ts.Node, specifier: string, names?: string[]) {
      if (specifier === "remotion") {
        if (!names?.length) report(node, specifier, "Inspect dynamic, side-effect or namespace imports manually.");
        for (const name of names ?? []) {
          if (!mapped.has(name)) report(node, name, migration[name] ?? "Use the compatibility matrix to replace this export.");
          else if (["interpolate", "spring", "Easing", "Sequence", "staticFile", "Img"].includes(name)) {
            report(node, name, "Review supported props, options and asset restrictions in the compatibility matrix.");
          }
        }
      } else if (specifier.startsWith("@remotion/") || specifier.startsWith("remotion/")) {
        report(node, specifier, migration[specifier] ?? "This package entry is outside the scoped Rendrix facade.");
      } else if (/\.css(?:\?|$)/.test(specifier)) {
        report(node, specifier, "Provide native-supported styles explicitly and check rendered pixels.");
      }
    }
    function visit(node: ts.Node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
        && ts.isStringLiteral(node.moduleSpecifier) && !(ts.isExportDeclaration(node) && node.isTypeOnly)) {
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
        if (!clause?.isTypeOnly) {
          const bindings = ts.isImportDeclaration(node) ? clause?.namedBindings : node.exportClause;
          const named = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings));
          const names = named ? bindings.elements.filter(item => !item.isTypeOnly)
            .map(item => (item.propertyName ?? item.name).text) : undefined;
          if (clause?.name) (names ?? []).push("default");
          if (clause?.name || !named || names?.length) {
            inspectImport(node, node.moduleSpecifier.text, names ?? (clause?.name ? ["default"] : undefined));
          }
        }
      }
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg)) inspectImport(node, arg.text);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(source);
        if (["canvas", "video", "audio", "iframe"].includes(tag)) {
          report(node, tag, "Replace browser-dependent output with native assets or timeline APIs.");
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
await scan(root);
console.error(`Scanned ${files} files, found ${reports} migration findings. Review runtime behavior separately.`);
