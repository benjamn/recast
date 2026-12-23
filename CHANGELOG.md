# Changelog

## [0.24.5](https://github.com/benjamn/recast/compare/v0.24.4...v0.24.5) (2026-12-23)


### Bug Fixes

* declare Acorn as an optional peer dependency ([#1490](https://github.com/benjamn/recast/issues/1490)) ([9dcfaf4](https://github.com/benjamn/recast/commit/9dcfaf4f81e4cab048ca953580c47c351a8f6b0d))
* keep the alias of export specifiers with two string names ([#1498](https://github.com/benjamn/recast/issues/1498)) ([b6961be](https://github.com/benjamn/recast/commit/b6961be1a19ccf319e2e5dbc5598e9384da48dd0))
* **patcher:** don't add spaces inside template literals ([#1499](https://github.com/benjamn/recast/issues/1499)) ([f9a7d97](https://github.com/benjamn/recast/commit/f9a7d97cfd3ddf61137cca54ccfd2312b6eb1a3d)), refs [#611](https://github.com/benjamn/recast/issues/611)
* **patcher:** keep a space between a reprinted node and an adjacent + or - ([#1480](https://github.com/benjamn/recast/issues/1480)) ([3b9d486](https://github.com/benjamn/recast/commit/3b9d48676b1138d2f1ab4173de9296a618c8bc82))
* preserve function and class expressions in concise arrow bodies ([#1501](https://github.com/benjamn/recast/issues/1501)) ([4474c9c](https://github.com/benjamn/recast/commit/4474c9cd52b89fcb1897e121ecaa026b40c8540f))
* **printer:** keep single-line blocks beside control clauses ([#1495](https://github.com/benjamn/recast/issues/1495)) ([c66ca9c](https://github.com/benjamn/recast/commit/c66ca9c07a37541ab6b15a19cc925df5745ac748))
* **printer:** parenthesize a superclass that is not a left-hand-side expression ([#1485](https://github.com/benjamn/recast/issues/1485)) ([7c03018](https://github.com/benjamn/recast/commit/7c030181219c9bce96bef0411d7fdd5c0bffad09))
* **printer:** parenthesize arrow functions in unary operands and conditional tests ([#1494](https://github.com/benjamn/recast/issues/1494)) ([cfe7c4e](https://github.com/benjamn/recast/commit/cfe7c4e7fc346da642a1bcda3761c8e5bb1c11de))
* **printer:** parenthesize lower-precedence operands of as, satisfies, ! and &lt;T&gt; assertions ([#1496](https://github.com/benjamn/recast/issues/1496)) ([5875901](https://github.com/benjamn/recast/commit/5875901c86e1ba6f64916a8a6c8e7a6dc917cd32))
* **printer:** parenthesize lower-precedence operands of await ([#1493](https://github.com/benjamn/recast/issues/1493)) ([dd5fef4](https://github.com/benjamn/recast/commit/dd5fef46e9238683b68aac420b7a8d65ed140515))
* **printer:** preserve parentheses around lower-precedence constructors ([#1491](https://github.com/benjamn/recast/issues/1491)) ([38925a9](https://github.com/benjamn/recast/commit/38925a92f404770c7ae26f9bab01c4680330c4a3))

## [0.24.4](https://github.com/benjamn/recast/compare/v0.24.3...v0.24.4) (2026-12-07)


### Bug Fixes

* preserve newlines after interpreter directives ([#1470](https://github.com/benjamn/recast/issues/1470)) ([ea122b1](https://github.com/benjamn/recast/commit/ea122b16c3bbdb10f99342b533c72c3e8f2e3ac5))
* **printer:** keep a space between nested + and - unary operators ([#1479](https://github.com/benjamn/recast/issues/1479)) ([d59ae07](https://github.com/benjamn/recast/commit/d59ae0781de5b9e48d4d06537da6468302ef6c9a))
* trim template literal quasis in default exports ([#1469](https://github.com/benjamn/recast/issues/1469)) ([502553e](https://github.com/benjamn/recast/commit/502553e97a32b2a7986692311b3d90de7e38104f))


### Performance Improvements

* **patcher:** speed up findChildReprints ([#1468](https://github.com/benjamn/recast/issues/1468)) ([c593816](https://github.com/benjamn/recast/commit/c59381666d4869ca2a81731a43368fa314c35c6d))

## [0.24.3](https://github.com/benjamn/recast/compare/v0.24.2...v0.24.3) (2026-11-09)


### Bug Fixes

* preserve dangling comments when reprinting containers ([#1450](https://github.com/benjamn/recast/issues/1450)) ([f993267](https://github.com/benjamn/recast/commit/f99326787f7959c8ce497dca324fe8c0c2c0a054))
* preserve multiline template values when reprinting changed blocks ([#1449](https://github.com/benjamn/recast/issues/1449)) ([813e822](https://github.com/benjamn/recast/commit/813e8221136a8b93ddbf364639288c7bc12bb70d))

## [0.24.2](https://github.com/benjamn/recast/compare/v0.24.1...v0.24.2) (2026-11-08)


### Bug Fixes

* don't parenthesize comments on object destructuring assignments ([#1129](https://github.com/benjamn/recast/issues/1129)) ([1947cde](https://github.com/benjamn/recast/commit/1947cde07915d7f699faa8a7508d02aaebadcdca))
* don't stack source indentation before JSX closing tags ([#1454](https://github.com/benjamn/recast/issues/1454)) ([96747ce](https://github.com/benjamn/recast/commit/96747cec11fc44c02b149f1e7412ab2faecb8b6f))
* print newline after "&lt;" when first type parameter has a leading line comment ([#1453](https://github.com/benjamn/recast/issues/1453)) ([9535a21](https://github.com/benjamn/recast/commit/9535a218e358cc6f2bcab605e39ffb59e38bfa3a))

## [0.24.1](https://github.com/benjamn/recast/compare/v0.24.0...v0.24.1) (2026-11-08)

### Bug Fixes

- keep `type` and `typeof` on Flow import specifiers when reprinting ([#1447](https://github.com/benjamn/recast/pull/1447))
- parenthesize `??` when it is combined with `||` or `&&` ([#1442](https://github.com/benjamn/recast/pull/1442))
- parenthesize update expressions in optional chains ([#1448](https://github.com/benjamn/recast/pull/1448))
- preserve import alias changes when reprinting ([#1445](https://github.com/benjamn/recast/pull/1445))
- reprint nodes whose children share source ranges ([#1445](https://github.com/benjamn/recast/pull/1445))
- respect the `ecmaVersion` option instead of hardcoding ES6 ([#1441](https://github.com/benjamn/recast/pull/1441))
- wrap dangling if consequents in braces when printing an outer else ([#1446](https://github.com/benjamn/recast/pull/1446))
- **printer:** preserve significant JSX whitespace around expressions when reprinting elements ([#1440](https://github.com/benjamn/recast/pull/1440))
- **types:** correct TypeScript declarations for per-context trailing comma options ([#1444](https://github.com/benjamn/recast/pull/1444))
