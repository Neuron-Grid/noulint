# System One providerの実装状態と検証記録

コードの現在の配置と依存境界は[provider設計](decision-providers.md)を参照してください。日付付きの記録にある`src/review/`の内部パスは、その測定時点の配置です。監査ロジックは`src/audit/`、実行は`src/engine/`、外部I/Oは`src/adapters/`と`src/git/`、表示は`src/reporting/`が所有します。

この文書は現在の実装状態と過去の作業履歴を分けて記録します。更新日: 2026-10-24。現行仕様は[provider設計](decision-providers.md)、根拠とreadinessは[研究記録](decision-provider-research.md)を参照してください。built-in ruleはdefinition version 3で`source-partitions`を使います。各partition内で評価した結果の最大値をobligationの結果にします。certificateと表示には`partition-local`の評価範囲を記録し、partitionをまたぐ関係を評価した証明にはしません。Jevのrequest capsは`null`で、24,000 bytesはpartition配送の目安であり、Jevのadmission上限ではありません。旧partition self-auditのcertificateは当時の契約に対する履歴で、現行仕様の証明には使えません。2026-10-10・11の実行結果は日付付きの履歴です。

現行実装はcanonical `SystemOneProvider`境界を使い、全providerでSource、Rule、Question、AuditObligation、ContextPlan、Evaluation、Aggregation、Certificateを検証します。欠落や不明はERRORです。built-in 20 ruleのdefinition versionは3で、`source-partitions`を標準とします。各partitionの最大値を集約し、評価範囲は`partition-local`と明示します。partitionをまたぐ意味的な関係は保証しません。派生detail questionは親ruleのpolicyを継承し、質問anchorを使う場合はそのanchorも継承・検証します。Jevのrequest capsは`null`のままです。24,000 bytesはpartition配送の目安で、admission reject capではありません。provider送信とregression検証の実行結果は、確認後に研究記録へ追記します。

下の初期工程と日付別記録は、その時点の計画・実装・実測を保存した履歴です。古い`jev-latest`、partition、Clef calibration、実API結果の記述を現行仕様へ適用しないでください。現行のpending項目は本書末尾を参照してください。

## 工程の依存関係

| ID | 工程 | 依存 | 現在の状態 |
| --- | --- | --- | --- |
| P0 | Capabilityとadmission予算 | なし | Clef系のローカルadmission上限とJevのresponse上限を実装。Jevのrequest capsは`null`。24,000 bytesはpartition配送の目安で、admission reject capではない。限定adapter API evidenceを記録。Hosted service limitの保証はない |
| P1 | Canonical System One境界 | なし | provider、model、binding、strict response validationを実装。current regression suiteは435 passed、5 skipped、0 failed |
| P2 | Provider adapter | P0、P1 | Jev `1.13.0`とClef/Clef-flash bindingを実装。Clefはopt-in。通常経路に校正probeなし。限定API conformanceを記録。full audit evidenceはpending |
| P3 | CLIと監査workflow | P1、P2 | immutable snapshot、ContextPlan、obligation集約、certificateを接続。built-in ruleはdefinition version 3の`source-partitions`を使い、partitionごとの最大値を集約する。certificateと表示に`partition-local`範囲を示し、partitionをまたぐ関係は保証しない。派生detailは親policyとquestion anchorsを継承する |
| P4 | 検証と文書 | P3 | R01〜R04の修正を反映。対象回帰、型互換、Biome/CI、self-auditの検証結果は未記録であり、完了後に本書末尾へ追加する |

```mermaid
flowchart TD
    P0[Clef仕様・対応範囲の確認] --> P2[Clef RESTアダプター]
    P1[共通契約・TypeSafe移行] --> P2
    P2 --> P3[CLI・公開API・ワークフロー接続]
    P1 --> P3
    P3 --> P4[回帰・文書・配布・品質確認]
```

並列化するならP0の調査とP1の実装に限り、同じファイルを同時編集しません。アダプターを追加するためだけにファイルを分割したり、汎用プラグイン基盤を作ったりする必要はありません。

## P0: 応答形式と入力上限の方針を確定する

以下は初期計画の履歴です。現在は正式なservice-side guaranteeや正確な事前予算を必須にせず、[実行時検証](decision-providers.md)を適用します。

### 作業

1. 調査記録の公式モデル・スキーマ・REST・エラー資料を読み直す。
2. アカウントと認証情報が利用可能なら、許可された無害なテキスト・数問だけで実応答を確認する。リポジトリ本体のコードを送らず、キーを保存しない。
3. 成功の封筒、bodyと返却モデル名、エラーコード、必要な権限を記録する。取得できなければ未確認と書く。
4. `state`と全質問、詳細候補、シリアライズ・プロンプトの追加分を考慮し、切り詰めの防止・検出または対応範囲の制限を決める。
5. 手動確認結果と、採用案・未確認事項を調査記録とこの計画へ追記する。

認証付き推論は外部送信と料金が伴います。認証情報・実行許可がなければ呼ばず、P1やfixtureに基づく作業を進めます。未実行を成功扱いしません。

Clefの実応答が未確認なら、オフライン実装・試験の完了と、接続の動作検証済みを区別します。動作検証済みのClef対応としては受入・公開しません。未検証の限定対応として受け入れる場合は、未確認の応答・権限と安全な入力範囲を示し、ユーザーの明示確認を別途得ます。限定対応でも、切り詰めや不完全回答を黙って成功扱いすることは認めません。

### 完了条件と公開前の停止条件

- URLのモデル名とbodyの短いモデル名の対応が確定している。
- 実測fixtureと公式スキーマに基づく合成fixtureを区別している。
- 入力上限を超えたとき、全文を評価したような`PASS`を返さない方針と検証方法を記録している。
- 文字数・バイト数の制限だけで厳密なトークン保証を主張していない。

切り詰めに対する安全性が確認できなければ、Clefの大規模`--project`を完全対応として公開しません。差分や詳細にも同じ問題があるため、単にプロジェクトモードを止めれば安全と決めつけません。対応範囲を狭める場合はユーザーに根拠と影響を説明し、範囲外は明示的な`ERROR`にします。接続の試験成功だけでP0の完全性確認を完了扱いしないでください。

## P1: TypeSafeを共通契約へ移す

### 作業

1. 既存の`ReviewResult`を使い、SDK非依存のNoul質問型、判断入力、非同期操作、正規化したエラー境界を用意する。
2. `rules.ts`と`details.ts`の質問を自前のデータへ移す。質問の文言、criteria、評価方針を変えない。
3. SDK生成・呼び出し・SDKエラー解釈をTypeSafeアダプターへ集める。SDKの再試行、タイムアウト、ログ無効化、安全なfetchを維持する。
4. 通常・詳細に共通の回答検証を適用する。現在の`validateDetailResponse`のガードを再利用し、ID・型・確率・model・usageを検証する。
5. 完全な正常fixtureに更新し、不完全応答を失敗ケースとしてテストする。

TypeSafeの`max_tokens_exceeded`は、現在のHTTP `400`と`detail.error_type`の一致をアダプターで判定します。本体へはプロバイダー非依存の入力上限エラーを渡します。SDKクラスの`instanceof`を通常・詳細ワークフローに残しません。

### 完了条件

- TypeSafeとTypeSafe互換カスタムURLの要求内容・基本動作を維持する。
- 本体の質問生成、詳細、共通型、上限判定がSDKに直接依存しない。
- 正規化後の`ReviewResult`にwire形式の`type`がなくても詳細が動く。
- 回答欠落・未要求ID・不正な確率・model/usage不正を、通常と詳細で制御された失敗にする。

チェック: `test/review-request.test.ts`、`test/review-request-payload.test.ts`、`test/review-detail-requests.test.ts`、`test/review-request-partitions.test.ts`と型検査。

## P2: ClefだけRESTで実装する

### 作業

1. `clef` / `clef-flash`の設定から、固定CloudflareホストのURLとbodyを組み立てる。アカウントIDはAPI仕様に沿って検証し、パスへの任意文字列注入を防ぐ。
2. 内部IDから`q0`等のwire IDへの対応表を作る。回答のwire IDを完全一致で検証してから内部IDへ戻す。
3. HTTP状態、成功・失敗の封筒、JSONを確認し、共通回答検証へ渡す。元の要求IDは保持する。
4. P0で決めた入力予算、質問数上限、タイムアウト、リダイレクト拒否、上限付き再試行を適用する。
5. HTTP境界を注入した契約テストを書く。固定raw応答と独立した期待値で変換結果と失敗を検証する。

タイムアウトはレスポンスbodyの読み取りまで含めて制限します。通常評価ではHTTP 200以外のstatus、timeout、不正なHTTP 200応答、接続段階のDNS・到達不可・拒否接続以外の例外を、初回を含め最大4 attemptまで同一requestで再試行します。DNS解決失敗、ネットワーク到達不可、接続拒否では再試行しません。失敗が確定した後は通常評価の後続requestと詳細監査の後続batchを停止し、未送信として記録します。各attemptの結果とusageを保持します。待ち時間は初期100 ms、倍率2、`Retry-After`の適用と1秒上限を維持します。通常評価の各attempt deadlineはbinding設定を使います（TypeSafe 30秒、Clef/Clef-flash 120秒）。旧TypeSafe SDK evaluator、conformance、診断の固有挙動はこの通常評価契約の対象外です。

`413`はbodyサイズ超過です。context上限と同一扱いしません。縮小が有効と確認できた失敗だけを、上限エラーとしてワークフローへ渡します。

### 完了条件

ClefとFlashのURL/body、Bearer認証、封筒、ID往復、Noul値、model/usage、失敗の正規化をテストで確認する。質問数の上限超過は送信前に拒否する。生の応答や要求内容に含まれるキー・コードをエラー表示へ流さない。

追加テスト名の候補: `test/decision-providers.test.ts`。実装時に最小の責務単位で配置を決めてください。

## P3: 設定と既存ワークフローを接続する

以下の環境変数案は2026-10-08に採用しました。TypeSafeモデルの固定解除案は採用していません。

### 設定案

| 環境変数 | 提案 |
| --- | --- |
| `NOULINT_PROVIDER` | `typesafe` / `cloudflare`。省略時はTypeSafe。空・未知値は設定エラー。 |
| `TYPESAFE_API_KEY` | 既定TypeSafe接続。現行動作を維持する。 |
| `NOULINT_API_URL`、`NOULINT_API_KEY` | TypeSafe互換カスタム接続。既存の組み合わせ・HTTPS条件を維持する。 |
| `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN` | 選択中のCloudflare接続に必要な値。別サービスのキーを代用しない。 |
| `NOULINT_CLOUDFLARE_MODEL` | `clef` / `clef-flash`。省略時は`clef`。 |

TypeSafeモデルの固定解除は必須ではありません。必要なら`NOULINT_TYPESAFE_MODEL`を追加し、既定`jev-latest`とモデル制約・試験方法を文書化します。

### 作業と完了条件

1. provider別の判別可能な設定を既存resolverと型へ接続する。選択していないサービスのキーを要求しない。両キーが環境にあっても自動選択しない。
2. Cloudflare選択とTypeSafeカスタムURL設定の併用をエラーにする。不正な形式は通常レビュー開始時に検証し、未設定の必須認証・アカウント情報は送信が必要な段階で確認する。
3. `--help` / `--version`は設定解決より先に成功し、レビュー対象なしでは認証なし・HTTPなしで成功する。秘密をエラーメッセージへ含めない。
4. 公開`ReviewOptions`へプロバイダー別オプションを接続する。既存`apiKey` / `apiUrl`はTypeSafeとして維持し、新旧指定の競合は明示的に拒否する。必要な型だけをnamed exportする。
5. プロジェクト分割と詳細バッチ分割を、正規化した上限エラーとP0の方針へ接続して試験する。

`splitProjectInput`はまず再利用します。局所的な入力予算超過なら、トークン上限と誤認させないメッセージを使います。単独過大ファイル、1問でも過大な詳細、未完了区分は`ERROR`にし、元の判定・取得済み結果を保ちます。

チェック: 設定・CLIテスト、`test/review-request-details.test.ts`、`test/review-request-partitions.test.ts`、`test/cli-details.test.ts`。新しい認証変数は`test/cli-test-helpers.ts`の隔離・復元対象にも加えます。

## P4: 回帰・文書・配布・モデル品質を確認する

### 必須のチェック

1. 関連テスト、型検査、全テスト、現在のホスト向けビルドを実行する。バイナリの`--help`と`--version`を認証不要で確認する。
2. 設定、送信先、認証、回答欠落、ID復元、入力上限、詳細失敗、未完了優先、秘密情報非表示を利用者から見える挙動で確認する。
3. `README.md`と`README-ja.md`の設定、分割、詳細、プライバシー、対応範囲を更新する。この概要を実装後の内部仕様へ更新し、調査記録・計画からリンクする。
4. 代表的な変更例を両モデルで評価し、誤検出・見逃し・確率分布を比較する。実測できなければ閾値の同等性を主張しない。
5. 実行したコマンドと結果、未実行の確認、採用した設定・上限方針・制限を記録し、完了範囲を報告する。

通常のCIは合成・固定fixtureを使い、有料APIを必須にしません。実モデルの回答確率は一致するとは限らず、ライブ試験で同じ数値を期待しません。API契約とモデル品質を別々に検証します。

P4の受入判断では、実APIで確認した接続範囲を示します。未実行ならオフライン実装の結果として報告し、P0に記した未検証の限定対応の確認条件を適用します。実API確認と入力完全性の確認は、それぞれ独立して必要です。

### 予定する検証コマンド

プロジェクトルートで実行します。追加テストがある場合は、作成した実際のパスを対象に先行実行してください。以下は記録作業では実行していません。

```sh
bun --no-env-file test test/review-request.test.ts test/review-request-payload.test.ts test/review-detail-requests.test.ts test/review-request-partitions.test.ts
bun --no-env-file run typecheck
bun --no-env-file test
bun --no-env-file run build
```

ビルドに成功したら、`scripts/build.ts`の実際の出力パスで`--help`と`--version`を試します。クロスコンパイルだけで他OSの実行確認済みとはしません。署名・公開・コミット・新規ブランチ作成はこの依頼に含めません。

## 変更候補を現行ファイルに照合する

### 既存コード

| ファイル | 責務・利用する部品 |
| --- | --- |
| `src/config/api-config.ts`、`src/config/model.ts` | `resolveApiConfig`、`resolveApiUrl`、接続option型。 |
| `src/cli/cli.ts`、`src/cli/options.ts` | `main`、`HELP`、設定の引き渡し。 |
| `src/audit/questions.ts`、`src/audit/rules.ts`、`src/audit/state.ts` | 質問、rule、監査stateの定義と生成。 |
| `src/audit/mece.ts`、`src/engine/request.ts`、`src/engine/execute.ts` | MECE planの検証、provider port経由のrequest実行、評価収集。 |
| `src/adapters/source.ts`、`src/adapters/source/audit-snapshot.ts`、`src/audit/snapshot.ts` | source収集、完全snapshot、再検証。 |
| `src/review/review.ts`、`src/review/request.ts`、`src/review/prepare.ts` | 認証確認、監査workflow、certificate公開前の完了処理。 |
| `src/reporting/`、`src/cli/` | 判定の表示形式、終了コード、CLI引数。 |
| `src/type/` | 既存型pathから所有moduleへのnamed re-export。 |

監査型は所有moduleからimportし、互換性が必要な型は`src/type/`から再exportします。partitioningは`src/audit/partition.ts`、判定閾値は`src/audit/verdict.ts`が所有します。公開APIは`src/index.ts`です。

### 追加ファイルとテストfixture

Provider adapterは`src/adapters/providers/`、共通System One契約と回答検証は`src/audit/system-one/`、provider portは`src/engine/ports/`にあります。新providerの追加時は、既存registry、catalog、shared conformance testsを使います。

| 既存テスト | 更新時の注意 |
| --- | --- |
| `test/review-request.test.ts`、`review-request-payload.test.ts` | 正常fixtureの`TEST_RULE`1件を、要求全IDの正常回答へ直す。 |
| `test/review-request-partitions.test.ts`、`review-request-details.test.ts` | 正常・baselineの部分回答fixtureを更新し、選択や未完了の試験意図を維持する。 |
| `test/review-detail-requests.test.ts` | ID不一致、非Noul、範囲外・非有限確率の既存試験を活用する。不正確率fixtureにも有効なmodel/usageを入れ、別理由で失敗させない。 |
| `test/cli-details.test.ts` | TypeSafe側の既存`:c1`契約を維持し、Clefのwire IDと内部表示IDを混同しない。 |
| `test/release.test.ts` | dotenv等のautoload無効化とビルド契約を維持する。不要なビルド設定変更をしない。 |

HTTPだけを差し替え、アダプター・検証関数そのものをmockしません。期待値は固定データから独立に定め、snapshotだけ、mockが呼ばれたことだけを完了条件にしません。

## 完了の判定

TypeSafeの既存利用を保ち、Clefを選んだ要求が検証済み内部回答へ変換され、範囲外・不完全・失敗を黙って合格にしないことが必須です。公開前にP0の安全条件を満たすか、ユーザーが確認した明示的な対応範囲制限を設けます。未確認事項を書くだけで危険な成功経路を残さないでください。

記録時には`src/config/api-config.ts:1`に`apikexport`という既存構文エラーを確認しました。実装開始時の作業ツリーと診断を再確認し、由来を推測して変更を戻さないでください。この記録作業では修正していません。

## 2026-10-07 実装進捗

### P0: 調査済み、完了条件は未達

公式資料を再確認しても、Clefの自動切り詰めを防止・検出する契約や、全質問・サービス側プロンプト込みの正確な事前token予算を確認できませんでした。詳細は[調査追記](decision-provider-research.md#2026-10-07-p0再確認とp1の採用判断)を参照してください。

認証情報は未設定でした。実APIは呼ばず、無害な入力による応答、最小権限、モデル品質も未実測です。接続成功と入力完全性をいずれも未確認として扱います。バイト上限を仮定してClefのPASSを許可する実装はしていません。

次の対応範囲案はユーザー確認待ちです。Clefの明示選択、REST、ID復元は固定fixtureで実装・試験しますが、根拠が得られるまで送信対象のあるClefレビューを全モードで送信前ERRORにします。送信対象なしの認証・HTTP不要という契約は維持します。この案はまだ採用・実装していません。P2、P3には進んでいません。

### P1: 共通境界とTypeSafe移行

| 採用項目 | 実装 |
| --- | --- |
| 共通契約 | `src/type/review/request.ts`の`DecisionInput`、`EvaluateDecision`、自前のNoul質問・Fetch型。既存`ReviewResult`を再利用。 |
| 応答検証 | `src/review/decision.ts`。ID完全一致、wire type、有限確率、model、非負の安全な整数のusage。欠落補完なし。 |
| TypeSafe | `src/review/providers/typesafe.ts`だけがSDKに依存。`jev-latest`、URL検証、redirect拒否、log off、SDK既定再試行を維持。 |
| 分割・詳細 | SDK例外を`InputLimitError`に変換。詳細のwire検証を境界へ移し、内部回答はtypeなし。質問文・criteria・閾値・分割方法は維持。 |
| 公開互換性 | `ReviewOptions`の旧オプションは変更なし。通常応答も完全一致が必須になり、部分回答を返すカスタム接続はERRORになる。 |

`test/review-test-helpers.ts`に、productionの質問一覧から独立した20問の合成fixtureを置きました。既存の部分回答による正常fixtureを更新し、部分回答はCLI・公開API・分割で失敗するケースとして残しています。HTTP境界以外のアダプター・検証関数はmockしていません。

新規依存・Cloudflare SDK・Workers・デプロイ・コミット・ブランチ作成はありません。`.gitignore`の既存変更を保持し、READMEの既存変更にP1の事実を追記しました。

`api-config.ts`のエディタbufferには`apikexport`と構文エラーが残る一方、ディスク・HEADの先頭行は正常でした。由来は判断せず、当該ファイルは編集していません。以下のコマンド結果はディスク上の内容に対するものです。

### 検証経過

- 変更前の`bun --no-env-file run typecheck`: 成功。ただし上記エディタ診断は残存。
- P1の先行8ファイル: 初回80成功・2失敗。追加テストで同期専用の一時リポジトリヘルパーを非同期に使った点と、SDKが不正JSONを文字列で返す挙動への期待値を修正。
- 同じ8ファイルの再実行: **82成功・失敗なし**。対象は`decision-providers`、`review-request`、`review-request-payload`、`review-detail-requests`、`review-request-partitions`、`review-request-details`、`cli-details`、`review`の各`.test.ts`。
- P1変更後の`bun --no-env-file run typecheck`: 成功。
- 読み取り専用の独立レビュー: P1内に具体的な不具合・契約漏れの指摘なし。Clefの完了判定ではありません。

### P1時点の全体検証結果

Bunは`1.4.2`、実行ホストは`linux-arm64`でした。

| 実行内容 | 結果 |
| --- | --- |
| `bun --no-env-file run typecheck` | 成功。ディスク上のソースに対する結果。 |
| `bun --no-env-file test` | 198成功、5スキップ、失敗なし。203件・19ファイル。スキップはPowerShell/Windows固有の試験。 |
| `bun --no-env-file run build` | 成功。`dist/noulint-linux-arm64`を生成。 |
| ホストバイナリの`--help`と`--version` | 両方とも終了コード0。versionは`noulint 0.1.0`。 |
| `git diff --check` | 成功。 |

バイナリ確認では`env -u`でTypeSafe・カスタムキー・Cloudflare認証を除き、`NOULINT_API_URL=http://invalid.example`を設定しました。help/versionが認証や設定解決を要求しないことを確認しています。ほかのOS向けバイナリはビルド・実行していません。

エディタ診断は`api-config.ts:1`の既存構文エラーだけが残っています。ディスクの検証成功をもって、このbufferの問題を解消済みとは扱いません。

SDK importがproductionではTypeSafeアダプターだけに存在することも確認しました。調査用の`rg`コマンドは環境にないため失敗し、その確認はファイルツールへ切り替えました。

**P4全体の受入は未完了です。** Clefの限定対応への承認、P2/P3実装、認証付き実API試験、入力完全性の確認、モデル品質比較は残っています。上の成功はP1のオフライン実装に対するものです。

### 追加指示: 請求なしの実API試験

2026-10-07、ユーザーからテスト用envを用意する旨と、無料枠内でClefを試験・修正する指示を受けました。必要なのは`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、対象アカウントがWorkers Freeであることの確認です。環境変数は再確認時も未設定で、推論APIは呼んでいません。

料金表によるFreeの10,000 Neurons/日と超過時エラーを利用し、PaidアカウントやAI Gatewayのクレジット課金経路では実行しません。初回試験は短い無害なテキスト・Noul最大2問でFlashとClefを各1回、合計最大2 POSTとし、自動再試行・並列送信をしません。枠不足や失敗なら停止し、巨大入力・失敗応答の試験はfixtureで行います。

料金の根拠、認証準備、実施条件は[調査記録の追記](decision-provider-research.md#2026-10-07-無料枠内の実api試験に向けた準備)を参照してください。環境準備後にP0の実応答確認を進めます。この許可を、切り詰めによる不完全PASSや未検証の限定対応への承認と解釈しません。

## 2026-10-08 限定実装と検証

### P0の停止条件を維持

`.env`の2変数は手動診断時だけメモリへ明示的に読みました。値の表示・保存はありません。認証付きGETの契約照会が`403/10000`で拒否されたため、Workers Freeを確認できていません。推論POSTは0回で、実応答・推論権限の確認は未実施です。

Hosted RESTは長いstateを自動で切り詰めます。公開モデル実装も質問・プロンプト分の予算を差し引いた上でstateを切り詰め、usageはその後の入力長を返します。Hosted側の設定との一致や、切り詰め拒否・検出の契約は確認できませんでした。詳細は[追加調査](decision-provider-research.md#2026-10-08-実装再開時の確認)を参照してください。

P0の完了条件を満たさないため、P2/P3は安全停止を維持する準備実装に限定しました。通常のClefレビューを有効にしたり、未検証の限定対応を完成品として受け入れたことにはしません。

### P2/P3で実装した範囲

| 項目 | 採用内容 |
| --- | --- |
| REST | `src/review/providers/cloudflare-clef.ts`の内部`createClefProbe`。固定Cloudflare HTTPS URL、短いbody model、Bearer、封筒検証。 |
| ID・回答 | `q0`等の一対一対応表。wireの完全一致・共通検証後に内部IDへ復元。内部にtype・confidenceを持ち込まない。 |
| 制限 | 診断body最大16 KiB、1〜64問、body読み取り込み10秒、redirect拒否、再試行0回。バイト上限をtoken・完全性・料金保証にしない。 |
| レビュー | `evaluateClefReview`は常に送信前エラー。差分・プロジェクト・分割・詳細も対象。空の対象は既存どおり認証・HTTP不要。 |
| 設定 | 提案した環境変数を採用。公開`provider`判別unionを追加。旧TypeSafeオプションとの混在を拒否し、未選択の認証を使わない。 |

`429/3036`は無料枠消費、`429/3040`は一時容量不足として別メッセージにします。どちらも再試行しません。`413`はトークン分割を起動せず、未知の失敗も固定メッセージへ変換します。TypeSafe SDK既定の再試行に共通の再試行は重ねていません。

`api-config.ts`のディスク先頭にも`apikexport`があったため、設定拡張の編集で構文を修正しました。由来を断定せず、ほかの既存変更は戻していません。新規依存・デプロイ・公開・コミット・新規ブランチはありません。

### 回帰試験と修正履歴

- 統合途中の型検査は、PASS戻り値とmodelの文字列リテラル拡大で失敗しました。`satisfies`による契約確認で修正し、再実行は成功しました。
- Clef/TypeSafe契約試験の初回は60成功・1失敗でした。`result`欠落を回答エラーでなく封筒エラーとして拒否する実装に、テスト期待値を合わせました。
- 追加回帰`test/provider-selection.test.ts`は16成功。モデル・ID・キーの設定失敗、旧公開API、新旧競合、選択先、無対象、分割、詳細、dotenv無効化を確認しました。その後の型検査で期待値オブジェクトのリテラル拡大による2エラーが出たため、`as const`で修正しました。環境変数を読まない公開APIの試験も、fixture値を実際に設定・復元する形で補強しました。
- 関連10ファイルの再実行は**127成功・0失敗、973 assertions**でした。HTTPだけを差し替え、fixtureは実測応答と称していません。
- 独立した静的レビューでは、CLI・`runReview`・TypeSafe互換経路に追加の具体的不具合は指摘されませんでした。内部診断関数は直接import可能であるため、セキュリティ境界や公開レビュー機能とは説明しません。

関連テストの実行コマンド:

```sh
bun --no-env-file test test/cloudflare-clef.test.ts test/decision-providers.test.ts test/provider-selection.test.ts test/review-request.test.ts test/review-request-payload.test.ts test/review-detail-requests.test.ts test/review-request-partitions.test.ts test/review-request-details.test.ts test/cli-details.test.ts test/review.test.ts
```

### 最終確認

Bun `1.4.2`、実行ホスト`linux-arm64`で確認しました。全コマンドは認証付き推論を行いません。

| 実行内容 | 結果 |
| --- | --- |
| 上記の関連10ファイル | 127成功、0失敗、973 assertions。 |
| `bun --no-env-file run typecheck` | 最終再実行成功。 |
| `bun --no-env-file test` | **243成功、5スキップ、0失敗**。21ファイル、248件、1615 assertions。 |
| `bun --no-env-file run build` | 成功。`dist/noulint-linux-arm64`を生成。 |
| ホストバイナリ`--help` / `--version` | ともに終了コード0。versionは`noulint 0.1.0`。 |
| `git --no-pager diff --check` | 成功。 |
| エディタ診断 | 最終確認でエラー・警告なし。`apikexport`診断も残っていない。 |

5件のスキップはWindows/PowerShell固有試験です。他OSバイナリのビルド・実行はしていません。全テストは固定fixtureであり、モデル品質の確認ではありません。

バイナリ確認では`env -u`で`TYPESAFE_API_KEY`・`NOULINT_API_KEY`・Cloudflareの認証2変数を除き、`NOULINT_PROVIDER=invalid`、`NOULINT_API_URL=http://invalid.example`、`NOULINT_CLOUDFLARE_MODEL=invalid`を渡しました。認証や正しい接続設定なしでhelp/versionが動くことを確認しています。

`.env`は`git check-ignore`で無視対象と確認しました。秘密値を読むコマンドや推論コマンドを通常の試験に追加していません。README両言語と保守記録を更新し、現在の対応範囲と過去の設計を区別しました。

文書用の`simple-english`・`i-have-adhd`スキルは環境にありませんでした。日本語lintスクリプトもターミナルホストにないため実行していません。追加した日本語は手動チェックリストで確認し、これらの自動文書検査を成功扱いしていません。

### 未完了の受入条件

1. 対象アカウントのWorkers Freeをダッシュボード等で確認し、課金が発生しない条件を確定する。
2. 許可された無害な短文・最大2問、FlashとClef各1回の診断で、実封筒・model・usage・ID往復・権限を確認する。失敗したら追加送信しない。
3. 入力完全性を保証するHosted RESTの契約・予算を確定する。接続成功だけでは安全停止を解除しない。
4. モデル品質や閾値の同等性は別途検証する。未検証の限定実装を完了として扱う場合はユーザーの明示確認を得る。

README両言語と概要は現行の制限を説明し、この計画・調査記録は履歴として残します。完全なClefレビュー対応と、今回のオフライン準備を混同しません。

## 2026-10-08 承認後の実API試験

### 今回の許可と送信範囲

ユーザーは無課金条件が未確認という説明に対し「問題ない、実行して」と指示しました。これを、課金条件未確認のまま、既に示した最大2 POSTの小規模試験を行う明示許可として扱いました。Workers Freeや請求額が確認できたという意味ではありません。入力完全性の制限解除や、リポジトリコード送信への許可にも広げていません。

`bun --no-env-file`で`.env`を明示的にメモリへ読み、既存の`createClefProbe`を使いました。Flashの成功後にClefを実行し、各1回・合計2 POST、再試行・並列送信なしで終了しました。外部へ送ったのは次の無害な入力だけです。

- state: `The sky is blue. The grass is green.`
- `sky:blue`: `Is the sky described as blue?`（wire ID `q0`）
- `sky.blue`: `Is the sky described as red?`（wire ID `q1`）

秘密値・生のHTTP応答・アカウントIDを出力やfixtureへ保存していません。記録するのは検証済みの必要な応答フィールドだけです。

### 観測結果

| モデル | HTTP / success | 青という質問のNoul | 赤という質問のNoul | input / output tokens | 1回の所要時間 |
| --- | --- | ---: | ---: | --- | --- |
| `clef-flash` | `200` / `true` | `0.9761` | `0.0568` | `237` / `0` | 1112 ms |
| `clef` | `200` / `true` | `0.9892` | `0.0282` | `237` / `0` | 434 ms |

両応答の`errors`・`messages`は空配列で、返却modelは要求した短い名前と一致しました。既存アダプターの要求ID完全一致・wire type・確率・model・usage検証を通り、内部IDへの復元にも成功しました。当該トークンで両モデルのrunが可能と分かりましたが、トークンの最小権限は調べていません。1回ずつの所要時間は性能比較ではありません。

実応答とアダプター契約の不一致は見つからず、productionの変換・検証処理の修正は不要でした。`test/cloudflare-clef.test.ts`に実測フィールドから再構成した固定fixtureを2件追加しました。raw HTTPの完全保存や将来の確率値の保証ではありません。既存の合成fixtureと明示的に区別し、通常の試験は引き続きネットワーク・実認証不要です。

### 今回の検証と残る制限

実測fixtureの追加後、以下を再実行しました。ローカル検証から実APIを呼ぶことはありません。

| 検証 | 結果 |
| --- | --- |
| `bun --no-env-file test test/cloudflare-clef.test.ts` | 31成功、0失敗、102 assertions。 |
| `bun --no-env-file run typecheck` | 成功。 |
| `bun --no-env-file test` | 245成功、5スキップ、0失敗。21ファイル、250件、1617 assertions。 |
| `bun --no-env-file run build` | 成功。`dist/noulint-linux-arm64`を生成。 |
| ホストバイナリ`--help` / `--version` | 認証情報を除き不正な接続設定を渡した状態でも、ともに終了コード0。versionは`noulint 0.1.0`。 |
| `git --no-pager diff --check`、文書6ファイルのローカルリンク確認 | 成功。 |
| 変更したテストファイルのエディタ診断 | エラー・警告なし。 |

5件のスキップはWindows/PowerShell固有です。productionの処理や対応範囲は変更せず、実測fixtureと文書の現在状態を更新しました。

入力完全性は未解決のため、通常レビューの送信前ERRORは維持しています。今回の結果を全文ソースレビューやモデル品質の検証とは扱いません。実際の請求額・無料枠の残量は未確認です。許可された2 POSTは実行済みで、追加の実送信には範囲と予算の確認が必要です。

## 2026-10-08 HEAD 405fe62での再開結果

以下は旧要件による停止時点の記録です。この節だけを根拠に現行の実装を停止しないでください。

**要求されたClefソースレビューの修正は未解決です。** 最新の公式資料・公開実装・認証付きschemaからも、Hostedの切り詰めを防止・確実に検出する方法や安全な入力予算は確認できませんでした。根拠は[今回のP0調査](decision-provider-research.md#2026-10-08-head-405fe62でのp0再調査)に記録しています。

開始時の作業ツリーはクリーンでした。既存の共通境界、TypeSafe SDK、ClefのREST診断、設定、回答検証、分割・詳細処理はそのままです。無条件ERRORの削除、probeの通常経路への接続、token予算の仮定、質問や判定閾値の変更はしていません。runtime・依存・公開型・ブランチも変更していません。

### 実APIと自己監査を区別する

今回許可された少量試験として、FlashとClefのモデルschemaを各1 GET、無害な構造化state・2問を各1 POSTしました。合計2 GET＋2 POSTで、いずれもHTTP 200、再試行0回です。各POSTは入力244・出力0 tokens、合計入力488・出力0 tokensでした。認証情報は診断プロセスのメモリだけに読み込み、リポジトリコードを送っていません。無料枠残量・プラン・請求額は未確認です。

Noulint自身の`--project`は、実モデル監査に進む前のローカル確認だけを行いました。`git check-ignore`で`.env`の除外を確認し、収集した91ファイルに機密パスと設定済みのCloudflare認証値が含まれず、ファイルの切り詰めもないことを確認しました。これは任意の埋め込みシークレットを網羅的に検出したという意味ではありません。

その後、CLIの`main(["--project"])`を`NOULINT_PROVIDER=cloudflare`・モデル`clef`で実行しました。HTTP境界は呼び出しを数えて拒否する関数へ差し替え、外部送信を防ぎました。結果は完全性の送信前ERROR、終了コード2、HTTP試行0、分割完了0、PASS/UNCERTAIN/WARN/BLOCKはいずれも0です。全ファイルが未評価であり、監査成功や違反なしという意味ではありません。安全条件未達のため、Clefによる実モデル自己監査は未実行です。引き継ぎで報告されたJevの13区分の監査も再実行していません。

### 既存回帰とホストbuildの再検証

正常fixtureは要求された全20回答を持ち、部分回答はCLI・公開API・分割の失敗ケースとして残っていることを確認しました。詳細の正常fixtureは要求された詳細IDを返します。合成fixtureと以前の実応答由来fixtureを取り違えていません。今回のstructured-state実測を既存fixtureの期待値へ上書きしたり、固定応答を完全性の証明にしたりしていません。productionの挙動変更がないため、新規の回帰テストは追加せず、既存テストを実行しました。

ホストはLinux AArch64（`linux-arm64`）、Bun 1.4.2です。

| 検証 | 結果 |
| --- | --- |
| 下記の関連10ファイル | 129成功、0失敗、スキップなし。集計確認のため`--dots`付きでも実行。 |
| `bun --no-env-file run typecheck` | 成功。 |
| `bun --no-env-file test` | 245成功、5スキップ、0失敗。21ファイル、1617 assertions。 |
| `bun --no-env-file run build` | 成功。`dist/noulint-linux-arm64`を生成。 |
| ホストバイナリの`--help`・`--version` | TypeSafe・Cloudflare認証を除き、provider/model/URLに不正値を設定しても表示成功。versionは`noulint 0.1.0`。 |
| Noulintのローカル`--project`確認 | 上記の送信前ERROR、終了コード2。lint成功とは扱わない。 |
| Biome | 当時はPATHにも`node_modules/.bin`にも実行ファイルがなく未実行。これは2026-10-08時点の記録で、現在のBiome検証は末尾の2026-10-09節を参照。 |
| `git --no-pager diff --check` | 成功。変更はREADME両言語と保守文書4件だけです。 |
| 文書6ファイルのローカルリンク・見出し参照検査 | 成功。実測と完全性保証を混同していないか独立レビューでも確認しました。 |

関連テストのコマンド（プロジェクトルート）:

```sh
bun --no-env-file test "test/cloudflare-clef.test.ts" "test/decision-providers.test.ts" "test/provider-selection.test.ts" "test/review-request.test.ts" "test/review-request-payload.test.ts" "test/review-detail-requests.test.ts" "test/review-request-partitions.test.ts" "test/review-request-details.test.ts" "test/cli-details.test.ts" "test/review.test.ts"
```

5スキップはPowerShellまたはWindows x64が必要なインストーラー試験です。他ホスト向けバイナリは実行していません。`package.json`にlint scriptやBiome依存はなく、CIのverifyは型検査とテストです。文書専用の必須lintは設定されていません。文書補助の`simple-english`・`i-have-adhd`は利用不可、日本語lintスクリプトも実行ホストにありません。追加文は手動チェックで確認し、自動文書lintを成功扱いしていません。

### 2026-10-08時点の再開条件

当時は、P0解除に[Cloudflareへの確認事項](decision-provider-research.md#cloudflareへの確認事項と再開条件)のいずれかを満たす契約が必要と判断しました。この必須条件は現在撤回済みです。それが得られれば、既存のHTTP境界テストへ予算・範囲外・欠落検出を追加し、P2/P3のレビュー接続、P4の実API・全分割完了を検証します。当時の無条件ERRORへの受入や、切り詰めリスクの黙認を求めた記録ではありません。

## 2026-10-08 Noulint側の完全性検証への移行

### 採用した境界

- `audit.ts`: UTF-8 byte範囲、immutable snapshot、rule manifest、scope/rule義務を固定。評価・集約・request evidenceの集合一致と集約結果を検証する。
- `clef/integrity.ts`とREST adapter: 同一質問集合で成長・plateau・差分・前後反復を確認する。schema/model/ID/usage不正はfail-closed。失敗したHTTPの再試行や他providerへのfallbackはしない。
- `client.ts`と`request.ts`: 質問batchの網羅、要求fingerprintとの証跡照合、全leafの完了を検証する。正常出力はcertificate作成まで保留する。
- `details.ts`: 選択された全候補質問を事前計画し、位置への集約まで別certificateで追跡する。
- source収集: Clefだけcontext上限による省略を止め、厳密UTF-8と変換なしdiffを使用する。TypeSafeの既存挙動は維持する。

### 履歴と現行要件

旧前提はCloudflare自身の正式保証を必須とすることでした。現在の判断は、Noulintが実測・照合可能な運用上の完全性モデルを持ち、確認できない監査をERRORにすることです。正式保証待ちへ戻すことも、警告だけで正常扱いすることも認めません。一次資料、根拠、検出限界、再調査条件は[研究記録](decision-provider-research.md#current-decision-runtime-integrity)にまとめました。

### 2026-10-08時点の検証状況

監査plan、range不変条件、rule/batch欠落、回答欠落・重複・未知ID、usage成功・plateau・異常、provider失敗、部分成功、集約欠落・重複、全義務成功をoffline fixtureで検証しました。失敗fixtureを正常fixtureとして使っていません。詳細候補のscope過大計上、UTF-8置換、外部diff無効化と位置情報の不整合も修正・回帰確認しました。

| 実行した検証 | 結果 |
| --- | --- |
| 関連テスト | audit、Clef HTTP/usage、provider選択、source収集、detail完全性の各対象テストが成功。 |
| `bun --no-env-file run typecheck` | 成功。 |
| `bun --no-env-file test` | 312成功、5スキップ、0失敗。24ファイル、6,930 assertions。 |
| `bun --no-env-file run build` | 成功。ホスト用`dist/noulint-linux-arm64`を生成。 |
| ホストbinary `--version` / `--help` | 成功。`noulint 0.1.0`と新しい完全性検証の説明を確認。 |
| `bun --no-env-file run audit` | 当時は終了コード2。`TYPESAFE_API_KEY`がなく自己監査を実行できなかった。これは2026-10-08時点の結果で、後日のTypeSafe CLI自己監査は末尾の2026-10-09節を参照。 |
| `bunx --no-install biome check`（変更コードを指定） | 終了コード1。既存Biome binaryが見つからずformatter/linter未実行。依存追加なし。 |
| `git --no-pager diff --check` | 成功。 |
| 6文書のローカルリンク・見出し参照 | 独立した読取レビューで解決を確認。 |

5スキップはWindows x64 / PowerShell固有のインストーラー試験です。他ホスト用binaryの動作確認はしていません。全テスト成功は合成fixtureに対する実装検証であり、Hostedが動作仮説を満たすことの実測証明ではありません。commit・pushはしていません。

この節の結果は2026-10-08時点の記録です。新しいHosted校正、現行のBiome検証、TypeSafe production self-auditは次の節を参照してください。

## 2026-10-09 Hosted calibration and validation status

以下は旧Clef calibration evaluatorと旧CLI経路の時点別記録です。これらのHosted measurements、TypeSafe self-audit、offline checkは現在のSystem One provider bindingの検証結果ではありません。現在進行中のAPI verificationとは別の履歴です。

### Hosted calibration

2026-10-09 JSTにsynthetic sourceとpaddingで校正しました。初回測定のUTC記録は2026-10-08 22:29から2026-10-09 00:05です。修正後のproduction evaluatorとCLIも2026-10-09 06時台UTCに追試しました。同日19時台UTC（2026-10-10 JST）にproduction evaluatorを`--cache`付きで再確認しましたが、両モデルとも最初の429で停止しました。成功したraw requestsには10.8から16.3秒を要したものがあり、Flashの長い要求は49秒かかりました。adapter timeoutは120秒です。repository sourceはClef calibrationへ送っていません。公式モデルページで確認したREST pathは`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef`と`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef-flash`です。完全な測定値は[research record](decision-provider-research.md#2026-10-09-hosted-calibration-and-current-verification-status)にあります。

短い入力でusageの成長、actualとprobe-onlyの差分一致、同じinputの反復安定性を確認しました。alphabet paddingは両モデルで327,680文字までusageが増加しました。Flashではdense `0 ` padding 262,144文字で256,000 usageとなり、飽和候補を観測しました。Clefは196,608文字のdense入力でHTTP 529 / code 5012でした。3点plateauを確認する前にquotaへ達したため、normal acceptance、cache recheck、saturation rejectionのHosted conformanceは未完了です。cache recheckは4096-byte刻みを2回追加し、padding doublingは使いません。256,000を設定値や確認済みceilingとして使いません。

両モデルでHTTP 429 / code 4006を観測しました。code 3036は公式文書に基づく対応コードであり、今回は実測していません。`Retry-After`はなく、自動再試行していません。UTC 00:05、06時台、19時台にも両方でquota errorが続きました。Workers plan、残量、実費は未確認です。HTTP 413 / code 5021はbodyが13 MiBより十分小さい要求で発生し、context overflowとして扱います。413は一律にbody limitではありません。

合成入力試験とrepository自己監査を合わせて81 Clef HTTP attempts:

| Model | Requests | Known usage | Input tokens | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| Clef-flash | 42 | 32 | 937,405 | 0 |
| Clef | 39 | 29 | 455,827 | 0 |

20 attemptsはusage不明です。単発quota診断、06時台と19時台のevaluatorの各モデル2件の429、repository自己監査の各1件の413も含めています。request数・usage値は請求額ではありません。raw requestとcredentialsは保存していません。

### TypeSafe production self-audit

初回はTypeSafe CLIの`--project --details 3`を実行しました。36 HTTP requests、27 known usage responses（568,211 input、12,247 output tokens）、9 unknown `limit 400` responsesでした。18 partitionsが完了し、blocked 0、incomplete 0です。非PASS判定24件から詳細対象3件を選択しました。request/report orchestrationに関するUNCERTAIN指摘を確認しましたが、独立した設計欠陥は実証されませんでした。9件のunknown usageをCLIが誤って扱うbugは修正済みです。この実行はClef検証ではありません。最終コードでもUTC 06:22に再実行し、PASS（終了コード0）でした。18 partitions完了、未完了0、BLOCK 0、非PASS判定23件から詳細3件を評価しました。36 HTTP requests、27 known usage responses（587,891 input、12,331 output tokens）、9 unknown HTTP 400 responsesで、CLIの集計と独立したHTTP計測が一致しました。request/reportのUNCERTAIN指摘を精査しましたが、追加修正を要する設計欠陥は確認できませんでした。

### Historical offline checks

| Check | Result recorded at that time |
| --- | --- |
| `bun --no-env-file test` | 336 passed, 5 skipped, 0 failed; 341 tests, 24 files, 5,730 assertions. Skips are Windows/PowerShell installer tests. |
| `bun --no-env-file run typecheck` | Passed. |
| `bun --no-env-file run build` | Passed. Linux ARM64 binary `--help` and `--version` also passed. |
| `bunx --no-env-file @biomejs/biome@2.5.14 lint "src" "test" "scripts" --max-diagnostics=5` | Passed: no errors, 9 warnings, 79 informational findings. Control-regex errors were fixed. This is not a claim that the repository-wide format/import check is clean. |
| Format check | Passed for the new `scripts/verify-clef-hosted.ts` and `src/review/usage.ts`; unrelated files were not reformatted. |
| `git --no-pager diff --check` | Passed. |
| Noulint / TypeSafe production self-audit | Final code passed with `--project --details 3`: exit code 0, 18 completed partitions, 0 incomplete, 0 BLOCK. This does not certify cross-partition relationships or Clef integrity. |
| Clef production self-audit | Both models returned HTTP 413 on the first whole-repository request. Exit code 2; no partition request, ordinary verdict or certificate was published. Short synthetic calibration separately remains blocked by HTTP 429. |

2026-10-09の`--cache`と`--overflow`測定は、旧Clef校正経路の履歴です。現在の`scripts/verify-clef-hosted.ts`は`not-proven-diagnostic`を出力する診断用scriptで、normal provider registry経路でもverified evidenceの生成器でもありません。過去の数値を現在のadapter検証に使いません。

| 当時の論点 | 当時の記録 |
| --- | --- |
| usage counter | 旧Clef calibration evaluatorで複数長・反復・成長・HTTP 413を観測。3点plateauは未確認。この観測を現在のnormal pathの証拠にしない。 |
| filesystem snapshot | 当時の実装でHTTP前とcertificate公開前に入力を照合。atomic transactionや任意のABA変更までは保証しない。 |
| partition間の関係 | 当時の旧CLIはpartitionを使っていた。2026-10-10のMECE経路はsource partitionを使わなかった。2026-10-11からは、HTTP前に計画したcontext partitionを`source-partitions` ruleに限り使う。partition間の関係はまとめて評価しない。 |
| CLI usage表示 | 当時のCLIでevaluation、integrity/conformance、totalを分けて表示した。これらのrequest値は請求額ではない。 |

## Historical implementation status (2026-10-10)

この節は2026-10-10時点の状態です。context partition導入後の状態と検証は[2026-10-11記録](#2026-10-11-deterministic-context-partitions)を参照してください。

当時のコードはprovider、model、provider/model bindingを分けたcanonical `SystemOneProvider`経路を使っていました。TypeSafeの既定modelは`jev-1.13.0`で、eligibilityは`baseline`、manifest validationは`verified-adapter`でした。certificate readinessはfull self-auditが必要なため`pending-evidence`で、production-readyではありませんでした。ClefとClef-flashは`experimental-opt-in`で、CLIでは`--experimental-provider`が必要でした。

監査計画はsource snapshot、ruleとquestionのmanifest、AuditObligation、ContextPlan、provider request、evaluation、aggregation、certificateを結びます。既定の20 ruleはglobal scopeで、project全体またはdiff全体を必要とします。custom ruleはfileまたはrelation scopeを宣言できます。ContextPlanはrequired source、dependency relation、全byte範囲とcontent hashを固定します。question batchを分ける場合もsource contextは縮小しません。予算を超えたrequest、欠落source、snapshot mutation、responseやobligation集合の不一致は送信前または集約時にERRORとなり、source partitionやprovider fallbackで成功扱いしません。

登録予算はprovider service limitではなくローカルadmission制限です。Jevは総input 48,000 UTF-8 bytes、stateと最長questionの合計24,000 bytes、body 1,048,576 bytesまでです。Clefは49,152 input bytes、Clef-flashは18,432 input bytesまでです。各値は登録windowから25%のmarginを引いています。2026-10-10のself-audit時点では、117 source files・1,263,567 source bytes（約1.3 MB）からminimum state/question 1,327,569 bytes、request body 1,327,640 bytesが必要と計測され、Jevの3つの上限を超えて送信前にERRORとなりました。このsource sizeは測定時の値で、documentation変更後は変わります。

source snapshotはcollection中、最初のprovider request前、certificate公開前に照合します。filesystemとGit全体を同一時点に固定するtransactionではなく、任意のABA変更を排除する保証でもありません。CLIの`--certificate`はreal Git rootと既存parent directoryのrealpathを使って、解決後の出力先がrepository外にあることを検証します。新しいpathだけを受け付け、stage済みfileをlinkして公開した直後にsnapshotを再検証します。再検証失敗時はdestinationの`dev`と`ino`がstage済みfileと一致するときだけrollbackし、他者が置換したdestinationを削除しません。rollback errorは明示します。artifactが一時的に見えること、identity確認からunlinkまでの競合、rollback失敗後にartifactが残る可能性があり、強いatomicityは保証しません。link後のtemporary staging cleanupが失敗した場合は、公開済みcertificateを残してwarningと別statusを返します。path確認とpublicationはatomicなfilesystem audit transactionではなく、parent path競合も全て排除しません。usageはattempt metadataであり、input coverageの証明ではありません。finalization、usage集計overflow、certificate公開失敗でもattempt ledgerを保持し、安全に合計できない場合は不完全な合計を出しません。通常のprovider pathはusage plateau校正を呼ばず、追加calibration probeを送信しません。usage診断は`createClefUsageDiagnostics`と`createClefUsageDiagnosticsEvaluator`が`kind: "usage-diagnostic"`、`completeness: "not-proven"`として返し、normal `ReviewResult`やverified evidenceにはなりません。`scripts/verify-clef-hosted.ts`も`not-proven-diagnostic`を出力します。

| 現在の検証項目 | 状態 |
| --- | --- |
| Production adapter API conformance | `scripts/verify-system-one.ts`でretryなしの7 POSTを実施。既知usageはinput 1,391 / output 71、usage不明2件、診断1件はusage未記録。Jev adapter manifest validationは`verified-adapter`だが、certificate readinessはfull self-auditまで`pending-evidence`。詳細は[研究記録](decision-provider-research.md#2026-10-10-production-adapter-api-verification)。全体監査やproduction readinessの証明ではない。 |
| Regression and check status | `bun --no-env-file run test`: 435 passed、5 skipped、0 failed（440 tests、29 files。skipはPowerShell/Windows依存）。typecheck/build成功、Linux ARM64 binaryの`--version`は`noulint 0.1.0`。module分割後のBiome lint `src/scripts/test`: 127 files、0 errors。変更33 TypeScript filesのcheck: 0 errors（informational suggestionsあり）。全tree checkの39 formatter/import-order errorsは未変更30 filesのみで、JSON diagnosticsの`changedErrorFiles=[]`。一括修正していない。 |
| Production CLI self-audit | exit 2。20 obligationsすべてERROR、questionsはgenerated-not-sent、HTTP requests 0、usage ledger `[]`、aggregation/certificate not-issued、出力fileなし。Jev budget超過によるfail-closed。詳しい実行時byte計測は[研究記録](decision-provider-research.md#2026-10-10-production-cli-self-audit)。 |
| Current provider/model readiness | Jev manifest validationは`verified-adapter`、certificate readinessはfull self-auditまで`pending-evidence`。ClefとClef-flashはexperimental opt-in。 |
| Core audit failures | 必須source、budget、response、snapshot、obligation、aggregationを確認できない場合はERROR。 |

今回の限定API conformanceとproduction CLI self-auditの詳細は[研究記録](decision-provider-research.md#2026-10-10-production-adapter-api-verification)と[自己監査記録](decision-provider-research.md#2026-10-10-production-cli-self-audit)に記録しました。API verificationはretryなし7 POST、既知usage input 1,391 / output 71、unknown 2、diagnostic 1件は未記録です。CLI self-auditはexit 2、20 obligationsすべてERROR、questionsはgenerated-not-sent、HTTP 0、usage ledger `[]`、aggregation/certificate not-issuedで、出力fileはありませんでした。Jev manifest validationは`verified-adapter`ですがcertificate readinessは`pending-evidence`です。full self-auditは未達で、Noulint coreのproduction readinessは未承認です。残る条件はrule semanticsを保つ正当なcontext/dependency計画、または十分なconformant bindingです。暗黙のsource partitioningやbudget緩和は行いません。小規模CLI fixture用の`git init`は実行toolに拒否され未実施で、offline certificate testとは区別します。rootはdocumentation完了後に最終コード監査を再実行します。

## 2026-10-11 deterministic context partitions

判断の根拠は[研究記録](decision-provider-research.md#2026-10-11-deterministic-context-partitions)、現行契約は[provider設計](decision-providers.md#context-partition)にあります。

| 段階 | 変更 |
| --- | --- |
| Rule | `AuditRuleDefinition.contextPolicy`を追加しました。既定20 ruleは`source-partitions`です。relation ruleの`source-partitions`は拒否します。rule definition hashに含まれます。 |
| ContextPlan | 元のrequired context（full-file chunk）とその単一request評価を保持します。partitionは別の`ContextPartitionPlan`に記録します。 |
| Partition | `src/review/partition.ts`でprovider非依存のpackingと被覆証明を行います。`src/review/mece/partition-plan.ts`はbinding manifestから予算判定を作り、本文を再検証します。`src/review/mece/partition-plan-integrity.ts`は本文なしで構造を再検証します。 |
| Request | partitionごとにquestionをbatchします。request IDは`partitionPlanId`と`partitionId`に結び付けます。admission理由は、request budgetとpartition planの理由の和集合です。 |
| Evaluation | evaluationを(obligation, partition)単位に変えました。failure reportにはpartition plan、partition ID、`failedEvaluationCount`を加えました。 |
| Aggregation | `src/review/mece/aggregation.ts`の`max-over-partitions`です。全partitionの`answered`が揃ったときだけ最大値を採り、`decisivePartitionIds`と`partitionResultsHash`を記録します。 |
| Certificate | version 2です。`partitionPlans`、request別の`partitionId`と`responseHash`、`localPartitionCoverage: "verified"`を追加しました。 |
| Client | 不許可requestがあればHTTPは0件です。provider error後は残りのrequestを`request-not-sent`として記録します。 |
| CLI | partition-localな監査に限り、integrity行へ`partitions`と`requests`を加えます。あわせて`Context partitioning:`行を表示します。全文が収まる監査の出力は従来と同じです。 |

追加したtestは次のとおりです。

- `test/context-partition.test.ts`: packing、block/line分割、1行超過、UTF-8 offset、gap/overlap/重複/未知/hash不一致、pinned source。
- `test/mece-partition-plan.test.ts`: 単一requestで収まる場合の同一性、複数fileと大きいfileの分割、budget境界値、順序の決定性、whole-context/relation ruleの非分割、1行・空partitionのfail-closed、change監査、snapshot本文の再検証、max集約とERROR・欠落・重複、certificateによる被覆証明。
- `test/review-request-context-partitions.test.ts`: HTTP経路での分割評価とcertificate、provider失敗時のfail-closedと送信停止、noulint自身のproject規模でのadmission。

検証結果は次のとおりです。

- `bun --no-env-file run test`: 460 passed、5 skipped（PowerShell/Windows依存）、0 failed。465 tests、39 files。
- `bun --no-env-file run typecheck`: 成功。
- `bun --no-env-file x @biomejs/biome@2.5.14 lint "src" "scripts" "test"`: 152 files、0 errors。11 warnings・150 infosは未変更fileのもので、変更・追加したfileには診断はありません。
- `bun --no-env-file run build`: darwin-arm64 binaryを生成し、`--version`は`noulint 0.1.0`を表示しました。
- `git --no-pager diff --check`: 問題なし。追加fileにも行末空白はありません。
- production CLI self-audit（TypeSafe/Jev）: exit 0。103 partition、103 HTTP request（全てHTTP 200、retry 0）、2,060 evaluation、certificate version 2はverifiedでした。input 727,720 / output 49,131 tokensです。判定はPASS 9、UNCERTAIN 11、BLOCK 0でした。独立した再検証の詳細は[自己監査記録](decision-provider-research.md#2026-10-11-production-cli-self-audit)にあります。readinessは変更していません。

## 2026-10-11 follow-up: partition limits

判断の根拠は[研究記録](decision-provider-research.md#2026-10-11-follow-up-partition-limits)にあります。

| 段階 | 変更 |
| --- | --- |
| Dependency | `src/review/dependencies.ts`が、snapshot内の静的import依存を抽出します。対象は相対pathとroot `tsconfig.json`のpaths aliasです。 |
| Partition | `packSourcePartitions`は依存の組を受け取り、1 partitionに収まる範囲でgroupingします。partition planの`dependencies`に全依存と`colocated`、`splitCount`を記録します。本文検証で依存を再抽出し、構造検証でco-locationを再計算します。 |
| Details | `AuditRuleDefinition.contextAnchors`と`CreateMecePlanOptions.questionAnchors`を追加しました。派生ruleは親の組み込みruleのpolicyを継承します。partition planの`assignments`で、anchorを含むpartitionだけに質問を割り当てます。評価の組、request計画、集約、failure report、certificate検証はこの割り当てに従います。detail certificateの検証は集約結果を使い、evaluationの組の重複も拒否します。 |
| Readiness | Jevのcatalog readinessを`self-audited`にしました。 |
| Verification | `scripts/verify-certificate.ts`と`scripts/certificate-verification/verify.ts`を追加しました。 |
| CLI | `Context partitioning:`行に、分断された依存の件数を表示します。 |

追加・更新したtestは次のとおりです。

- `test/context-dependencies.test.ts`: import解決（相対path、alias、`.js`から`.ts`、index、package除外）、grouping、依存記録と改竄検出。
- `test/mece-partition-anchors.test.ts`: anchorの割り当てと全partitionへのfallback、certificateの改竄検出、親policyの継承、不正anchorの拒否。
- `test/review-request-context-partitions.test.ts`: partition化したprojectでの`--details`のHTTP経路。
- `test/certificate-verification.test.ts`: 独立検証の成功と、source変更・集約改竄・被覆の欠落・bundle hash改竄の検出。
- readinessを固定していた既存testを更新しました。
- 既存のCloudflare経路testは、HEADでも単体で4.6〜4.8秒かかり、既定の5秒timeoutに近接していました。リポジトリ既存の慣例に合わせ、明示的なtimeout（15,000 ms）を付けました。

検証結果は次のとおりです。

- `bun --no-env-file run test`: 469 passed、5 skipped、0 failed。474 tests、42 files。
- `bun --no-env-file run typecheck`: 成功。
- Biome lint（`src`、`scripts`、`test`）: 158 files、0 errors。warning・infoは未変更fileのものです。変更・追加したTypeScript fileには、lint診断もformatterの差分もありません。
- `bun --no-env-file run build`: 成功し、binaryは`noulint 0.1.0`を表示しました。
- `git --no-pager diff --check`: 問題なし。

最終treeのself-auditと`scripts/verify-certificate.ts`による照合は、この記録の後に実行します。記録を書き換えると監査対象のtreeが変わるため、その結果はこのtreeには含めません。
