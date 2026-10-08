# TypeSafe AIとCloudflare Clefを共通の判断境界で扱う

両サービスの接続を保守する際は、まず以下の対応範囲を確認してください。接続先URLの変更だけでは両対応になりません。

**状態: TypeSafe/JevとCloudflare Clef/Clef-flashのレビュー経路を実装済みです。最新のユーザー指示により、Cloudflareの入力完全性保証を利用条件にしません。Clefは切り詰めの可能性を警告して送信し、PASSも全文評価を保証しません。** 更新日: 2026-10-08。初回設計の基準HEADは`599928e`、最新の再調査は`405fe62`（開始時の作業ツリーはクリーン）です。利用方法は[README-ja.md](../README-ja.md)、経緯・試験結果は[実装計画](decision-provider-implementation-plan.md)を参照してください。入力完全性と実際の請求額は未確認です。以前の送信前停止は下の日付付き履歴として残し、現行仕様とは区別します。

## 実装済みの内部契約（P1）

- `src/type/review/request.ts`の`DecisionInput`と`EvaluateDecision`が、SDK非依存の`state`・Noul質問から検証済み`ReviewResult`への境界です。`client.ts`は既存のレビュー方針でstateを作り、この操作を呼びます。
- `src/review/providers/typesafe.ts`だけがSDKをimportします。モデルは`jev-latest`、既存HTTPSカスタムURLも維持します。SDK既定のタイムアウト・再試行、ログ無効化、リダイレクト拒否を使います。
- `src/review/decision.ts`は要求ID完全一致、wire上の`type: noul`、有限な`0..1`、空白だけでないmodel、非負の安全な整数のusageを検証します。回答やメタデータの補完はしません。modelは要求aliasとの一致を要求しません。
- 内部回答は`{ noul: number }`だけです。詳細処理はwire上の`type`を再検証せず、正規化済み結果を使います。confidenceは追加しません。
- TypeSafeではHTTP `400`かつ`detail.error_type === "max_tokens_exceeded"`だけを`InputLimitError`に変換します。ClefのHTTP 413はこのエラーへ変換せず、独自のtoken分割もしません。通常のプロジェクト分割と詳細バッチ分割がこのエラーを扱い、それ以外のAPI失敗は生の内容を表示しません。

`test/decision-providers.test.ts`はTypeSafe、`test/cloudflare-clef.test.ts`はClef通常評価と診断用通信のHTTP境界を差し替えた固定fixture試験です。Clefには合成fixtureに加え、実測した検証済みフィールドを再構成したfixtureを区別して置いています。`test/provider-selection.test.ts`と既存テストでCLI・公開API・分割・詳細も回帰確認しています。通常テストは実APIを呼びません。実送信の結果は[承認後の実API試験](decision-provider-implementation-plan.md#2026-10-08-承認後の実api試験)を参照してください。

## 明示選択とClefの現在の境界

`resolveApiConfig`は`NOULINT_PROVIDER=typesafe|cloudflare`を解決します。既定はTypeSafeです。Cloudflareでは`CLOUDFLARE_ACCOUNT_ID`・`CLOUDFLARE_API_TOKEN`と、任意の`NOULINT_CLOUDFLARE_MODEL=clef|clef-flash`を使います。既定モデルは`clef`です。未選択サービスの認証は使わず、Cloudflareと`NOULINT_API_URL`・`NOULINT_API_KEY`の併用は拒否します。

公開`ReviewOptions`は`provider`で次のどちらかを取ります。`runReview`自体は環境変数を読みません。

- `{ name: "typesafe", apiKey?, apiUrl? }`
- `{ name: "cloudflare", accountId?, apiToken?, model? }`

旧`apiKey`・`apiUrl`・`apiKeyEnvironmentVariable`はTypeSafeとして維持し、`provider`との併用を拒否します。形式検証は入力収集より先、認証の必須確認は対象ありの場合だけです。help/versionは設定解決を通りません。

`src/review/providers/cloudflare-clef.ts`には、目的の違う2つの経路があります。

| 操作 | 責務と制限 |
| --- | --- |
| `createClefEvaluator` | 通常・差分・プロジェクト・詳細から呼ぶREST評価関数を作ります。収集済みstateを追加で切り詰めず送信し、応答を検証して返します。body上限は13 MiBで、token数や入力完全性は保証しません。 |
| `createClefProbe` | 許可済みの無害な小さい入力でREST契約を確認する内部診断用です。CLI・公開indexからは呼べません。ソースから直接importできる内部モジュールであり、任意コードに対するセキュリティ境界ではありません。 |

通常評価と診断で共有するRESTの契約:

1. 固定HTTPSホスト`api.cloudflare.com`にBearer認証でPOSTします。ClefのURLは`@cf/cloudflare/clef`、bodyのmodelは`clef`です。FlashもURL末尾とbodyをそれぞれ`clef-flash`にします。`input`wrapperはありません。
2. 質問は1〜64問です。内部IDを列挙順で`q0`等に対応付け、wire上のID完全一致と回答検証の後で復元します。`RULE:c1`と`RULE.c1`も衝突しません。
3. 成功封筒は`success: true`、空の`errors`、配列の`messages`、`result`を必須とします。両モデルの認証付き実応答で、`success: true`、空の`errors/messages`と検証可能な`result`を確認しました。
4. HTTPとbody読み取りを合わせて10秒で打ち切り、abortします。リダイレクト拒否、再試行0回です。`429/3036`は日次枠、`429/3040`は一時容量不足として区別します。`413`をトークン分割へ変換しません。
5. 通常評価はJSON bodyのUTF-8サイズを13 MiBに制限し、超過は送信前ERRORにします。内部probeは別途16 KiBに制限します。どちらもtoken数・入力完全性・料金の保証ではありません。画像入力は実装しません。

### 入力完全性を保証せず、警告付きで利用する

公開スキーマは長いstateの切り詰めを許し、返却usageにも切り詰め前の長さはありません。公開されたモデル実装も、質問とプロンプトの予算を差し引いた残りへstateを切り詰めます。その実装とHosted RESTが同じ設定で動く保証は確認できませんでした。

非空ソースの完全性を保証できる数値予算は確定していません。この制約を説明したうえで、ユーザーは完全性保証を利用の前提にせず両サービスを使う方針を指定しました。`runReviewRequest`は対象のあるCloudflareレビューのHTTP前に1回、切り詰めの可能性とPASSが全文評価を保証しない旨を警告します。公開`runReview`も同じ経路を使います。

13 MiBの送信サイズ制限内なら通常評価へ進み、返却判断を既存閾値で集計します。TypeSafeの分割と、差分の補足contextに対する既存のサイズ上限は維持します。対象なしのPASSは「送信する対象がない」という既存契約であり、認証・HTTP・完全性警告は不要です。

契約照会が`403/10000`で拒否された後、ユーザーは課金条件未確認での実行を明示的に許可しました。その範囲で無害な短文・2問をFlashとClefに各1回送信し、両方ともHTTP 200で検証に成功しました。合計2 POST、再試行なしです。キーをログ・fixture・記録へ保存せず、リポジトリコードも送信していません。実際の請求額は未確認です。詳細は[実API試験記録](decision-provider-research.md#2026-10-08-承認後の実api試験)に残しています。

### 方針変更前の記録: 2026-10-08のP0再調査

`405fe62`の実装、公式資料、revisionを固定した公開helper、認証付きモデルschemaを照合しました。両モデルともHostedの表示上限は65,536 tokensで、schemaは長いstateの切り詰めを明記しています。公開helperの既定16,384、モデル・tokenizer設定の262,144とは別の値であり、Hostedの実入力予算に転用できません。

追加の実API確認はschema取得2 GETと、短い構造化state・2問の2 POSTだけです。両モデルでHTTP 200、回答・ID復元の検証成功、usageは各244入力・0出力tokensでした。完全性を保証するフィールドや制御方法は得られず、通常経路をprobeへ接続していません。今回の実応答から確認したフィールドだけを文書へ記録し、既存の合成fixture・過去の実応答由来fixtureとは区別します。

この調査時点の送信前ERRORは停止措置であり、当時の修正の完成品や承認済みの限定レビュー対応とは扱いませんでした。Cloudflareへ確認すべき契約は[調査記録の再開条件](decision-provider-research.md#cloudflareへの確認事項と再開条件)、ローカル試験・送信前停止の結果は[最新の検証記録](decision-provider-implementation-plan.md#2026-10-08-head-405fe62での再開結果)を参照してください。

## 以下の設計記録の位置付け

以下は2026-10-07の設計記録です。現在はユーザーの方針変更によりClefの正常結果への経路も実装しました。完全性保証を必須にする当初の停止条件は、現在の利用条件ではありません。上に記した現行契約と、実装計画末尾の最新検証を優先してください。

## 実装担当者が読む順序

1. この概要で、目的と維持する契約を確認する。
2. [調査記録](decision-provider-research.md)で、根拠と未確認事項を確認する。
3. [実装計画](decision-provider-implementation-plan.md)を、依存順に進める。
4. 別スレッドへ依頼する場合は、[引き継ぎプロンプト](decision-provider-implementation-prompt.md)を使う。

## 要件と提案の状態を区別する

| 区分 | 内容 |
| --- | --- |
| ユーザー要件 | NoulintでTypeSafe AIとCloudflare Clefの両方を利用できるようにする。 |
| 設計の出発点 | 本体の共通型と、外部サービスの差分を吸収するアダプターを分ける。 |
| ユーザー承認済み | 利用者向けREADMEと保守担当者向け文書の更新を実装計画に含める。調査結果・計画を保存し、別スレッド用プロンプトを用意する。 |
| 採用済み | TypeSafe SDKと既存`ReviewResult`を維持。明示選択とClef診断用RESTを実装。環境変数・公開型は上の現行契約に確定。 |
| 未解決 | Hosted Clefの入力完全性、実際の請求額、モデル品質。非空ソースレビューの安全停止を解除する根拠は未取得。 |

この記録は実装の完了報告ではありません。短い入力の認証付き診断は成功しましたが、モデル品質と単体バイナリでのClefソースレビューは未検証です。

## 本体はレビュー、アダプターは接続を担当する

共通境界に渡すのは、レビュー用の`state`とNoulの`questions`です。本体から見える操作は`evaluate(input)`に相当する1つの非同期操作とし、検証済みの`ReviewResult`を返します。URL、認証、外部モデル指定、レスポンスの封筒は本体へ持ち込みません。

```mermaid
flowchart TD
    config[プロバイダー設定の解決] --> request[レビュー用 state と questions]
    request --> port[共通の evaluate]
    port --> typesafe[TypeSafe adapter: 既存SDK]
    port --> clef[Clef adapter: REST]
    typesafe --> result[検証済み ReviewResult]
    clef --> result
    result --> workflow[判定・表示・詳細レビュー]
```

- `buildReviewState`、質問の意味、レビュー範囲の方針は維持する。
- `@typesafe-ai/sdk`の実行時・型依存を、TypeSafeアダプターの内側へ集める。
- `buildRequest`と`parseResponse`を分けるなら、アダプター内部で使う。回答検証には元の要求IDも渡す。
- 外部の入力上限エラーを正規化し、本体はSDK固有のエラークラスを判定しない。

TypeSafe SDKには既存の再試行とタイムアウトがあります。共通化のために両サービスを生の`fetch`へ置き換える必要はありません。Workersのデプロイ、Wrangler、Cloudflare SDKの追加も今回の接続には不要です。

## 回答の不足を合格にしない

`src/type/review/response.ts`の`ReviewResult`は、`answers`、`model`、`usage`を持つSDK非依存の型です。この形を基準に、両アダプターの外部応答を実行時に検証します。

1. wire上の回答IDが要求IDと完全一致することを確認する。
2. 回答の`type`が`noul`で、`noul`が有限な`0..1`の数値であることを確認する。
3. 空でない`model`と、非負の整数のトークン使用量を確認する。
4. Clefでは成功の封筒と送信IDを検証してから、内部IDへ戻す。
5. 欠落・不正は`ERROR`にする。回答、モデル、使用量を推測して補わない。

内部回答は現在の`{ noul: number }`を維持できます。その場合、詳細レビュー側のwire形式検証を共通境界へ移し、正規化後の結果に再び`type`を要求しないようにします。

両サービスのNoulには独立した`confidence`がありません。今回はNoulだけを扱い、Choice、Score、画像入力の経路は追加しません。既存の型ガードを再利用し、Zod等の追加は検証の複雑さが必要とする場合に限ります。

## 既存利用の安全条件を維持する

### 設定と送信

- 既定はTypeSafeの`jev-latest`とし、既存のキー・カスタムURL設定を維持する。
- プロバイダーは明示的に選ぶ。別サービスのキーを代用せず、障害時に別サービスへ自動転送しない。
- HTTPS、リダイレクト拒否、キーを引数で受け付けない方針、`.env`等の自動読み込み無効化を維持する。
- 設定値の形式検証と、送信直前の必須情報確認を分ける。`--help`、`--version`、送信対象なしで認証情報を要求しない。

### レビューの意味

- Git収集、無視・機密・生成物の除外、差分とプロジェクトの評価範囲を変更しない。
- 判定閾値`0.3 / 0.7 / 0.9`と終了コード`0 / 1 / 2`を維持する。未完了はBLOCKより優先して`2`になる。
- 詳細レビューの候補、選択順、元の判定との独立性を維持し、位置取得のために入力を読み直さない。
- プロジェクト分割は一括評価と同等でないことを表示する。単独でも過大なファイルを切り詰めて成功扱いしない。

Clefの文書には長いテキスト`state`を切り詰めるとあります。この点は[調査記録](decision-provider-research.md)と実装計画P0の公開前確認事項です。バイト数による制限だけで、切り詰めが絶対に起きないと断言しないでください。

## 文書は利用者と保守担当者に分ける

| 読者 | 目的 | 実装時の更新先 |
| --- | --- | --- |
| ローカル・CIの利用者 | 接続先と認証を安全に設定し、送信先・対応範囲・失敗時の挙動を知る。 | `README.md`、`README-ja.md`の設定、プロジェクト分割、詳細、プライバシーの各説明。 |
| 開発・保守担当者 | アダプターの契約、回答検証、ID変換、入力上限、テスト方法を確認する。 | この概要を実装後の内部仕様へ更新し、調査記録と実装計画には経緯・検証結果を残す。 |

画像入力、自動フェイルオーバー、両モデル同時実行、新しいAI基盤、判定方針の変更は今回の対象外です。

完全性保証を将来提供するには、Hosted RESTの切り詰め防止・検出か、正確な入力予算の契約が必要です。現在はその保証を前提にせず利用できる方針です。短い診断、HTTP 200、回答ID、usageから全文評価済みとは主張しません。
