# 安全の規則

秘密情報・証拠の置き場・隔離・破壊的な操作・接続先の規則。生成するときも、保守するときも、検証スキルを実行するときも守る。

## 秘密情報

- 検証スキルと機能マップには、環境変数の**名前**だけを書き、値を書かない。`.env` 系ファイルの値を読み写さない。認証情報の既定値も書かない。
- 使い捨てのインスタンス用の認証情報が要るなら、その作り方（コマンド）と受け渡しの変数名だけを書く。
- 証拠（スクリーンショット・ログ・応答の本文）にトークンや個人情報が写り得る。残す前にマスクするか、写らない操作を選ぶ。

### 書き込む前の件数検査

生成・編集した内容を書き込む前に、追加する内容を一時ファイル（`mktemp` が返す、リポジトリの外のパス）へ書き、次の検査を通す。パターンは create-commit の Step 2 (a) と同じ ERE である。一致した行は出力せず、`grep -c` 相当の件数と終了コードだけで判定する。終了コード 2 以上は「検出なし」ではなく検査失敗として中止する（fail-closed）。検出側・除外側を既知のサンプルで自己テストしてから走らせる。

```bash
# 使い方: 検査したいファイルのパスを引数に渡す。パターンの変更はこの定義だけで行う。
RE_CREDFILE='((^|/)\.env(\..+)?$|(^|/)(id_rsa|id_ed25519)(\..+)?$|\.(pem|p12|pfx|key)$)'
RE_CREDFILE_OK='(\.(example|sample|template|pub)$)'
RE_HIGH='sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]+|AIza[0-9A-Za-z_-]{35}|BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY|eyJ[A-Za-z0-9_=-]{8,}\.eyJ[A-Za-z0-9_=-]{8,}\.[A-Za-z0-9_=-]{8,}|[a-zA-Z][a-zA-Z0-9+.-]*://[^[:space:]/@]+:[^[:space:]/@]+@'
RE_ASSIGN='(password|passwd|secret|client_secret|api_?key|[a-z_]*token|aws_secret_access_key|private_?key)[[:space:]]*[:=][[:space:]]*[^[:space:]]{8,}'
RE_ASSIGN_OK='\$\{|\$\(|%[A-Za-z_]+%|process\.env|os\.environ|ENV\[|getenv|<[A-Za-z_][A-Za-z0-9_-]*>|\*\*\*|REDACTED|redacted|CHANGEME|changeme|placeholder|PLACEHOLDER|dummy|DUMMY|xxxx|XXXX|example\.com|your[-_]?(password|secret|key|token)'

stop() { echo "検査失敗: ${1}。検出なしと扱わず原因を調査する。書き込みを中止する" >&2; exit 1; }

# 自己テスト（除外側は「実値が生き残ること」を先に確かめる）
{
  printf '+password: Hunter2Hunter2Hunter2\n' | grep -qiE "${RE_ASSIGN}" \
  && tok="notarealvalue""0123456789abcdef" \
  && printf '+GITHUB_TOKEN=%s\n' "${tok}" | grep -qiE "${RE_ASSIGN}" \
  && printf '+GITHUB_TOKEN=%s\n' "${tok}" | grep -vE "${RE_ASSIGN_OK}" | grep -q . \
  && printf '+db: postgres://u:p@h:5432/d\n' | grep -qE "${RE_HIGH}" \
  && printf '.env\n' | grep -E "${RE_CREDFILE}" | grep -vE "${RE_CREDFILE_OK}" | grep -q . \
  && [ -z "$(printf '.env.example\n' | grep -E "${RE_CREDFILE}" | grep -vE "${RE_CREDFILE_OK}")" ] \
  && printf '+password: Hunter2Hunter2Hunter2\n' | grep -vE "${RE_ASSIGN_OK}" | grep -q . \
  && [ -z "$(printf '+password: ${DB_PASSWORD}\n' | grep -vE "${RE_ASSIGN_OK}")" ]
} || stop "正規表現が機能していない"

TOTAL=0
for f in "$@"; do
  [ -f "${f}" ] || stop "ファイルが無い"
  rc=0; h=$(grep -cE "${RE_HIGH}" "${f}") || rc=$?
  [ "${rc}" -le 1 ] || stop "高信頼パターンの検査が異常終了"
  rc=0; m=$(grep -iE "${RE_ASSIGN}" "${f}") || rc=$?
  [ "${rc}" -le 1 ] || stop "代入形パターンの検査が異常終了"
  a=0
  if [ -n "${m}" ]; then
    rc=0; a=$(printf '%s\n' "${m}" | grep -vcE "${RE_ASSIGN_OK}") || rc=$?
    [ "${rc}" -le 1 ] || stop "除外側の検査が異常終了"
  fi
  TOTAL=$((TOTAL + h + a))
done
echo "秘密情報パターンの一致: ${TOTAL} 件"
[ "${TOTAL}" -eq 0 ] || { echo "一致があるため書き込みを中止する" >&2; exit 1; }
```

- 件数が 0 でも、書く内容を目視で確かめる。パターン照合は網羅的ではない。
- 一致が出たら書き込みを中止してユーザーに警告する。報告に一致した行や値を転載せず、件数・ファイル名・行番号だけを示す。

## 証拠の置き場

- 既定は作業ツリーの外。`mktemp -d` が返すディレクトリに置き、場所を報告する。
- リポジトリの中に置くのは、`git check-ignore` で git に無視されていることを確かめたパスだけ。無視されていないパスへは置かない（誤ってコミットされる）。
- 後片付けは証拠を消さない。後片付けの後に、証拠が名指しの場所にあることを確かめる。

## 隔離

- データディレクトリ・ポート・プロファイル・データベースを使い捨てにする。
- 他人のインスタンスや共有のインスタンスを操作しない。並べて動かせないなら、二重に操作せず止める。
- 起動したプロセスの PID を記録し、それだけを止める。プロセス名・ポート番号だけで止めない。
- 操作の対象は、自分が起動した localhost のインスタンスだけにする。本番の URL・外部の URL・内部ネットワークのアドレスを操作の対象にしない（SSRF の観点）。

## 破壊的な操作（既定で行わない）

対象: 本番や共有の環境への接続・DB の drop や reset・データの削除・デプロイ・外部への送信（メール・決済・Webhook 等）・push・ワークスペースの外への書き込み（証拠の置き場を除く）。

検証に必要になったら、次の安全上の確認で止める。この確認は、起動時の承認（「確認なしで」等）でも省けない。

> この会話の中でユーザーの明示の返答を得るまで `<コマンド>` を実行しない。起動時の「確認なしで」等は返答にならない。返答を得られない環境（非対話実行）では実行せず、止めて報告する。

## 起動できないとき

プロダクトコードを変えて起動させない。足りない資産を作らない。試した手順と結果を正確に報告して止める（`blocked`）。
