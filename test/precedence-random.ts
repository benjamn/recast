import assert from "assert";
import fs from "fs";
import { globSync } from "glob";
import path from "path";
import * as recast from "../main";
import {
  EXPRESSIONS,
  parsers,
  serialize,
  TS_EXPRESSIONS,
  wrap,
} from "./precedence-cases";

const { builders: b, visit } = recast.types;

// To try more programs, or different ones:
// PRECEDENCE_PROGRAMS=50000 PRECEDENCE_SEED=2 npm run mocha -- -g random
const PROGRAMS = Number(process.env.PRECEDENCE_PROGRAMS || 1500);
const SEED = Number(process.env.PRECEDENCE_SEED || 1);

const STATEMENTS = ["$;", "x=$;", "return $;", "for($;;);", "f($);"];

const OPERATORS = [
  "-$",
  "!$",
  "typeof $",
  "await $",
  "$++",
  "$.p",
  "$[$]",
  "$?.p",
  "$()",
  "$?.()",
  "new $()",
  "f($)",
  "$`q`",
  "`${$}`",
  "$+$",
  "$*$",
  "$>>$",
  "$**$",
  "$<$",
  "$ in $",
  "$==$",
  "$|$",
  "$&&$",
  "$||$",
  "$??$",
  "$?$:$",
  "()=>$",
  "a=$",
  "($,$)",
  "[$]",
  "{p:$}",
  "class extends $ {}",
];
const TS_OPERATORS = ["$ as T", "$ satisfies T", "$!", "<T>$"];

// mulberry32, so that a seed always gives the same programs.
function createRandom(seed: number) {
  return (limit: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
}

function isWithin(path: any, ancestor: any) {
  for (; path; path = path.parentPath) if (path === ancestor) return true;
  return false;
}

const isFunctionOrClass = (node: any) => /Function|Class/.test(node.type);

function contains(node: any, test: (node: any) => boolean) {
  let found = false;
  visit(node, {
    visitNode(path) {
      if (test(path.node)) found = true;
      return found ? false : this.traverse(path);
    },
  });
  return found;
}

const isOptional = (node: any): boolean =>
  /Optional|ChainExpression/.test(node.type) ||
  node.optional === true ||
  (!!node.object && isOptional(node.object)) ||
  (!!node.callee && isOptional(node.callee)) ||
  (node.type === "TSNonNullExpression" && isOptional(node.expression));

// Could the expression at `from` be put at `to`, given enough parentheses?
function canMove(from: any, to: any) {
  if (isWithin(from, to) || isWithin(to, from)) return false;
  // The AST of an optional chain depends on what is around it.
  if (isOptional(from.node) || isOptional(to.parent.node)) return false;
  // `await` and `yield` are only allowed directly in the outer function.
  if (contains(from.node, (n) => /Await|Yield/.test(n.type))) {
    for (let p = to.parent; p?.parent; p = p.parent) {
      if (isFunctionOrClass(p.node) && p.node.type !== "FunctionDeclaration") {
        return false;
      }
    }
  }
  return true;
}

// Is this the target of an assignment or update, as in `a = b` or `(a as T)++`?
function isTarget(path: any): boolean {
  const { name, parent } = path;
  switch (parent?.node.type) {
    case "UpdateExpression":
      return true;
    case "AssignmentExpression":
      return name === "left";
  }
  return name === "expression" && /^TS/.test(parent?.node.type)
    ? isTarget(parent)
    : false;
}

// Every expression that can be replaced by any other expression.
function findOperands(ast: any) {
  const operands: any[] = [];
  visit(ast, {
    // These have parts that no other expression can replace.
    visitMetaProperty: () => false,
    visitObjectPattern: () => false,
    visitImport: () => false,
    visitExpression(path) {
      const { name, node, parent } = path;
      if (
        !isTarget(path) &&
        !["id", "key", "quasi", "source", "typeName"].includes(name) &&
        (name !== "property" || parent.node.computed) &&
        // Elsewhere, the "k" of `import("k")` could become a directive.
        parent?.node.callee?.type !== "Import" &&
        !/^TS.*(Type|Keyword|Reference)$/.test(node.type)
      ) {
        operands.push(path);
      }
      this.traverse(path);
    },
  });
  return operands;
}

function reportShortest(failures: string[], count: number) {
  if (failures.length === 0) return;
  failures.sort((a, b) => a.length - b.length);
  assert.fail(
    `${failures.length} of ${count} failed, with seed ${SEED}. The shortest:\n\n${failures
      .slice(0, 5)
      .join("\n\n")}`,
  );
}

describe("precedence of random code", function () {
  this.timeout(20000 + PROGRAMS * 20);

  Object.keys(parsers).forEach((parserName) => {
    const parser = parsers[parserName];
    const operators = parser.ts ? [...OPERATORS, ...TS_OPERATORS] : OPERATORS;
    const leaves = Object.values(
      parser.ts ? { ...EXPRESSIONS, ...TS_EXPRESSIONS } : EXPRESSIONS,
    ).filter((leaf) => parser.ts || leaf !== "1n");

    // Every operand is written in parentheses, so that the meaning of the
    // source is never in doubt.
    function forEachProgram(check: (source: string, random: any) => boolean) {
      const random = createRandom(SEED);
      const pick = (list: string[]) => list[random(list.length)];
      const fill = (template: string, depth: number): string =>
        template.replace(/\$(?!\{)/g, () => `(${generate(depth)})`);
      const generate = (depth: number): string =>
        depth === 0 || random(5) === 0
          ? pick(leaves)
          : fill(pick(operators), depth - 1);

      const seen = new Set<string>();
      for (let attempts = 0; seen.size < PROGRAMS; ++attempts) {
        assert.ok(attempts < PROGRAMS * 20, `only ${seen.size} programs`);
        const source = wrap(`${fill(pick(STATEMENTS), 3)} g(${generate(2)});`);
        if (seen.has(source)) continue;
        try {
          parser.parse(source);
        } catch {
          continue; // E.g. `(a + b)++`.
        }
        if (check(source, random)) seen.add(source);
      }
      return seen.size;
    }

    it(`pretty-prints random nested code (${parserName})`, function () {
      const failures: string[] = [];
      const count = forEachProgram((source) => {
        const ast = parser.parse(source);
        const want = serialize(ast);
        let output = "";
        try {
          output = recast.prettyPrint(ast).code;
          if (serialize(parser.parse(output)) === want) return true;
        } catch (e: any) {
          output += ` (${e.message})`;
        }
        failures.push(`source: ${source}\noutput: ${output}`);
        return true;
      });
      reportShortest(failures, count);
    });

    it(`moves random expressions (${parserName})`, function () {
      const failures: string[] = [];
      const count = forEachProgram((source, random) => {
        const ast = recast.parse(source, { parser });
        const operands = findOperands(ast);
        const from = operands[random(operands.length)];
        const to = operands[random(operands.length)];
        if (!canMove(from, to)) return false;
        const { node } = from;
        from.replace(b.identifier("moved"));
        to.replace(node);
        const want = serialize(ast.program);
        let output = "";
        try {
          output = recast.print(ast).code;
          const got = recast.parse(output, { parser });
          // Visiting adds default fields to RegExp literals, as it did above.
          findOperands(got);
          if (serialize(got.program) === want) return true;
        } catch (e: any) {
          output += ` (${e.message})`;
        }
        failures.push(`source: ${source}\noutput: ${output}`);
        return true;
      });
      reportShortest(failures, count);
    });
  });

  it("pretty-prints real files without changing their meaning", function () {
    const files = globSync(
      ["data/babel-parser/src/**/*.ts", "data/graphql-tools-src/**/*.ts"],
      { cwd: __dirname, ignore: "**/*.d.ts" },
    ).sort();
    assert.ok(files.length >= 90, `only ${files.length} files`);
    const failures = files.filter((file) => {
      const source = fs.readFileSync(path.join(__dirname, file), "utf8");
      const ast = parsers.babel.parse(source);
      const want = serialize(ast);
      try {
        const { code } = recast.prettyPrint(ast);
        return serialize(parsers.babel.parse(code)) !== want;
      } catch {
        return true;
      }
    });
    assert.deepStrictEqual(failures, []);
  });
});
