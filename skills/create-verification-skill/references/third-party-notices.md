# 第三者の表示

`SKILL.md` と `references/` の手順は、cursor/plugins（https://github.com/cursor/plugins）の pstack にある次のスキルを、日本語へ翻訳し改変したものである（commit `6e5454d3122958dd6a90e7299668a37cf2440ec3` に固定）。

- `pstack/skills/create-verification-skill/SKILL.md`
- `pstack/skills/maintain-verification-skill/SKILL.md`
- `pstack/skills/create-verification-skill/references/feature-map-example/`（`README.md`・`create-note.md`・`search.md`）

主な改変は次のとおり。

- 翻訳。ツール固有の記述（`.cursor/skills/` への配置、サブエージェントの固有名）を除き、6 ツール中立に書き直した。
- 配置規則と安全規則（秘密情報の件数検査・破壊的操作の既定の禁止・証拠の置き場・接続先の制限）を追加した。
- 「起動しない checkout は先に直す」「足りない資産を作る」を、プロダクトコードを変えないため、正確に報告して止める手順に置き換えた。
- 保守で自動的に PR を作る流れを除き、変更はファイルの編集までにした。
- プロジェクトの種類別の既定の確かめ方（`project-*.md`）を追加した。

MIT License

Copyright (c) 2026 Lauren Tan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
