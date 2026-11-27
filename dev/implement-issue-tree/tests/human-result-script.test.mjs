// scripts/human-result.sh を偽 gh で実行する回帰テスト。本体は tests/lib/human-result-suite.mjs。利用できる bash の 1 つ目（macOS では /bin/bash 3.2）
import { availableBashes } from './lib/signed-output.mjs'
import { registerHumanResultTests } from './lib/human-result-suite.mjs'

registerHumanResultTests(availableBashes()[0])
