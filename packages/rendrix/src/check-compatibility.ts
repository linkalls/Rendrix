import { readdir, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const transitions = new Set(["fade", "slide", "wipe", "none", "iris", "clock-wipe"]);
const exportsByModule = new Map<string, Set<string>>([
  ["remotion", new Set(["AbsoluteFill", "Audio", "Composition", "Easing", "Folder", "Freeze", "Html5Audio", "Html5Video", "Img",
    "Loop", "OffthreadVideo", "Sequence", "Series", "Video", "interpolate", "interpolateColors", "measureSpring", "random", "registerRoot",
    "cancelRender", "getInputProps", "getRemotionEnvironment", "getStaticFiles", "spring", "staticFile", "useCurrentFrame", "useRemotionEnvironment", "useVideoConfig"])],
  ["@remotion/animation-utils", new Set(["interpolateStyles", "makeTransform", "matrix", "rotate", "scale", "scaleX", "scaleY", "translateX", "translateY"])],
  ["@remotion/studio", new Set(["getStaticFiles"])],
  ["@remotion/media", new Set(["Audio", "Video"])],
  ["@remotion/media-utils", new Set(["getAudioDurationInSeconds", "getImageDimensions"])],
  ["@remotion/captions", new Set(["parseSrt", "parseVtt", "serializeSrt", "createTikTokStyleCaptions"])],
  ["@remotion/transitions", new Set(["TransitionSeries", "linearTiming", "springTiming",
    "fade", "slide", "wipe", "none", "iris", "clockWipe"])],
]);
for (const name of transitions) {
  // The scoped runtime resolves these subpaths to the same module.
  exportsByModule.set("@remotion/transitions/" + name, exportsByModule.get("@remotion/transitions")!);
}

const excluded = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "artifacts"]);
const sourceFile = /\.[cm]?[jt]sx?$/i;

async function* sourceFiles(path: string): AsyncGenerator<string> {
  const entries = await readdir(path, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
  for (const entry of entries) {
    if (entry.name.startsWith(".") || excluded.has(entry.name)) continue;
    const file = join(path, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(file);
    else if (entry.isFile() && sourceFile.test(entry.name)) yield file;
  }
}

export type CompatibilityIssue = {
  file: string;
  line: number;
  column: number;
  api: string;
  migration: string;
};

function checkSource(file: ts.SourceFile, name: string, issues: CompatibilityIssue[]) {
  function add(node: ts.Node, api: string, migration: string) {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    issues.push({ file: name, line: line + 1, column: character + 1, api, migration });
  }
  function checkImport(module: string, node: ts.Node, names: readonly string[]) {
    const available = exportsByModule.get(module);
    if (available) {
      for (const symbol of names) {
        if (!available.has(symbol)) add(node, module + ":" + symbol,
          symbol === "delayRender" || symbol === "continueRender"
            ? "Resolve input data in calculateMetadata before rendering."
            : "Use a scoped export listed in the Rendrix compatibility matrix.");
      }
    } else if (module === "@remotion/player") {
      add(node, module, "Use withComponentPreview on the Bun host and rendrix/preview-player in the browser.");
    } else if (module.startsWith("@remotion/transitions/")) {
      add(node, module, "Use a supported transition or build a custom native CSS presentation.");
    } else if ((module.startsWith("@remotion/") || module.startsWith("remotion/"))) {
      add(node, module, "Replace this package with a native Rendrix API or pre-rendered assets.");
    } else if (/\.(?:scss|sass|less)(?:\?|$)/i.test(module)) {
      add(node, module, "Compile the stylesheet to CSS before importing it.");
    }
  }
  // Inspect names extracted directly from a literal require() or awaited import().
  // Do not guess computed properties or rest bindings.
  function directImportNames(call: ts.CallExpression): string[] {
    let value: ts.Expression = call;
    let awaited = false;
    while (ts.isParenthesizedExpression(value.parent) || ts.isAwaitExpression(value.parent)) {
      if (ts.isAwaitExpression(value.parent)) awaited = true;
      value = value.parent;
    }
    if (call.expression.kind === ts.SyntaxKind.ImportKeyword && !awaited) return [];
    const parent = value.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === value) {
      return [parent.name.text];
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === value &&
        ts.isStringLiteralLike(parent.argumentExpression)) {
      return [parent.argumentExpression.text];
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === value &&
        ts.isObjectBindingPattern(parent.name)) return bindingKeys(parent.name).map(key => key.text);
    return [];
  }
  function bindingKeys(pattern: ts.ObjectBindingPattern) {
    return pattern.elements.flatMap(element => {
      if (element.dotDotDotToken) return [];
      let key = element.propertyName ?? element.name;
      if (ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)) key = key.expression;
      return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? [key] : [];
    });
  }
  const namespaceImports = new Map<ts.NamespaceImport, string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier) ||
        !exportsByModule.has(statement.moduleSpecifier.text) || statement.importClause?.isTypeOnly) continue;
    const binding = statement.importClause?.namedBindings;
    if (binding && ts.isNamespaceImport(binding)) namespaceImports.set(binding, statement.moduleSpecifier.text);
  }
  const literalBindings = new Map<ts.VariableDeclaration, ts.CallExpression>();
  function collectLiteralBindings(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
        ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const)) {
      let value = node.initializer;
      let awaited = false;
      while (ts.isParenthesizedExpression(value) || ts.isAwaitExpression(value)) {
        if (ts.isAwaitExpression(value)) awaited = true;
        value = value.expression;
      }
      if (ts.isCallExpression(value) && value.arguments.length && ts.isStringLiteralLike(value.arguments[0]) &&
          exportsByModule.has(value.arguments[0].text) &&
          (value.expression.kind === ts.SyntaxKind.ImportKeyword ? awaited :
            ts.isIdentifier(value.expression) && value.expression.text === "require")) {
        literalBindings.set(node, value);
      }
    }
    ts.forEachChild(node, collectLiteralBindings);
  }
  collectLiteralBindings(file);

  let bindingChecker: ts.TypeChecker | undefined;
  function getDeclarations(expression: ts.Identifier): readonly ts.Declaration[] {
    if (!bindingChecker) {
      // Bind only the already parsed source. Do not resolve dependencies or load project settings.
      const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [], allowJs: true };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = (path) => path === file.fileName ? file : undefined;
      host.fileExists = (path) => path === file.fileName;
      host.readFile = (path) => path === file.fileName ? file.text : undefined;
      host.directoryExists = () => false;
      host.getDirectories = () => [];
      bindingChecker = ts.createProgram([file.fileName], options, host).getTypeChecker();
    }
    return bindingChecker.getSymbolAtLocation(expression)?.declarations ?? [];
  }
  function isModuleLoader(call: ts.CallExpression) {
    const callee = call.expression;
    return callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) && callee.text === "require" && !getDeclarations(callee).length);
  }
  function namespaceModule(expression: ts.Expression) {
    if (!namespaceImports.size && !literalBindings.size) return undefined;
    const visited = new Set<ts.VariableDeclaration>();
    while (true) {
      while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
      if (!ts.isIdentifier(expression)) return undefined;
      const declarations = getDeclarations(expression);
      if (declarations.length !== 1) return undefined;
      const declaration = declarations[0]!;
      if (ts.isNamespaceImport(declaration)) return namespaceImports.get(declaration);
      if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
          !declaration.initializer || !ts.isVariableDeclarationList(declaration.parent) ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || visited.has(declaration)) return undefined;
      const loader = literalBindings.get(declaration);
      if (loader) {
        const module = loader.arguments[0];
        return isModuleLoader(loader) && ts.isStringLiteralLike(module) ? module.text : undefined;
      }
      visited.add(declaration);
      expression = declaration.initializer;
    }
  }
  function visit(node: ts.Node) {
    // An object pattern reads its top-level keys from the namespace. A local
    // rename, nested pattern or default value does not change those keys.
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
      const module = namespaceModule(node.initializer);
      if (module) for (const key of bindingKeys(node.name)) checkImport(module, key, [key.text]);
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const member = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
      if ((ts.isIdentifier(member) && ts.isPropertyAccessExpression(node)) || ts.isStringLiteralLike(member)) {
        const module = namespaceModule(node.expression);
        if (module) checkImport(module, member, [member.text]);
      }
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)) {
      const names: string[] = [];
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        if (clause?.isTypeOnly) return;
        if (clause?.name) names.push("default");
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
          }
          if (!clause.name && !names.length && clause.namedBindings.elements.length) return;
        }
      } else {
        if (node.isTypeOnly) return;
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const element of node.exportClause.elements) {
            if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
          }
          if (!names.length && node.exportClause.elements.length) return;
        }
      }
      checkImport(node.moduleSpecifier.text, node.moduleSpecifier, names);
    } else if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteralLike(node.arguments[0]) &&
      isModuleLoader(node)) {
      checkImport(node.arguments[0].text, node.arguments[0], directImportNames(node));
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "getContext" && node.arguments.length &&
        ts.isStringLiteralLike(node.arguments[0]) && /^(2d|webgl2?|experimental-webgl|webgpu)$/.test(node.arguments[0].text)) {
      add(node.arguments[0], "getContext:" + node.arguments[0].text,
        "Render with native CSS/SVG or pre-render the canvas output as images or video.");
    } else if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) &&
      /^(canvas|iframe|video|audio)$/.test(node.tagName.text)) {
      add(node.tagName, "<" + node.tagName.text + ">",
        "Use native VideoClip, AudioClip, native CSS/SVG or pre-rendered images.");
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

/** Scan source text without importing or executing the project. */
export async function checkCompatibility(input: string) {
  const target = resolve(input);
  const directory = (await stat(target)).isDirectory();
  if (!directory && !sourceFile.test(target)) throw new Error("Compatibility check requires a JS/TS source file or directory");
  const issues: CompatibilityIssue[] = [];
  let scannedFiles = 0;
  for await (const path of directory ? sourceFiles(target) : [target]) {
    const file = ts.createSourceFile(path, await Bun.file(path).text(), ts.ScriptTarget.Latest, true);
    checkSource(file, directory ? relative(target, path) : relative(resolve(input, ".."), path), issues);
    scannedFiles++;
  }
  return { scannedFiles, issues };
}
