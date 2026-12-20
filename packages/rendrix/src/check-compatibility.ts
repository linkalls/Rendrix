import { readdir, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { createRemotionStaticFile, readRemotionAssetMap, remotionPublicDirectory } from "./remotion-assets";
import { seriesItemSpan } from "./sequence-clock";

const browser3dEntries = new Set(["@remotion/three", "@react-three/fiber", "three/webgpu"]);
const browser3dRenderers = new Set(["WebGLRenderer", "WebGPURenderer"]);
const browser3dMigration = "Native export does not run a browser 3D renderer. Pre-render the 3D scene to local frames or video, or replace it with native CSS/SVG.";
const canvasMigration = "Render with native CSS/SVG or pre-render the canvas output as images or video.";
const canvasContexts = new Set(["2d", "webgl", "webgl2", "experimental-webgl", "webgpu", "bitmaprenderer"]);

const transitions = new Set(["fade", "slide", "wipe", "none", "iris", "clock-wipe"]);
const exportsByModule = new Map<string, Set<string>>([
  ["remotion", new Set(["AbsoluteFill", "AnimatedImage", "Artifact", "Audio", "Composition", "Easing", "Folder", "Freeze", "Html5Audio", "Html5Video", "Img",
    "Loop", "OffthreadVideo", "Sequence", "Series", "Solid", "Still", "Track", "Video", "interpolate", "interpolateColors", "measureSpring", "random", "registerRoot",
    "cancelRender", "getInputProps", "getRemotionEnvironment", "getStaticFiles", "spring", "staticFile", "useCurrentFrame", "useCurrentScale", "usePixelDensity", "useRemotionEnvironment", "useVideoConfig"])],
  ["@remotion/animation-utils", new Set(["interpolateStyles", "makeTransform", "matrix", "rotate", "rotateX", "rotateY", "rotateZ", "scale", "scaleX", "scaleY", "skew", "skewX", "skewY", "translate", "translateX", "translateY"])],
  ["@remotion/gif", new Set(["Gif", "getGifDurationInSeconds"])],
  ["@remotion/fonts", new Set(["loadFont"])],
  ["@remotion/layout-utils", new Set(["measureText", "fitText", "fillTextBox", "fitTextOnNLines"])],
  ["@remotion/studio", new Set(["getStaticFiles"])],
  ["@remotion/noise", new Set(["noise2D", "noise3D", "noise4D"])],
  ["@remotion/motion-blur", new Set(["Trail"])],
  ["@remotion/paths", new Set(["getLength", "getPointAtLength", "evolvePath", "getTangentAtLength", "getBoundingBox", "translatePath", "resetPath", "centerPath", "scalePath", "normalizePath", "getSubpaths", "reversePath", "interpolatePath", "interpolatePaths", "cutPath"])],
  ["@remotion/rounded-text-box", new Set(["createRoundedTextBox"])],
  ["@remotion/shapes", new Set(["Circle", "Ellipse", "makeCircle", "makeEllipse", "Rect", "makeRect", "Triangle", "makeTriangle", "Polygon", "Star", "makePolygon", "makeStar", "Pie", "makePie"])],
  ["@remotion/media", new Set(["Audio", "Video"])],
  ["@remotion/media-utils", new Set(["getAudioDurationInSeconds", "getImageDimensions", "getVideoMetadata",
    "getAudioData", "useAudioData", "useWindowedAudioData", "getWaveformPortion", "visualizeAudioWaveform", "createSmoothSvgPath", "visualizeAudio"])],
  ["@remotion/captions", new Set(["parseSrt", "parseVtt", "serializeSrt", "createTikTokStyleCaptions"])],
  ["@remotion/transitions", new Set(["TransitionSeries", "linearTiming", "springTiming", "useTransitionProgress",
    "fade", "slide", "wipe", "none", "iris", "clockWipe"])],
]);
for (const name of transitions) {
  // The scoped runtime resolves these subpaths to the same module.
  exportsByModule.set("@remotion/transitions/" + name, exportsByModule.get("@remotion/transitions")!);
}

// Only adapters that explicitly resolve HTTP(S) through the local asset map.
const jsxMediaByModule = new Map<string, Set<string>>([
  ["remotion", new Set(["Img", "AnimatedImage", "Audio", "Html5Audio", "Video", "Html5Video", "OffthreadVideo"])],
  ["@remotion/media", new Set(["Audio", "Video"])],
  ["@remotion/gif", new Set(["Gif"])],
]);
const sourceFunctionsByModule = new Map<string, Set<string>>([
  ["@remotion/gif", new Set(["getGifDurationInSeconds"])],
  ["@remotion/media-utils", new Set(["getAudioDurationInSeconds", "getImageDimensions", "getVideoMetadata", "getAudioData", "useAudioData"])],
]);

const sourceOptionByModule = new Map<string, ReadonlyMap<string, string>>([
  ["@remotion/fonts", new Map([["loadFont", "url"]])],
  ["@remotion/media-utils", new Map([["useWindowedAudioData", "src"]])],
]);

const excluded = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "artifacts"]);
const sourceFile = /\.[cm]?[jt]sx?$/i;
const browserMediaProps = new Set([
  "onError", "onVideoFrame", "onAutoPlayError", "crossOrigin", "preload", "pauseWhenBuffering",
  "showInTimeline", "premountFor", "postmountFor", "stack", "ref",
]);
const cropProps = new Set(["cropLeft", "cropRight", "cropTop", "cropBottom"]);
const checkedMediaProps = new Set([...browserMediaProps, "src",
  "playbackRate", "toneFrequency", "audioStreamIndex", "trimBefore", "trimAfter", "startFrom", "endAt", "durationInFrames", "loopVolumeCurveBehavior", "volume",
]);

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

function scanSourceSyntax(file: ts.SourceFile, name: string, issues: CompatibilityIssue[]) {
  // createSourceFile records parser errors without loading modules or running the project.
  const diagnostics = (file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
    const { line, character } = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
    issues.push({ file: name, line: line + 1, column: character + 1, api: "source:syntax",
      migration: `Fix the syntax before relying on this compatibility scan (TS${diagnostic.code}: ${message}).` });
  }
}

function checkSource(file: ts.SourceFile, name: string, issues: CompatibilityIssue[], mappedSources: Readonly<Record<string, string>>, hasPublicFile?: (name: string) => boolean,
  onLiteralImport?: (specifier: string, node: ts.Expression) => void) {
  scanSourceSyntax(file, name, issues);
  function add(node: ts.Node, api: string, migration: string) {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    issues.push({ file: name, line: line + 1, column: character + 1, api, migration });
  }
  function checkImport(module: string, node: ts.Node, names: readonly string[], moduleSite = false) {
    if (browser3dEntries.has(module)) {
      // One diagnostic at the import, not another for every namespace/read site.
      if (moduleSite) add(node, module, browser3dMigration);
      return;
    }
    if (module === "three") {
      // Three.js math and scene data do not by themselves need a browser.
      for (const symbol of names) {
        if (browser3dRenderers.has(symbol)) add(node, module + ":" + symbol, browser3dMigration);
      }
      return;
    }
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
  function bindingKey(element: ts.BindingElement) {
    if (element.dotDotDotToken) return undefined;
    let key = element.propertyName ?? element.name;
    if (ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)) key = key.expression;
    return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key : undefined;
  }
  function bindingKeys(pattern: ts.ObjectBindingPattern) {
    return pattern.elements.flatMap(element => bindingKey(element) ?? []);
  }
  function externalImportAssignment(node: ts.Node) {
    if (!ts.isImportEqualsDeclaration(node) || node.isTypeOnly ||
        !ts.isExternalModuleReference(node.moduleReference)) return undefined;
    const specifier = node.moduleReference.expression;
    return specifier && ts.isStringLiteralLike(specifier) ? specifier : undefined;
  }
  const tracksNamespace = (module: string) => module === "three" || exportsByModule.has(module);
  const namespaceImports = new Map<ts.NamespaceImport | ts.ImportEqualsDeclaration, string>();
  for (const statement of file.statements) {
    if (ts.isImportEqualsDeclaration(statement)) {
      const specifier = externalImportAssignment(statement);
      if (specifier && tracksNamespace(specifier.text)) namespaceImports.set(statement, specifier.text);
      continue;
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier) ||
        !tracksNamespace(statement.moduleSpecifier.text) || statement.importClause?.isTypeOnly) continue;
    const binding = statement.importClause?.namedBindings;
    if (binding && ts.isNamespaceImport(binding)) namespaceImports.set(binding, statement.moduleSpecifier.text);
  }
  const literalBindings = new Map<ts.VariableDeclaration, ts.CallExpression>();
  function collectLiteralBindings(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && (ts.isIdentifier(node.name) || ts.isObjectBindingPattern(node.name)) && node.initializer &&
        ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const)) {
      let value = node.initializer;
      let awaited = false;
      while (ts.isParenthesizedExpression(value) || ts.isAwaitExpression(value)) {
        if (ts.isAwaitExpression(value)) awaited = true;
        value = value.expression;
      }
      if (ts.isCallExpression(value) &&
          (value.expression.kind === ts.SyntaxKind.ImportKeyword ? awaited :
            ts.isIdentifier(value.expression) && value.expression.text === "require")) {
        const specifier = sourceLiteral(value.arguments[0]);
        if (specifier && tracksNamespace(specifier.text)) literalBindings.set(node, value);
      }
    }
    ts.forEachChild(node, collectLiteralBindings);
  }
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
    // In {src}, the name denotes both a property and a reference to a local value.
    // Follow the value binding, not the symbol declared by the object property.
    const parent = expression.parent;
    const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === expression
      ? bindingChecker.getShorthandAssignmentValueSymbol(parent)
      : bindingChecker.getSymbolAtLocation(expression);
    return symbol?.declarations ?? [];
  }
  function isModuleLoader(call: ts.CallExpression) {
    const callee = call.expression;
    return callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) && callee.text === "require" && !getDeclarations(callee).length);
  }
  function literalModuleForBinding(declaration: ts.VariableDeclaration) {
    const loader = literalBindings.get(declaration);
    const specifier = sourceLiteral(loader?.arguments[0]);
    return loader && specifier && isModuleLoader(loader) ? specifier.text : undefined;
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
      if (ts.isNamespaceImport(declaration) || ts.isImportEqualsDeclaration(declaration)) return namespaceImports.get(declaration);
      if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) ||
          !declaration.initializer || !ts.isVariableDeclarationList(declaration.parent) ||
          !(declaration.parent.flags & ts.NodeFlags.Const) || visited.has(declaration)) return undefined;
      if (literalBindings.has(declaration)) return literalModuleForBinding(declaration);
      visited.add(declaration);
      expression = declaration.initializer;
    }
  }
  function importedExport(expression: ts.Expression): { module: string; name: string } | undefined {
    for (let hop = 0; hop <= 16; hop++) {
      while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
      if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
        const module = namespaceModule(expression.expression);
        return module ? { module, name: expression.argumentExpression.text } : undefined;
      }
      if (ts.isPropertyAccessExpression(expression)) {
        const module = namespaceModule(expression.expression);
        return module ? { module, name: expression.name.text } : undefined;
      }
      if (!ts.isIdentifier(expression)) return undefined;
      const declarations = getDeclarations(expression);
      const declaration = declarations[0];
      if (declarations.length !== 1 || !declaration) return undefined;
      if (ts.isImportSpecifier(declaration)) {
        const clause = declaration.parent.parent;
        if (declaration.isTypeOnly || clause.isTypeOnly || !ts.isImportDeclaration(clause.parent) ||
            !ts.isStringLiteralLike(clause.parent.moduleSpecifier)) return undefined;
        return { module: clause.parent.moduleSpecifier.text, name: (declaration.propertyName ?? declaration.name).text };
      }
      // Resolve only direct const object bindings from a known namespace.
      // Do not guess defaults, rest objects, nested bindings, or computed keys.
      if (ts.isBindingElement(declaration)) {
        const pattern = declaration.parent;
        if (declaration.dotDotDotToken || declaration.initializer || !ts.isObjectBindingPattern(pattern) ||
            !ts.isIdentifier(declaration.name) || !ts.isVariableDeclaration(pattern.parent) ||
            !pattern.parent.initializer || !ts.isVariableDeclarationList(pattern.parent.parent) ||
            !(pattern.parent.parent.flags & ts.NodeFlags.Const) ||
            pattern.parent.getEnd() > expression.getStart(file)) return undefined;
        const key = bindingKey(declaration);
        const module = key && (literalModuleForBinding(pattern.parent) ?? namespaceModule(pattern.parent.initializer));
        return module && key ? { module, name: key.text } : undefined;
      }
      if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const) ||
          declaration.getEnd() > expression.getStart(file)) return undefined;
      expression = declaration.initializer;
    }
    return undefined;
  }
  function remotionTimelineTag(tag: ts.JsxTagNameExpression): "Sequence" | "Series" | "Series.Sequence" | "Loop" | "Freeze" | "Track" | "TransitionSeries" | "TransitionSeries.Sequence" | undefined {
    if (ts.isJsxNamespacedName(tag)) return undefined;
    if (ts.isPropertyAccessExpression(tag) && tag.name.text === "Sequence") {
      const parent = importedExport(tag.expression);
      if (parent?.module === "remotion" && parent.name === "Series") return "Series.Sequence";
      if (parent?.module === "@remotion/transitions" && parent.name === "TransitionSeries") return "TransitionSeries.Sequence";
    }
    const match = importedExport(tag);
    if (match?.module === "@remotion/transitions" && match.name === "TransitionSeries") return "TransitionSeries";
    if (match?.module !== "remotion") return undefined;
    if (match.name === "Sequence" || match.name === "Series" || match.name === "Loop" || match.name === "Freeze" || match.name === "Track") return match.name;
    return undefined;
  }
  // Follow only same-file immutable aliases. Callers still check the resulting syntax.
  function literalExpression(input: ts.Expression | undefined): ts.Expression | undefined {
    for (let hop = 0; input && hop <= 16; hop++) {
      while (ts.isParenthesizedExpression(input)) input = input.expression;
      if (!ts.isIdentifier(input)) return input;
      const declarations = getDeclarations(input);
      const declaration = declarations[0];
      if (declarations.length !== 1 || !declaration || !ts.isVariableDeclaration(declaration) ||
          !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const) ||
          declaration.getEnd() > input.getStart(file)) return undefined;
      input = declaration.initializer;
    }
    return undefined;
  }
  function sourceLiteral(input: ts.Expression | undefined): ts.StringLiteralLike | undefined {
    const value = literalExpression(input);
    return value && ts.isStringLiteralLike(value) ? value : undefined;
  }
  collectLiteralBindings(file);
  const assignedModules = Array.from(namespaceImports.values());
  const mayUseScopedMedia = literalBindings.size > 0 || assignedModules.some(module => jsxMediaByModule.has(module)) || file.statements.some(statement =>
    ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier) &&
    jsxMediaByModule.has(statement.moduleSpecifier.text));

  const mayUseSourceFunctions = assignedModules.some(module => sourceFunctionsByModule.has(module)) || file.statements.some(statement =>
    ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier) &&
    sourceFunctionsByModule.has(statement.moduleSpecifier.text));
  // Fold only bounded, string-only expressions. Do not inspect properties,
  // execute calls, coerce other types, or follow mutable/cross-file bindings.
  function assetSource(input: ts.Expression | undefined): string | undefined {
    let remaining = 64;
    function fold(node: ts.Expression | undefined): string | undefined {
      if (--remaining < 0) return undefined;
      const value = literalExpression(node);
      if (!value) return undefined;
      if (ts.isStringLiteralLike(value)) return value.text.length <= 8192 ? value.text : undefined;
      if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const left = fold(value.left), right = fold(value.right);
        return left !== undefined && right !== undefined && left.length + right.length <= 8192 ? left + right : undefined;
      }
      if (ts.isTemplateExpression(value)) {
        let result = value.head.text;
        for (const span of value.templateSpans) {
          const piece = fold(span.expression);
          if (piece === undefined || result.length + piece.length + span.literal.text.length > 8192) return undefined;
          result += piece + span.literal.text;
        }
        return result;
      }
      return undefined;
    }
    return fold(input);
  }
  function checkRemoteSource(input: ts.Expression | undefined, module: string, name: string, source = assetSource(input)) {
    if (!input || source === undefined || !/^https?:/i.test(source) || Object.hasOwn(mappedSources, source)) return;
    // Do not echo literal URLs: a query string may contain a signed token.
    add(input, module + ":" + name + ".remote-source",
      "Use a local asset (for example staticFile()), or map this exact HTTP(S) URL to a local file in RENDRIX_ASSET_MAP.");
  }
  function sourceOption(input: ts.Expression, field: string): ts.Expression | undefined {
    // Only a direct object literal is stable here. Const objects can be mutated.
    if (!ts.isObjectLiteralExpression(input)) return undefined;
    let result: ts.Expression | undefined;
    for (const property of input.properties) {
      if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) {
        result = undefined; // An unknown key may overwrite the prior field.
      } else if ((ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === field) {
        result = ts.isPropertyAssignment(property) ? property.initializer :
          ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
      }
    }
    return result;
  }
  function literalNumber(input: ts.Expression | undefined): number | undefined {
    input = literalExpression(input);
    if (!input) return undefined;
    if (ts.isNumericLiteral(input)) return Number(input.text);
    if (ts.isPrefixUnaryExpression(input) && ts.isNumericLiteral(input.operand) &&
        (input.operator === ts.SyntaxKind.PlusToken || input.operator === ts.SyntaxKind.MinusToken)) {
      return Number(input.operand.text) * (input.operator === ts.SyntaxKind.MinusToken ? -1 : 1);
    }
    return undefined;
  }
  function effectiveJsxProps(properties: ts.JsxAttributes["properties"]) {
    // A later spread may override earlier attributes; inspect only the known suffix.
    const effective = new Map<string, ts.JsxAttribute>();
    for (const attr of properties) {
      if (ts.isJsxSpreadAttribute(attr)) effective.clear();
      else if (ts.isIdentifier(attr.name)) {
        effective.delete(attr.name.text);
        effective.set(attr.name.text, attr);
      }
    }
    return effective;
  }
  function jsxValue(attr: ts.JsxAttribute | undefined) {
    const value = attr?.initializer;
    if (!value || !ts.isJsxExpression(value)) return value;
    let expression = value.expression;
    while (expression && ts.isParenthesizedExpression(expression)) expression = expression.expression;
    return expression;
  }
  function checkCropProps(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) {
    const properties = node.attributes.properties;
    if (ts.isJsxNamespacedName(node.tagName) || !properties.some(attr => ts.isJsxAttribute(attr) &&
        ts.isIdentifier(attr.name) && cropProps.has(attr.name.text))) return;
    const target = importedExport(node.tagName);
    if (target?.module !== "remotion" || (target.name !== "Sequence" && target.name !== "AnimatedImage" && target.name !== "Solid")) return;
    const props = effectiveJsxProps(properties);
    const layout = sourceLiteral(jsxValue(props.get("layout")));
    const layoutConflict = target.name === "Sequence" && layout?.text === "none";
    // Object bindings can be mutated even if their declaration is const.
    const style = jsxValue(props.get("style"));
    let knownClipPath: ts.StringLiteralLike | undefined;
    if (style && ts.isObjectLiteralExpression(style)) {
      for (const property of style.properties) {
        const name = property.name;
        if (!name) {
          knownClipPath = undefined;
          continue;
        }
        const key = ts.isComputedPropertyName(name)
          ? sourceLiteral(name.expression)?.text
          : ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? name.text : undefined;
        if (key === undefined || key === "clipPath") {
          knownClipPath = key === "clipPath" && ts.isPropertyAssignment(property) ? sourceLiteral(property.initializer) : undefined;
        }
      }
    }
    const styleConflict = knownClipPath && knownClipPath.text !== "" && knownClipPath.text !== "none";
    for (const [prop, attr] of props) {
      if (!cropProps.has(prop)) continue;
      const value = literalExpression(jsxValue(attr));
      const ratio = literalNumber(value);
      const badType = !attr.initializer || (value && (ts.isStringLiteralLike(value) || ts.isBigIntLiteral(value) ||
        value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword));
      const api = "remotion:" + target.name + "." + prop;
      if (badType || (ratio !== undefined && (!Number.isFinite(ratio) || ratio < 0 || ratio > 1))) {
        add(attr.name, api, "Use a finite crop ratio from 0 to 1, not a percentage string.");
      } else if (ratio !== undefined && ratio > 0) {
        if (layoutConflict) add(attr.name, api, 'Use layout="absolute-fill" for edge crops on a Sequence, or apply the crop to a child.');
        else if (styleConflict) add(attr.name, api, "Use edge crops or an inline clipPath, not both on the same element.");
      }
    }
  }

  function checkSolidCanvasProps(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) {
    const properties = node.attributes.properties;
    if (ts.isJsxNamespacedName(node.tagName) || !properties.some(attr => ts.isJsxAttribute(attr) &&
        ts.isIdentifier(attr.name) && (attr.name.text === "effects" || attr.name.text === "pixelDensity"))) return;
    const target = importedExport(node.tagName);
    if (target?.module !== "remotion" || target.name !== "Solid") return;
    for (const [prop, attr] of effectiveJsxProps(properties)) {
      const value = literalExpression(jsxValue(attr));
      if (prop === "effects" && value && ts.isArrayLiteralExpression(value) &&
          value.elements.some(element => !ts.isSpreadElement(element))) {
        add(attr.name, "remotion:Solid.effects", "Native Solid cannot apply canvas effects. Render the effect to a local asset or replace it with a native visual.");
      }
      if (prop === "pixelDensity") {
        const density = literalNumber(value);
        if (density !== undefined && density !== 1) {
          add(attr.name, "remotion:Solid.pixelDensity", "Native Solid has no backing canvas. Remove pixelDensity or set it to 1.");
        }
      }
    }
  }
  function checkCatalogProps(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) {
    if (ts.isJsxNamespacedName(node.tagName)) return;
    const imported = importedExport(node.tagName);
    if (imported?.module !== "remotion") return;
    const component = imported.name;
    if (component !== "Composition" && component !== "Still" && component !== "Folder") return;
    const attributes = node.attributes.properties;
    const effective = effectiveJsxProps(attributes);
    const hasSpread = attributes.some(ts.isJsxSpreadAttribute);
    const knownNotNumber = (value: ts.Expression | undefined) => value !== undefined &&
      (ts.isStringLiteralLike(value) || ts.isBigIntLiteral(value) || value.kind === ts.SyntaxKind.TrueKeyword ||
       value.kind === ts.SyntaxKind.FalseKeyword || value.kind === ts.SyntaxKind.NullKeyword);
    const labelProp = component === "Folder" ? "name" : "id";
    const label = effective.get(labelProp);
    const labelValue = literalExpression(jsxValue(label));
    if ((!label && !hasSpread) || (label && (!label.initializer ||
        (labelValue && ts.isStringLiteralLike(labelValue) ? !/^[A-Za-z0-9-]+$/.test(labelValue.text)
          : knownNotNumber(labelValue) || literalNumber(labelValue) !== undefined)))) {
      add(label?.name ?? node.tagName, "remotion:" + component + "." + labelProp,
        "Use a nonempty name made of ASCII letters, digits or hyphens.");
    }
    if (component === "Folder") return;
    // A metadata callback may override even an invalid declaration. An
    // unknown spread may supply such a callback, so do not infer the bounds.
    if (component === "Composition" && (hasSpread || effective.has("calculateMetadata"))) return;
    const dimensions = ["width", "height", "fps", "durationInFrames"];
    for (const [prop, attr] of effective) {
      if (!dimensions.includes(prop)) continue;
      const value = literalExpression(jsxValue(attr));
      const n = literalNumber(value);
      const definite = !attr.initializer || knownNotNumber(value) || n !== undefined;
      const max = prop === "fps" ? 240 : prop === "durationInFrames" ? Number.MAX_SAFE_INTEGER : 8192;
      if (component === "Still" && (prop === "fps" || prop === "durationInFrames")) {
        if (definite) add(attr.name, "remotion:Still." + prop,
          "Remove this timing prop, or use Composition for explicit timing.");
      } else if (!(component === "Still" && (hasSpread || effective.has("calculateMetadata"))) &&
          definite && (n === undefined || !Number.isSafeInteger(n) || n <= 0 || n > max)) {
        add(attr.name, "remotion:" + component + "." + prop,
          prop === "durationInFrames" ? "Use a positive whole-frame duration." : "Use a positive integer no greater than " + max + ".");
      }
    }
    if (!hasSpread && !effective.has("calculateMetadata")) {
      for (const prop of component === "Still" ? dimensions.slice(0, 2) : dimensions) {
        if (!effective.has(prop)) add(node.tagName, "remotion:" + component + "." + prop, "Supply " + prop + " as a positive integer.");
      }
    }
  }
  function checkTimelineProps(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) {
    const attributes = node.attributes.properties;
    if (!attributes.some(attr => ts.isJsxAttribute(attr) && ts.isIdentifier(attr.name) &&
        /^(playbackRate|premountFor|postmountFor|layout|loop|style|className|durationInFrames|times|from|trimBefore|freeze|frame|width|height|cropLeft|cropRight|cropTop|cropBottom)$/.test(attr.name.text))) return;
    const component = remotionTimelineTag(node.tagName);
    if (!component) return;
    const effective = effectiveJsxProps(attributes);
    const hasSpread = attributes.some(ts.isJsxSpreadAttribute);
    const layout = sourceLiteral(jsxValue(effective.get("layout")));
    const withoutWrapper = layout?.text === "none" ||
      (component === "Series" && !effective.has("layout") && !hasSpread);
    const module = component.startsWith("TransitionSeries") ? "@remotion/transitions:" : "remotion:";
    function invalidPositiveInteger(attr: ts.JsxAttribute) {
      const expression = literalExpression(jsxValue(attr));
      const n = literalNumber(expression);
      return !attr.initializer || (expression && (ts.isStringLiteralLike(expression) ||
        expression.kind === ts.SyntaxKind.NullKeyword || expression.kind === ts.SyntaxKind.TrueKeyword ||
        expression.kind === ts.SyntaxKind.FalseKeyword)) || (n !== undefined && (!Number.isSafeInteger(n) || n <= 0));
    }
    const loop = effective.get("loop");
    const loopValue = literalExpression(jsxValue(loop));
    const explicitLoop = loop && (!loop.initializer || loopValue?.kind === ts.SyntaxKind.TrueKeyword);
    if (explicitLoop && component === "TransitionSeries.Sequence") {
      add(loop.name, "@remotion/transitions:TransitionSeries.Sequence.loop",
        "Use a looping Sequence inside the scene; looping the scene item itself is not supported.");
    } else if (explicitLoop && (component === "Sequence" || component === "Track" || component === "TransitionSeries" || component === "Series")) {
      const duration = effective.get("durationInFrames");
      if (duration ? invalidPositiveInteger(duration) : !hasSpread) {
        add(loop.name, module + component + ".loop", "Set durationInFrames to a positive integer for each loop.");
      }
    }
    for (const [prop, attr] of effective) {
      const initializer = attr.initializer;
      if (component === "Track" && (prop === "width" || prop === "height")) {
        const size = initializer && ts.isJsxExpression(initializer) ? literalNumber(initializer.expression) : undefined;
        if (size !== undefined && (!Number.isFinite(size) || size <= 0)) {
          add(attr.name, "remotion:Track." + prop, "Use a positive finite child dimension.");
        } else if (!initializer || ts.isStringLiteral(initializer)) {
          add(attr.name, "remotion:Track." + prop, "Pass the child dimension as a number.");
        }
        continue;
      }
      if (component === "Track" && /^(layout|style|className|cropLeft|cropRight|cropTop|cropBottom)$/.test(prop)) {
        add(attr.name, "remotion:Track." + prop, "Native Track has no layout box; move layout or clipping to a child Sequence.");
        continue;
      }
      if (prop === "playbackRate" || ((component === "Sequence" || component === "Loop") && (prop === "premountFor" || prop === "postmountFor"))) {
        if (!initializer || !ts.isJsxExpression(initializer)) continue;
        const value = literalNumber(initializer.expression);
        if (value === undefined) continue;
        if (prop === "playbackRate") {
          if (!Number.isFinite(value) || value <= 0) {
            add(attr.name, (component.startsWith("TransitionSeries") ? "@remotion/transitions:" : "remotion:") + component + "." + prop,
              component + " playbackRate must be finite and positive.");
          } else if ((component === "Series.Sequence" || component === "TransitionSeries.Sequence") && value !== 1) {
            const durationArg = effective.get("durationInFrames")?.initializer;
            const duration = durationArg && ts.isJsxExpression(durationArg) ? literalNumber(durationArg.expression) : undefined;
            if (duration !== undefined && Number.isSafeInteger(duration) && duration > 0) {
              try {
                seriesItemSpan(duration, value);
              } catch {
                add(attr.name, (component === "Series.Sequence" ? "remotion:" : "@remotion/transitions:") + component + ".playbackRate",
                  "Choose a rate and duration whose parent-frame span fits Rendrix’s rational precision limits.");
              }
            }
          }
        } else if (value > 0) {
          add(attr.name, "remotion:" + component + "." + prop,
            "This browser mounting hint is ignored by native rendering; load required data in calculateMetadata and use explicit frame ranges for visibility.");
        }
      }
      // Match the native Sequence/Freeze clocks without evaluating an expression
      // or assuming an overwritten JSX prop reaches the component.
      const frameRule = component === "Sequence" || component === "Track"
        ? prop === "from" ? "offset" : prop === "durationInFrames" ? "duration"
          : prop === "trimBefore" || prop === "freeze" ? "nonnegative" : undefined
        : component === "Freeze" && prop === "frame" ? "nonnegative" : undefined;
      if (frameRule && !(frameRule === "duration" && explicitLoop)) {
        const value = literalExpression(jsxValue(attr));
        const frame = literalNumber(value);
        const badType = !initializer || (value && (ts.isStringLiteralLike(value) ||
          value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword ||
          (value.kind === ts.SyntaxKind.NullKeyword && prop !== "durationInFrames" && prop !== "freeze")));
        const badNumber = frame !== undefined && !(frameRule === "duration" && frame === Infinity) &&
          (!Number.isSafeInteger(frame) || (frameRule === "duration" ? frame <= 0 : frameRule === "nonnegative" && frame < 0));
        if (badType || badNumber) {
          add(attr.name, module + component + "." + prop, frameRule === "duration"
            ? "Use a positive whole-frame duration, or omit it for the remaining timeline."
            : frameRule === "offset" ? "Use a whole-frame offset (negative offsets are allowed)."
              : "Use a nonnegative whole frame.");
        }
      }
      if (component === "Loop" && (prop === "durationInFrames" || prop === "times") && invalidPositiveInteger(attr)) {
        add(attr.name, "remotion:Loop." + prop, "Use a positive integer" +
          (prop === "times" ? ", or omit times for an unbounded loop." : " for the loop duration."));
      }
      if (withoutWrapper && component !== "TransitionSeries.Sequence" && (prop === "style" || prop === "className")) {
        const value = literalExpression(jsxValue(attr));
        // A null value is inert on Sequence and Series (unlike an explicit
        // null style on TransitionSeries, or null style/class on Series.Sequence and Loop).
        const nullConflict = (component === "TransitionSeries" && prop === "style") ||
          component === "Series.Sequence" || component === "Loop";
        if (!initializer || (value && (ts.isStringLiteralLike(value) || ts.isObjectLiteralExpression(value) ||
            (nullConflict && value.kind === ts.SyntaxKind.NullKeyword)))) {
          add(attr.name, module + component + "." + prop,
            'Use layout="absolute-fill" to style the wrapper, or style a child instead.');
        }
      }
    }
  }
  function checkMediaProps(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) {
    const properties = node.attributes.properties;
    if (!mayUseScopedMedia || ts.isJsxNamespacedName(node.tagName) || !properties.some(attr => ts.isJsxAttribute(attr) &&
        ts.isIdentifier(attr.name) && checkedMediaProps.has(attr.name.text))) return;
    const tag = importedExport(node.tagName);
    if (!tag) return;
    const { module, name } = tag;
    if (!jsxMediaByModule.get(module)?.has(name)) return;
    const effective = effectiveJsxProps(properties);
    const src = effective.get("src");
    const srcValue = jsxValue(src);
    // The bundler decodes entities in JSX string attributes, unlike this scanner.
    if (!src?.initializer || !ts.isStringLiteral(src.initializer) ||
        !/&(?:#\w+|[a-z][a-z0-9]*);/i.test(src.initializer.text)) {
      checkRemoteSource(srcValue, module, name);
    }
    const audio = name === "Audio" || name === "Html5Audio";
    const video = name === "Video" || name === "Html5Video" || name === "OffthreadVideo";
    if (!(module === "remotion" && (audio || video)) &&
        !(module === "@remotion/media" && (name === "Audio" || name === "Video"))) return;
    const spread = properties.some(ts.isJsxSpreadAttribute);
    const valueOf = (prop: string) => jsxValue(effective.get(prop));
    const numberOf = (prop: string) => {
      const value = effective.get(prop)?.initializer;
      return value && ts.isJsxExpression(value) ? literalNumber(value.expression) : undefined;
    };
    const on = (prop: string) => effective.has(prop) &&
      (!effective.get(prop)!.initializer || literalExpression(valueOf(prop))?.kind === ts.SyntaxKind.TrueKeyword);
    const definitelyAudible = literalExpression(valueOf("muted"))?.kind === ts.SyntaxKind.FalseKeyword || (!effective.has("muted") && !spread);
    const issue = (prop: string, migration: string) => add(effective.get(prop)!.name, module + ":" + name + "." + prop, migration);
    const startProp = ["trimBefore", "startFrom"].find(prop => effective.has(prop));
    const knownStart = spread || (effective.has("trimBefore") && effective.has("startFrom")) ? undefined
      : startProp === undefined ? 0 : numberOf(startProp);
    const validStart = knownStart !== undefined && Number.isSafeInteger(knownStart) && knownStart >= 0 ? knownStart : undefined;
    for (const prop of effective.keys()) {
      if (browserMediaProps.has(prop)) {
        issue(prop, "Remove this browser or Studio-only prop for the native export. Use a local media source and handle loading or errors in the host.");
      } else if (prop === "playbackRate") {
        const value = numberOf(prop);
        if (value === undefined) continue;
        if (!Number.isFinite(value) || value <= 0)
          issue(prop, "Use a finite positive playbackRate.");
        else if ((audio || definitelyAudible) && (value < 0.5 || value > 2))
          issue(prop, audio ? "Use a playbackRate from 0.5 to 2 for native audio."
            : "Use a playbackRate from 0.5 to 2 for audible video, or explicitly mute the clip.");
      } else if (prop === "toneFrequency") {
        const value = numberOf(prop);
        if (value !== undefined && (!Number.isFinite(value) || value < 0.5 || value > 2))
          issue(prop, "Use a toneFrequency from 0.5 to 2.");
      } else if (prop === "audioStreamIndex") {
        const value = numberOf(prop);
        if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 0xffffffff))
          issue(prop, "Use a nonnegative integer audio stream ordinal starting at 0.");
      } else if (["trimBefore", "trimAfter", "startFrom", "endAt", "durationInFrames"].includes(prop)) {
        const value = numberOf(prop);
        if (value === undefined) continue;
        const replacement = prop === "startFrom" ? "trimBefore" : prop === "endAt" ? "trimAfter" : undefined;
        if (replacement !== undefined && numberOf(replacement) !== undefined) {
          issue(prop, "Specify only " + replacement + " or its legacy alias " + prop + ", not both.");
        } else if (prop === "trimBefore" || prop === "startFrom") {
          if (!Number.isSafeInteger(value) || value < 0) issue(prop, "Use a nonnegative whole source frame for the trim start.");
        } else if (prop === "durationInFrames") {
          if (!Number.isSafeInteger(value) || value <= 0 || (validStart !== undefined && !Number.isSafeInteger(validStart + value))) {
            issue(prop, "Use a positive whole-frame media duration that stays within the safe frame range after the trim start.");
          }
        } else if (!Number.isSafeInteger(value) || value <= 0 || (validStart !== undefined && value <= validStart)) {
          issue(prop, "Use a positive whole source frame strictly after the trim start; the trim end is exclusive.");
        }
      } else if (prop === "loopVolumeCurveBehavior") {
        const value = sourceLiteral(valueOf(prop));
        if (value && value.text !== "repeat" && value.text !== "extend") {
          issue(prop, 'Use loopVolumeCurveBehavior="repeat" or "extend".');
        }
      } else if (prop === "volume") {
        const value = literalExpression(valueOf(prop));
        const behavior = sourceLiteral(valueOf("loopVolumeCurveBehavior"));
        const repeat = !effective.has("loopVolumeCurveBehavior") ||
          behavior?.text === "repeat";
        // Audio can infer a WAV end at runtime; the preflight cannot read that clock.
        if (video && !spread && definitelyAudible && on("loop") && repeat && value &&
            (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) &&
            !["trimAfter", "endAt", "durationInFrames"].some(prop => effective.has(prop)))
          issue(prop, 'Set an explicit trimAfter or durationInFrames for a repeating curve, or use loopVolumeCurveBehavior="extend".');
      }
    }
  }
  function browserGlobalName(input: ts.Expression, expected: string): boolean {
    while (ts.isParenthesizedExpression(input)) input = input.expression;
    if (ts.isIdentifier(input)) return input.text === expected && getDeclarations(input).length === 0;
    if (!ts.isPropertyAccessExpression(input) && !ts.isElementAccessExpression(input)) return false;
    const member = ts.isPropertyAccessExpression(input) ? input.name.text : sourceLiteral(input.argumentExpression)?.text;
    if (member !== expected) return false;
    let base: ts.Expression = input.expression;
    while (ts.isParenthesizedExpression(base)) base = base.expression;
    return ts.isIdentifier(base) && /^(globalThis|window|self)$/.test(base.text) && getDeclarations(base).length === 0;
  }
  function checkCanvasCreation(node: ts.Node) {
    if (ts.isNewExpression(node) && browserGlobalName(node.expression, "OffscreenCanvas")) {
      add(node.expression, "new OffscreenCanvas", canvasMigration);
    }
    if (!ts.isCallExpression(node)) return;
    let callee: ts.Expression = node.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : sourceLiteral(callee.argumentExpression)?.text;
    if (method === "createElement" && sourceLiteral(node.arguments[0])?.text.toLowerCase() === "canvas" &&
        browserGlobalName(callee.expression, "document")) {
      add(callee, "document.createElement:canvas", canvasMigration);
    }
  }
  function visit(node: ts.Node) {
    checkCanvasCreation(node);
    if (ts.isImportEqualsDeclaration(node)) {
      const specifier = externalImportAssignment(node);
      if (specifier) {
        checkImport(specifier.text, specifier, [], true);
        onLiteralImport?.(specifier.text, specifier);
      }
      return;
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      checkCatalogProps(node);
      checkTimelineProps(node);
      checkCropProps(node);
      checkSolidCanvasProps(node);
      checkMediaProps(node);
    }
    if (ts.isCallExpression(node) && node.arguments.length) {
      let value = node.arguments[0]!;
      while (ts.isParenthesizedExpression(value)) value = value.expression;
      if (ts.isObjectLiteralExpression(value)) {
        const target = importedExport(node.expression);
        const field = target && sourceOptionByModule.get(target.module)?.get(target.name);
        if (target && field) checkRemoteSource(sourceOption(value, field), target.module, target.name);
      }
      const source = mayUseScopedMedia || mayUseSourceFunctions ? assetSource(value) : undefined;
      if (source !== undefined && ((hasPublicFile !== undefined && mayUseScopedMedia) || /^https?:/i.test(source))) {
        const target = importedExport(node.expression);
        if (target?.module === "remotion" && target.name === "staticFile") {
          if (hasPublicFile && !hasPublicFile(source)) {
            add(value, "remotion:staticFile.local-source",
              "Use a path to an accessible file inside the configured public directory; check spelling and filename case.");
          }
        } else if (target && sourceFunctionsByModule.get(target.module)?.has(target.name)) {
          checkRemoteSource(value, target.module, target.name, source);
        }
      }
    }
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
      checkImport(node.moduleSpecifier.text, node.moduleSpecifier, names, true);
    } else if (ts.isCallExpression(node) && node.arguments.length && isModuleLoader(node)) {
      const argument = node.arguments[0]!;
      const specifier = sourceLiteral(argument);
      if (specifier) {
        checkImport(specifier.text, argument, directImportNames(node), true);
        onLiteralImport?.(specifier.text, argument);
      }
    } else if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text :
        ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
          ? callee.argumentExpression.text : undefined;
      const argument = node.arguments[0]!;
      const context = method === "getContext" ? sourceLiteral(argument) : undefined;
      if (context && canvasContexts.has(context.text)) {
        add(argument, "getContext:" + context.text, canvasMigration);
      }
    } else if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) &&
      /^(canvas|iframe|video|audio)$/.test(node.tagName.text)) {
      add(node.tagName, "<" + node.tagName.text + ">",
        "Use native VideoClip, AudioClip, native CSS/SVG or pre-rendered images.");
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

// JS/TS projection of Bun.build's default relative extension order. Non-code
// loaders and package/tsconfig resolution are outside this static scan.
const localModuleExtensions = [".tsx", ".jsx", ".mts", ".ts", ".mjs", ".js", ".cts", ".cjs"];
const relativeModule = /^\.\.?\//u;
const maxFollowFiles = 1_000;
const maxFollowImports = 10_000;

function insideSourceRoot(root: string, path: string) {
  const location = relative(root, path);
  return !isAbsolute(location) && !location.split(sep).some(part => part.startsWith(".") || excluded.has(part));
}

async function reachableSource(root: string, from: string, specifier: string) {
  const base = resolve(dirname(from), specifier);
  if (!insideSourceRoot(root, base)) return;
  const suffix = extname(base);
  const stem = suffix ? base.slice(0, -suffix.length) : base;
  // TypeScript projects often import the compiled extension from their source.
  // Bun keeps exact filenames first, then tries these source extensions.
  const sourceSubstitutions = suffix === ".js" || suffix === ".jsx" ? [".ts", ".tsx", ".mts"]
    : suffix === ".mjs" ? [".mts"] : suffix === ".cjs" ? [".cts"] : [];
  const candidates = suffix ? [base, ...sourceSubstitutions.map(extension => stem + extension)] : [
    ...localModuleExtensions.map(extension => base + extension),
    ...localModuleExtensions.map(extension => join(base, "index" + extension)),
  ];
  for (const candidate of candidates) {
    if (!insideSourceRoot(root, candidate)) continue;
    const canonical = await realpath(candidate).catch(() => undefined);
    if (!canonical || !insideSourceRoot(root, canonical) || !sourceFile.test(canonical)) continue;
    if ((await stat(canonical)).isFile()) return canonical;
  }
}

function isRelativeSourceImport(specifier: string) {
  return relativeModule.test(specifier) && (!extname(specifier) || sourceFile.test(specifier));
}

function staticLocalImports(file: ts.SourceFile) {
  const imports: ts.StringLiteralLike[] = [];
  for (const node of file.statements) {
    if ((!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) || !node.moduleSpecifier ||
        !ts.isStringLiteralLike(node.moduleSpecifier)) continue;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) continue;
      if (!clause?.name && clause?.namedBindings && ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length && clause.namedBindings.elements.every(item => item.isTypeOnly)) continue;
    } else {
      if (node.isTypeOnly) continue;
      if (node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length &&
          node.exportClause.elements.every(item => item.isTypeOnly)) continue;
    }
    if (isRelativeSourceImport(node.moduleSpecifier.text)) imports.push(node.moduleSpecifier);
  }
  return imports;
}

/** Scan source text without importing or executing the project. */
export async function checkCompatibility(input: string,
  { assetMapPath, publicDir, followLocal, sourceRoot }: { assetMapPath?: string; publicDir?: string; followLocal?: boolean; sourceRoot?: string } = {}) {
  if (sourceRoot !== undefined && !followLocal) throw new Error("--source-root requires --follow-local");
  if (sourceRoot !== undefined && (!sourceRoot.trim() || sourceRoot.includes("://") ||
      sourceRoot.includes("\0") || sourceRoot.startsWith("//") || sourceRoot.startsWith("\\\\"))) {
    throw new Error("--source-root requires a local directory");
  }
  const mappedSources = assetMapPath ? readRemotionAssetMap(assetMapPath) : {};
  const target = resolve(input);
  // A reachable-entry scan has the same single entry as a render.
  // Directory/standalone source scans do not guess a shared project root.
  const staticFile = publicDir !== undefined || followLocal
    ? createRemotionStaticFile(remotionPublicDirectory(target, publicDir))
    : undefined;
  const availability = new Map<string, boolean>();
  const hasPublicFile = staticFile === undefined ? undefined : (name: string) => {
    const cached = availability.get(name);
    if (cached !== undefined) return cached;
    let found = false;
    try { staticFile(name); found = true; } catch { /* Report missing, inaccessible or outside the root. */ }
    availability.set(name, found);
    return found;
  };
  const directory = (await stat(target)).isDirectory();
  if (!directory && !sourceFile.test(target)) throw new Error("Compatibility check requires a JS/TS source file or directory");
  if (followLocal && directory) throw new Error("--follow-local requires a single JS/TS entry file");
  const issues: CompatibilityIssue[] = [];
  if (followLocal) {
    const root = await realpath(sourceRoot === undefined ? dirname(target) : resolve(sourceRoot));
    if (!(await stat(root)).isDirectory()) throw new Error("--source-root requires a local directory");
    const entry = await realpath(target);
    if (!insideSourceRoot(root, entry) || !sourceFile.test(entry)) throw new Error("--follow-local entry must be inside the selected source root");
    const files = new Set([entry]);
    let checkedImports = 0, sourceBytes = 0;
    // Insertion order makes this breadth-first, and canonical paths deduplicate cycles and aliases.
    for (const path of files) {
      const name = relative(root, path), input = await stat(path);
      if (!input.isFile() || input.size > 4 * 1024 * 1024) throw new Error("Unsupported source file in --follow-local: " + name);
      if ((sourceBytes += input.size) > 64 * 1024 * 1024) throw new Error("--follow-local source exceeds 64 MiB");
      const file = ts.createSourceFile(path, await Bun.file(path).text(), ts.ScriptTarget.Latest, true);
      const imports: Array<{specifier: string; node: ts.Expression}> =
        staticLocalImports(file).map(node => ({specifier: node.text, node}));
      checkSource(file, name, issues, mappedSources, hasPublicFile, (specifier, node) => {
        if (isRelativeSourceImport(specifier)) imports.push({specifier, node});
      });
      imports.sort((left, right) => left.node.pos - right.node.pos);
      for (const {specifier, node} of imports) {
        if (++checkedImports > maxFollowImports) throw new Error("--follow-local exceeds 10000 relative imports");
        const next = await reachableSource(root, path, specifier);
        if (next === undefined) {
          const at = file.getLineAndCharacterOfPosition(node.getStart(file));
          issues.push({ file: name, line: at.line + 1, column: at.character + 1, api: "local-import:unresolved",
            migration: "Could not scan " + JSON.stringify(specifier) + " within the source root. Check the path or select the project directory with --source-root." });
        } else if (!files.has(next)) {
          if (files.size >= maxFollowFiles) throw new Error("--follow-local exceeds 1000 local source files");
          files.add(next);
        }
      }
    }
    return { scannedFiles: files.size, issues };
  }
  let scannedFiles = 0;
  for await (const path of directory ? sourceFiles(target) : [target]) {
    const file = ts.createSourceFile(path, await Bun.file(path).text(), ts.ScriptTarget.Latest, true);
    checkSource(file, directory ? relative(target, path) : relative(resolve(input, ".."), path), issues, mappedSources, hasPublicFile);
    scannedFiles++;
  }
  return { scannedFiles, issues };
}
