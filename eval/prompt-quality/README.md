# プロンプト品質データセット

このディレクトリは、Noulintのrule question（`src/review/rules.ts`）と評価方針（`src/review/state.ts`）の品質を、Noulint自身以外のコードで測るためのデータセットです。プロンプトを修正する前後で同じサンプルを評価し、結果を比べるために使います。

self-auditはTypeScriptの単一repositoryだけが対象で、しかもプロンプト調整の対象そのものです。そのため、汎用linterとしての品質はself-auditでは測れません。このデータセットはその不足を補います。

共通の質問と評価方針には、監査対象プロジェクトの関数名や固有の構成を前提として入れません。特定の言語の構文・型システム・用語にも依存させず、例が必要な場合はinterface・trait・protocolのように複数の言語の例を並べます。除外規定は、供給されたコードから適用を判断できる一般的な条件に限ります。self-auditの指摘を抑えるために例外を追加せず、変更前後のdev結果と報告modelを記録します。

## dev/testの運用ルール

サンプルは`dev`（プロンプト調整用）と`test`（最終確認用）に分かれています。

- **`test`はプロンプト修正の試行錯誤に使いません。** 修正案の比較、失敗例の分析、質問文の調整は、すべて`dev`だけで行います。
- `test`は、devで修正方針を確定した後の最終確認でだけ実行します。実行したら、日付・model・request数と集計結果を`docs/decision-provider-research.md`に記録します。
- `test`の個別サンプルの結果や本文を見て、プロンプトを直しません。`test`の結果が悪かった場合は、その傾向をdev側の新しいサンプルとして表現し、devで修正を検証します。
- `test`のサンプルを追加・変更した場合は、変更前後の結果を比較できなくなります。変更したことと理由を記録に残します。

## 構成

```text
eval/prompt-quality/
├── dataset.json              言語レジストリ
├── <language>/manifest.json  言語ごとのサンプル一覧
└── <language>/<split>/<rule>-<label>[-<n>]/<file>
```

`dataset.json`は、言語ID、許可する拡張子、manifestの位置を持ちます。

```json
{ "id": "rust", "extensions": [".rs"], "manifest": "rust/manifest.json" }
```

manifestの各サンプルは次のフィールドを持ちます。未知のフィールドはエラーです。

| フィールド | 内容 |
| --- | --- |
| `id` | データセット全体で一意なID（例: `rs-dev-f01-violation`） |
| `rule` | 対象rule ID（例: `F01_SHARED_MUTABLE_STATE`） |
| `label` | 期待ラベル。`violation`または`clean` |
| `language` | manifestの言語ID |
| `split` | `dev`または`test` |
| `files` | manifestのディレクトリからの相対パス |
| `rationale` | 判定根拠（1〜2文、320文字以内、1行） |
| `boundary` | `clean`サンプルだけに付ける任意のタグ。違反と誤認されやすい境界例の種類（例: `composition-root`、`finite-status-mapping`、`idiomatic-local-mutation`） |

各言語の各splitで、20 rule × 2ラベルのすべての組に1件以上のサンプルが必要です。現在は3言語 × 2 split × 20 rule × 2ラベルの各組に1件あり、F06だけは各組に2件あります。合計252件（各split 126件）です。2件目のディレクトリ名には`-2`を付けます（例: `dev/f06-clean-2/`）。devとtestは別のシナリオで、同じシナリオを3言語でそれぞれの言語らしく実装しています。シナリオを揃えているのは、言語別の結果を比べやすくするためです。

## ラベルの意味

- `violation`: 対象ruleの質問にYESと答えるべきコードです。違反の根拠がサンプル内に具体的にあります。
- `clean`: 対象ruleの質問にNOと答えるべきコードです。各言語の`clean` 42件のうち39件は、違反と誤認されやすい境界例です（必要で慣用的なmutation、composition root、有限のstatus mapping、契約で許された結果、空でも意味のある実装、環境を読むadapterなど）。境界例には`boundary`タグを付けています。

ラベルは対象ruleについてだけ付けます。ハーネスは本番と同じく20 ruleをまとめて評価しますが、採点するのは対象ruleだけです。他ruleの確率はJSONLに診断用として残しますが、集計には使いません。

## サンプル作成の規則

- Noulint自身のコードから派生させません。
- 1サンプルは小さく自己完結させます（合計6,000 bytes以内）。標準ライブラリ以外に依存しません。
- ファイル名と本文で、期待ラベルや対象ruleを示しません。`violation`、rule ID（`F01`など）、原則名（Liskovなど）を含むと、検証でエラーになります。違反を説明するコメントも書きません。ただし、契約（docstringなど）はコードの一部として書きます。
- 評価時に送るのは、ファイルのbasenameと本文だけです。ディレクトリ名、ID、ラベル、判定根拠は送りません。
- TypeScriptのサンプルは、このrepositoryの`tsc`とBiomeの対象です。Python・Rustのサンプルは、追加・変更時に次のように構文を確認します。

```sh
python3 -I -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' <file.py>
rustc --edition 2021 --crate-type lib --emit=metadata -A dead_code -o <一時ディレクトリ>/out.rmeta <file.rs>
```

## 言語の追加

1. `<language>/manifest.json`と`<language>/<split>/...`のサンプルを作ります。
2. `dataset.json`の`languages`に、ID・拡張子・manifestの位置を追加します。
3. `check`を実行し、全rule × 両ラベル × 両splitがそろっていることを確認します。

ハーネスのコードは変更しません。

## ハーネス

`scripts/eval-prompt-quality.ts`が実行入口です。

```sh
# オフライン検証（bun testにも含まれる）
bun --no-env-file scripts/eval-prompt-quality.ts check

# 送信なしの計画。ローカルstubが全requestに応答し、request数と本文byte数を数える
bun --no-env-file scripts/eval-prompt-quality.ts plan --split all

# 実API。providerと認証情報はCLIと同じ環境変数から読む
bun --no-env-file scripts/eval-prompt-quality.ts run --split dev --out <新しいファイル.jsonl>

# 集計
bun --no-env-file scripts/eval-prompt-quality.ts summarize --split dev <結果.jsonl>...
```

`run`はサンプルごとに次の処理をします。

1. 一時ディレクトリにcommitのないGit repositoryを作り、サンプルのファイルだけを置きます。
2. 公開API `runReview`を`source: "project"`で呼び、既定の20 ruleを監査します。監査core（snapshot、MECE検証、partition、aggregation、certificate）は通常の経路のままです。
3. certificateをrepository外の一時ファイルへ出力させ、`scripts/certificate-verification/verify.ts`で独立に検証します。その後、snapshotがサンプルのファイルだけを含み、20 ruleがちょうど1回ずつ集約されていることを確認します。
4. 対象ruleの確率と分類、model、request数、attempt、usage、prompt fingerprintを1行のJSONLとして追記します。一時ディレクトリは毎回削除します。

検証に失敗したサンプルや、providerがERRORを返したサンプルは`error`として記録し、正解率の分母に含めません。3件続けて`error`になった場合は、それ以上requestを送らずに停止します。

`--out`は既存のファイルを上書きしません。結果ファイルには、credential、Authorization header、provider応答の本文を保存しません。保存するのは、Noulintが検証済みcertificateから取り出した値、request本文のbyte数、Noulintの終了メッセージだけです。

結果は`eval/prompt-quality/results/`に置きます。このディレクトリは`.gitignore`の対象なので、Gitで追跡されず、self-auditにも含まれません。比較の基準にした結果は、ファイル名と集計値を`docs/decision-provider-research.md`に記録します。

実APIを呼ぶ`run`は、実行前に`plan`で予定request数と本文byte数を確認し、承認を得てから実行します。

### 集計の定義

閾値は`src/review/analysis.ts`の分類（PASS ≤ 0.3、UNCERTAIN 0.3超0.7未満、WARN ≥ 0.7、BLOCK ≥ 0.9）をそのまま使います。回答のあったサンプルは、次の4つのどれか1つに必ず入ります。

| 区分 | 条件 |
| --- | --- |
| 正解 | `violation`でWARN/BLOCK、または`clean`でPASS |
| UNCERTAIN | 0.3超0.7未満 |
| 誤検出 | `clean`でWARN/BLOCK |
| 見逃し | `violation`でPASS |

`summarize`は、全体・ラベル別・言語別・rule別に、正解率とUNCERTAIN率（回答数に対する割合）、誤検出数（回答のあった`clean`件数に対する数）、見逃し数（回答のあった`violation`件数に対する数）を出します。model、HTTP request数、usage合計、記録のprompt fingerprintも出します。

`summarize`は、次の場合に集計しません。

- 判定確率と分類・predictionが一致しない、provider/model名が空、usageが負値・非数値・安全な数値範囲外、またはusageの単位名が空の場合。出力に使う識別子やfingerprint、単位名に改行や制御文字がある記録も拒否します。
- usageまたはrequest body bytesの合計が安全な数値範囲を超える場合。集計表を出さず、終了コード1を返します。creditsなどの小数usageは引き続き扱えます。

- 記録のサンプルが現在のmanifestにない、または別splitのもの
- ラベルや本文が記録時から変わっている（`contentHash`の不一致）
- 同じサンプルの記録が複数ある
- 3種類のprompt fingerprintのどれかで、複数の値が混ざっている

記録のないサンプルは`missing`として表示します。`--allow-partial`がない限り、終了コードは1です。

### prompt fingerprint

各記録（schema `noulint-prompt-quality/v2`）は、3種類のprompt fingerprintを持ちます。各fingerprintは、下表のhashの対象の文面が変わると値が変わります。

| フィールド | hashの対象 | このデータセットでの判定精度の測定 |
| --- | --- | --- |
| `promptFingerprint` | project用の質問と、source以外のproject state（taskと評価方針） | 測る |
| `changePromptFingerprint` | change用の質問と、source以外の分割しない`git diff`レビューのstate | 測らない |
| `detailPromptFingerprint` | 固定の合成候補1件から、全20 ruleについてproject用・change用の両方で生成した詳細評価の質問と、source以外の分割しない詳細評価のstate | 測らない |

`promptFingerprint`の定義は変えていません。そのため、過去の記録と値を比べられます。

ハーネスがproviderへ送るのは、project modeのrule評価だけです。`src/review/rules.ts`のchange用の質問文（差分・ステージ済み差分のレビューで使う文面）と、`src/review/details/questions.ts`が作る詳細評価（`--details`）の質問は送りません。この2つの判定精度は、このデータセットでは測れません。`changePromptFingerprint`と`detailPromptFingerprint`は、記録がどの版の質問で実行されたかを識別するためだけに残します。詳細評価の質問は元ruleの質問とcriteriaを引用するため、rule questionを変えると`detailPromptFingerprint`も変わります。

次の要素は、どのfingerprintにも含まれません。partitionを使う場合に評価方針へ加わる文、`staged`レビューのtaskに入る名前、候補位置の作り方（`src/review/locations.ts`）です。

`noulint-prompt-quality/v1`の記録は、2026-10-17のTASK 5フォローアップより前に書かれた旧形式です。`promptFingerprint`だけを持ちます。`summarize`はv1の記録も読み、change用と詳細評価のfingerprintを`not recorded`と表示します。v1とv2の記録を1回の集計で混ぜると、`not recorded`も1つの値として数えるため、混在として集計を拒否します。

## self-auditとの関係

サンプルには意図的な違反が含まれます。Noulint repository rootの`.noulint/config.toml`の`exclude`配列に次のパスを追加すると、このディレクトリ全体を`noulint --project`のself-auditから除外できます。既存の除外項目は残してください。

```toml
exclude = ["eval/prompt-quality/"]
```

旧`.noulint.json`しかない場合は、ソースを送信する前にレビューが止まります。旧`exclude`の項目は上記のTOML配列へ移してください。

この設定はサンプル、manifest、dataset registry、このREADMEに適用されます。評価ハーネスは各サンプルを一時Git repositoryへコピーして、公開API `runReview`（`source: "project"`）と独立certificate verifierを実行します。一時repositoryには親repositoryの`.noulint/config.toml`をコピーしないため、設定による除外は評価対象へ影響しません。ハーネス実装`scripts/eval-prompt-quality.ts`はself-auditの対象に残ります。
