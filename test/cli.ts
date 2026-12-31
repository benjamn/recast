import assert from "assert";
import { spawnSync } from "child_process";
import path from "path";
import fs from "fs";

function runFile(filename: string) {
  return spawnSync(
    process.execPath,
    [
      "-e",
      `process.argv[2] = ${JSON.stringify(filename)};
       require(${JSON.stringify(require.resolve("../main"))}).run((ast, done) => done(ast));`,
    ],
    { encoding: "utf8" },
  );
}

describe("command-line file errors", function () {
  it("returns a failing status when the input file is missing", function () {
    const result = runFile(path.join(__dirname, "missing-input.js"));
    assert.ifError(result.error);
    assert.match(result.stderr, /ENOENT/);
    assert.strictEqual(result.stdout, "");
    assert.strictEqual(result.status, 1);
  });

  it("returns a failing status when the input is a directory", function () {
    const result = runFile(__dirname);
    assert.ifError(result.error);
    assert.match(result.stderr, /EISDIR/);
    assert.strictEqual(result.stdout, "");
    assert.strictEqual(result.status, 1);
  });

  it("still writes valid input and returns a successful status", function () {
    const filename = path.join(__dirname, "data", "regexp-props.js");
    const result = runFile(filename);
    assert.ifError(result.error);
    assert.strictEqual(result.stderr, "");
    assert.strictEqual(result.stdout, fs.readFileSync(filename, "utf8"));
    assert.strictEqual(result.status, 0);
  });
});
