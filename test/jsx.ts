"use strict";

import { parse } from "../lib/parser";
import { Printer } from "../lib/printer";
import { prettyPrint } from "../main";
import assert from "assert";
import * as types from "ast-types";
import { EOL as eol } from "os";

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

    it("should print the comments of children in braces", function () {
      const ast = parse(
        [
          "<b>",
          "  {c && (",
          "    // one\t1",
          "    <d />",
          "  )}",
          "  {c && /* two */ <d />} text {c && (<d /> /* three */)}",
          "  <e />",
          "  <f />",
          "</b>;",
        ].join(eol),
        parseOptions,
      );
      const { children } = ast.program.body[0].expression;
      for (const i of [1, 3, 5]) {
        children[i] = children[i].expression.right;
      }
      children[7].comments = [
        types.builders.commentLine(" four", true, false),
        types.builders.commentBlock(" five ", false, true),
      ];
      children[9].comments = [types.builders.commentLine(" a*/", true, false)];

      const expected = [
        "<b>",
        "  {/* one\t1 */}",
        "  <d />",
        "  {/* two */}<d /> text <d />{/* three */}",
        "  {/* four */}",
        "  <e />{/* five */}",
        "  {// a*/",
        "  }",
        "  <f />",
        "</b>;",
      ].join(eol);
      assert.strictEqual(printer.print(ast).code, expected);
      assert.strictEqual(printer.printGenerically(ast).code, expected);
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

for (const { title, parser } of [
  { title: "Babel", parser: require("../parsers/babel") },
  { title: "Esprima", parser: require("../parsers/esprima") },
  {
    title: "Flow",
    parser: {
      parse: (source: string) =>
        require("flow-parser").parse(source, { tokens: true }),
    },
  },
  { title: "TypeScript", parser: require("../parsers/babel-ts") },
]) {
  it(`prints JSX attribute strings moved into JavaScript (${title})`, function () {
    const source =
      "<b title=\"Save &amp; close\" pattern=\"a\\d\" plain='a b' keep='&amp;' />";
    const ast = parse(source, { parser });
    const printer = new Printer();
    assert.strictEqual(printer.print(ast).code, source);

    const [title, pattern, plain] =
      ast.program.body[0].expression.openingElement.attributes;
    for (const attribute of [title, pattern, plain]) {
      attribute.value = types.builders.jsxExpressionContainer(attribute.value);
    }

    assert.strictEqual(
      printer.print(ast).code,
      "<b title={\"Save & close\"} pattern={\"a\\\\d\"} plain={'a b'} keep='&amp;' />",
    );
  });

  function moveAttribute(input: string) {
    const ast = parse(`<b title="${input}" />`, { parser });
    const statement = ast.program.body[0];
    const value = statement.expression.openingElement.attributes[0].value;
    statement.expression = value;
    return { ast, value };
  }

  it(`preserves whitespace entities in a moved JSX attribute (${title})`, function () {
    const { ast } = moveAttribute("a&#8232;&#12;&#11;&#65279;&#9; b&#8233;c");
    assert.strictEqual(
      new Printer().print(ast).code,
      '"a\\u2028\\f\\u000b\ufeff\\t b\\u2029c"',
    );
  });

  // Esprima reports a single-line location for multiline attributes.
  if (title === "Esprima") continue;
  for (const [lineBreak, escapedBreak] of [
    ["\n", "\\n"],
    ["\u2028", "\\u2028"],
    ["\u2029", "\\u2029"],
  ]) {
    it(`preserves whitespace after ${escapedBreak} in a moved JSX attribute (${title})`, function () {
      const printer = new Printer();
      for (const [whitespace, escaped] of [
        ["\f", "\\f"],
        ["\v", "\\u000b"],
        ["\ufeff", "\ufeff"],
        ["\t", "\\t"],
        ["  ", "  "],
      ]) {
        const { ast } = moveAttribute(`a${lineBreak}${whitespace}b`);
        const expected = `"a${escapedBreak}${escaped}b"`;
        assert.strictEqual(printer.print(ast).code, expected);
        assert.strictEqual(printer.printGenerically(ast).code, expected + ";");
      }
    });
  }

  it(`preserves mixed line breaks in a moved JSX attribute (${title})`, function () {
    const { ast } = moveAttribute("a\u2028\f\tb\n\v c\u2029\ufeffd");
    assert.strictEqual(
      new Printer().print(ast).code,
      '"a\\u2028\\f\\tb\\n\\u000b c\\u2029\ufeffd"',
    );
  });

  it(`restores physical whitespace before a whitespace entity in a moved JSX attribute (${title})`, function () {
    const { ast, value } = moveAttribute("a\u2028\f&#12;b");
    const printer = new Printer();
    assert.strictEqual(printer.print(ast).code, '"a\\u2028\\f\\fb"');

    value.value = "edited\u2028b";
    assert.strictEqual(printer.print(ast).code, '"edited\\u2028b"');
  });
}

it("restores whitespace only once for a shared JSX attribute string", function () {
  const babel = require("../parsers/babel");
  // The string is visited first as an attribute value, or first as an argument.
  for (const source of [
    'f(<b title="a\u2028\fb" />, "unused")',
    'f("unused", <b title="a\u2028\fb" />)',
  ]) {
    const ast = parse(source, {
      parser: {
        parse(source: string) {
          const ast = babel.parse(source);
          const args = ast.program.body[0].expression.arguments;
          const jsx = args.findIndex((arg: any) => arg.type === "JSXElement");
          args[1 - jsx] = args[jsx].openingElement.attributes[0].value;
          return ast;
        },
      },
    });
    const statement = ast.program.body[0];
    const element = statement.expression.arguments.find(
      (arg: any) => arg.type === "JSXElement",
    );
    statement.expression = element.openingElement.attributes[0].value;

    assert.strictEqual(new Printer().print(ast).code, '"a\\u2028\\fb"');
  }
});

it("prints JSX attribute strings with extra.raw moved into JavaScript (Esprima)", function () {
  const source = `<b title="Save &amp; close" plain='a b' keep="&#38;" />`;
  const ast = parse(source, {
    parser: require("../parsers/esprima"),
  });
  const printer = new Printer();
  assert.strictEqual(printer.print(ast).code, source);

  const [title, plain, keep] =
    ast.program.body[0].expression.openingElement.attributes;
  for (const { value } of [title, plain, keep]) {
    value.extra = { raw: value.raw, rawValue: value.value };
  }

  for (const attribute of [title, plain]) {
    attribute.value = types.builders.jsxExpressionContainer(attribute.value);
  }
  const expected = `<b title={"Save & close"} plain={'a b'} keep="&#38;" />`;
  assert.strictEqual(printer.print(ast).code, expected);
  assert.strictEqual(prettyPrint(ast).code, expected + ";");
});

it("prints JSX attribute strings with line breaks moved into JavaScript", function () {
  const ast = parse('<b lines="a\n b" />', {
    parser: require("../parsers/babel"),
  });
  const expression = ast.program.body[0].expression;
  ast.program.body[0].expression =
    expression.openingElement.attributes[0].value;
  assert.strictEqual(new Printer().print(ast).code, '"a\\n b"');
});

for (const [input, expected] of [
  ["a\n\tb", '"a\\n\\tb"'],
  ["a\n\t&amp;\\d", '"a\\n\\t&\\\\d"'],
  ["a\n \tb\n\t c\td", '"a\\n \\tb\\n\\t c\\td"'],
]) {
  it(
    "preserves a tab after a line break in a JSX attribute string moved into JavaScript: " +
      JSON.stringify(input),
    function () {
      const ast = parse('<b title="' + input + '" />', {
        parser: require("../parsers/babel"),
      });
      const statement = ast.program.body[0];
      statement.expression =
        statement.expression.openingElement.attributes[0].value;
      assert.strictEqual(new Printer().print(ast).code, expected);
    },
  );
}

// https://github.com/benjamn/recast/issues/213
for (const { title, parser } of [
  { title: "Babel", parser: require("../parsers/babel") },
  { title: "Flow", parser: require("../parsers/flow") },
  { title: "Esprima", parser: require("../parsers/esprima") },
]) {
  describe(`should not decode or JS-escape JSX strings (${title})`, function () {
    const b = types.builders;
    const printer = new Printer({ tabWidth: 2 });

    function checkPretty(source: string) {
      const ast = parse(source, { parser });
      assert.strictEqual(printer.printGenerically(ast).code, source + ";");
    }

    function parseElement(source: string) {
      const ast = parse(source, { parser });
      return { ast, element: ast.program.body[0].expression };
    }

    it("keeps entities in text when pretty-printing", function () {
      checkPretty("<b>&lt;i&gt; &#123;x&#125; &amp;lt; &#10003;</b>");
    });

    it("keeps entities that decode to whitespace", function () {
      checkPretty("<b>&nbsp;{x}&nbsp;</b>");
      checkPretty("<b>&nbsp;hello</b>");
    });

    it("keeps whitespace that JSX doesn't collapse", function () {
      checkPretty("<b>\u00a0hello\u00a0</b>");
      checkPretty("<b>{x}\u00a0{y}</b>");
      checkPretty("<b>{x}\u00a0kg</b>");
      checkPretty("<b>\u3000hello</b>");
    });

    it("keeps zero-width and control characters at the start of text", function () {
      ["\ufeff", "\v", "\f"].forEach((char) => {
        checkPretty(`<b>${char}hello</b>`);
        checkPretty(`<b>{x}${char}kg</b>`);
        checkPretty(`<b>{x}${char}{y}</b>`);
        checkPretty(`<b>{x} ${char}kg</b>`);

        const { ast, element } = parseElement("<b></b>");
        element.children.push(b.jsxText(`one\n  ${char}two\n`));
        const printer = new Printer({ tabWidth: 4, lineTerminator: "\n" });
        assert.strictEqual(
          printer.printGenerically(ast).code,
          `<b>one\n      ${char}two\n</b>;`,
        );
      });
    });

    it("keeps zero-width and control characters at the start of changed text", function () {
      ["\ufeff", "\v", "\f"].forEach((char) => {
        const { ast, element } = parseElement("<b>{x}kg</b>");
        element.children[1].value = `${char}kg`;
        assert.strictEqual(printer.print(ast).code, `<b>{x}${char}kg</b>`);
      });
    });

    it("keeps line and paragraph separators in new and changed text", function () {
      [
        ["\u2028", "&#8232;"],
        ["\u2029", "&#8233;"],
      ].forEach(([char, entity]) => {
        const { ast, element } = parseElement("<b>{x}kg</b>");
        element.children[1].value = `one${char}two`;
        assert.strictEqual(
          printer.print(ast).code,
          `<b>{x}one${entity}two</b>`,
        );

        element.children = [b.jsxText(`one${char}two`)];
        assert.strictEqual(
          printer.printGenerically(ast).code,
          `<b>one${entity}two</b>;`,
        );
      });
    });

    it("keeps non-breaking spaces at the start of a line", function () {
      const { ast } = parseElement("<b>one\n\u00a0two\n\u00a0\n</b>");
      const printer = new Printer({ tabWidth: 2, lineTerminator: "\n" });
      assert.strictEqual(
        printer.printGenerically(ast).code,
        "<b>one\n  \u00a0two\n  \u00a0\n</b>;",
      );
    });

    it("keeps non-breaking spaces when reprinting a changed element", function () {
      const { ast, element } = parseElement("<b>{x}\u00a0kg</b>");
      element.children.push(b.jsxText("!"));
      assert.strictEqual(printer.print(ast).code, "<b>{x}\u00a0kg!</b>");
    });

    it("prints text with tabs", function () {
      checkPretty("<b>one\ttwo</b>");
    });

    it("keeps entities in text when reprinting a changed element", function () {
      const { ast, element } = parseElement("<b>&lt;i&gt; {x}</b>");
      element.children.push(b.jsxText("!"));
      assert.strictEqual(printer.print(ast).code, "<b>&lt;i&gt; {x}!</b>");
    });

    it("prints the new value of changed text", function () {
      const { ast, element } = parseElement("<b>&lt;</b>");
      element.children[0].value = "new";
      assert.strictEqual(printer.print(ast).code, "<b>new</b>");
    });

    it("keeps entities in attributes", function () {
      checkPretty('<b title="&quot;a&quot; &amp;lt; b" />');
    });

    it("round-trips literal entities in edited and built attributes", function () {
      const { ast, element } = parseElement('<b title="&lt;" />');
      const attribute = element.openingElement.attributes[0];
      const text = "&#65; &amp; &quot;";
      attribute.value.value = text;

      function check(code: string) {
        const { element } = parseElement(code);
        assert.strictEqual(
          element.openingElement.attributes[0].value.value,
          text,
        );
      }

      check(printer.print(ast).code);
      attribute.value = b.literal(text);
      check(printer.printGenerically(ast).code);
    });

    it("does not escape backslashes in attributes", function () {
      checkPretty('<b pattern="\\d+" />');
    });

    it("keeps line breaks in attributes", function () {
      const { ast } = parseElement('<b title="one\n    two" />');
      assert.strictEqual(
        printer.printGenerically(ast).code,
        '<b\n  title="one\n    two" />;',
      );
    });

    it("preserves formatting-sensitive characters in attributes", function () {
      const { ast } = parseElement('<b title="one\n\ttwo" />');

      function check(code: string, expected: string) {
        const { element } = parseElement(code);
        const [printed] = element.openingElement.attributes;
        assert.strictEqual(printed.value.value, expected);
      }

      check(printer.printGenerically(ast).code, "one\n\ttwo");
      const original = parseElement('<b title="one\n\u00a0two" />');
      check(printer.printGenerically(original.ast).code, "one\n\u00a0two");
      const edited = parseElement('<b title="old" />');
      const attribute = edited.element.openingElement.attributes[0];
      const text = "a\u2028b\u2029c";
      attribute.value.value = text;
      check(printer.print(edited.ast).code, text);
      attribute.value = b.literal(text);
      check(printer.printGenerically(edited.ast).code, text);
    });

    it("round-trips literal whitespace in JSX attributes", function () {
      const tabs = new Printer({ useTabs: true, tabWidth: 2 });
      for (const text of ["a\rb", "one\n\u00a0two", "a\r\n    b", "a\n    b"]) {
        const { ast, element } = parseElement('<b title="old" />');
        const [attribute] = element.openingElement.attributes;
        function check(code: string) {
          const { element } = parseElement(code);
          const [printed] = element.openingElement.attributes;
          assert.strictEqual(printed.value.value, text);
        }
        attribute.value.value = text;
        check(tabs.print(ast).code);
        attribute.value = b.literal(text);
        check(tabs.printGenerically(ast).code);
      }
    });

    it("does not escape quotes in changed attributes", function () {
      const { ast, element } = parseElement('<b title="&lt;" />');
      const { value } = element.openingElement.attributes[0];

      value.value = 'say "hi"';
      assert.strictEqual(printer.print(ast).code, "<b title='say \"hi\"' />");

      value.value = 'it\'s "hi"';
      assert.strictEqual(
        printer.print(ast).code,
        '<b title="it\'s &quot;hi&quot;" />',
      );
    });

    it("respects the quote option in attributes", function () {
      const print = (source: string, quote: "single" | "double" | "auto") =>
        new Printer({ quote }).printGenerically(parse(source, { parser })).code;

      assert.strictEqual(print('<b a="x" />', "single"), "<b a='x' />;");
      assert.strictEqual(print("<b a='x' />", "double"), '<b a="x" />;');
      assert.strictEqual(print("<b a='\"' />", "auto"), "<b a='\"' />;");
      assert.strictEqual(print('<b a="\'" />', "single"), '<b a="\'" />;');
    });

    it("reprints a JS string moved into a JSX attribute", function () {
      const { ast, element } = parseElement("<b title={'it\\'s'} />");
      const [attribute] = element.openingElement.attributes;
      attribute.value = attribute.value.expression;
      assert.strictEqual(printer.print(ast).code, '<b title="it\'s" />');
    });

    it("does not reuse JS escapes when a JS string moves into JSX", function () {
      const { ast, element } = parseElement(
        "<b title={'it\\'s'}>{'it\\'s'}</b>",
      );
      const [attribute] = element.openingElement.attributes;
      attribute.value = attribute.value.expression;
      element.children = [element.children[0].expression];
      assert.strictEqual(
        printer.printGenerically(ast).code,
        "<b title=\"it's\">it's</b>;",
      );
    });

    it("still prints JS strings in expression containers", function () {
      checkPretty('<b title={"\\\\d\\n"}>{"\\\\"}</b>');
    });
  });
}
