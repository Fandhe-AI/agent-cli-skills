// fetch-tree.sh の GraphQL 一括取得の回帰テスト（Issue #1081）。本体は tests/lib/fetch-tree-graphql-suite.mjs。1 つ目の bash（macOS は /bin/bash の 3.2）をここで登録する。
import { availableBashes } from './lib/signed-output.mjs'
import { registerFetchTreeGraphqlTests } from './lib/fetch-tree-graphql-suite.mjs'

registerFetchTreeGraphqlTests(availableBashes()[0])
