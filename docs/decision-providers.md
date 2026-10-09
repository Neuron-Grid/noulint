# TypeSafe AIとCloudflare Clefを共通の判断境界で扱う

両サービスの接続を保守する際は、まず以下の対応範囲を確認してください。接続先URLの変更だけでは両対応になりません。

**現行判断: Cloudflareの正式な入力完全性保証は必須ではありません。代わりにNoulint自身のSource / Rule / Evaluation / Aggregation検証を必須とし、どれか一つでも不完全・不明ならERRORにします。警告だけで通常判定を返す経路も廃止しました。** 更新日: 2026-10-10。実装済みの検査と未完了のHosted検証を区別してください。利用方法は[README-ja.md](../README-ja.md)、最新の実測と検証状況は[2026-10-09の記録](decision-provider-research.md#2026-10-09-hosted-calibration-and-current-verification-status)と[実装計画](decision-provider-implementation-plan.md#2026-10-09-hosted-calibration-and-validation-status)を参照してください。必要なHosted plateauは未確認で、Clefの通常accept、cache再確認、飽和拒否は本番検証済みではありません。請求額とモデル品質も未確認です。

## 実装済みの内部契約（P1）

- `src/type/review/request.ts`の`DecisionInput`と`EvaluateDecision`が、SDK非依存の`state`・Noul質問から検証済み`ReviewResult`への境界です。`client.ts`は既存のレビュー方針でstateを作り、この操作を呼びます。
- `src/review/providers/typesafe.ts`だけがSDKをimportします。モデルは`jev-latest`、既存HTTPSカスタムURLも維持します。SDK既定のタイムアウト・再試行、ログ無効化、リダイレクト拒否を使います。
- `src/review/decision.ts`は要求ID完全一致、wire上の`type: noul`、有限な`0..1`、空白だけでないmodel、非負の安全な整数のusageを検証します。回答やメタデータの補完はしません。TypeSafeのmodelはaliasとの一致を要求しません。Clefは要求した短いモデル名との完全一致を追加で要求します。
- 内部回答は`{ noul: number }`だけです。詳細処理はwire上の`type`を再検証せず、正規化済み結果を使います。confidenceは追加しません。
- TypeSafeではHTTP `400`かつ`detail.error_type === "max_tokens_exceeded"`だけを`InputLimitError`に変換します。Clefは観測済みのusage飽和・probe余裕不足とactual要求のHTTP `413` / code `5021`を`InputLimitError`にします。その他の`413`は`RequestBodyLimitError`です。TypeSafeは既存のプロジェクト分割・詳細batch分割を維持します。Clefのproject一括評価が上限を超える場合は、ファイル間の関係を保証できないため追加partition要求を送らずERRORにします。Clefの詳細質問batchは全文contextを維持したまま分割できます。校正中の`413`、probe-onlyの飽和、不明なusageは分割の根拠にせずERRORです。API失敗の生の内容は表示しません。

`test/decision-providers.test.ts`はTypeSafe、`test/cloudflare-clef.test.ts`はClef通常評価と診断用通信のHTTP境界を差し替えた固定fixture試験です。Clefには合成fixtureに加え、実測した検証済みフィールドを再構成したfixtureを区別して置いています。`test/provider-selection.test.ts`と既存テストでCLI・公開API・分割・詳細も回帰確認しています。通常テストは実APIを呼びません。現行のHosted測定と未完了の受入範囲は[2026-10-09の実API記録](decision-provider-research.md#2026-10-09-hosted-calibration-and-current-verification-status)を参照してください。

## 明示選択とClefの現在の境界

`resolveApiConfig`は`NOULINT_PROVIDER=typesafe|cloudflare`を解決します。既定はTypeSafeです。Cloudflareでは`CLOUDFLARE_ACCOUNT_ID`・`CLOUDFLARE_API_TOKEN`と、任意の`NOULINT_CLOUDFLARE_MODEL=clef|clef-flash`を使います。既定モデルは`clef`です。未選択サービスの認証は使わず、Cloudflareと`NOULINT_API_URL`・`NOULINT_API_KEY`の併用は拒否します。

公開`ReviewOptions`は`provider`で次のどちらかを取ります。`runReview`自体は環境変数を読みません。

- `{ name: "typesafe", apiKey?, apiUrl? }`
- `{ name: "cloudflare", accountId?, apiToken?, model? }`

旧`apiKey`・`apiUrl`・`apiKeyEnvironmentVariable`はTypeSafeとして維持し、`provider`との併用を拒否します。形式検証は入力収集より先、認証の必須確認は対象ありの場合だけです。help/versionは設定解決を通りません。

`src/review/providers/cloudflare-clef.ts`には、目的の違う2つの経路があります。

| 操作 | 責務と制限 |
| --- | --- |
| `createClefEvaluator` | 通常・差分・プロジェクト・詳細に実行時usage検証を適用します。object stateはkey順を固定したJSON文字列にして送信します。検証に成功したprobeなしの回答だけを返します。body上限13 MiBはtoken予算ではありません。 |
| `createClefProbe` | 許可済みの無害な小さい入力でREST契約を確認する内部診断用です。CLI・公開indexからは呼べません。ソースから直接importできる内部モジュールであり、任意コードに対するセキュリティ境界ではありません。 |

通常評価と診断で共有するRESTの契約:

1. 固定HTTPSホスト`api.cloudflare.com`にBearer認証でPOSTします。公式モデルページで確認したURLは`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef`と`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef-flash`です。bodyのmodelはそれぞれ`clef`と`clef-flash`です。`input`wrapperはありません。
2. 質問は1〜64問です。内部IDを列挙順で`q0`等に対応付け、wire上のID完全一致と回答検証の後で復元します。`RULE:c1`と`RULE.c1`も衝突しません。
3. 成功封筒は`success: true`、空の`errors`、配列の`messages`、`result`を必須とします。両モデルの認証付き実応答で、`success: true`、空の`errors/messages`と検証可能な`result`を確認しました。
4. HTTPとbody読み取りを合わせて120秒で打ち切り、abortします。リダイレクト拒否、再試行0回です。実測した`429/4006`と公式文書の`429/3036`を日次枠超過として扱います。今回の4006応答に`Retry-After`はありませんでした。`413/5021`はactual入力のcontext上限として`InputLimitError`にし、他の`413`はbody上限として扱います。校正中の`413`はevaluatorを無効化し、分割で回避しません。
5. 通常評価はJSON bodyのUTF-8サイズを13 MiBに制限し、超過は送信前ERRORにします。内部probeは別途16 KiBに制限します。どちらもtoken数・入力完全性・料金の保証ではありません。画像入力は実装しません。

### Runtime audit integrity

`AuditObligation = Scope * Rule`をHTTP要求より先に固定します。`src/review/audit.ts`の構造はprovider非依存ですが、今回の厳格な監査経路への適用はClefです。TypeSafeのSDK、既存context上限、判定意味論は変更しません。既存の成功actual-response usageは維持します。usage記録ではevaluationとintegrity/conformanceのrequestを分け、成功応答の実測値、再試行・拒否を含む要求数、既知/未知usageを区別します。transport status `0`などusageを得られない要求はunknownとして数えます。usage集計は請求額ではありません。

| 層 | 機械的な検証 |
| --- | --- |
| Source | 収集した入力を複製・deep-freeze。各ファイルのpath、UTF-8 byte length、SHA-256、半開区間`[start,end)`を記録。coreの和集合が対象全体に一致し、重複しないことを検証。contextの重複は所有権に数えない。 |
| Rule | source modeに対応する既存質問・criteria・version・applicabilityをmanifestへ固定し、個別hashと全体hashを記録。送信直前の集合一致を要求。64問を超える場合のbatch分割も全質問IDを照合。 |
| Evaluation | 各義務の回答とrequest証跡を対応付ける。Clef adapter内でusageの差分・成長・飽和・反復安定性を検査。応答ID、model、schema、型、確率、usageを厳密検証。 |
| Aggregation | planned、evaluated、aggregated、request証跡のobligation集合が重複なく一致することを要求。確率と既存`classify`結果も照合し、集約hashへ含める。 |

projectのcoreはファイル全文です。Clefでは全体の一括評価を必須とし、上限超過時は追加のファイル群分割を送信せずERRORにします。ファイル内byte chunkingは追加していません。差分ではdiff全体がcoreで、ファイルは文脈です。文脈もsnapshot・送信照合の対象で、欠落を許しません。source mode、除外方針、差分本文の扱いは[README](../README-ja.md#プライバシーと-api-に送信するデータ)の範囲です。

Clefの収集では補足contextを切り詰めず、外部diff・textconvを無効にし、不正UTF-8を拒否します。読み取れない・未対応の対象、truncated marker、pathの欠落・重複はERRORです。snapshotは収集済みメモリ入力を固定したものです。最初のHTTP要求前に`ReviewInput`全体を再収集して照合し、certificateを公開する直前にも再収集します。内容またはmembershipの不一致はERRORです。ただし、複数ファイルとGitを同時刻に固定するfilesystem transactionではなく、ABA変更を証明できません。

#### Clef differential probe

同じmodel・wire質問集合を使い、次をadapter内で検証します。

1. 空stateのbaselineと、未加工actualのusageを測定する。
2. ASCII digits/spacesのpaddingを指数的に増やし、usageが増えなくなるまで段階を測ります。成長域を通過した後は最大4096-byte刻みで伸ばし、上限を定数に固定しません。少なくとも3つの異なる増加状態、2回以上のusage増加、3点のplateauを要求します。公称65,536、公開helperの16,384、候補値256,000を固定上限として採用しません。
3. actualとactual＋suffixを反復測定します。`baseline < actual < actual+probe < observed ceiling`、probe入力によるusage増分32 tokens以上、probe-only増分との差3 tokens以内を要求します。同じ入力の反復ではinput usageを照合し、output usageは別に扱います。
4. 校正済み質問集合でもbaselineとactualを再測定し、cache再確認では4096-byte刻みを2回追加してceilingを照合します。paddingを倍増させて代用しません。末尾にbaselineとactualを再測定し、途中の変化も検出します。
5. probe付きの判断は捨て、元のactual回答だけを採用する。probeが意味的に判断を変えても、採用回答へ混ぜない。

元のactualを含む合計は、冷状態の校正で最大29 HTTP要求、校正済みで12要求です。各要求は120秒・13 MiBまで、校正は最大19段階です。飽和点が確認できない、body制限に先に達する、usageが減る・不安定・増分不整合なら、そのevaluatorを無効にしてERRORにします。actualまたはactual＋suffixの観測ceiling到達は入力上限として扱います。詳細質問batchは全文contextを保って分割できますが、projectのファイル分割による完全性不足は許容しません。probe-onlyの飽和や増分不整合はERRORです。反復は整合性測定であり、HTTP失敗の再試行ではありません。詳細質問batchでは複数評価が発生し、run全体の費用上限ではありません。

#### 証跡とfail-closed

`DecisionEvidence`は要求fingerprint、serialized state hash、question-set hash、手法名、各測定usageを持ちます。質問集合のhashとrule manifest hashは別物であり、上書きしません。内部`runReviewRequest`のoptional certificate callbackは、全検証完了後にsnapshot metadata、rules、obligations、request証跡、集約結果とhashを受け取れます。公開`runReview`の返却形式は変えません。CLIはplan・aggregation hashと義務数だけを表示し、証跡を自動保存しません。

詳細評価は、選択されたscopeごとに全候補質問をbatch化前に固定します。各候補質問はその候補に属するscopeだけへ対応付け、無関係なファイルの評価済み義務に複製しません。重なる候補は独立した位置評価であり、source coreの二重所有ではありません。質問・回答・証跡・位置集約の全集合を検証して別certificateにします。通常と詳細のどれかが未完了なら、通常判定と成功certificateを出力せずERRORです。既存の詳細選択上限で対象外となる質問や、モデルが箇所を特定できないことは、輸送完全性の欠落とは区別します。

内蔵ルールの相互関係には全体contextが必要です。Clef projectの上限超過では追加partition要求を送らずERRORにし、certificateや通常判定を出しません。質問batchの部分失敗でも、採用しなかった既知usageと失敗要求数を保持します。TypeSafeでは既存のpartition結果と意味論を維持し、Clef形式のcertificateは追加しません。

missing / duplicate / unknown obligation・answer、wire ID復元失敗、重複JSON key（escape後同値を含む）、model不一致、追加を含むschema不一致、型不一致、NaN/Infinity、確率範囲外、criteria形状不正、choice/score混入、usage不正は拒否します。全質問と全区分が揃ってから既存閾値で最終判定を返します。

#### 残存リスクと再調査条件

公開実装ではusageは切り詰め後のsystem・質問・criteria・stateを数え、stateは末尾を切ります。Hostedに同じ契約はありません。Noulintが実測するのは、同じ質問集合で有効入力usageが安定した上限まで増えるという動作仮説です。先頭切り・末尾切りのいずれも、このcounterモデルなら飽和として検出しますが、任意の内容依存前処理、質問本文の隠れた書換え、不正確な計数、検査間だけのrouting変更は検出しきれません。暗号学的な全文到達証明とは呼びません。

2026-10-09のHosted校正では両モデルの短入力成長・反復安定性・overflowを実測しましたが、必要なplateauを確認する前にquotaで停止しました。repository全体のClef自己監査は両モデルとも最初の要求が413となり、追加partition・通常判定・certificateなしのERRORでした。この入力上限はquotaとは別の阻害要因です。TypeSafeの最終自己監査はPASSですが、Clef完全性検証の代用ではありません。過去の短文2問の成功記録も今回のconformance成功の代用ではありません。通常入力のaccept、cache再確認、実測ceilingへの到達によるsaturation rejectionはいずれもHostedで未検証です。schema、model alias、tokenization、usage挙動の変更、誤受理の報告、校正不能の増加があれば、一次資料と合成failure fixtureを更新し、無害入力の実API検証をquotaと予算の範囲で再実施します。正式なreject-on-overflow等が追加されれば検証を簡素化できますが、その提供待ちは実装の停止条件ではありません。モデルの誤判定や分割間の関係未評価は、完全性と別の品質・監査範囲の制限です。

2026-10-08時点では、ユーザーの明示許可により無害な短文・2問をFlashとClefに各1回送信し、両方ともHTTP 200でした。これは旧REST契約の診断記録であり、現行conformance方式の成功ではありません。2026-10-09の校正とquotaの観測は[最新の実API試験記録](decision-provider-research.md#2026-10-09-hosted-calibration-and-current-verification-status)を参照してください。

### 方針変更前の記録: 2026-10-08のP0再調査

`405fe62`の実装、公式資料、revisionを固定した公開helper、認証付きモデルschemaを照合しました。両モデルともHostedの表示上限は65,536 tokensで、schemaは長いstateの切り詰めを明記しています。公開helperの既定16,384、モデル・tokenizer設定の262,144とは別の値であり、Hostedの実入力予算に転用できません。

追加の実API確認はschema取得2 GETと、短い構造化state・2問の2 POSTだけです。両モデルでHTTP 200、回答・ID復元の検証成功、usageは各244入力・0出力tokensでした。完全性を保証するフィールドや制御方法は得られず、通常経路をprobeへ接続していません。今回の実応答から確認したフィールドだけを文書へ記録し、既存の合成fixture・過去の実応答由来fixtureとは区別します。

この調査時点の送信前ERRORは停止措置であり、当時の修正の完成品や承認済みの限定レビュー対応とは扱いませんでした。Cloudflareへ確認すべき契約は[調査記録の再開条件](decision-provider-research.md#cloudflareへの確認事項と再開条件)、ローカル試験・送信前停止の結果は[最新の検証記録](decision-provider-implementation-plan.md#2026-10-08-head-405fe62での再開結果)を参照してください。

## 以下の設計記録の位置付け

以下は2026-10-07の設計記録です。以下の「未解決」「再開条件」は当時の状態です。Cloudflareの正式保証を必須にする停止条件と、その後の警告のみで利用する中間方針は、いずれも現行要件ではありません。現在は上記のNoulint実行時検証を必須とします。上に記した現行契約と、実装計画末尾の最新検証を優先してください。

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

旧判断の変更理由と一次資料は[研究記録の現行判断](decision-provider-research.md#current-decision-runtime-integrity)を参照してください。短い診断、HTTP 200、回答ID一致、usage単一値だけでは全文到達を主張しません。現行方式は複数の実測と義務集合の照合を要求します。
