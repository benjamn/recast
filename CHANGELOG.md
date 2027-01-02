# Changelog

## [0.26.1](https://github.com/benjamn/recast/compare/v0.26.0...v0.26.1) (2027-01-02)


### Bug Fixes

* **comments:** start a comment after a // comment on a new line ([#1630](https://github.com/benjamn/recast/issues/1630)) ([4533eef](https://github.com/benjamn/recast/commit/4533eefd923124276b5d5ee2bbf18fcb2dda3c26))
* **parser:** keep the whitespace of multi-line JSX attributes ([#1620](https://github.com/benjamn/recast/issues/1620)) ([1c2a91d](https://github.com/benjamn/recast/commit/1c2a91d9cae35be8749f4255bce1e2d0bb953efd))
* **printer:** keep `static` and `proto` in declared classes ([#1624](https://github.com/benjamn/recast/issues/1624)) ([8411d96](https://github.com/benjamn/recast/commit/8411d960b552471fed148c44b5d20be9d9420ebe))
* **printer:** keep separators of interface and type literal members ([#1507](https://github.com/benjamn/recast/issues/1507)) ([a73206a](https://github.com/benjamn/recast/commit/a73206a6645190b7ffd2562e27c122f1bbc9f8ae))

## [0.26.0](https://github.com/benjamn/recast/compare/v0.25.6...v0.26.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* `recast.types` now comes from `ast-types` 0.17.0. `implements` and `assertions` are `undefined` instead of `[]` when absent, and some TypeScript node fields are now optional. See https://github.com/benjamn/ast-types/releases/tag/v0.17.0 for details.

### Features

* print the nodes of Babel 8 and ESTree class members ([#1597](https://github.com/benjamn/recast/issues/1597)) ([3742a7f](https://github.com/benjamn/recast/commit/3742a7f354f46de7e868cb669d754bf4d9a9128b))


### Bug Fixes

* **parser:** let the built-in Babel parsers work with @babel/parser 8 ([#1622](https://github.com/benjamn/recast/issues/1622)) ([3666ed6](https://github.com/benjamn/recast/commit/3666ed6b84ef784c0b4875f98804e2afd16e049e))

## [0.25.6](https://github.com/benjamn/recast/compare/v0.25.5...v0.25.6) (2027-01-01)


### Bug Fixes

* **comments:** keep comments in front of a new export ([#1626](https://github.com/benjamn/recast/issues/1626)) ([fe9c159](https://github.com/benjamn/recast/commit/fe9c159cd3dcd0135d9ed320a4bca27d165cecb6))
* **comments:** print comments between JSX children in braces ([#1625](https://github.com/benjamn/recast/issues/1625)) ([dd1fcb4](https://github.com/benjamn/recast/commit/dd1fcb489bedee77ab7cfd46d5c0ed8fb9c2bab8))
* keep original names when composing source maps ([#1629](https://github.com/benjamn/recast/issues/1629)) ([c9adc83](https://github.com/benjamn/recast/commit/c9adc83bc8563c3b774a588686320b83b201b18f))
* **lines:** ignore block comments when guessing the tab width ([#1611](https://github.com/benjamn/recast/issues/1611)) ([d58a9a7](https://github.com/benjamn/recast/commit/d58a9a731e5e6679ea32dcef11cdffcb2184d278))
* **patcher:** keep code on the same line out of new line comments ([#1601](https://github.com/benjamn/recast/issues/1601)) ([5864173](https://github.com/benjamn/recast/commit/586417343767a43679ecae489250f7f419ef72c5))
* **printer:** keep `extends` in the bounds of Flow type parameters ([#1605](https://github.com/benjamn/recast/issues/1605)) ([b0599f6](https://github.com/benjamn/recast/commit/b0599f6697b1b2e9b568e2c4b016aa15cc31c479))
* **printer:** keep Flow predicates, `this` parameters and mixins ([#1568](https://github.com/benjamn/recast/issues/1568)) ([a6d3757](https://github.com/benjamn/recast/commit/a6d3757db16b78db7950dc719f806a22689fc284))
* **printer:** no extra semicolon after exported Flow classes and interfaces ([#1623](https://github.com/benjamn/recast/issues/1623)) ([837a1b9](https://github.com/benjamn/recast/commit/837a1b90c599e2666f65c7d814aab3c3b81e4782))
* return a failing status when an input file cannot be read ([#1617](https://github.com/benjamn/recast/issues/1617)) ([6e8644d](https://github.com/benjamn/recast/commit/6e8644d5b16633ec10c595fd6b4e9d456ab58762))

## [0.25.5](https://github.com/benjamn/recast/compare/v0.25.4...v0.25.5) (2026-12-30)


### Bug Fixes

* **parser:** don't fail on comments after the last token ([#1609](https://github.com/benjamn/recast/issues/1609)) ([5ae6218](https://github.com/benjamn/recast/commit/5ae621821f0d8428fe2e108383ad0213cd55dccd))
* **printer:** keep the label of a commented break or continue ([#1608](https://github.com/benjamn/recast/issues/1608)) ([61ee1bc](https://github.com/benjamn/recast/commit/61ee1bcf0ed013fdbcbffb5ac8ac4c664e4a8a6a))
* **printer:** print built regular expression literals ([#1604](https://github.com/benjamn/recast/issues/1604)) ([17efcca](https://github.com/benjamn/recast/commit/17efcca4f9ab98055039fd4e80b7c5cceac463cd))
* **printer:** print the variables of `declare var` from flow-parser ([#1610](https://github.com/benjamn/recast/issues/1610)) ([e743deb](https://github.com/benjamn/recast/commit/e743deb00119496661b1da3e904b719565de32a4))

## [0.25.4](https://github.com/benjamn/recast/compare/v0.25.3...v0.25.4) (2026-12-29)


### Bug Fixes

* **comments:** retain separated leading comments between statements ([#1593](https://github.com/benjamn/recast/issues/1593)) ([3e78bf6](https://github.com/benjamn/recast/commit/3e78bf65650d7c5aca17a0814d9d721fe06ddfc9))
* keep U+2028 and U+2029 in string and template literals ([#1571](https://github.com/benjamn/recast/issues/1571)) ([70868b2](https://github.com/benjamn/recast/commit/70868b2710a2f7854c8cb035c6ee881960b56b03))
* **parser:** parse accessor fields with the TypeScript and Flow parsers ([#1599](https://github.com/benjamn/recast/issues/1599)) ([b2a341d](https://github.com/benjamn/recast/commit/b2a341d068a347a3f2f07cee916131488b0eab21))
* **patcher:** keep the formatting of declarations whose kind changes ([#1595](https://github.com/benjamn/recast/issues/1595)) ([1d26ba3](https://github.com/benjamn/recast/commit/1d26ba376aef2357b297e91479f9560310f1a47e))
* **printer:** decide parentheses by precedence instead of special cases ([#1578](https://github.com/benjamn/recast/issues/1578)) ([3c87982](https://github.com/benjamn/recast/commit/3c87982f1f8f533e0d2e9409f5dcf269610d59f5))
* **printer:** expand shorthand properties when their key becomes computed ([#1598](https://github.com/benjamn/recast/issues/1598)) ([e051130](https://github.com/benjamn/recast/commit/e05113051ffd6244922031d8a199cee33930a52e))
* **printer:** print the phase of `import defer` and `import source` ([#1596](https://github.com/benjamn/recast/issues/1596)) ([57267cf](https://github.com/benjamn/recast/commit/57267cfc1f6be4218b9e765782e7234883bd957d))
* **printer:** print the semicolon of `export =` and functions without a body ([#1600](https://github.com/benjamn/recast/issues/1600)) ([67ff133](https://github.com/benjamn/recast/commit/67ff133cfff1942ef8d491cb06e3e528ffbf070b))

## [0.25.3](https://github.com/benjamn/recast/compare/v0.25.2...v0.25.3) (2026-12-28)


### Bug Fixes

* **comments:** keep comments in the defaults of shorthand properties ([#1582](https://github.com/benjamn/recast/issues/1582)) ([3424c54](https://github.com/benjamn/recast/commit/3424c54758b7101dec97b4667b96ea13e23af1fb))
* **comments:** keep comments next to the decorators of parameters ([#1586](https://github.com/benjamn/recast/issues/1586)) ([4e643b4](https://github.com/benjamn/recast/commit/4e643b47445fcf4c7dd3a1fc94b20006def3f5c3))
* **comments:** keep comments out of template literal text ([#1584](https://github.com/benjamn/recast/issues/1584)) ([5411dcc](https://github.com/benjamn/recast/commit/5411dccc373705452cd36d5ce05617a15f876e16))
* **parser:** keep the decorators of parameters with a type and a default value ([#1585](https://github.com/benjamn/recast/issues/1585)) ([daa7d6d](https://github.com/benjamn/recast/commit/daa7d6d95ffbe59cf00ef6f3f1399b0effe80f74))
* **patcher:** don't print the word function in edited methods ([#1543](https://github.com/benjamn/recast/issues/1543)) ([1e6a16f](https://github.com/benjamn/recast/commit/1e6a16fbcd917bfccbc7fa46e7bf85f9791bef0c))
* **patcher:** print decorators once when a class gets exported ([#1591](https://github.com/benjamn/recast/issues/1591)) ([19001da](https://github.com/benjamn/recast/commit/19001dac1492445d3a01fd92c9e08bf622c69956))
* preserve Unicode identifier boundaries in printer output ([#1588](https://github.com/benjamn/recast/issues/1588)) ([23092ca](https://github.com/benjamn/recast/commit/23092ca66976c38605d1efcdcf7d558d5b9eb939))
* **printer:** keep non-breaking spaces and tabs in JSX text ([#1563](https://github.com/benjamn/recast/issues/1563)) ([ae698ed](https://github.com/benjamn/recast/commit/ae698ed3c690d5dd3624a6ee2c546a140767318f))
* **printer:** keep the semicolon of a replaced directive ([#1592](https://github.com/benjamn/recast/issues/1592)) ([83e1943](https://github.com/benjamn/recast/commit/83e1943092ab6fba65407726204ee4cebea65ab9))
* **printer:** keep the trailing comma in single-parameter generic arrows ([#1589](https://github.com/benjamn/recast/issues/1589)) ([6067d82](https://github.com/benjamn/recast/commit/6067d82536e226e5443b6eaaba62590d66ad2aa9))
* **printer:** print Flow enums and BigInt literal types ([#1567](https://github.com/benjamn/recast/issues/1567)) ([6956310](https://github.com/benjamn/recast/commit/6956310152fda9852439444dc1b1ab0b95115bde))
* **printer:** quote string values that match a literal's old source ([#1590](https://github.com/benjamn/recast/issues/1590)) ([64634b0](https://github.com/benjamn/recast/commit/64634b0aafdc3804128fba7016fc970b996a5ae6))

## [0.25.2](https://github.com/benjamn/recast/compare/v0.25.1...v0.25.2) (2026-12-27)


### Features

* **printer:** add a `blankLinesInObjects` option ([c15c28f](https://github.com/benjamn/recast/commit/c15c28fb95c03841c7d8c6eeae952a09c5580fb6))


### Bug Fixes

* **comments:** keep the comments of exported declarations ([#1558](https://github.com/benjamn/recast/issues/1558)) ([8f784e9](https://github.com/benjamn/recast/commit/8f784e922f604feec5f607f4354394304fdfada6))
* **parser:** correct Babel's locations of unnamed Flow parameters ([#1574](https://github.com/benjamn/recast/issues/1574)) ([467775a](https://github.com/benjamn/recast/commit/467775af0bb6ff247e50dd4cd0d570035fc2ef85))
* **parser:** keep the .loc of exported declarations ([#1580](https://github.com/benjamn/recast/issues/1580)) ([4f7238d](https://github.com/benjamn/recast/commit/4f7238d3090eb5ea4e946a5d07b70806ea61d803))
* **parser:** pass the sourceType option through to the parser ([#1581](https://github.com/benjamn/recast/issues/1581)) ([fd92c9c](https://github.com/benjamn/recast/commit/fd92c9c37fbe85d08becacc93a6df4f69ec3e2a7))
* **patcher:** add missing arguments to new expressions ([#1517](https://github.com/benjamn/recast/issues/1517)) ([8dd4423](https://github.com/benjamn/recast/commit/8dd442399407522ed8a23119a1c03b84cde150be))
* **printer:** count a tab as one character in source map columns ([#1545](https://github.com/benjamn/recast/issues/1545)) ([88b84a0](https://github.com/benjamn/recast/commit/88b84a04dd9c93672deb50f9ca49d398fd1b5525))
* **printer:** print Flow function types, methods and parentheses correctly ([#1573](https://github.com/benjamn/recast/issues/1573)) ([5a5643e](https://github.com/benjamn/recast/commit/5a5643e060df682b52bffdfc5ea28695e619266c))


### Performance Improvements

* speed up printing and parsing ([#1577](https://github.com/benjamn/recast/issues/1577)) ([ef32e77](https://github.com/benjamn/recast/commit/ef32e77850cbdc7452032afa6edd2d293d58a979))

## [0.25.1](https://github.com/benjamn/recast/compare/v0.25.0...v0.25.1) (2026-12-26)


### Bug Fixes

* **comments:** keep // comments out of the modifiers of class members ([#1559](https://github.com/benjamn/recast/issues/1559)) ([b7be689](https://github.com/benjamn/recast/commit/b7be6898bac6eb07dff0d67a202d699d546cef36))
* **printer:** add the missing semicolon of a clause before its comments ([#1546](https://github.com/benjamn/recast/issues/1546)) ([d782e33](https://github.com/benjamn/recast/commit/d782e333e034ec1fc8c87d272defe563c5a745d9))
* **printer:** keep parentheses around unnamed Flow function parameters ([#1564](https://github.com/benjamn/recast/issues/1564)) ([fbbfea6](https://github.com/benjamn/recast/commit/fbbfea6fe7c93842602d277274411e43a479fabf))
* **printer:** keep the parentheses of an object returned with as ([#1560](https://github.com/benjamn/recast/issues/1560)) ([99e28a5](https://github.com/benjamn/recast/commit/99e28a523ac78ff0a2b0aa24fe5cf21f5a53aa8c))
* **printer:** no trailing comma after a rest element in array patterns ([#1562](https://github.com/benjamn/recast/issues/1562)) ([87a3c1e](https://github.com/benjamn/recast/commit/87a3c1eed6b4be1fea15daa84f4abb1438117eaf))
* **printer:** parenthesize functions and classes that start an exported expression ([#1551](https://github.com/benjamn/recast/issues/1551)) ([559b70a](https://github.com/benjamn/recast/commit/559b70a627f3b07c9154120869fb9b8cf304bd1c))
* **printer:** parenthesize objects, functions and classes that start more expressions ([#1552](https://github.com/benjamn/recast/issues/1552)) ([526dc30](https://github.com/benjamn/recast/commit/526dc30471b6242fa974e3403b33757c09d746c6))
* **printer:** parenthesize yield arguments with leading comments ([#1553](https://github.com/benjamn/recast/issues/1553)) ([71f7679](https://github.com/benjamn/recast/commit/71f7679b8aca664da7a4cd340a247849d427f981))
* **printer:** print a semicolon after index signatures in classes ([#1565](https://github.com/benjamn/recast/issues/1565)) ([178bf5c](https://github.com/benjamn/recast/commit/178bf5cffd3b8786646990d643ce4a8490c5add1))
* **printer:** print Flow `declare export *` and `declare type` ([#1561](https://github.com/benjamn/recast/issues/1561)) ([55ba161](https://github.com/benjamn/recast/commit/55ba161d8f4f19e31cffac886bca2feedecf9a66))
* **printer:** print the body of do expressions ([#1542](https://github.com/benjamn/recast/issues/1542)) ([ad15ab3](https://github.com/benjamn/recast/commit/ad15ab3abebc6bc78e3b331514b1da53cacc624d))


### Performance Improvements

* cut the installed package size by 30% ([#1556](https://github.com/benjamn/recast/issues/1556)) ([be7ead8](https://github.com/benjamn/recast/commit/be7ead8f49cd7e0ca1531479425426e9ec62b9b2))

## [0.25.0](https://github.com/benjamn/recast/compare/v0.24.7...v0.25.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* **printer:** `print` and `prettyPrint` now use the most common line ending of the original source instead of `os.EOL`. Pass `lineTerminator: os.EOL` to keep the old behavior.
* ship ES2022 instead of ES5 ([#1528](https://github.com/benjamn/recast/issues/1528))
* `Options.inputSourceMap` no longer accepts a string in TypeScript. Pass the parsed source map object, e.g. `JSON.parse(map)`.

### Features

* ship ES2022 instead of ES5 ([#1528](https://github.com/benjamn/recast/issues/1528)) ([51f4914](https://github.com/benjamn/recast/commit/51f49145c9b71fa9f88aae5035aed9a0e3178ada))


### Bug Fixes

* accept a source map object for `inputSourceMap` ([#1532](https://github.com/benjamn/recast/issues/1532)) ([0e6d584](https://github.com/benjamn/recast/commit/0e6d58419587a03ee0364be63a8de22b5ee14a9c))
* **comments:** attach comments before parentheses to the node inside them ([#1534](https://github.com/benjamn/recast/issues/1534)) ([71d4b6d](https://github.com/benjamn/recast/commit/71d4b6d742d74ed320355e709a6000c5b8a894c2))
* **comments:** keep code after line comments in loop heads and type parameters ([#1550](https://github.com/benjamn/recast/issues/1550)) ([d01fec1](https://github.com/benjamn/recast/commit/d01fec117016a746989e34c0560ffea2d660f80d))
* keep tabs at the start of lines in template literals ([#1526](https://github.com/benjamn/recast/issues/1526)) ([94fdc3b](https://github.com/benjamn/recast/commit/94fdc3bd9103634e4b245f606efbeb48ca19d0cc))
* **printer:** drop parentheses around nodes moved into JSX ([#1544](https://github.com/benjamn/recast/issues/1544)) ([db74843](https://github.com/benjamn/recast/commit/db748437fd38cdc171d461a2bc27bf42ba6d629a))
* **printer:** keep blank lines after directives ([#1548](https://github.com/benjamn/recast/issues/1548)) ([dba9b48](https://github.com/benjamn/recast/commit/dba9b4893e71befad62cded609f273fa4d84755b))
* **printer:** keep blank lines between existing object properties ([#1547](https://github.com/benjamn/recast/issues/1547)) ([83f996c](https://github.com/benjamn/recast/commit/83f996cfeb902c2b12bf62c741eaf80da6c98216))
* **printer:** keep entities in JSX text and attributes ([#1502](https://github.com/benjamn/recast/issues/1502)) ([94b3eb8](https://github.com/benjamn/recast/commit/94b3eb89e3736b4cd84fcc29086b84bfe53e1c6c))
* **printer:** keep parentheses around commented arrow function parameters ([#1535](https://github.com/benjamn/recast/issues/1535)) ([b49226b](https://github.com/benjamn/recast/commit/b49226bd5ff228838bf5d058d9a29fd444054817))
* **printer:** keep parentheses that end an optional chain ([#1521](https://github.com/benjamn/recast/issues/1521)) ([fd22cbc](https://github.com/benjamn/recast/commit/fd22cbc9de808cd6637b8ba7fd83391eb5452a1a))
* **printer:** keep the braces of type imports without specifiers ([#1554](https://github.com/benjamn/recast/issues/1554)) ([dc4d7ff](https://github.com/benjamn/recast/commit/dc4d7ff7169b630daf22cba18cbd295832621c5a))
* **printer:** keep the dots in dotted namespace names ([#1536](https://github.com/benjamn/recast/issues/1536)) ([34dd597](https://github.com/benjamn/recast/commit/34dd5974ec51223adb5cf762589ee869bbdd8f33))
* **printer:** keep the indentation of edited block comments ([#1538](https://github.com/benjamn/recast/issues/1538)) ([5cf7c2d](https://github.com/benjamn/recast/commit/5cf7c2d66ed488403352870b8018fef77dcdb963))
* **printer:** keep the line endings of the original source ([#1523](https://github.com/benjamn/recast/issues/1523)) ([611c020](https://github.com/benjamn/recast/commit/611c02032248aec8f3b93a7a4b4027bbd8737178))
* **printer:** parenthesize thrown expressions with leading comments ([#1486](https://github.com/benjamn/recast/issues/1486)) ([df225ea](https://github.com/benjamn/recast/commit/df225ea902db93a1f3555fd9616e57c93744c244))
* **printer:** parenthesize TypeScript types that need it ([#1537](https://github.com/benjamn/recast/issues/1537)) ([f28f24b](https://github.com/benjamn/recast/commit/f28f24bc60d6e238adb0d0209e3eac8e07f12847))
* **printer:** use tabs for the first line of indented blocks ([#1539](https://github.com/benjamn/recast/issues/1539)) ([6b391a5](https://github.com/benjamn/recast/commit/6b391a55c56e7c9100bd6b6b74bbf27846754cc5))

## [0.24.7](https://github.com/benjamn/recast/compare/v0.24.6...v0.24.7) (2026-12-25)


### Bug Fixes

* **printer:** keep catch and finally out of a comment after try ([#1512](https://github.com/benjamn/recast/issues/1512)) ([e90931c](https://github.com/benjamn/recast/commit/e90931cbba2cba8fd1d78c33ccaae9908dff25bd))
* **printer:** keep source mappings and tabs in index signature parameters ([#1531](https://github.com/benjamn/recast/issues/1531)) ([68c3ee0](https://github.com/benjamn/recast/commit/68c3ee0f817b9e4c6b3d65d279d57ade75009703))
* **printer:** print Flow type arguments stored in `typeArguments` ([#1527](https://github.com/benjamn/recast/issues/1527)) ([1504e18](https://github.com/benjamn/recast/commit/1504e18ac4502f28d60dca927bf45978792f7969))

## [0.24.6](https://github.com/benjamn/recast/compare/v0.24.5...v0.24.6) (2026-12-24)


### Bug Fixes

* **comments:** keep comments inside empty parentheses ([#1510](https://github.com/benjamn/recast/issues/1510)) ([b5d81f4](https://github.com/benjamn/recast/commit/b5d81f4a97b7abad0d7894b3a7a3060f7396ef3e))
* **comments:** keep line comments out of the head of type declarations ([#1513](https://github.com/benjamn/recast/issues/1513)) ([b6c99d0](https://github.com/benjamn/recast/commit/b6c99d00fd1ba2aefbf95ec6d521e962144c3582))
* keep strings with line continuations when reindenting ([#1514](https://github.com/benjamn/recast/issues/1514)) ([a8176aa](https://github.com/benjamn/recast/commit/a8176aa00c8cae5b473549f2198a84c0235ef0f4))
* **parser:** use the tokens that Acorn reports through onToken ([#1515](https://github.com/benjamn/recast/issues/1515)) ([71d0add](https://github.com/benjamn/recast/commit/71d0addfe6f2e77a7be210e3ba0509226d89844d)), refs [#834](https://github.com/benjamn/recast/issues/834)
* **patcher:** don't fail when a comment next to a reprinted node was edited ([#1524](https://github.com/benjamn/recast/issues/1524)) ([57c2020](https://github.com/benjamn/recast/commit/57c202054f4cd24f2c2b8ce26c5a480b2db12887))
* **printer:** don't parenthesize await where a unary expression is allowed ([#1503](https://github.com/benjamn/recast/issues/1503)) ([ec393f1](https://github.com/benjamn/recast/commit/ec393f1fe9c57f7294d83e6e6689d541aeb1ba98))
* **printer:** keep comments in empty JSX expressions ([#1518](https://github.com/benjamn/recast/issues/1518)) ([4aed711](https://github.com/benjamn/recast/commit/4aed711398ca525b8ba737a4db8e72db55649130))
* **printer:** keep import attributes stored in `attributes` ([#1505](https://github.com/benjamn/recast/issues/1505)) ([bc07d52](https://github.com/benjamn/recast/commit/bc07d5204882a05ef1b5b7bf69be7745a40409dd))
* **printer:** keep statements from different places on separate lines ([#1522](https://github.com/benjamn/recast/issues/1522)) ([03682e9](https://github.com/benjamn/recast/commit/03682e92ed62f3fc750da83db47d26940c414f78))
* **printer:** keep the ! of definite variable declarations ([#1511](https://github.com/benjamn/recast/issues/1511)) ([1e61c94](https://github.com/benjamn/recast/commit/1e61c94599e6a9e0928a5a7f63522cc4475591f5))
* **printer:** keep the as clause of mapped types ([#1504](https://github.com/benjamn/recast/issues/1504)) ([3375d4e](https://github.com/benjamn/recast/commit/3375d4e019b4c8111ff7672ef7bf507d7e3d9f53))
* **printer:** keep the key of renamed shorthand properties ([#1516](https://github.com/benjamn/recast/issues/1516)) ([829bdfa](https://github.com/benjamn/recast/commit/829bdfa556de11c11bd8c1f9e272e5590e9fb7ca))
* **printer:** parenthesize arrow function parameters that need it ([#1508](https://github.com/benjamn/recast/issues/1508)) ([98100d0](https://github.com/benjamn/recast/commit/98100d0597e92998554068e7be16e4b635c91edf))
* **printer:** parenthesize unary expressions that are called ([#1520](https://github.com/benjamn/recast/issues/1520)) ([a89aeca](https://github.com/benjamn/recast/commit/a89aeca3a2f554bc3c659bbc39509766362a6a78))
* **printer:** print all modifiers of class members ([#1509](https://github.com/benjamn/recast/issues/1509)) ([cd3feb8](https://github.com/benjamn/recast/commit/cd3feb8883c7000162b7e70ad251105e07ca8b08))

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
