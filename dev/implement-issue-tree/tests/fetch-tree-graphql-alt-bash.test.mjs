// tests/fetch-tree-graphql.test.mjs の 2 つ目以降の bash 版（Issue #1081）。bash が 1 つだけの環境では何も登録しない。
import { availableBashes } from './lib/signed-output.mjs'
import { registerFetchTreeGraphqlTests } from './lib/fetch-tree-graphql-suite.mjs'

for (const bash of availableBashes().slice(1)) registerFetchTreeGraphqlTests(bash)
