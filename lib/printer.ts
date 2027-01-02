import invariant from "tiny-invariant";
import * as types from "ast-types";
import { isInLoopHead, isNewlyExported, printComments } from "./comments";
import FastPath, { FastPathInstance } from "./fast-path";
import {
  concat,
  fromJSXText,
  fromString,
  fromVerbatimString,
  Lines,
} from "./lines";
import {
  normalize as normalizeOptions,
  InputSourceMap,
  NormalizedOptions,
  Options,
} from "./options";
import { getReprinter } from "./patcher";
import * as util from "./util";
import {
  decoratedClassNeedsParens,
  isArrowFunctionType,
  isObjectTypeMethod,
  needsTwoPairsOfParens,
} from "./precedence";
const namedTypes = types.namedTypes;
const isString = types.builtInTypes.string;
const isObject = types.builtInTypes.object;

export interface PrintOptions {
  includeComments?: boolean;
  avoidRootParens?: boolean;
  // Whether to add the semicolon that a clause may be missing if its original
  // source is reused.
  addClauseSemicolon?: boolean;
}

export interface PrintFunction {
  (path: FastPathInstance): Lines;
  // The caller can omit the comments of a node to print them separately.
  (
    path: FastPathInstance,
    options: Pick<PrintOptions, "includeComments">,
  ): Lines;
}

export type ReprintFunction = (
  path: FastPathInstance,
  options?: PrintOptions,
) => Lines;

export interface PrintResultType {
  code: string;
  map?: any;
  toString(): string;
}

interface PrintResultConstructor {
  new (code: string, sourceMap?: InputSourceMap | null): PrintResultType;
}

const PrintResult = function PrintResult(
  this: PrintResultType,
  code: string,
  sourceMap?: InputSourceMap | null,
) {
  invariant(this instanceof PrintResult);

  isString.assert(code);
  this.code = code;

  if (sourceMap) {
    isObject.assert(sourceMap);
    this.map = sourceMap;
  }
} as unknown as PrintResultConstructor;

const PRp: PrintResultType = PrintResult.prototype;
let warnedAboutToString = false;

PRp.toString = function () {
  if (!warnedAboutToString) {
    console.warn(
      "Deprecation warning: recast.print now returns an object with " +
        "a .code property. You appear to be treating the object as a " +
        "string, which might still work but is strongly discouraged.",
    );

    warnedAboutToString = true;
  }

  return this.code;
};

const emptyPrintResult = new PrintResult("");

interface PrinterType {
  print(ast: any): PrintResultType;
  printGenerically(ast: any): PrintResultType;
}

interface PrinterConstructor {
  new (config?: Options): PrinterType;
}

const Printer = function Printer(this: PrinterType, userConfig?: Options) {
  invariant(this instanceof Printer);

  const explicitTabWidth = userConfig && userConfig.tabWidth;
  const explicitLineTerminator = userConfig?.lineTerminator;
  const config = normalizeOptions(userConfig);

  // It's common for client code to pass the same options into both
  // recast.parse and recast.print, but the Printer doesn't need (and
  // can be confused by) config.sourceFileName, so we null it out.
  config.sourceFileName = null;

  // The original source of the first node or comment we print that has one.
  // This is usually the source of the root node, unless the root node is new.
  let sourceLines: Lines | null = null;

  function rememberSource(path: FastPathInstance) {
    // Comments are not nodes, so path.getNode() would skip them.
    sourceLines ??= path.getValue()?.loc?.lines ?? null;
  }

  // Unless told otherwise, use the same line terminator as the original
  // source, since using a different one would modify every line.
  function linesToString(lines: Lines) {
    return lines.toString(
      Object.assign({}, config, {
        lineTerminator:
          explicitLineTerminator ??
          sourceLines?.lineTerminator ??
          config.lineTerminator,
      }),
    );
  }

  // Non-destructively modifies options with overrides, and returns a
  // new print function that uses the modified options.
  function makePrintFunctionWith(
    options: PrintOptions,
    overrides: PrintOptions,
  ): PrintFunction {
    options = Object.assign({}, options, overrides);
    return (
      path: FastPathInstance,
      { includeComments = options.includeComments }: PrintOptions = {},
    ) =>
      print(
        path,
        includeComments === options.includeComments
          ? options
          : Object.assign({}, options, { includeComments }),
      );
  }

  function print(path: FastPathInstance, options?: PrintOptions): Lines {
    invariant(path instanceof FastPath);
    options = options || {};

    if (options.includeComments) {
      return printComments(
        path,
        makePrintFunctionWith(options, {
          includeComments: false,
        }),
      );
    }

    const oldTabWidth = config.tabWidth;

    rememberSource(path);

    if (!explicitTabWidth) {
      const loc = path.getNode().loc;
      if (loc && loc.lines && loc.lines.guessTabWidth) {
        config.tabWidth = loc.lines.guessTabWidth();
      }
    }

    // A JS string moved into a JSX attribute needs JSX quoting.
    const parent = path.getParentNode();
    const value = path.getValue();
    const movedString =
      namedTypes.JSXAttribute.check(parent) &&
      parent.value === value &&
      typeof value.value === "string" &&
      (parent as any).original?.value !== value.original;
    const reprinter = movedString
      ? undefined
      : getReprinter(path, options.avoidRootParens);
    const lines = reprinter
      ? // Since the print function that we pass to the reprinter will
        // be used to print "new" nodes, it's tempting to think we
        // should pass printRootGenerically instead of print, to avoid
        // calling maybeReprint again, but that would be a mistake
        // because the new nodes might not be entirely new, but merely
        // moved from elsewhere in the AST. The print function is the
        // right choice because it gives us the opportunity to reprint
        // such nodes using their original source.
        options.addClauseSemicolon && isClause(path)
        ? reprintClause(path, reprinter, print)
        : reprinter(print)
      : genericPrint(
          path,
          config,
          options,
          makePrintFunctionWith(options, {
            includeComments: true,
            avoidRootParens: false,
            addClauseSemicolon: true,
          }),
        );

    config.tabWidth = oldTabWidth;

    return lines;
  }

  this.print = function (ast) {
    if (!ast) {
      return emptyPrintResult;
    }

    sourceLines = null;

    const path = FastPath.from(ast);
    path.changes = new Map();
    const lines = print(path, {
      includeComments: true,
      avoidRootParens: false,
    });

    return new PrintResult(
      linesToString(lines),
      util.composeSourceMaps(
        config.inputSourceMap,
        lines.getSourceMap(config.sourceMapName, config.sourceRoot, config),
      ),
    );
  };

  this.printGenerically = function (ast) {
    if (!ast) {
      return emptyPrintResult;
    }

    // Print the entire AST generically.
    function printGenerically(
      path: FastPathInstance,
      { includeComments = true }: PrintOptions = {},
    ): Lines {
      const printWithoutComments = (path: FastPathInstance) => {
        rememberSource(path);

        return genericPrint(
          path,
          config,
          {
            includeComments: true,
            avoidRootParens: false,
          },
          printGenerically,
        );
      };

      return includeComments
        ? printComments(path, printWithoutComments)
        : printWithoutComments(path);
    }

    const path = FastPath.from(ast);
    const oldReuseWhitespace = config.reuseWhitespace;

    // Do not reuse whitespace (or anything else, for that matter)
    // when printing generically.
    config.reuseWhitespace = false;

    sourceLines = null;

    // TODO Allow printing of comments?
    const pr = new PrintResult(linesToString(printGenerically(path)));
    config.reuseWhitespace = oldReuseWhitespace;
    return pr;
  };
} as unknown as PrinterConstructor;

export { Printer };

function genericPrint(
  path: FastPathInstance,
  config: NormalizedOptions,
  options: PrintOptions,
  printPath: PrintFunction,
) {
  invariant(path instanceof FastPath);

  const node = path.getValue();
  const parts = [];
  // The node keeps one frame while its children are printed and its own
  // parentheses are decided: see FastPath#hold.
  const outer = path.hold();
  const linesWithoutParens = genericPrintNoParens(path, config, printPath);

  if (!node || linesWithoutParens.isEmpty()) {
    path.held = outer;
    return linesWithoutParens;
  }

  let shouldAddParens = false;
  const decoratorsLines = printDecorators(path, printPath);

  if (!options.avoidRootParens) {
    shouldAddParens = decoratorsLines.isEmpty()
      ? path.needsParens()
      : decoratedClassNeedsParens(path);
  }
  parts.push(decoratorsLines);

  const pairs = shouldAddParens && needsTwoPairsOfParens(path) ? 2 : 1;
  path.held = outer;

  if (shouldAddParens) {
    parts.unshift("(".repeat(pairs));
  }

  parts.push(linesWithoutParens);

  if (shouldAddParens) {
    parts.push(")".repeat(pairs));
  }

  const lines = concat(parts);
  const { declaration } = node;
  if (declaration && path.call(isNewlyExported, "declaration")) {
    return printComments(FastPath.from(declaration), (path) =>
      path.getValue() === declaration ? lines : printPath(path),
    );
  }

  return lines;
}

// Note that the `options` parameter of this function is what other
// functions in this file call the `config` object (that is, the
// configuration object originally passed into the Printer constructor).
// Its properties are documented in lib/options.js.
function genericPrintNoParens(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
) {
  const n = path.getValue();

  if (!n) {
    return fromString("");
  }

  if (typeof n === "string") {
    return fromString(n, options);
  }

  if (!util.isEnumPart(n)) {
    namedTypes.Printable.assert(n);
  }

  const parts: (string | Lines)[] = [];

  switch (n.type) {
    case "File":
      return path.call(print, "program");

    case "Program": {
      if (n.interpreter) {
        const interpreter = path.call(print, "interpreter");
        parts.push(interpreter);
        // Reused source excludes the newline terminating the hashbang.
        if (interpreter.lastPos().column > 0) {
          parts.push("\n");
        }
      }

      // Babel 6
      if (n.directives) {
        path.each(function (childPath) {
          const directive = childPath.getValue();
          const isLast = directive === n.directives[n.directives.length - 1];
          parts.push(
            maybeAddSemicolon(print(childPath)),
            isLast && n.body.length === 0
              ? "\n"
              : getSpaceAfterDirective(directive, options),
          );
        }, "directives");
      }

      const dangling = printDanglingComments(path, print);
      if (!dangling.isEmpty()) {
        parts.push(dangling, "\n");
      }

      parts.push(
        path.call(
          (bodyPath) => printStatementSequence(bodyPath, options, print),
          "body",
        ),
      );

      return concat(parts);
    }

    case "Noop": // Babel extension.
    case "EmptyStatement":
      return fromString(isClause(path) ? ";" : "");

    case "ExpressionStatement":
      return concat([path.call(print, "expression"), ";"]);

    case "ParenthesizedExpression": // Babel extension.
      return concat(["(", path.call(print, "expression"), ")"]);

    case "BinaryExpression":
    case "LogicalExpression":
    case "AssignmentExpression":
      return fromString(" ").join([
        path.call(print, "left"),
        n.operator,
        path.call(print, "right"),
      ]);

    case "AssignmentPattern":
      return concat([
        path.call(print, "left"),
        " = ",
        path.call(print, "right"),
      ]);

    case "MemberExpression":
    case "OptionalMemberExpression": {
      parts.push(path.call(print, "object"));

      const property = path.call(print, "property");

      // Like n.optional, except with defaults applied, so optional
      // defaults to true for OptionalMemberExpression nodes.
      const optional = types.getFieldValue(n, "optional");

      if (n.computed) {
        parts.push(optional ? "?.[" : "[", property, "]");
      } else {
        parts.push(optional ? "?." : ".", property);
      }

      return concat(parts);
    }

    case "ChainExpression":
      return path.call(print, "expression");

    case "MetaProperty":
      return concat([
        path.call(print, "meta"),
        ".",
        path.call(print, "property"),
      ]);

    case "BindExpression":
      if (n.object) {
        parts.push(path.call(print, "object"));
      }

      parts.push("::", path.call(print, "callee"));

      return concat(parts);

    case "Path":
      return fromString(".").join(n.body);

    case "Identifier":
      return concat([
        fromString(n.name, options),
        n.optional ? "?" : "",
        util.hasDefiniteAssertion(path) ? "!" : "",
        path.call(print, "typeAnnotation"),
      ]);

    case "SpreadElement":
    case "SpreadElementPattern":
    case "RestProperty": // Babel 6 for ObjectPattern
    case "SpreadProperty":
    case "SpreadPropertyPattern":
    case "ObjectTypeSpreadProperty":
    case "RestElement":
      return concat([
        "...",
        path.call(print, "argument"),
        path.call(print, "typeAnnotation"),
      ]);

    case "FunctionDeclaration":
    case "FunctionExpression":
    case "TSDeclareFunction":
    case "TSEmptyBodyFunctionExpression":
      if (n.declare) {
        parts.push("declare ");
      }

      if (n.async) {
        parts.push("async ");
      }

      parts.push("function");

      if (n.generator) parts.push("*");

      if (n.id) {
        parts.push(
          " ",
          path.call(print, "id"),
          path.call(print, "typeParameters"),
        );
      } else {
        if (n.typeParameters) {
          parts.push(path.call(print, "typeParameters"));
        }
      }

      parts.push(
        "(",
        printFunctionParams(path, options, print),
        ")",
        printReturnType(path, print),
      );

      if (n.body) {
        parts.push(" ", path.call(print, "body"));
      } else if (n.type === "TSDeclareFunction") {
        parts.push(";");
      }

      return concat(parts);

    case "ArrowFunctionExpression": {
      if (n.async) {
        parts.push("async ");
      }

      if (n.typeParameters) {
        parts.push(path.call(print, "typeParameters"));
      }

      const bareParam =
        !options.arrowParensAlways &&
        util.canOmitArrowParens(n) &&
        printDanglingComments(path, print).isEmpty() &&
        path.call(print, "params", 0);

      // A comment next to the parameter can take up a line of its own, but
      // line breaks aren't allowed after `async` or before `=>`.
      if (bareParam && bareParam.length === 1) {
        parts.push(bareParam);
      } else {
        parts.push(
          "(",
          printFunctionParams(path, options, print),
          ")",
          printReturnType(path, print),
        );
      }

      parts.push(" => ", path.call(print, "body"));

      return concat(parts);
    }

    case "MethodDefinition":
    case "TSAbstractMethodDefinition":
      return printMethod(path, options, print);

    case "YieldExpression":
      parts.push("yield");

      if (n.delegate) parts.push("*");

      if (n.argument) {
        const argLines = path.call(print, "argument");
        // A line break directly after yield would end the expression.
        if (!n.delegate && hasLineBreakBeforeCode(argLines)) {
          parts.push(
            " ",
            concat(["(\n", argLines]).indentTail(options.tabWidth),
            "\n)",
          );
        } else {
          parts.push(" ", argLines);
        }
      }

      return concat(parts);

    case "AwaitExpression":
      parts.push("await");

      if (n.all) parts.push("*");

      if (n.argument) parts.push(" ", path.call(print, "argument"));

      return concat(parts);

    case "ModuleExpression":
      return concat([
        "module {\n",
        path.call(print, "body").indent(options.tabWidth),
        "\n}",
      ]);

    case "ModuleDeclaration":
      parts.push("module", path.call(print, "id"));

      if (n.source) {
        invariant(!n.body);
        parts.push("from", path.call(print, "source"));
      } else {
        parts.push(path.call(print, "body"));
      }

      return fromString(" ").join(parts);

    case "ImportSpecifier":
      if (n.importKind && n.importKind !== "value") {
        parts.push(n.importKind + " ");
      }
      if (n.imported) {
        parts.push(path.call(print, "imported"));
        if (!util.isShorthandSpecifier(n)) {
          parts.push(" as ", path.call(print, "local"));
        }
      } else if (n.id) {
        parts.push(path.call(print, "id"));
        if (n.name) {
          parts.push(" as ", path.call(print, "name"));
        }
      }

      return concat(parts);

    case "ExportSpecifier":
      if (n.exportKind && n.exportKind !== "value") {
        parts.push(n.exportKind + " ");
      }
      if (n.local) {
        parts.push(path.call(print, "local"));
        if (!util.isShorthandSpecifier(n)) {
          parts.push(" as ", path.call(print, "exported"));
        }
      } else if (n.id) {
        parts.push(path.call(print, "id"));
        if (n.name) {
          parts.push(" as ", path.call(print, "name"));
        }
      }

      return concat(parts);

    case "ExportBatchSpecifier":
      return fromString("*");

    case "ImportNamespaceSpecifier":
      parts.push("* as ");
      if (n.local) {
        parts.push(path.call(print, "local"));
      } else if (n.id) {
        parts.push(path.call(print, "id"));
      }
      return concat(parts);

    case "ImportDefaultSpecifier":
      if (n.local) {
        return path.call(print, "local");
      }
      return path.call(print, "id");

    case "TSExportAssignment":
      return concat(["export = ", path.call(print, "expression"), ";"]);

    case "ExportDeclaration":
    case "ExportDefaultDeclaration":
    case "ExportNamedDeclaration":
      return printExportDeclaration(path, options, print);

    case "ExportAllDeclaration":
      parts.push(n.exportKind === "type" ? "export type *" : "export *");

      if (n.exported) {
        parts.push(" as ", path.call(print, "exported"));
      }

      parts.push(
        " from ",
        path.call(print, "source"),
        maybePrintImportAssertions(path, options, print),
        ";",
      );

      return concat(parts);

    case "TSNamespaceExportDeclaration":
      parts.push("export as namespace ", path.call(print, "id"));
      return maybeAddSemicolon(concat(parts));

    case "ExportNamespaceSpecifier":
      return concat(["* as ", path.call(print, "exported")]);

    case "ExportDefaultSpecifier":
      return path.call(print, "exported");

    case "Import":
      return fromString("import", options);

    // Recast and ast-types currently support dynamic import(...) using
    // either this dedicated ImportExpression type or a CallExpression
    // whose callee has type Import.
    // https://github.com/benjamn/ast-types/pull/365#issuecomment-605214486
    case "ImportExpression":
      parts.push("import");

      if (n.phase) {
        parts.push(".", n.phase);
      }

      parts.push("(", path.call(print, "source"));

      if (n.options) {
        parts.push(", ", path.call(print, "options"));
      }

      parts.push(")");
      return concat(parts);

    case "ImportDeclaration": {
      parts.push("import ");

      if (n.importKind && n.importKind !== "value") {
        parts.push(n.importKind + " ");
      }

      if (n.phase) {
        parts.push(n.phase + " ");
      }

      if (n.specifiers && n.specifiers.length > 0) {
        const unbracedSpecifiers: Lines[] = [];
        const bracedSpecifiers: Lines[] = [];

        path.each(function (specifierPath) {
          const spec = specifierPath.getValue();
          if (spec.type === "ImportSpecifier") {
            bracedSpecifiers.push(print(specifierPath));
          } else if (
            spec.type === "ImportDefaultSpecifier" ||
            spec.type === "ImportNamespaceSpecifier"
          ) {
            unbracedSpecifiers.push(print(specifierPath));
          }
        }, "specifiers");

        unbracedSpecifiers.forEach((lines, i) => {
          if (i > 0) {
            parts.push(", ");
          }
          parts.push(lines);
        });

        if (bracedSpecifiers.length > 0) {
          let lines = fromString(", ").join(bracedSpecifiers);
          if (lines.getLineLength(1) > options.wrapColumn) {
            lines = concat([
              fromString(",\n").join(bracedSpecifiers).indent(options.tabWidth),
              ",",
            ]);
          }

          if (unbracedSpecifiers.length > 0) {
            parts.push(", ");
          }

          if (lines.length > 1) {
            parts.push("{\n", lines, "\n}");
          } else if (options.objectCurlySpacing) {
            parts.push("{ ", lines, " }");
          } else {
            parts.push("{", lines, "}");
          }
        }

        parts.push(" from ");
      } else if (n.importKind === "type" || n.importKind === "typeof") {
        // Unlike `import "a"`, `import type "a"` is a syntax error.
        parts.push("{} from ");
      }

      parts.push(
        path.call(print, "source"),
        maybePrintImportAssertions(path, options, print),
        ";",
      );

      return concat(parts);
    }

    case "ImportAttribute":
      return concat([path.call(print, "key"), ": ", path.call(print, "value")]);

    case "StaticBlock":
      parts.push("static ");
    // Intentionally fall through to BlockStatement below.

    case "BlockStatement": {
      const dangling = printDanglingComments(path, print);
      const naked = path.call(
        (bodyPath) => printStatementSequence(bodyPath, options, print),
        "body",
      );

      if (naked.isEmpty() && dangling.isEmpty()) {
        if (!n.directives || n.directives.length === 0) {
          parts.push("{}");
          return concat(parts);
        }
      }

      parts.push("{\n");
      if (!dangling.isEmpty()) {
        parts.push(dangling.indent(options.tabWidth));
        if (!naked.isEmpty() || (n.directives && n.directives.length > 0)) {
          parts.push("\n");
        }
      }
      // Babel 6
      if (n.directives) {
        path.each(function (childPath) {
          const directive = childPath.getValue();
          const isLast = directive === n.directives[n.directives.length - 1];
          parts.push(
            maybeAddSemicolon(print(childPath).indent(options.tabWidth)),
            isLast && naked.isEmpty()
              ? ""
              : getSpaceAfterDirective(directive, options),
          );
        }, "directives");
      }
      parts.push(naked.indent(options.tabWidth));
      parts.push("\n}");

      return concat(parts);
    }

    case "ReturnStatement": {
      parts.push("return");

      if (n.argument) {
        const argIsJsxElement =
          namedTypes.JSXElement?.check(n.argument) ||
          namedTypes.JSXFragment?.check(n.argument);

        let argLines = path.call(print, "argument");
        if (
          argLines.startsWithComment() ||
          (argLines.length > 1 && argIsJsxElement)
        ) {
          // Babel: regenerate parenthesized jsxElements so we don't double parentheses
          if (argIsJsxElement && n.argument.extra?.parenthesized) {
            n.argument.extra.parenthesized = false;
            argLines = path.call(print, "argument");
            n.argument.extra.parenthesized = true;
          }
          parts.push(
            " ",
            concat(["(\n", argLines]).indentTail(options.tabWidth),
            "\n)",
          );
        } else {
          parts.push(" ", argLines);
        }
      }

      parts.push(";");

      return concat(parts);
    }

    case "CallExpression":
    case "OptionalCallExpression":
      parts.push(path.call(print, "callee"));

      // Optional calls place the chain operator before type arguments:
      // fn?.<T>(), not fn<T>?.().
      if (types.getFieldValue(n, "optional")) {
        parts.push("?.");
      }

      if (n.typeParameters) {
        parts.push(path.call(print, "typeParameters"));
      }

      if (n.typeArguments) {
        parts.push(path.call(print, "typeArguments"));
      }

      parts.push(printArgumentsList(path, options, print));

      return concat(parts);

    case "RecordExpression":
      parts.push("#");
    // Intentionally fall through to printing the object literal...
    case "ObjectExpression":
    case "ObjectPattern":
    case "ObjectTypeAnnotation": {
      const isTypeAnnotation = n.type === "ObjectTypeAnnotation";
      const separator = options.flowObjectCommas
        ? ","
        : isTypeAnnotation
          ? ";"
          : ",";
      const fields = [];
      let prevMultiLine = false;

      if (isTypeAnnotation) {
        fields.push("indexers", "callProperties");
        if (n.internalSlots != null) {
          fields.push("internalSlots");
        }
      }

      fields.push("properties");

      let len = 0;
      fields.forEach(function (field) {
        len += n[field].length;
      });

      const dangling = printDanglingComments(path, print);
      const oneLine =
        dangling.isEmpty() && ((isTypeAnnotation && len === 1) || len === 0);
      const leftBrace = n.exact ? "{|" : "{";
      const rightBrace = n.exact ? "|}" : "}";
      parts.push(oneLine ? leftBrace : leftBrace + "\n");
      const leftBraceIndex = parts.length - 1;
      if (!dangling.isEmpty()) {
        parts.push(dangling.indent(options.tabWidth));
        if (len > 0) parts.push("\n");
      }

      let i = 0;
      fields.forEach(function (field) {
        path.each(function (childPath) {
          let lines = print(childPath);

          if (!oneLine) {
            lines = lines.indent(options.tabWidth);
          }

          const multiLine =
            options.blankLinesInObjects &&
            !isTypeAnnotation &&
            lines.length > 1;
          if (i > 0) {
            const gap =
              options.reuseWhitespace &&
              n.type === "ObjectExpression" &&
              getOriginalPropertyGap(n.properties[i - 1], n.properties[i]);
            parts.push(gap || (multiLine || prevMultiLine ? "\n\n" : "\n"));
          }

          parts.push(lines);
          prevMultiLine = multiLine;

          if (i < len - 1) {
            parts.push(separator);
          } else if (len !== 1 && isTypeAnnotation) {
            parts.push(separator);
          } else if (
            !oneLine &&
            util.isTrailingCommaEnabled(options, "objects") &&
            childPath.getValue().type !== "RestElement"
          ) {
            parts.push(separator);
          }
          i++;
        }, field);
      });

      if (n.inexact) {
        const line = fromString("...", options);
        if (oneLine) {
          if (len > 0) {
            parts.push(separator, " ");
          }
          parts.push(line);
        } else {
          // No trailing separator after ... to maintain parity with prettier.
          parts.push("\n", line.indent(options.tabWidth));
        }
      }

      parts.push(oneLine ? rightBrace : "\n" + rightBrace);

      if (i !== 0 && oneLine && options.objectCurlySpacing) {
        parts[leftBraceIndex] = leftBrace + " ";
        parts[parts.length - 1] = " " + rightBrace;
      }

      if (n.optional) {
        parts.push("?");
      }

      if (n.typeAnnotation) {
        parts.push(path.call(print, "typeAnnotation"));
      }

      return concat(parts);
    }

    case "PropertyPattern":
      return concat([
        path.call(print, "key"),
        ": ",
        path.call(print, "pattern"),
      ]);

    case "ObjectProperty": // Babel 6
    case "Property": {
      // Non-standard AST node type.
      if (n.method || n.kind === "get" || n.kind === "set") {
        return printMethod(path, options, print);
      }

      const isShorthand = util.isShorthandProperty(n);

      if (isShorthand && n.value.type === "AssignmentPattern") {
        return path.call(print, "value");
      }

      const key = path.call(print, "key");
      if (n.computed) {
        parts.push("[", key, "]");
      } else {
        parts.push(key);
      }

      if (!isShorthand) {
        parts.push(": ", path.call(print, "value"));
      }

      return concat(parts);
    }

    case "ClassMethod": // Babel 6
    case "ObjectMethod": // Babel 6
    case "ClassPrivateMethod":
    case "TSDeclareMethod":
      return printMethod(path, options, print);

    case "PrivateName":
      return concat(["#", path.call(print, "id")]);

    case "PrivateIdentifier": // ESTree
      return fromString("#" + n.name, options);

    case "Decorator":
      return concat(["@", path.call(print, "expression")]);

    case "TupleExpression":
      parts.push("#");
    // Intentionally fall through to printing the tuple elements...
    case "ArrayExpression":
    case "ArrayPattern": {
      const elems: unknown[] = n.elements;
      const len = elems.length;
      const printed = path.map(print, "elements");
      const joined = fromString(", ").join(printed);
      const dangling = printDanglingComments(path, print);
      const oneLine =
        dangling.isEmpty() && joined.getLineLength(1) <= options.wrapColumn;

      if (oneLine) {
        if (options.arrayBracketSpacing) {
          parts.push("[ ");
        } else {
          parts.push("[");
        }
      } else {
        parts.push("[\n");
      }
      if (!dangling.isEmpty()) {
        parts.push(dangling.indent(options.tabWidth), "\n");
      }

      path.each(function (elemPath) {
        const i = elemPath.getName() as number;
        const elem = elemPath.getValue();
        if (!elem) {
          // If the array expression ends with a hole, that hole
          // will be ignored by the interpreter, but if it ends with
          // two (or more) holes, we need to write out two (or more)
          // commas so that the resulting code is interpreted with
          // both (all) of the holes.
          parts.push(",");
        } else {
          let lines = printed[i];
          if (oneLine) {
            if (i > 0) parts.push(" ");
          } else {
            lines = lines.indent(options.tabWidth);
          }
          parts.push(lines);
          if (
            i < len - 1 ||
            (!oneLine &&
              util.isTrailingCommaEnabled(options, "arrays") &&
              elem.type !== "RestElement")
          )
            parts.push(",");
          if (!oneLine) parts.push("\n");
        }
      }, "elements");

      if (oneLine && options.arrayBracketSpacing) {
        parts.push(" ]");
      } else {
        parts.push("]");
      }

      if (n.optional) {
        parts.push("?");
      }

      if (n.typeAnnotation) {
        parts.push(path.call(print, "typeAnnotation"));
      }

      return concat(parts);
    }

    case "SequenceExpression":
      return fromString(", ").join(path.map(print, "expressions"));

    case "ThisExpression":
      return fromString("this");

    case "Super":
      return fromString("super");

    case "NullLiteral": // Babel 6 Literal split
      return fromString("null");

    case "RegExpLiteral": // Babel 6 Literal split
      return fromString(
        `/${getRegExpSource(n.pattern, n.flags)}/${n.flags || ""}`,
        options,
      );

    case "BigIntLiteral": // Babel 7 Literal split
      return fromString(getPossibleRaw(n) || n.value + "n", options);

    case "NumericLiteral": // Babel 6 Literal Split
      return fromString(getPossibleRaw(n) || n.value, options);

    case "DecimalLiteral":
      return fromString(getPossibleRaw(n) || n.value + "m", options);

    case "StringLiteral":
      if (namedTypes.JSXAttribute.check(path.getParentNode())) {
        return jsxAttributeStr(path, options);
      }
      return fromString(nodeStr(n.value, options));

    case "BooleanLiteral": // Babel 6 Literal split
    case "Literal":
      if (
        typeof n.value === "string" &&
        namedTypes.JSXAttribute.check(path.getParentNode())
      ) {
        return jsxAttributeStr(path, options);
      }
      return fromString(
        getPossibleRaw(n) ||
          (typeof n.value === "string" ? nodeStr(n.value, options) : n.value),
        options,
      );

    case "Directive": // Babel 6
      return concat([path.call(print, "value"), ";"]);

    case "DirectiveLiteral": // Babel 6
      return fromVerbatimString(getPossibleRaw(n) || nodeStr(n.value, options));

    case "InterpreterDirective":
      return fromString(`#!${n.value}\n`, options);

    case "ModuleSpecifier":
      if (n.local) {
        throw new Error("The ESTree ModuleSpecifier type should be abstract");
      }

      // The Esprima ModuleSpecifier type is just a string-valued
      // Literal identifying the imported-from module.
      return fromString(nodeStr(n.value, options), options);

    case "UnaryExpression": {
      const argument = path.call(print, "argument");
      parts.push(n.operator);
      if (
        /[a-z]$/.test(n.operator) ||
        // Keep `- -a` and `+ ++a` from becoming `--a` and `+++a`.
        ((n.operator === "-" || n.operator === "+") &&
          argument.charAt(argument.firstPos()) === n.operator)
      ) {
        parts.push(" ");
      }
      parts.push(argument);
      return concat(parts);
    }

    case "UpdateExpression":
      parts.push(path.call(print, "argument"), n.operator);

      if (n.prefix) parts.reverse();

      return concat(parts);

    case "ConditionalExpression":
      return concat([
        path.call(print, "test"),
        " ? ",
        path.call(print, "consequent"),
        " : ",
        path.call(print, "alternate"),
      ]);

    case "NewExpression": {
      parts.push("new ", path.call(print, "callee"));
      if (n.typeParameters) {
        parts.push(path.call(print, "typeParameters"));
      }
      if (n.typeArguments) {
        parts.push(path.call(print, "typeArguments"));
      }
      const args = n.arguments;
      if (args) {
        parts.push(printArgumentsList(path, options, print));
      }

      return concat(parts);
    }

    case "VariableDeclaration": {
      if (n.declare) {
        parts.push("declare ");
      }

      parts.push(n.kind, " ");

      let maxLen = 0;
      const printed = path.map(function (childPath) {
        const lines = print(childPath);
        maxLen = Math.max(lines.length, maxLen);
        return lines;
      }, "declarations");

      if (maxLen === 1) {
        parts.push(fromString(", ").join(printed));
      } else if (printed.length > 1) {
        parts.push(
          fromString(",\n")
            .join(printed)
            .indentTail(n.kind.length + 1),
        );
      } else {
        parts.push(printed[0]);
      }

      // We generally want to terminate all variable declarations with a
      // semicolon, except when they are in the head of a for loop.
      if (!isInLoopHead(path)) {
        parts.push(";");
      }

      return concat(parts);
    }

    case "VariableDeclarator":
      return n.init
        ? fromString(" = ").join([
            path.call(print, "id"),
            path.call(print, "init"),
          ])
        : path.call(print, "id");

    case "WithStatement":
      return concat([
        "with (",
        path.call(print, "object"),
        ") ",
        path.call(print, "body"),
      ]);

    case "IfStatement": {
      let con = path.call(print, "consequent");
      if (n.alternate && util.hasDanglingElse(n.consequent)) {
        con = concat(["{\n", con.indent(options.tabWidth), "\n}"]);
      }
      con = adjustClause(con, options);
      parts.push("if (", path.call(print, "test"), ")", con);

      if (n.alternate)
        parts.push(
          endsWithBrace(con) ? " else" : "\nelse",
          adjustClause(path.call(print, "alternate"), options),
        );

      return concat(parts);
    }

    case "ForStatement": {
      // TODO Get the for (;;) case right.
      const init = path.call(print, "init");
      const sep = init.length > 1 ? ";\n" : "; ";
      const forParen = "for (";
      const indented = fromString(sep)
        .join([init, path.call(print, "test"), path.call(print, "update")])
        .indentTail(forParen.length);
      const head = concat([forParen, indented, ")"]);
      let clause = adjustClause(path.call(print, "body"), options);

      parts.push(head);

      if (head.length > 1) {
        parts.push("\n");
        clause = clause.trimLeft();
      }

      parts.push(clause);

      return concat(parts);
    }

    case "WhileStatement":
      return concat([
        "while (",
        path.call(print, "test"),
        ")",
        adjustClause(path.call(print, "body"), options),
      ]);

    case "ForInStatement":
      // Note: esprima can't actually parse "for each (".
      return concat([
        n.each ? "for each (" : "for (",
        path.call(print, "left"),
        " in ",
        path.call(print, "right"),
        ")",
        adjustClause(path.call(print, "body"), options),
      ]);

    case "ForOfStatement":
    case "ForAwaitStatement":
      parts.push("for ");

      if (n.await || n.type === "ForAwaitStatement") {
        parts.push("await ");
      }

      parts.push(
        "(",
        path.call(print, "left"),
        " of ",
        path.call(print, "right"),
        ")",
        adjustClause(path.call(print, "body"), options),
      );

      return concat(parts);

    case "DoWhileStatement": {
      const doBody = concat([
        "do",
        adjustClause(path.call(print, "body"), options),
      ]);

      parts.push(doBody);

      if (endsWithBrace(doBody)) parts.push(" while");
      else parts.push("\nwhile");

      parts.push(" (", path.call(print, "test"), ");");

      return concat(parts);
    }

    case "DoExpression": {
      if (n.async) parts.push("async ");

      // Babel stores a BlockStatement, but b.doExpression takes an array.
      if (!Array.isArray(n.body)) {
        parts.push("do ", path.call(print, "body"));
        return concat(parts);
      }

      const statements = path.call(
        (bodyPath) => printStatementSequence(bodyPath, options, print),
        "body",
      );

      parts.push("do {\n", statements.indent(options.tabWidth), "\n}");
      return concat(parts);
    }

    case "BreakStatement":
      return printJump("break", path, print);

    case "ContinueStatement":
      return printJump("continue", path, print);

    case "LabeledStatement":
      return concat([
        path.call(print, "label"),
        ":\n",
        path.call(print, "body"),
      ]);

    case "TryStatement": {
      const clauses = [path.call(print, "block")];

      if (n.handler) {
        clauses.push(path.call(print, "handler"));
      } else if (n.handlers) {
        clauses.push(...path.map(print, "handlers"));
      }

      if (n.finalizer) {
        clauses.push(concat(["finally ", path.call(print, "finalizer")]));
      }

      parts.push("try ");
      clauses.forEach((clause: Lines, i: number) => {
        if (i > 0) parts.push(endsWithBrace(clauses[i - 1]) ? " " : "\n");
        parts.push(clause);
      });

      return concat(parts);
    }

    case "CatchClause":
      parts.push("catch ");

      if (n.param) {
        parts.push("(", path.call(print, "param"));
      }

      if (n.guard) {
        // Note: esprima does not recognize conditional catch clauses.
        parts.push(" if ", path.call(print, "guard"));
      }

      if (n.param) {
        parts.push(") ");
      }

      parts.push(path.call(print, "body"));

      return concat(parts);

    case "ThrowStatement": {
      const argLines = path.call(print, "argument");
      if (argLines.length > 1 && argLines.startsWithComment()) {
        return concat(["throw (", argLines, ");"]);
      }
      return concat(["throw ", argLines, ";"]);
    }

    case "SwitchStatement":
      return concat([
        "switch (",
        path.call(print, "discriminant"),
        ") {\n",
        fromString("\n").join(path.map(print, "cases")),
        "\n}",
      ]);

    // Note: ignoring n.lexical because it has no printing consequences.

    case "SwitchCase":
      if (n.test) parts.push("case ", path.call(print, "test"), ":");
      else parts.push("default:");

      if (n.consequent.length > 0) {
        parts.push(
          "\n",
          path
            .call(
              (consequentPath) =>
                printStatementSequence(consequentPath, options, print),
              "consequent",
            )
            .indent(options.tabWidth),
        );
      }

      return concat(parts);

    case "DebuggerStatement":
      return fromString("debugger;");

    // JSX extensions below.

    case "JSXAttribute":
      parts.push(path.call(print, "name"));
      if (n.value) parts.push("=", path.call(print, "value"));
      return concat(parts);

    case "JSXIdentifier":
      return fromString(n.name, options);

    case "JSXNamespacedName":
      return fromString(":").join([
        path.call(print, "namespace"),
        path.call(print, "name"),
      ]);

    case "JSXMemberExpression":
      return fromString(".").join([
        path.call(print, "object"),
        path.call(print, "property"),
      ]);

    case "JSXSpreadAttribute":
      return concat(["{...", path.call(print, "argument"), "}"]);

    case "JSXSpreadChild":
      return concat(["{...", path.call(print, "expression"), "}"]);

    case "JSXExpressionContainer":
      return concat(["{", path.call(print, "expression"), "}"]);

    case "JSXElement":
    case "JSXFragment": {
      const openingPropName =
        "opening" + (n.type === "JSXElement" ? "Element" : "Fragment");
      const closingPropName =
        "closing" + (n.type === "JSXElement" ? "Element" : "Fragment");
      const openingLines = path.call(print, openingPropName);

      if (n[openingPropName].selfClosing) {
        invariant(
          !n[closingPropName],
          "unexpected " +
            closingPropName +
            " element in self-closing " +
            n.type,
        );
        return openingLines;
      }

      const childLines = concat(
        path.map(function (childPath) {
          const child = childPath.getValue();

          if (
            namedTypes.Literal.check(child) &&
            typeof child.value === "string"
          ) {
            const text =
              (namedTypes.JSXText.check(child) && getUnchangedRaw(child)) ||
              child.value;
            // Unlike \s, JSX doesn't count characters such as the non-breaking
            // space as whitespace.
            if (/[^ \t\r\n]/.test(text)) {
              // Collapse leading whitespace on JSXText children. Leading
              // whitespace that contains a newline is source indentation and
              // is safe to strip entirely (indentation is reapplied via
              // indentTail below). Leading whitespace with no newline is
              // significant inline whitespace adjacent to a sibling (typically
              // a {expression} container); per JSX text semantics it collapses
              // to a single space and must be preserved, otherwise e.g.
              // `foo {bar} baz` would reprint as `foo {bar}baz`.
              //
              // Likewise, the indentation after a trailing newline is source
              // indentation of the closing tag, which indentTail would
              // otherwise stack on top of the existing indentation.
              return fromJSXText(
                text
                  .replace(/^[ \t\r\n]+/, (whitespace: string) =>
                    /\n/.test(whitespace) ? "" : " ",
                  )
                  .replace(/\n[ \t]+$/, "\n"),
                options,
              );
            } else if (/\n\s*\n/.test(text)) {
              return "\n\n";
            } else if (/\n/.test(text)) {
              return "\n";
            }
          }

          return print(childPath);
        }, "children"),
      ).indentTail(options.tabWidth);

      const closingLines = path.call(print, closingPropName);

      return concat([openingLines, childLines, closingLines]);
    }

    case "JSXOpeningElement": {
      parts.push("<", path.call(print, "name"));
      const typeDefPart = path.call(print, "typeParameters");
      if (typeDefPart.length) parts.push(typeDefPart);
      parts.push(path.call(print, "typeArguments"));
      const attrParts: (string | Lines)[] = [];

      path.each(function (attrPath) {
        attrParts.push(" ", print(attrPath));
      }, "attributes");

      let attrLines = concat(attrParts);

      const needLineWrap =
        attrLines.length > 1 || attrLines.getLineLength(1) > options.wrapColumn;

      if (needLineWrap) {
        attrParts.forEach(function (part, i) {
          if (part === " ") {
            invariant(i % 2 === 0);
            attrParts[i] = "\n";
          }
        });

        attrLines = concat(attrParts).indentTail(options.tabWidth);
      }

      parts.push(attrLines, n.selfClosing ? " />" : ">");

      return concat(parts);
    }

    case "JSXClosingElement":
      return concat(["</", path.call(print, "name"), ">"]);

    case "JSXOpeningFragment":
      return fromString("<>");

    case "JSXClosingFragment":
      return fromString("</>");

    case "JSXText":
      return fromJSXText(getUnchangedRaw(n) ?? n.value, options);

    case "JSXEmptyExpression": {
      const dangling = printDanglingComments(path, print);
      // The closing brace must not end up in a // comment.
      return /^\/\//m.test(dangling.toString())
        ? concat(["\n", dangling.indent(options.tabWidth), "\n"])
        : dangling;
    }

    case "TypeAnnotatedIdentifier":
      return concat([
        path.call(print, "annotation"),
        " ",
        path.call(print, "identifier"),
      ]);

    case "ClassBody":
      return printBracedBody(
        printDanglingComments(path, print),
        path.call(
          (bodyPath) => printStatementSequence(bodyPath, options, print),
          "body",
        ),
        options,
      );

    case "ClassPropertyDefinition":
      parts.push("static ", path.call(print, "definition"));
      if (!namedTypes.MethodDefinition.check(n.definition)) parts.push(";");
      return concat(parts);

    case "ClassProperty":
    case "ClassPrivateProperty":
    case "ClassAccessorProperty":
    case "PropertyDefinition": // ESTree
    case "AccessorProperty":
    case "TSAbstractPropertyDefinition":
    case "TSAbstractAccessorProperty":
      parts.push(...printClassMemberModifiers(n));

      if (n.type.endsWith("AccessorProperty")) {
        parts.push("accessor ");
      }

      parts.push(printVariance(path, print));

      if (n.computed) {
        parts.push("[", path.call(print, "key"), "]");
      } else {
        addNameToModifiers(parts, path.call(print, "key"));
      }

      if (n.optional) {
        parts.push("?");
      }

      if (n.definite) {
        parts.push("!");
      }

      if (n.typeAnnotation) {
        parts.push(path.call(print, "typeAnnotation"));
      }

      if (n.value) {
        parts.push(" = ", path.call(print, "value"));
      }

      parts.push(";");
      return concat(parts);

    case "ClassDeclaration":
    case "ClassExpression":
    case "DeclareClass":
      if (n.declare) {
        parts.push("declare ");
      }

      if (n.abstract) {
        parts.push("abstract ");
      }

      parts.push("class");

      if (n.id) {
        parts.push(" ", path.call(print, "id"));
      }

      if (n.typeParameters) {
        parts.push(path.call(print, "typeParameters"));
      }

      if (n.superClass) {
        // ClassDeclaration and ClassExpression only
        parts.push(
          " extends ",
          path.call(print, "superClass"),
          path.call(print, "superTypeParameters"),
          path.call(print, "superTypeArguments"),
        );
      }

      if (n.extends && n.extends.length > 0) {
        // DeclareClass only
        parts.push(
          " extends ",
          fromString(", ").join(path.map(print, "extends")),
        );
      }

      if (n.mixins && n.mixins.length > 0) {
        // DeclareClass only
        parts.push(
          " mixins ",
          fromString(", ").join(path.map(print, "mixins")),
        );
      }

      if (n["implements"] && n["implements"].length > 0) {
        parts.push(
          " implements ",
          fromString(", ").join(path.map(print, "implements")),
        );
      }

      parts.push(" ", path.call(print, "body"));

      if (n.type === "DeclareClass") {
        return printFlowDeclaration(path, parts);
      } else {
        return concat(parts);
      }

    case "TemplateElement":
      return fromVerbatimString(n.value.raw);

    case "TemplateLiteral":
    case "TSTemplateLiteralType": {
      const expressions = path.map(
        print,
        n.type === "TemplateLiteral" ? "expressions" : "types",
      );
      parts.push("`");

      path.each(function (childPath) {
        const i = childPath.getName() as number;
        parts.push(print(childPath));
        if (i < expressions.length) {
          parts.push("${", expressions[i], "}");
        }
      }, "quasis");

      parts.push("`");

      return concat(parts).lockIndentTail();
    }

    case "TaggedTemplateExpression":
      return concat([
        path.call(print, "tag"),
        printTypeArguments(path, print),
        path.call(print, "quasi"),
      ]);

    // These types are unprintable because they serve as abstract
    // supertypes for other (printable) types.
    case "Node":
    case "Printable":
    case "SourceLocation":
    case "Position":
    case "Statement":
    case "Function":
    case "Pattern":
    case "Expression":
    case "Declaration":
    case "Specifier":
    case "NamedSpecifier":
    case "Comment": // Supertype of Block and Line
    case "Flow": // Supertype of all Flow AST node types
    case "FlowType": // Supertype of all Flow types
    case "FlowPredicate": // Supertype of InferredPredicate and DeclaredPredicate
    case "MemberTypeAnnotation": // Flow
    case "Type": // Flow
    case "TSHasOptionalTypeParameterInstantiation":
    case "TSHasOptionalTypeParameters":
    case "TSHasOptionalTypeAnnotation":
    case "ChainElement": // Supertype of MemberExpression and CallExpression
      throw new Error("unprintable type: " + JSON.stringify(n.type));

    case "CommentBlock": // Babel block comment.
    case "Block": // Esprima block comment.
      return concat(["/*", printBlockCommentValue(n, options), "*/"]);

    case "CommentLine": // Babel line comment.
    case "Line": // Esprima line comment.
      return concat(["//", fromString(n.value, options)]);

    // Type Annotations for Facebook Flow, typically stripped out or
    // transformed away before printing.
    case "TypeAnnotation":
      if (n.typeAnnotation) {
        // In `declare function f(): void`, the type follows the name directly.
        if (!namedTypes.DeclareFunction.check(path.getParentNode(1))) {
          parts.push(hasExtendsBound(path.getParentNode()) ? "extends " : ": ");
        }
        parts.push(path.call(print, "typeAnnotation"));
        return concat(parts);
      }

      return fromString("");

    case "ExistentialTypeParam":
    case "ExistsTypeAnnotation":
      return fromString("*", options);

    case "EmptyTypeAnnotation":
      return fromString("empty", options);

    case "AnyTypeAnnotation":
      return fromString("any", options);

    case "MixedTypeAnnotation":
      return fromString("mixed", options);

    case "ArrayTypeAnnotation":
      return concat([path.call(print, "elementType"), "[]"]);

    case "TupleTypeAnnotation": {
      // The tuples of flow-parser have elementTypes.
      const name = n.types ? "types" : "elementTypes";
      const printed = path.map(print, name);
      const joined = fromString(", ").join(printed);
      const dangling = printDanglingComments(path, print);
      const oneLine =
        dangling.isEmpty() && joined.getLineLength(1) <= options.wrapColumn;
      if (oneLine) {
        if (options.arrayBracketSpacing) {
          parts.push("[ ");
        } else {
          parts.push("[");
        }
      } else {
        parts.push("[\n");
      }
      if (!dangling.isEmpty()) {
        parts.push(dangling.indent(options.tabWidth), "\n");
      }

      path.each(function (elemPath) {
        const i = elemPath.getName() as number;
        const elem = elemPath.getValue();
        if (!elem) {
          // If the array expression ends with a hole, that hole
          // will be ignored by the interpreter, but if it ends with
          // two (or more) holes, we need to write out two (or more)
          // commas so that the resulting code is interpreted with
          // both (all) of the holes.
          parts.push(",");
        } else {
          let lines = printed[i];
          if (oneLine) {
            if (i > 0) parts.push(" ");
          } else {
            lines = lines.indent(options.tabWidth);
          }
          parts.push(lines);
          if (
            i < n[name].length - 1 ||
            (!oneLine && util.isTrailingCommaEnabled(options, "arrays"))
          )
            parts.push(",");
          if (!oneLine) parts.push("\n");
        }
      }, name);

      if (oneLine && options.arrayBracketSpacing) {
        parts.push(" ]");
      } else {
        parts.push("]");
      }

      return concat(parts);
    }

    case "BooleanTypeAnnotation":
      return fromString("boolean", options);

    case "BooleanLiteralTypeAnnotation":
      invariant(typeof n.value === "boolean");
      return fromString("" + n.value, options);

    case "InterfaceTypeAnnotation":
      parts.push("interface");
      if (n.extends && n.extends.length > 0) {
        parts.push(
          " extends ",
          fromString(", ").join(path.map(print, "extends")),
        );
      }
      parts.push(" ", path.call(print, "body"));
      return concat(parts);

    case "DeclareFunction":
      return printFlowDeclaration(path, [
        "function ",
        path.call(print, "id"),
        n.predicate ? concat([" ", path.call(print, "predicate")]) : "",
        ";",
      ]);

    case "DeclareModule":
      return printFlowDeclaration(path, [
        "module ",
        path.call(print, "id"),
        " ",
        path.call(print, "body"),
      ]);

    case "DeclareModuleExports":
      return printFlowDeclaration(path, [
        "module.exports",
        path.call(print, "typeAnnotation"),
        ";",
      ]);

    case "DeclareVariable":
      return printFlowDeclaration(path, [
        n.kind || "var",
        " ",
        // flow-parser stores the variables like those of a VariableDeclaration.
        n.declarations
          ? fromString(", ").join(path.map(print, "declarations"))
          : path.call(print, "id"),
        ";",
      ]);

    case "DeclareExportDeclaration":
      return concat(["declare ", printExportDeclaration(path, options, print)]);

    case "DeclareExportAllDeclaration":
      return concat([
        "declare export * from ",
        path.call(print, "source"),
        ";",
      ]);

    case "EnumDeclaration":
      return concat([
        "enum ",
        path.call(print, "id"),
        path.call(print, "body"),
      ]);

    case "EnumBody": // flow-parser, the others are from Babel
    case "EnumBigIntBody":
    case "EnumBooleanBody":
    case "EnumNumberBody":
    case "EnumStringBody":
    case "EnumSymbolBody": {
      if (n.type === "EnumSymbolBody" || n.explicitType) {
        parts.push(
          " of ",
          typeof n.explicitType === "string"
            ? n.explicitType
            : // EnumBooleanBody => boolean, etc.
              n.type.slice(4, -4).toLowerCase(),
        );
      }

      const members = path.map(print, "members");
      const dangling = printDanglingComments(path, print);
      if (!dangling.isEmpty()) {
        members.unshift(dangling);
      }
      if (n.hasUnknownMembers) {
        members.push(fromString("..."));
      }

      if (members.length === 0) {
        parts.push(" {}");
      } else {
        parts.push(
          " {\n",
          fromString("\n").join(members).indent(options.tabWidth),
          "\n}",
        );
      }

      return concat(parts);
    }

    case "EnumDefaultedMember":
      return concat([path.call(print, "id"), ","]);

    case "EnumBigIntMember":
    case "EnumBooleanMember":
    case "EnumNumberMember":
    case "EnumStringMember":
      return concat([
        path.call(print, "id"),
        " = ",
        typeof n.init === "boolean" ? String(n.init) : path.call(print, "init"),
        ",",
      ]);

    case "InferredPredicate":
      return fromString("%checks", options);

    case "DeclaredPredicate":
      return concat(["%checks(", path.call(print, "value"), ")"]);

    case "FunctionTypeAnnotation": {
      // FunctionTypeAnnotation is ambiguous:
      // declare function(a: B): void; OR
      // const A: (a: B) => void;
      const parent = path.getParentNode(0);
      const isArrowFunctionTypeAnnotation = isArrowFunctionType(path);

      const params = printFunctionParams(path, options, print);
      const needsParens =
        !isArrowFunctionTypeAnnotation ||
        !util.canOmitFunctionTypeParens(n) ||
        // Babel parses `?A => B` as `(?A) => B`.
        parent?.type === "NullableTypeAnnotation" ||
        params.length > 1 ||
        // The source of `typeof (A)` would continue with the arrow.
        (n.params[0]?.typeAnnotation.type === "TypeofTypeAnnotation" &&
          /^(typeof\s*)+\(/.test(params.toString())) ||
        !printDanglingComments(path, print).isEmpty();

      parts.push(
        path.call(print, "typeParameters"),
        needsParens ? "(" : "",
        params,
        needsParens ? ")" : "",
      );

      // The returnType is not wrapped in a TypeAnnotation, so the colon
      // needs to be added separately.
      if (n.returnType) {
        parts.push(
          isArrowFunctionTypeAnnotation ? " => " : ": ",
          path.call(print, "returnType"),
        );
      }

      return concat(parts);
    }

    case "FunctionTypeParam": {
      const name =
        path.getName() === "this"
          ? fromString("this")
          : path.call(print, "name");
      parts.push(name);
      if (n.optional) {
        parts.push("?");
      }
      if (!name.isEmpty()) {
        parts.push(": ");
      }
      parts.push(path.call(print, "typeAnnotation"));

      return concat(parts);
    }

    case "GenericTypeAnnotation":
      return concat([
        path.call(print, "id"),
        path.call(print, "typeParameters"),
        path.call(print, "typeArguments"),
      ]);

    case "DeclareInterface":
      parts.push("declare ");
    // Fall through to InterfaceDeclaration...

    case "InterfaceDeclaration":
    case "TSInterfaceDeclaration":
      if (n.declare) {
        parts.push("declare ");
      }

      parts.push(
        "interface ",
        path.call(print, "id"),
        path.call(print, "typeParameters"),
        " ",
      );

      if (n["extends"] && n["extends"].length > 0) {
        parts.push(
          "extends ",
          fromString(", ").join(path.map(print, "extends")),
          " ",
        );
      }

      if (n.body) {
        parts.push(path.call(print, "body"));
      }

      return concat(parts);

    case "ClassImplements":
    case "InterfaceExtends":
      return concat([
        path.call(print, "id"),
        path.call(print, "typeParameters"),
        path.call(print, "typeArguments"),
      ]);

    case "IntersectionTypeAnnotation":
      return fromString(" & ").join(path.map(print, "types"));

    case "NullableTypeAnnotation":
      return concat(["?", path.call(print, "typeAnnotation")]);

    case "NullLiteralTypeAnnotation":
      return fromString("null", options);

    case "ThisTypeAnnotation":
      return fromString("this", options);

    case "NumberTypeAnnotation":
      return fromString("number", options);

    case "ObjectTypeCallProperty":
      return concat([n.static ? "static " : "", path.call(print, "value")]);

    case "ObjectTypeIndexer":
      if (n.static) {
        parts.push("static ");
      }

      parts.push(printVariance(path, print), "[");

      if (n.id) {
        parts.push(path.call(print, "id"), ": ");
      }

      parts.push(path.call(print, "key"), "]: ", path.call(print, "value"));

      return concat(parts);

    case "ObjectTypeProperty":
      return concat([
        n.static ? "static " : "",
        n.proto ? "proto " : "",
        n.kind === "get" || n.kind === "set" ? n.kind + " " : "",
        printVariance(path, print),
        path.call(print, "key"),
        n.optional ? "?" : "",
        isObjectTypeMethod(n) ? "" : ": ",
        path.call(print, "value"),
      ]);

    case "ObjectTypeInternalSlot":
      return concat([
        n.static ? "static " : "",
        "[[",
        path.call(print, "id"),
        "]]",
        n.optional ? "?" : "",
        isObjectTypeMethod(n) ? "" : ": ",
        path.call(print, "value"),
      ]);

    case "QualifiedTypeIdentifier":
      return concat([
        path.call(print, "qualification"),
        ".",
        path.call(print, "id"),
      ]);

    case "StringLiteralTypeAnnotation":
      return fromString(nodeStr(n.value, options), options);

    case "NumberLiteralTypeAnnotation":
    case "NumericLiteralTypeAnnotation":
      invariant(typeof n.value === "number");
      return fromString(JSON.stringify(n.value), options);

    case "BigIntLiteralTypeAnnotation":
      return fromString(
        // Babel has the source text in `extra`.
        n.raw || getPossibleRaw(n) || n.value + "n",
        options,
      );

    case "StringTypeAnnotation":
      return fromString("string", options);

    case "DeclareTypeAlias":
      parts.push("declare ");
    // Fall through to TypeAlias...

    case "TypeAlias":
      parts.push(
        "type ",
        path.call(print, "id"),
        path.call(print, "typeParameters"),
        " = ",
        path.call(print, "right"),
        ";",
      );

      return concat(parts);

    case "DeclareOpaqueType":
      // In `declare export opaque type`, the parent prints "declare".
      if (path.getParentNode()?.type !== "DeclareExportDeclaration") {
        parts.push("declare ");
      }
    // Fall through to OpaqueType...

    case "OpaqueType":
      parts.push(
        "opaque type ",
        path.call(print, "id"),
        path.call(print, "typeParameters"),
      );

      if (n["supertype"]) {
        parts.push(": ", path.call(print, "supertype"));
      }

      if (n["impltype"]) {
        parts.push(" = ", path.call(print, "impltype"));
      }

      parts.push(";");

      return concat(parts);

    case "TypeCastExpression":
      return concat([
        "(",
        path.call(print, "expression"),
        path.call(print, "typeAnnotation"),
        ")",
      ]);

    case "TypeParameterDeclaration":
    case "TypeParameterInstantiation":
      return concat([
        "<",
        fromString(", ").join(path.map(print, "params")),
        ">",
      ]);

    case "Variance":
      if (n.kind === "plus") {
        return fromString("+");
      }

      if (n.kind === "minus") {
        return fromString("-");
      }

      return fromString("");

    case "TypeParameter":
      if (n.variance) {
        parts.push(printVariance(path, print));
      }

      parts.push(path.call(print, "name"));

      if (n.bound) {
        const isExtends = hasExtendsBound(n);
        if (isExtends) parts.push(" ");
        if (!namedTypes.TypeAnnotation.check(n.bound)) {
          // flow-parser doesn't wrap the bound in a TypeAnnotation.
          parts.push(isExtends ? "extends " : ": ", path.call(print, "bound"));
        } else if (n.usesExtendsBound) {
          // The source of the wrapper may start with a colon.
          parts.push(
            path.call(
              (boundPath: any) =>
                printComments(boundPath, (p: any) =>
                  // The comments are printed with this function too.
                  p.getValue() === n.bound
                    ? concat(["extends ", p.call(print, "typeAnnotation")])
                    : print(p),
                ),
              "bound",
            ),
          );
        } else {
          parts.push(path.call(print, "bound"));
        }
      }

      if (n["default"]) {
        parts.push("=", path.call(print, "default"));
      }

      return concat(parts);

    case "TypeofTypeAnnotation":
      return concat([
        fromString("typeof ", options),
        path.call(print, "argument"),
        path.call(print, "typeArguments"),
      ]);

    case "IndexedAccessType":
    case "OptionalIndexedAccessType":
      return concat([
        path.call(print, "objectType"),
        n.optional ? "?." : "",
        "[",
        path.call(print, "indexType"),
        "]",
      ]);

    case "UnionTypeAnnotation":
      return fromString(" | ").join(path.map(print, "types"));

    case "VoidTypeAnnotation":
      return fromString("void", options);

    case "NullTypeAnnotation":
      return fromString("null", options);

    case "SymbolTypeAnnotation":
      return fromString("symbol", options);

    case "BigIntTypeAnnotation":
      return fromString("bigint", options);

    // Type Annotations for TypeScript (when using Babylon as parser)
    case "TSType":
      throw new Error("unprintable type: " + JSON.stringify(n.type));

    case "TSNumberKeyword":
      return fromString("number", options);

    case "TSBigIntKeyword":
      return fromString("bigint", options);

    case "TSObjectKeyword":
      return fromString("object", options);

    case "TSBooleanKeyword":
      return fromString("boolean", options);

    case "TSStringKeyword":
      return fromString("string", options);

    case "TSSymbolKeyword":
      return fromString("symbol", options);

    case "TSAnyKeyword":
      return fromString("any", options);

    case "TSVoidKeyword":
      return fromString("void", options);

    case "TSIntrinsicKeyword":
      return fromString("intrinsic", options);

    case "TSThisType":
      return fromString("this", options);

    case "TSNullKeyword":
      return fromString("null", options);

    case "TSUndefinedKeyword":
      return fromString("undefined", options);

    case "TSUnknownKeyword":
      return fromString("unknown", options);

    case "TSNeverKeyword":
      return fromString("never", options);

    case "TSArrayType":
      return concat([path.call(print, "elementType"), "[]"]);

    case "TSLiteralType":
      return path.call(print, "literal");

    case "TSUnionType":
      return fromString(" | ").join(path.map(print, "types"));

    case "TSIntersectionType":
      return fromString(" & ").join(path.map(print, "types"));

    case "TSConditionalType":
      parts.push(
        path.call(print, "checkType"),
        " extends ",
        path.call(print, "extendsType"),
        " ? ",
        path.call(print, "trueType"),
        " : ",
        path.call(print, "falseType"),
      );

      return concat(parts);

    case "TSInferType":
      parts.push("infer ", path.call(print, "typeParameter"));

      return concat(parts);

    case "TSParenthesizedType":
      return concat(["(", path.call(print, "typeAnnotation"), ")"]);

    case "TSFunctionType":
      return concat([
        path.call(print, "typeParameters"),
        "(",
        printFunctionParams(path, options, print),
        ") => ",
        path.call(print, getReturnTypeName(n), "typeAnnotation"),
      ]);

    case "TSConstructorType":
      return concat([
        n.abstract ? "abstract new " : "new ",
        path.call(print, "typeParameters"),
        "(",
        printFunctionParams(path, options, print),
        ") => ",
        path.call(print, getReturnTypeName(n), "typeAnnotation"),
      ]);

    case "TSMappedType": {
      const readonly =
        n.readonly === true
          ? "readonly "
          : n.readonly
            ? n.readonly + "readonly "
            : "";
      const optional =
        n.optional === true ? "?" : n.optional ? n.optional + "?" : "";
      parts.push(
        readonly,
        "[",
        n.key
          ? concat([
              path.call(print, "key"),
              " in ",
              path.call(print, "constraint"),
            ])
          : path.call(print, "typeParameter"),
        n.nameType ? concat([" as ", path.call(print, "nameType")]) : "",
        "]",
        optional,
      );

      if (n.typeAnnotation) {
        parts.push(": ", path.call(print, "typeAnnotation"), ";");
      }

      return concat(["{\n", concat(parts).indent(options.tabWidth), "\n}"]);
    }

    case "TSTupleType":
      return concat([
        "[",
        fromString(", ").join(path.map(print, "elementTypes")),
        "]",
      ]);

    case "TSNamedTupleMember":
      parts.push(path.call(print, "label"));

      if (n.optional) {
        parts.push("?");
      }

      parts.push(": ", path.call(print, "elementType"));

      return concat(parts);

    case "TSRestType":
      return concat(["...", path.call(print, "typeAnnotation")]);

    case "TSOptionalType":
      return concat([path.call(print, "typeAnnotation"), "?"]);

    case "TSIndexedAccessType":
      return concat([
        path.call(print, "objectType"),
        "[",
        path.call(print, "indexType"),
        "]",
      ]);

    case "TSTypeOperator":
      return concat([
        path.call(print, "operator"),
        " ",
        path.call(print, "typeAnnotation"),
      ]);

    case "TSTypeLiteral":
      return printBracedBody(
        printDanglingComments(path, print),
        printTypeMembers(path, "members", options, print),
        options,
      );

    case "TSEnumMember":
      parts.push(path.call(print, "id"));
      if (n.initializer) {
        parts.push(" = ", path.call(print, "initializer"));
      }
      return concat(parts);

    case "TSTypeQuery":
      return concat([
        "typeof ",
        path.call(print, "exprName"),
        printTypeArguments(path, print),
      ]);

    case "TSParameterProperty":
      if (n.accessibility) {
        parts.push(n.accessibility, " ");
      }

      if (n.override) {
        parts.push("override ");
      }

      if (n.export) {
        parts.push("export ");
      }

      if (n.static) {
        parts.push("static ");
      }

      if (n.readonly) {
        parts.push("readonly ");
      }

      addNameToModifiers(parts, path.call(print, "parameter"));

      return concat(parts);

    case "TSTypeReference":
      return concat([
        path.call(print, "typeName"),
        printTypeArguments(path, print),
      ]);

    case "TSQualifiedName":
      return concat([path.call(print, "left"), ".", path.call(print, "right")]);

    case "TSAsExpression":
    case "TSSatisfiesExpression": {
      const expression = path.call(print, "expression");
      parts.push(
        expression,
        n.type === "TSSatisfiesExpression" ? " satisfies " : " as ",
        path.call(print, "typeAnnotation"),
      );
      return concat(parts);
    }

    case "TSTypeCastExpression":
      return concat([
        path.call(print, "expression"),
        path.call(print, "typeAnnotation"),
      ]);

    case "TSNonNullExpression":
      return concat([path.call(print, "expression"), "!"]);

    case "TSTypeAnnotation": {
      // The parents that print a separator other than ": " all reach through
      // this node to print n.typeAnnotation directly, so this case runs for
      // them only when the annotation is reprinted on its own.
      const parent = path.getParentNode(0);
      const separator =
        namedTypes.TSFunctionType.check(parent) ||
        namedTypes.TSConstructorType.check(parent)
          ? "=> "
          : namedTypes.TSTypePredicate.check(parent)
            ? ""
            : ": ";

      return concat([separator, path.call(print, "typeAnnotation")]);
    }

    case "TSIndexSignature":
      return concat([
        ...printClassMemberModifiers(n),
        "[",
        fromString(", ").join(path.map(print, "parameters")),
        "]",
        path.call(print, "typeAnnotation"),
        // Interfaces and type literals add the separators of their members.
        namedTypes.ClassBody.check(path.getParentNode()) ? ";" : "",
      ]);

    case "TSPropertySignature":
      parts.push(printVariance(path, print), n.readonly ? "readonly " : "");

      if (n.computed) {
        parts.push("[", path.call(print, "key"), "]");
      } else {
        addNameToModifiers(parts, path.call(print, "key"));
      }

      parts.push(n.optional ? "?" : "", path.call(print, "typeAnnotation"));

      return concat(parts);

    case "TSMethodSignature":
      if (n.kind === "get") {
        parts.push("get ");
      } else if (n.kind === "set") {
        parts.push("set ");
      }

      if (n.computed) {
        parts.push("[", path.call(print, "key"), "]");
      } else {
        parts.push(path.call(print, "key"));
      }

      if (n.optional) {
        parts.push("?");
      }

      parts.push(
        path.call(print, "typeParameters"),
        "(",
        printFunctionParams(path, options, print),
        ")",
        path.call(print, getReturnTypeName(n)),
      );

      return concat(parts);

    case "TSTypePredicate":
      if (n.asserts) {
        parts.push("asserts ");
      }

      parts.push(path.call(print, "parameterName"));

      if (n.typeAnnotation) {
        parts.push(
          " is ",
          path.call(print, "typeAnnotation", "typeAnnotation"),
        );
      }

      return concat(parts);

    case "TSCallSignatureDeclaration":
      return concat([
        path.call(print, "typeParameters"),
        "(",
        printFunctionParams(path, options, print),
        ")",
        path.call(print, getReturnTypeName(n)),
      ]);

    case "TSConstructSignatureDeclaration":
      if (n.typeParameters) {
        parts.push("new", path.call(print, "typeParameters"));
      } else {
        parts.push("new ");
      }

      parts.push(
        "(",
        printFunctionParams(path, options, print),
        ")",
        path.call(print, getReturnTypeName(n)),
      );

      return concat(parts);

    case "TSTypeAliasDeclaration":
      return concat([
        n.declare ? "declare " : "",
        "type ",
        path.call(print, "id"),
        path.call(print, "typeParameters"),
        " = ",
        path.call(print, "typeAnnotation"),
        ";",
      ]);

    case "TSTypeParameter": {
      if (n.const) {
        parts.push("const ");
      }

      if (n.in) {
        parts.push("in ");
      }

      if (n.out) {
        parts.push("out ");
      }

      parts.push(path.call(print, "name"));

      // ambiguous because of TSMappedType
      const parent = path.getParentNode(0);
      const isInMappedType = namedTypes.TSMappedType.check(parent);

      if (n.constraint) {
        parts.push(
          isInMappedType ? " in " : " extends ",
          path.call(print, "constraint"),
        );
      }

      if (n["default"]) {
        parts.push(" = ", path.call(print, "default"));
      }

      return concat(parts);
    }

    case "TSTypeAssertion": {
      parts.push(
        "<",
        path.call(print, "typeAnnotation"),
        "> ",
        path.call(print, "expression"),
      );
      return concat(parts);
    }

    case "TSTypeParameterDeclaration":
    case "TSTypeParameterInstantiation": {
      let params = fromString(", ").join(path.map(print, "params"));
      // Without the comma, TSX reads <T> as a JSX opening tag.
      if (
        n.params.length === 1 &&
        n.extra?.trailingComma != null &&
        namedTypes.ArrowFunctionExpression.check(path.getParentNode())
      ) {
        params = params.concat(",");
      }
      const first = n.params[0];
      // A line comment before the first parameter would swallow the rest of
      // the line, so start the parameters on a fresh line.
      if (
        first &&
        first.comments &&
        first.comments.some(
          (c: types.namedTypes.Comment & { type: string }) =>
            c.leading && c.type === "CommentLine",
        )
      ) {
        return concat(["<\n", params.indent(options.tabWidth), "\n>"]);
      }
      return concat(["<", params, ">"]);
    }

    case "TSEnumDeclaration": {
      parts.push(
        n.declare ? "declare " : "",
        n.const ? "const " : "",
        "enum ",
        path.call(print, "id"),
      );

      if (n.body) {
        parts.push(" ", path.call(print, "body"));
        return concat(parts);
      }

      const memberLines = fromString(",\n").join(path.map(print, "members"));

      if (memberLines.isEmpty()) {
        parts.push(" {}");
      } else {
        parts.push(" {\n", memberLines.indent(options.tabWidth), "\n}");
      }

      return concat(parts);
    }

    case "TSEnumBody":
      return printBracedBody(
        printDanglingComments(path, print),
        fromString(",\n").join(path.map(print, "members")),
        options,
      );

    case "TSExpressionWithTypeArguments":
    case "TSClassImplements":
    case "TSInterfaceHeritage":
    case "TSInstantiationExpression":
      return concat([
        path.call(print, "expression"),
        printTypeArguments(path, print),
      ]);

    case "TSInterfaceBody":
      return printBracedBody(
        printDanglingComments(path, print),
        printTypeMembers(path, "body", options, print),
        options,
      );

    case "TSImportType":
      parts.push("import(", path.call(print, n.source ? "source" : "argument"));

      if (n.options) {
        parts.push(", ", path.call(print, "options"));
      }

      parts.push(")");

      if (n.qualifier) {
        parts.push(".", path.call(print, "qualifier"));
      }

      parts.push(printTypeArguments(path, print));

      return concat(parts);

    case "TSImportEqualsDeclaration":
      if (n.isExport) {
        parts.push("export ");
      }

      parts.push(
        n.importKind === "type" ? "import type " : "import ",
        path.call(print, "id"),
        " = ",
        path.call(print, "moduleReference"),
      );

      return maybeAddSemicolon(concat(parts));

    case "TSExternalModuleReference":
      return concat(["require(", path.call(print, "expression"), ")"]);

    case "TSModuleDeclaration": {
      // The names in `namespace A.B {}` are nested declarations, and only the
      // outermost one has keywords.
      if (path.getParentNode()?.type !== "TSModuleDeclaration") {
        if (n.declare) {
          parts.push("declare ");
        }

        // Babel 8 has a .kind of "global" instead of .global.
        if (!n.global && n.kind !== "global") {
          const isExternal =
            n.id.type === "StringLiteral" ||
            (n.id.type === "Literal" && typeof n.id.value === "string");

          if (isExternal) {
            parts.push("module ");
          } else if (n.kind === "module") {
            parts.push("module ");
          } else if (n.kind === "namespace") {
            parts.push("namespace ");
          } else if (n.loc && n.loc.lines && n.id.loc) {
            const prefix = n.loc.lines.sliceString(n.loc.start, n.id.loc.start);

            // These keywords are fundamentally ambiguous in the
            // Babylon parser, and not reflected in the AST, so
            // the best we can do is to match the original code,
            // when possible.
            if (prefix.indexOf("module") >= 0) {
              parts.push("module ");
            } else {
              parts.push("namespace ");
            }
          } else {
            parts.push("namespace ");
          }
        }
      }

      parts.push(path.call(print, "id"));

      if (n.body) {
        // The original source of a nested declaration doesn't include the dot
        // before it, so its parent has to print it.
        parts.push(n.body.type === "TSModuleDeclaration" ? "." : " ");
        parts.push(path.call(print, "body"));
      } else {
        parts.push(";");
      }

      return concat(parts);
    }

    case "TSModuleBlock": {
      const naked = path.call(
        (bodyPath) => printStatementSequence(bodyPath, options, print),
        "body",
      );

      return printBracedBody(
        printDanglingComments(path, print),
        naked,
        options,
      );
    }

    // https://github.com/babel/babel/pull/10148
    case "V8IntrinsicIdentifier":
      return concat(["%", path.call(print, "name")]);

    // https://github.com/babel/babel/pull/13191
    case "TopicReference":
      return fromString("#");

    // Unhandled types below. If encountered, nodes of these types should
    // be either left alone or desugared into AST types that are fully
    // supported by the pretty-printer.
    case "ClassHeritage": // TODO
    case "ComprehensionBlock": // TODO
    case "ComprehensionExpression": // TODO
    case "Glob": // TODO
    case "GeneratorExpression": // TODO
    case "LetStatement": // TODO
    case "LetExpression": // TODO
    case "GraphExpression": // TODO
    case "GraphIndexExpression": // TODO
    case "XMLDefaultDeclaration":
    case "XMLAnyName":
    case "XMLQualifiedIdentifier":
    case "XMLFunctionQualifiedIdentifier":
    case "XMLAttributeSelector":
    case "XMLFilterExpression":
    case "XML":
    case "XMLElement":
    case "XMLList":
    case "XMLEscape":
    case "XMLText":
    case "XMLStartTag":
    case "XMLEndTag":
    case "XMLPointTag":
    case "XMLName":
    case "XMLAttribute":
    case "XMLCdata":
    case "XMLComment":
    case "XMLProcessingInstruction":
    default:
      debugger;
      throw new Error("unknown type: " + JSON.stringify(n.type));
  }
}

// Prints the members of an interface or a type literal, each one followed by
// a separator.
function printTypeMembers(
  path: FastPathInstance,
  name: "body" | "members",
  options: NormalizedOptions,
  print: PrintFunction,
): Lines {
  // Keep commas if the original source uses them.
  const usesCommas = path.getValue()[name].some(({ loc }: any) => {
    const next =
      options.reuseWhitespace && loc?.lines && loc.lines.skipSpaces(loc.end);
    return next && loc.lines.charAt(next) === ",";
  });
  const separator = usesCommas ? "," : ";";

  return fromString("\n").join(
    path.map((memberPath: FastPathInstance) => {
      const member = memberPath.getValue();
      return printComments(memberPath, (path: FastPathInstance) => {
        const lines = print(path, { includeComments: false });
        // The separator goes in front of any trailing comments.
        return path.getValue() === member
          ? trimSeparator(lines).concat(separator)
          : lines;
      });
    }, name),
  );
}

// An index signature that was moved here from a class still has its semicolon.
function trimSeparator(lines: Lines) {
  const end = lines.lastPos();
  return lines.prevPos(end) && /[,;]/.test(lines.charAt(end))
    ? lines.slice(lines.firstPos(), end)
    : lines;
}

// Prints `{}` when there is nothing inside, and otherwise puts any
// dangling comments before the body on their own indented lines.
function printBracedBody(
  dangling: Lines,
  body: Lines,
  options: NormalizedOptions,
): Lines {
  if (dangling.isEmpty() && body.isEmpty()) {
    return fromString("{}", options);
  }

  const inner = dangling.isEmpty()
    ? body
    : body.isEmpty()
      ? dangling
      : fromString("\n").join([dangling, body]);

  return concat(["{\n", inner.indent(options.tabWidth), "\n}"]);
}

// The value of a parsed comment still has the indentation that its lines had
// in the source. Whoever prints the comment indents it again, so that
// indentation has to be stripped first, just as it is when an unmodified
// comment is reused.
function printBlockCommentValue(comment: any, options: NormalizedOptions) {
  const lines = fromString(comment.value, options);
  const loc = comment.original && comment.loc;
  // A comment that was on a single line had no line with such indentation, so
  // the lines of a new value don't have it either.
  if (!loc || loc.indent === 0 || loc.start.line === loc.end.line) {
    return lines;
  }

  const indent = loc.indent;

  for (let line = 2; line <= lines.length; ++line) {
    const lineIndent = lines.getIndentAt(line);
    const isBlank = lines.getLineLength(line) === lineIndent;
    // A new value that was written without that indentation is left alone.
    if (lineIndent < indent && (!isBlank || line === lines.length)) {
      return lines;
    }
  }

  if (!options.useTabs) {
    return lines.indentTail(-indent);
  }

  // The parser never sees tabs, so the value has spaces in place of any tabs of
  // the source. Put the tabs back first, or else the printer takes those spaces
  // for the original whitespace and reuses them.
  const value = lines.toString({ ...options, reuseWhitespace: false });
  return fromString(value, options).indentTail(-indent);
}

function printDanglingComments(
  path: FastPathInstance,
  print: PrintFunction,
): Lines {
  const comments = types.getFieldValue(path.getValue(), "comments");
  if (!comments || comments.length === 0) {
    return fromString("");
  }

  const parts: Lines[] = [];
  path.each(function (commentPath) {
    const comment = commentPath.getValue();
    if (
      !types.getFieldValue(comment, "leading") &&
      !types.getFieldValue(comment, "trailing")
    ) {
      parts.push(print(commentPath));
    }
  }, "comments");
  return fromString("\n").join(parts);
}

function printDecorators(path: FastPathInstance, printPath: PrintFunction) {
  const parts: (string | Lines)[] = [];
  const node = path.getValue();

  if (
    node.decorators &&
    node.decorators.length > 0 &&
    // If the parent node is an export declaration, it will be
    // responsible for printing node.decorators.
    !util.getParentExportDeclaration(path)
  ) {
    path.each(function (decoratorPath) {
      parts.push(printPath(decoratorPath), "\n");
    }, "decorators");
  } else if (
    util.isExportDeclaration(node) &&
    node.declaration &&
    node.declaration.decorators
  ) {
    // Export declarations are responsible for printing any decorators
    // that logically apply to node.declaration.
    path.each(
      function (decoratorPath) {
        parts.push(printPath(decoratorPath), "\n");
      },
      "declaration",
      "decorators",
    );
  }

  return concat(parts);
}

type NodeWithLines = types.namedTypes.Node & {
  loc?: { lines?: Lines } | null;
  original?: types.namedTypes.Node | null;
};

function getOriginalPropertyGap(prev: NodeWithLines, curr: NodeWithLines) {
  const lines = prev.loc?.lines;
  if (!lines || lines !== curr.loc?.lines) return null;
  if (!prev.original || !curr.original) return null;

  const end = util.getTrueLoc(prev, lines)?.end;
  const start = util.getTrueLoc(curr, lines)?.start;
  if (!end || !start || start.line <= end.line) return null;

  // Only reuse whitespace between original neighbors. A removed property
  // should not leave behind a gap the size of its former source.
  const pos = lines.skipSpaces(end);
  if (!pos) return null;

  if (lines.charAt(pos) === ",") {
    if (!lines.nextPos(pos, true)) return null;
  } else {
    // In "a: 1, // note" the comma comes before the trailing comment,
    // so getTrueLoc already includes it.
    const comma = prev.loc && lines.skipSpaces(prev.loc.end);
    if (
      !comma ||
      lines.charAt(comma) !== "," ||
      util.comparePos(comma, end) >= 0
    ) {
      return null;
    }
  }

  return util.comparePos(pos, start) === 0
    ? "\n".repeat(start.line - end.line)
    : null;
}

function printStatementSequence(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
) {
  const filtered: { node: any; printed: Lines }[] = [];
  let sawComment = false;
  let sawStatement = false;

  path.each(function (stmtPath) {
    const stmt = stmtPath.getValue();

    // Just in case the AST has been modified to contain falsy
    // "statements," it's safer simply to skip them.
    if (!stmt) {
      return;
    }

    // Skip printing EmptyStatement nodes to avoid leaving stray
    // semicolons lying around.
    if (
      stmt.type === "EmptyStatement" &&
      !(stmt.comments && stmt.comments.length > 0)
    ) {
      return;
    }

    if (namedTypes.Comment.check(stmt)) {
      // The pretty printer allows a dangling Comment node to act as
      // a Statement when the Comment can't be attached to any other
      // non-Comment node in the tree.
      sawComment = true;
    } else if (namedTypes.Statement.check(stmt)) {
      sawStatement = true;
    } else {
      // When the pretty printer encounters a string instead of an
      // AST node, it just prints the string. This behavior can be
      // useful for fine-grained formatting decisions like inserting
      // blank lines.
      isString.assert(stmt);
    }

    // We can't hang onto stmtPath outside of this function, because
    // it's just a reference to a mutable FastPath object, so we have
    // to go ahead and print it here.
    filtered.push({
      node: stmt,
      printed: print(stmtPath),
    });
  });

  if (sawComment) {
    invariant(
      sawStatement === false,
      "Comments may appear as statements in otherwise empty statement " +
        "lists, but may not coexist with non-Comment nodes.",
    );
  }

  let prevTrailingSpace: string | null = null;
  let prevLines: Lines | null = null;
  let prevEnd: types.namedTypes.Position | null = null;
  const len = filtered.length;
  const parts: (string | Lines)[] = [];

  filtered.forEach(function (info, i) {
    const printed = info.printed;
    const stmt = info.node;
    const multiLine = printed.length > 1;
    const notFirst = i > 0;
    const notLast = i < len - 1;
    let leadingSpace;
    let trailingSpace;
    const lines = stmt && stmt.loc && stmt.loc.lines;
    const trueLoc =
      lines && options.reuseWhitespace && util.getTrueLoc(stmt, lines);

    if (notFirst) {
      if (trueLoc) {
        const beforeStart = lines.skipSpaces(trueLoc.start, true);
        const beforeStartLine = beforeStart ? beforeStart.line : 1;
        const leadingGap = trueLoc.start.line - beforeStartLine;
        leadingSpace = Array(leadingGap + 1).join("\n");

        // Statements can only share a line without a separator if they did so
        // in the original source. Anywhere else, the previous statement may
        // have no semicolon, or may end with a line comment.
        const afterPrev = lines === prevLines && lines.skipSpaces(prevEnd);
        const wasNextToPrev =
          afterPrev && util.comparePos(afterPrev, trueLoc.start) === 0;
        if (!prevTrailingSpace && !leadingSpace && !wasNextToPrev) {
          leadingSpace = "\n";
        }
      } else {
        leadingSpace = multiLine ? "\n\n" : "\n";
      }
    } else {
      leadingSpace = "";
    }

    if (notLast) {
      if (trueLoc) {
        const afterEnd = lines.skipSpaces(trueLoc.end);
        const afterEndLine = afterEnd ? afterEnd.line : lines.length;
        const trailingGap = afterEndLine - trueLoc.end.line;
        trailingSpace = Array(trailingGap + 1).join("\n");
      } else {
        trailingSpace = multiLine ? "\n\n" : "\n";
      }
    } else {
      trailingSpace = "";
    }

    parts.push(maxSpace(prevTrailingSpace, leadingSpace), printed);

    prevLines = trueLoc && lines;
    prevEnd = trueLoc && trueLoc.end;

    if (notLast) {
      prevTrailingSpace = trailingSpace;
    } else if (trailingSpace) {
      parts.push(trailingSpace);
    }
  });

  return concat(parts);
}

// Directives are not part of the statement list in ASTs from Babel, so the
// blank lines after them have to be kept separately.
function getSpaceAfterDirective(directive: any, options: NormalizedOptions) {
  const lines = directive.loc && directive.loc.lines;
  const trueLoc =
    lines && options.reuseWhitespace && util.getTrueLoc(directive, lines);
  const afterEnd = trueLoc && lines.skipSpaces(trueLoc.end);
  const gap = afterEnd ? afterEnd.line - trueLoc.end.line : 1;
  return "\n".repeat(Math.max(gap, 1));
}

function maxSpace(s1: string | null, s2: string) {
  if (!s1 && !s2) {
    return fromString("");
  }

  if (!s1) {
    return fromString(s2);
  }

  if (!s2) {
    return fromString(s1);
  }

  const spaceLines1 = fromString(s1);
  const spaceLines2 = fromString(s2);

  if (spaceLines2.length > spaceLines1.length) {
    return spaceLines2;
  }

  return spaceLines1;
}

function printClassMemberModifiers(node: any): string[] {
  const parts = [];

  if (node.declare) {
    parts.push("declare ");
  }

  const access = node.accessibility || node.access;
  if (typeof access === "string") {
    parts.push(access, " ");
  }

  if (node.static) {
    parts.push("static ");
  }

  // typescript-eslint has separate types for abstract members.
  if (node.abstract || node.type.startsWith("TSAbstract")) {
    parts.push("abstract ");
  }

  if (node.override) {
    parts.push("override ");
  }

  if (node.readonly) {
    parts.push("readonly ");
  }

  return parts;
}

// Adds the name of a member after modifiers such as `async` or `readonly`. Most of
// them can't be followed by a line break, so comments that have one go first.
function addNameToModifiers(parts: (string | Lines)[], name: Lines) {
  if (hasLineBreakBeforeCode(name)) {
    const start = getCodeStart(name);
    parts.unshift(name.slice(name.firstPos(), start));
    name = name.slice(start);
  }
  parts.push(name);
}

function printMethod(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
) {
  const node = path.getNode();
  const kind = node.kind;
  const parts: (string | Lines)[] = [];

  let nodeValue = node.value;
  if (
    !namedTypes.FunctionExpression.check(nodeValue) &&
    nodeValue?.type !== "TSEmptyBodyFunctionExpression"
  ) {
    nodeValue = node;
  }

  parts.push(...printClassMemberModifiers(node));

  if (nodeValue.async) {
    parts.push("async ");
  }

  if (nodeValue.generator) {
    parts.push("*");
  }

  if (kind === "get" || kind === "set") {
    parts.push(kind, " ");
  }

  let key = path.call(print, "key");
  if (node.computed) {
    key = concat(["[", key, "]"]);
  }

  addNameToModifiers(parts, key);

  if (node.optional) {
    parts.push("?");
  }

  if (node === nodeValue) {
    parts.push(
      path.call(print, "typeParameters"),
      "(",
      printFunctionParams(path, options, print),
      ")",
      path.call(print, "returnType"),
    );

    if (node.body) {
      parts.push(" ", path.call(print, "body"));
    } else {
      parts.push(";");
    }
  } else {
    // Comments between the name and the parentheses belong to the function.
    const printFunction = (path: FastPathInstance) =>
      path.getValue() === nodeValue
        ? concat([
            path.call(print, "typeParameters"),
            "(",
            printFunctionParams(path, options, print),
            ")",
            path.call(print, "returnType"),
            nodeValue.body ? " " : ";",
            path.call(print, "body"),
          ])
        : print(path);
    parts.push(
      path.call(
        (valuePath) => printComments(valuePath, printFunction),
        "value",
      ),
    );
  }

  return concat(parts);
}

// Adds the comments from the parentheses of a call or function that had no
// arguments or parameters in the source, in front of any that it has now.
// Returns whether these comments need lines of their own.
function addCommentsInParens(
  path: FastPathInstance,
  print: PrintFunction,
  printed: Lines[],
) {
  const comments = printDanglingComments(path, print);
  if (comments.isEmpty()) {
    return false;
  }

  const isInline =
    comments.length === 1 && comments.toString().startsWith("/*");
  if (printed.length > 0) {
    printed[0] = concat([comments, isInline ? " " : "\n", printed[0]]);
  } else {
    printed.push(comments);
  }

  return !isInline;
}

function printArgumentsList(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
) {
  const printed = path.map(print, "arguments");
  const trailingComma =
    printed.length > 0 && util.isTrailingCommaEnabled(options, "parameters");
  const hasOwnLineComments = addCommentsInParens(path, print, printed);

  let joined = fromString(", ").join(printed);
  if (hasOwnLineComments || joined.getLineLength(1) > options.wrapColumn) {
    joined = fromString(",\n").join(printed);
    return concat([
      "(\n",
      joined.indent(options.tabWidth),
      trailingComma ? ",\n)" : "\n)",
    ]);
  }

  return concat(["(", joined, ")"]);
}

// Babel 8 and typescript-eslint call the type arguments of TypeScript nodes
// .typeArguments, and Babel 7 calls them .typeParameters.
function printTypeArguments(path: FastPathInstance, print: PrintFunction) {
  return concat([
    path.call(print, "typeParameters"),
    path.call(print, "typeArguments"),
  ]);
}

// Babel 8 and typescript-eslint call the return type of TypeScript function
// types and signatures .returnType, and Babel 7 calls it .typeAnnotation.
function getReturnTypeName(node: any) {
  return node.returnType ? "returnType" : "typeAnnotation";
}

function printFunctionParams(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
) {
  const fun = path.getValue();

  let params;
  let printed: Array<Lines> = [];
  if (fun.params) {
    params = fun.params;
    printed = path.map(print, "params");
  } else if (fun.parameters) {
    params = fun.parameters;
    printed = path.map(print, "parameters");
  }

  if (fun.defaults) {
    path.each(function (defExprPath) {
      const i = defExprPath.getName() as number;
      const p = printed[i];
      if (p && defExprPath.getValue()) {
        printed[i] = concat([p, " = ", print(defExprPath)]);
      }
    }, "defaults");
  }

  if (fun.this) {
    // The `this` parameter of a Flow function type
    printed.unshift(path.call(print, "this"));
  }

  if (fun.rest) {
    printed.push(concat(["...", path.call(print, "rest")]));
  }

  const hasOwnLineComments = addCommentsInParens(path, print, printed);

  let joined = fromString(", ").join(printed);
  if (
    hasOwnLineComments ||
    joined.length > 1 ||
    joined.getLineLength(1) > options.wrapColumn
  ) {
    joined = fromString(",\n").join(printed);
    if (
      util.isTrailingCommaEnabled(options, "parameters") &&
      !fun.rest &&
      params.length > 0 &&
      params[params.length - 1].type !== "RestElement"
    ) {
      joined = concat([joined, ",\n"]);
    } else {
      joined = concat([joined, "\n"]);
    }
    return concat(["\n", joined.indent(options.tabWidth)]);
  }

  return joined;
}

function printReturnType(path: any, print: any): Lines {
  const { returnType, predicate } = path.getValue();
  const parts = [path.call(print, "returnType")];
  if (predicate) {
    parts.push(returnType ? " " : ": ", path.call(print, "predicate"));
  }
  return concat(parts);
}

function maybePrintImportAssertions(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
): Lines {
  const n = path.getValue();
  // ESTree and newer versions of Babel store these in `attributes`, while
  // older versions of Babel use `assertions`. A node can have both, in which
  // case the unused one is empty.
  const hasAttributes = n.attributes && n.attributes.length > 0;
  const field = hasAttributes ? "attributes" : "assertions";
  if (
    hasAttributes ||
    (n.assertions && (n.assertions.length > 0 || n.importAttributesKeyword))
  ) {
    const usesWith =
      n.importAttributesKeyword === "with" ||
      (hasAttributes && !(n.extra && n.extra.deprecatedAssertSyntax));
    const keyword = usesWith ? " with {" : " assert {";
    const parts: (string | Lines)[] = [keyword];
    const printed = path.map(print, field);
    if (printed.length === 0) {
      return concat([keyword, "}"]);
    }
    const flat = fromString(", ").join(printed);
    if (flat.length > 1 || flat.getLineLength(1) > options.wrapColumn) {
      parts.push(
        "\n",
        fromString(",\n").join(printed).indent(options.tabWidth),
        "\n}",
      );
    } else {
      parts.push(" ", flat, " }");
    }
    return concat(parts);
  }
  return fromString("");
}

function printExportDeclaration(
  path: FastPathInstance,
  options: NormalizedOptions,
  print: PrintFunction,
) {
  const decl = path.getValue();
  const parts: (string | Lines)[] = ["export "];
  if (decl.exportKind && decl.exportKind === "type") {
    if (!decl.declaration) {
      parts.push("type ");
    }
  }
  const shouldPrintSpaces = options.objectCurlySpacing;

  namedTypes.Declaration.assert(decl);

  if (decl["default"] || decl.type === "ExportDefaultDeclaration") {
    parts.push("default ");
  }

  // The comments of `export {}`, which can export something else now.
  const dangling = printDanglingComments(path, print);
  const comments = dangling.isEmpty() ? [] : [dangling, "\n"];

  if (decl.declaration) {
    parts.push(...comments, path.call(print, "declaration"));
  } else if (decl.specifiers) {
    if (
      decl.specifiers.length === 1 &&
      decl.specifiers[0].type === "ExportBatchSpecifier"
    ) {
      parts.push(...comments, "*");
    } else if (decl.specifiers.length === 0) {
      if (dangling.isEmpty()) {
        parts.push("{}");
      } else {
        parts.push("{\n", dangling.indent(options.tabWidth), "\n}");
      }
    } else if (
      decl.specifiers[0].type === "ExportDefaultSpecifier" ||
      decl.specifiers[0].type === "ExportNamespaceSpecifier"
    ) {
      const unbracedSpecifiers: Lines[] = [];
      const bracedSpecifiers: Lines[] = [];

      parts.push(...comments);

      path.each(function (specifierPath) {
        const spec = specifierPath.getValue();
        if (
          spec.type === "ExportDefaultSpecifier" ||
          spec.type === "ExportNamespaceSpecifier"
        ) {
          unbracedSpecifiers.push(print(specifierPath));
        } else {
          bracedSpecifiers.push(print(specifierPath));
        }
      }, "specifiers");

      unbracedSpecifiers.forEach((lines, i) => {
        if (i > 0) {
          parts.push(", ");
        }
        parts.push(lines);
      });

      if (bracedSpecifiers.length > 0) {
        let lines = fromString(", ").join(bracedSpecifiers);
        if (lines.getLineLength(1) > options.wrapColumn) {
          lines = concat([
            fromString(",\n").join(bracedSpecifiers).indent(options.tabWidth),
            ",",
          ]);
        }

        if (unbracedSpecifiers.length > 0) {
          parts.push(", ");
        }

        if (lines.length > 1) {
          parts.push("{\n", lines, "\n}");
        } else if (options.objectCurlySpacing) {
          parts.push("{ ", lines, " }");
        } else {
          parts.push("{", lines, "}");
        }
      }
    } else if (dangling.isEmpty()) {
      parts.push(
        shouldPrintSpaces ? "{ " : "{",
        fromString(", ").join(path.map(print, "specifiers")),
        shouldPrintSpaces ? " }" : "}",
      );
    } else {
      const lines = fromString(",\n").join(path.map(print, "specifiers"));
      parts.push(
        "{\n",
        concat([...comments, lines]).indent(options.tabWidth),
        "\n}",
      );
    }

    if (decl.source) {
      parts.push(
        " from ",
        path.call(print, "source"),
        maybePrintImportAssertions(path, options, print),
      );
    }
  }

  let lines = concat(parts);
  if (
    lastNonSpaceCharacter(lines) !== ";" &&
    !(
      decl.declaration &&
      (decl.declaration.type === "FunctionDeclaration" ||
        decl.declaration.type === "ClassDeclaration" ||
        decl.declaration.type === "DeclareClass" ||
        decl.declaration.type === "InterfaceDeclaration" ||
        decl.declaration.type === "TSModuleDeclaration" ||
        decl.declaration.type === "TSInterfaceDeclaration" ||
        decl.declaration.type === "EnumDeclaration" ||
        decl.declaration.type === "TSEnumDeclaration")
    )
  ) {
    lines = concat([lines, ";"]);
  }
  return lines;
}

function printFlowDeclaration(
  path: FastPathInstance,
  parts: (string | Lines)[],
) {
  const parentExportDecl = util.getParentExportDeclaration(path);

  if (parentExportDecl) {
    invariant(parentExportDecl.type === "DeclareExportDeclaration");
  } else {
    // If the parent node has type DeclareExportDeclaration, then it
    // will be responsible for printing the "declare" token. Otherwise
    // it needs to be printed with this non-exported declaration node.
    parts.unshift("declare ");
  }

  return concat(parts);
}

function printVariance(path: FastPathInstance, print: PrintFunction) {
  return path.call(function (variancePath) {
    const value = variancePath.getValue();

    if (value) {
      if (value === "plus") {
        return fromString("+");
      }

      if (value === "minus") {
        return fromString("-");
      }

      return print(variancePath);
    }

    return fromString("");
  }, "variance");
}

function adjustClause(clause: Lines, options: NormalizedOptions) {
  if (clause.length > 1 || clause.charAt(clause.firstPos()) === "{") {
    return concat([" ", clause]);
  }

  // The body of a loop may have been removed.
  const statement = clause.isEmpty() ? fromString(";") : clause;
  return concat(["\n", statement.indent(options.tabWidth)]);
}

// Checks whether a statement is a branch of an if statement or the body of a
// loop or label. It needs its semicolon there, unlike in a list of statements.
function isClause(path: FastPathInstance) {
  return ["consequent", "alternate", "body"].includes(path.getName() as string);
}

// Reuses the original source of a clause, which may have no semicolon.
function reprintClause(
  path: FastPathInstance,
  reprinter: (print: ReprintFunction) => Lines,
  print: ReprintFunction,
): Lines {
  const node = path.getValue();
  let isEndReused = true;

  const lines = reprinter((newPath, options) => {
    if (!endsWithStatement(node, newPath)) {
      return print(newPath, options);
    }

    // The new end may have comments, which its semicolon has to go before.
    isEndReused = false;
    return print(newPath, { ...options, addClauseSemicolon: true });
  });

  return isEndReused &&
    endsWithSemicolon(node) &&
    lastNonSpaceCharacter(lines) !== ";"
    ? concat([lines, ";"])
    : lines;
}

// Checks whether a statement ends with another one that is nested in it, such as
// the body of a loop.
function endsWithStatement(node: any, nestedPath: FastPathInstance) {
  const { stack } = nestedPath;
  for (let i = stack.length - 1; i > 0; i -= 2) {
    if (stack[i] === node) return true;
    if (stack[i - 1] !== util.getLastChildStatement(stack[i - 2])) return false;
  }
  return false;
}

function endsWithSemicolon(node: any): boolean {
  const lastChild = util.getLastChildStatement(node);
  if (lastChild) return endsWithSemicolon(node[lastChild]);

  switch (node?.type) {
    case "BreakStatement":
    case "ContinueStatement":
    case "DebuggerStatement":
    case "DoWhileStatement":
    case "ExpressionStatement":
    case "ReturnStatement":
    case "ThrowStatement":
    case "VariableDeclaration":
      return true;
    default:
      return false;
  }
}

function printJump(
  keyword: string,
  path: FastPathInstance,
  print: PrintFunction,
) {
  const { label } = path.getValue();
  if (!label) return fromString(keyword + ";");

  const labelLines = path.call(print, "label");
  if (!hasLineBreakBeforeCode(labelLines)) {
    return concat([keyword, " ", labelLines, ";"]);
  }

  // A line break directly after the keyword would end the statement without
  // its label, so the comments go before the whole statement.
  const comments = path.call(
    (labelPath) => labelPath.map(print, "comments"),
    "label",
  );
  return concat([
    fromString("\n").join(comments),
    "\n",
    keyword,
    " ",
    label.name,
    ";",
  ]);
}

// Whether the comments at the start of the code contain a line break or are
// followed by one.
function hasLineBreakBeforeCode(lines: Lines) {
  if (lines.length === 1 || !lines.startsWithComment()) {
    return false;
  }
  return getCodeStart(lines).line > 1;
}

// The position after the comments at the start of the code.
function getCodeStart(lines: Lines) {
  // A tab at the start of a line would count as one column here, but as several
  // in the positions of the lines.
  const code = lines.toString({ reuseWhitespace: false });
  const [comments] = /^(?:\s|\/\/.*|\/\*[^]*?\*\/)*/.exec(code)!;
  const commentLines = comments.split("\n");
  return {
    line: commentLines.length,
    column: commentLines[commentLines.length - 1].length,
  };
}

function lastNonSpaceCharacter(lines: Lines): string | void {
  const pos = lines.lastPos();
  do {
    const ch = lines.charAt(pos);
    if (/\S/.test(ch)) return ch;
  } while (lines.prevPos(pos));
}

function endsWithBrace(lines: Lines) {
  // The brace must not be part of a // comment. A // inside a string is also
  // taken for a comment, which only costs a line break.
  const lastLine = lines.slice({ line: lines.length, column: 0 }).toString();
  return lastNonSpaceCharacter(lines) === "}" && !lastLine.includes("//");
}

function swapQuotes(str: string) {
  return str.replace(/['"]/g, (m) => (m === '"' ? "'" : '"'));
}

// The pattern as it can stand between slashes. The source of a RegExp escapes
// the "/" and line breaks of a built pattern and is "(?:)" for an empty one.
function getRegExpSource(pattern: string, flags?: string): string {
  try {
    return new RegExp(pattern, flags).source;
  } catch {
    // Syntax this version of Node.js doesn't know.
    return pattern || "(?:)";
  }
}

function getPossibleRaw(
  node:
    | types.namedTypes.Literal
    | types.namedTypes.NumericLiteral
    | types.namedTypes.StringLiteral
    | types.namedTypes.BigIntLiteral
    | types.namedTypes.DecimalLiteral,
): string | void {
  const value = types.getFieldValue(node, "value");
  const extra = types.getFieldValue(node, "extra");

  if (extra && typeof extra.raw === "string" && value === extra.rawValue) {
    return extra.raw;
  }

  // A string matching the old source (e.g. "123" for 123) still needs quotes.
  if (node.type === "Literal" && typeof value !== "string") {
    const raw = (node as typeof extra).raw;
    if (typeof raw === "string" && value == raw) {
      return raw;
    }
  }
}

// Whether a Flow type parameter is written as `T extends A`. Newer versions of
// Flow reject `T: A`. flow-parser sets a flag. With Babel, only the source of the
// bound tells them apart, or that of the bound it replaced if it is new.
function hasExtendsBound(param: any): boolean {
  if (param?.type !== "TypeParameter" || !param.bound) return false;
  if (param.usesExtendsBound) return true;
  if (!namedTypes.TypeAnnotation.check(param.bound)) return false;
  const { original, loc: ownLoc }: any = param.bound;
  // A new bound can have a `loc` from another tool, without `lines`.
  const loc = [original?.loc, ownLoc, param.original?.bound?.loc].find(
    (loc) => loc?.lines,
  );
  return loc?.lines.charAt(loc.start) === "e";
}

function jsSafeStringify(str: string) {
  return JSON.stringify(str).replace(/[\u2028\u2029]/g, function (m) {
    return "\\u" + m.charCodeAt(0).toString(16);
  });
}

function nodeStr(str: string, options: NormalizedOptions) {
  isString.assert(str);
  switch (options.quote) {
    case "auto": {
      const double = jsSafeStringify(str);
      const single = swapQuotes(jsSafeStringify(swapQuotes(str)));
      return double.length > single.length ? single : double;
    }
    case "single":
      return swapQuotes(jsSafeStringify(swapQuotes(str)));
    case "double":
    default:
      return jsSafeStringify(str);
  }
}

// Parsers decode HTML entities in the value of JSX text and attribute strings,
// so the raw source has to be used to print them again. Returns undefined if
// the value was changed after parsing, or if the node was not parsed.
function getUnchangedRaw(node: any): string | undefined {
  const { extra, original } = node;
  if (typeof extra?.raw === "string" && extra.rawValue === node.value) {
    return extra.raw;
  }
  if (
    typeof node.raw === "string" &&
    original?.raw === node.raw &&
    original.value === node.value
  ) {
    return node.raw;
  }
  return undefined;
}

// JSX attribute strings have no backslash escapes, and may contain newlines.
function jsxAttributeStr(path: any, options: any) {
  const node = path.getValue();
  // A string moved here from JS code has raw source with JS escapes.
  const wasJsxString =
    node.original && path.getParentNode().original?.value === node.original;
  const raw = wasJsxString ? getUnchangedRaw(node) : undefined;
  let str: string = raw?.slice(1, -1) ?? node.value.replace(/&/g, "&amp;");
  // The parser sees expanded indentation. Recover literal whitespace from the source.
  const loc = node.original?.loc;
  if (raw && loc?.lines && raw.includes("\n")) {
    // Esprima reports multiline JSX strings as ending on the first line.
    const parts = raw.split("\n");
    const end = {
      line: loc.start.line + parts.length - 1,
      column: parts[parts.length - 1].length,
    };
    if (end.line <= loc.lines.length) {
      const source = loc.lines.sliceString(loc.start, end, {
        lineTerminator: "\n",
      });
      if (
        /[^\S \n]/.test(source) &&
        source.startsWith(raw[0]) &&
        source.endsWith(raw[0])
      ) {
        str = source.slice(1, -1);
      }
    }
  }
  // Lines can change line endings and indentation. Keep ordinary line
  // breaks in raw source, but preserve every character in new values.
  const whitespace = raw ? /\n(?=[^\S ])|[^\S \n]/g : /[^\S ]/g;
  str = str.replace(whitespace, (ch) => "&#" + ch.charCodeAt(0) + ";");
  const doubles = str.split('"').length;
  const singles = str.split("'").length;
  let quote =
    options.quote === "single" ||
    (options.quote === "auto" && doubles > singles)
      ? "'"
      : '"';
  // Prefer the other quote over an entity if that avoids escaping.
  if (quote === '"' && doubles > 1 && singles === 1) quote = "'";
  else if (quote === "'" && singles > 1 && doubles === 1) quote = '"';
  const escaped = str.split(quote).join(quote === '"' ? "&quot;" : "&apos;");
  return fromString(quote + escaped + quote, options).lockIndentTail();
}

function maybeAddSemicolon(lines: Lines) {
  const eoc = lastNonSpaceCharacter(lines);
  if (!eoc || "\n};".indexOf(eoc) < 0) return concat([lines, ";"]);
  return lines;
}
