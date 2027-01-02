import { ParserOptions, ParserPlugin } from "@babel/parser";
import { getOption } from "../lib/util";

export type Overrides = Partial<{
  sourceType: ParserOptions["sourceType"];
  strictMode: ParserOptions["strictMode"];
}>;

// The major version of the @babel/parser that parsers/babel.ts loads. Babel 8
// removed some plugins that Babel 7 accepts, and throws if it gets them.
const installedBabelMajor = (function (): number {
  try {
    return parseInt(require("@babel/parser/package.json").version, 10);
  } catch {
    return 7;
  }
})();

export default function getBabelOptions(
  options?: Overrides,
  babelMajor: number = installedBabelMajor,
): ParserOptions & { plugins: ParserPlugin[] } {
  // The goal here is to tolerate as much syntax as possible, since Recast
  // is not in the business of forbidding anything. If you want your
  // parser to be more restrictive for some reason, you can always pass
  // your own parser object to recast.parse.
  const plugins: ParserPlugin[] = [
    "asyncGenerators",
    "bigInt",
    "classPrivateMethods",
    "classPrivateProperties",
    "classProperties",
    "classStaticBlock",
    "decoratorAutoAccessors",
    "decorators-legacy",
    "doExpressions",
    "dynamicImport",
    "exportDefaultFrom",
    "exportExtensions" as any as ParserPlugin,
    "exportNamespaceFrom",
    "functionBind",
    "functionSent",
    "importMeta",
    "nullishCoalescingOperator",
    "numericSeparator",
    "objectRestSpread",
    "optionalCatchBinding",
    "optionalChaining",
    "throwExpressions",
    "topLevelAwait",
    "v8intrinsic",
  ];

  if (babelMajor < 8) {
    plugins.push(
      "decimal",
      "importAssertions",
      ["pipelineOperator", { proposal: "minimal" }] as any as ParserPlugin,
      ["recordAndTuple", { syntaxType: "hash" }],
    );
  } else {
    // Babel 8 parses `a |> b` only with the "fsharp" or "hack" proposals;
    // "fsharp" needs no topic token.
    plugins.push(["pipelineOperator", { proposal: "fsharp" }]);
  }

  return {
    sourceType: getOption(options, "sourceType", "module"),
    strictMode: getOption(options, "strictMode", false),
    allowImportExportEverywhere: true,
    allowReturnOutsideFunction: true,
    startLine: 1,
    tokens: true,
    plugins,
  };
}
