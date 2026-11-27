// human-result.sh の 2 つ目以降の bash 版
import { availableBashes } from './lib/signed-output.mjs'
import { registerHumanResultTests } from './lib/human-result-suite.mjs'

for (const bash of availableBashes().slice(1)) registerHumanResultTests(bash)
