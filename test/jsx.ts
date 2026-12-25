"use strict";

import { parse } from "../lib/parser";
import { Printer } from "../lib/printer";
import assert from "assert";
import * as types from "ast-types";

for (const { title, parser } of [
  { title: "Babel JSX Compatibility", parser: require("../parsers/babel") },
  { title: "Esprima JSX Compatibility", parser: require("../parsers/esprima") },
]) {
  describe(title, function () {
    const printer = new Printer({ tabWidth: 2 });
    const parseOptions = { parser };

    function check(source: string) {
      const ast1 = parse(source, parseOptions);
      const ast2 = parse(printer.printGenerically(ast1).code, parseOptions);
      types.astNodesAreEquivalent.assert(ast1, ast2);
    }

    it("should parse and print attribute comments", function () {
      check("<b /* comment */ />");
      check("<b /* multi\nline\ncomment */ />");
    });

    it("should parse and print child comments", function () {
      check("<b>{/* comment */}</b>");
      check("<b>{/* multi\nline\ncomment */}</b>");
    });

    it("should parse and print literal attributes", function () {
      check('<b className="hello" />');
    });

    it("should parse and print expression attributes", function () {
      check("<b className={classes} />");
    });

    it("should parse and print chidren", function () {
      check("<label><input /></label>");
    });

    it("should parse and print literal chidren", function () {
      check("<b>hello world</b>");
    });

    it("should parse and print expression children", function () {
      check("<b>{this.props.user.name}</b>");
    });

    it("should parse and print namespaced elements", function () {
      check("<Foo.Bar />");
    });

    // Esprima does not parse JSX fragments: https://github.com/jquery/esprima/issues/2020
    (/esprima/i.test(title) ? xit : it)(
      "should parse and print fragments",
      function () {
        check(
          ["<>", "  <td>Hello</td>", "  <td>world!</td>", "</>"].join("\n"),
        );
      },
    );
  });
}

it("should not remove trailing whitespaces", function () {
  const printer = new Printer({ tabWidth: 2 });
  const source =
    "function App() {\n" +
    '  const name = "world";\n' +
    "\n" +
    "  return (\n" +
    '    <div className="app">\n' +
    "        hello {name}\n" +
    "    </div>\n" +
    "  );\n" +
    "}";
  const ast = parse(source);
  ast.program.body[0].body.body[1].argument.openingElement.attributes[0].name.name =
    "abc";

  const code = printer.printGenerically(ast).code;

  assert.equal(
    code,
    "function App() {\n" +
      '  const name = "world";\n' +
      "\n" +
      "  return (\n" +
      '    <div abc="app">hello {name}\n' +
      "    </div>\n" +
      "  );\n" +
      "}",
  );
});

it("should not double parentheses in Babel", function () {
  const printer = new Printer({ tabWidth: 2 });
  const source =
    "function App() {\n" +
    '  const name = "world";\n' +
    "\n" +
    "  return (\n" +
    '    <div className="app">\n' +
    "        hello {name}\n" +
    "    </div>\n" +
    "  );\n" +
    "}";

  const ast = parse(source, { parser: require("../parsers/babel") });
  ast.program.body[0].body.body[1].argument.openingElement.attributes[0].name.name =
    "abc";

  const code = printer.printGenerically(ast).code;

  assert.equal(
    code,
    "function App() {\n" +
      '  const name = "world";\n' +
      "\n" +
      "  return (\n" +
      '    <div abc="app">hello {name}\n' +
      "    </div>\n" +
      "  );\n" +
      "}",
  );
});

describe("should drop parentheses around nodes moved into JSX", function () {
  const b = types.builders;
  const printer = new Printer({ tabWidth: 2 });

  function wrap(children: any[], attributes: any[] = []) {
    return b.jsxElement(
      b.jsxOpeningElement(b.jsxIdentifier("P"), attributes),
      b.jsxClosingElement(b.jsxIdentifier("P")),
      children,
    );
  }

  // Edits the body of the arrow function in the source.
  function edit(source: string, change: (body: any) => any) {
    const ast = parse(source, { parser: require("../parsers/babel") });
    const arrow = ast.program.body[0].declarations[0].init;
    arrow.body = change(arrow.body);
    return ast;
  }

  it("when wrapping an element", function () {
    const ast = edit("const A = () => (\n  <B />\n);", (body) => wrap([body]));
    assert.strictEqual(
      printer.print(ast).code,
      "const A = () => (\n  <P><B /></P>\n);",
    );
    assert.strictEqual(
      printer.printGenerically(ast).code,
      "const A = () => <P><B /></P>;",
    );
  });

  it("when wrapping a fragment in a fragment", function () {
    const ast = edit("const A = () => (<>\n  <B  />\n</>);", (body) =>
      b.jsxFragment(b.jsxOpeningFragment(), b.jsxClosingFragment(), [body]),
    );
    assert.strictEqual(
      printer.print(ast).code,
      "const A = () => (<><>\n    <B  />\n  </></>);",
    );
  });

  it("when replacing an expression container", function () {
    const ast = edit("const A = () => <P>{a ? (<B />) : c}</P>;", (body) => {
      body.children[0] = body.children[0].expression.consequent;
      return body;
    });
    assert.strictEqual(
      printer.print(ast).code,
      "const A = () => <P><B /></P>;",
    );
  });

  it("when moving an element or a string into an attribute", function () {
    const ast = edit('const A = () => f((<B />), ("c"));', (body) =>
      wrap(
        [],
        [
          b.jsxAttribute(b.jsxIdentifier("b"), body.arguments[0]),
          b.jsxAttribute(b.jsxIdentifier("c"), body.arguments[1]),
        ],
      ),
    );
    assert.strictEqual(
      printer.print(ast).code,
      'const A = () => <P b=<B /> c="c"></P>;',
    );
  });

  it("but keep them inside an expression container", function () {
    const ast = edit("const A = () => (\n  <B>{a && (<C />)}</B>\n);", (body) =>
      wrap([body]),
    );
    assert.strictEqual(
      printer.print(ast).code,
      "const A = () => (\n  <P><B>{a && (<C />)}</B></P>\n);",
    );
  });
});

describe("should preserve significant whitespace around JSX expressions", function () {
  // When a JSXElement subtree is reprinted generically (for example because an
  // identifier inside it changed), the printer collapses source indentation on
  // JSXText children. It must not collapse a *significant* inline space that
  // sits between text and an adjacent {expression}, otherwise
  // `hello {name} world` would be reprinted as `hello {name}world`.
  const printer = new Printer({ tabWidth: 2 });

  function renameAndPrint(source: string, from: string, to: string) {
    const ast = parse(source, { parser: require("../parsers/babel") });
    types.visit(ast, {
      visitJSXIdentifier(path: any) {
        if (path.node.name === from) {
          path.node.name = to;
        }
        this.traverse(path);
      },
    });
    return printer.print(ast).code;
  }

  it("preserves the space before text that follows an expression", function () {
    assert.strictEqual(
      renameAndPrint(
        "function C() {\n  return (\n    <Text>hello {name} world</Text>\n  );\n}",
        "Text",
        "Label",
      ),
      "function C() {\n  return (<Label>hello {name} world</Label>);\n}",
    );
  });

  it("preserves the space before an expression that follows text", function () {
    assert.strictEqual(
      renameAndPrint(
        "function C() {\n  return (\n    <Text>hello {name}</Text>\n  );\n}",
        "Text",
        "Label",
      ),
      "function C() {\n  return (<Label>hello {name}</Label>);\n}",
    );
  });

  it("preserves the space after an expression at the start of an element", function () {
    assert.strictEqual(
      renameAndPrint(
        "function C() {\n  return (\n    <Text>{name} world</Text>\n  );\n}",
        "Text",
        "Label",
      ),
      "function C() {\n  return (<Label>{name} world</Label>);\n}",
    );
  });

  it("preserves spaces around multiple adjacent expressions", function () {
    assert.strictEqual(
      renameAndPrint(
        "function C() {\n  return (\n    <Text>a {x} b {y} c</Text>\n  );\n}",
        "Text",
        "Label",
      ),
      "function C() {\n  return (<Label>a {x} b {y} c</Label>);\n}",
    );
  });

  it("still strips indentation whitespace containing a newline", function () {
    // A JSXText child whose leading whitespace contains a newline is source
    // indentation and should continue to be stripped entirely.
    const source =
      "function C() {\n" +
      "  return (\n" +
      "    <Text>\n" +
      "      hello {name}\n" +
      "    </Text>\n" +
      "  );\n" +
      "}";
    assert.strictEqual(
      renameAndPrint(source, "Text", "Label"),
      "function C() {\n  return (\n    <Label>hello {name}\n    </Label>\n  );\n}",
    );
  });

  it("leaves an unchanged tree byte-for-byte (no-change control)", function () {
    const source =
      "function C() {\n  return (\n    <Text>hello {name} world</Text>\n  );\n}";
    const ast = parse(source, { parser: require("../parsers/babel") });
    assert.strictEqual(printer.print(ast).code, source);
  });
});

describe("should preserve blank lines between JSX children", function () {
  // The blank line only survives if the whitespace-only JSXText between the
  // two children is reprinted as "\n\n" rather than collapsed to "\n".
  function build(gap: string, name: string) {
    return (
      "function App() {\n" +
      "  return (\n" +
      "    <div>\n" +
      "      <" +
      name +
      " />\n" +
      gap +
      "      <Bar />\n" +
      "    </div>\n" +
      "  );\n" +
      "}"
    );
  }

  function check(between: string) {
    const ast = parse(build(between, "Foo"), {
      parser: require("../parsers/babel"),
    });
    ast.program.body[0].body.body[0].argument.children[1].openingElement.name.name =
      "FooMutated";

    assert.strictEqual(
      new Printer({ tabWidth: 2 }).print(ast).code,
      build("\n", "FooMutated"),
    );
  }

  it("with a bare blank line", function () {
    check("\n");
  });

  it("with a blank line containing whitespace", function () {
    check("   \n");
  });

  it("with multiple blank lines collapsed to one", function () {
    check("\n\n\n");
  });
});

describe("should not add extra indentation before JSXClosingElement", function () {
  it("when removing all attributes from an element with text children", function () {
    const source =
      "function App() {\n" +
      "  return (\n" +
      "    <Button slim tall noShadow link>\n" +
      "      Button with deprecated props to remove\n" +
      "    </Button>\n" +
      "  );\n" +
      "}";
    const ast = parse(source, { parser: require("../parsers/babel") });
    ast.program.body[0].body.body[0].argument.openingElement.attributes = [];

    assert.strictEqual(
      new Printer({ tabWidth: 2 }).print(ast).code,
      "function App() {\n" +
        "  return (\n" +
        "    <Button>Button with deprecated props to remove\n" +
        "    </Button>\n" +
        "  );\n" +
        "}",
    );
  });
});
