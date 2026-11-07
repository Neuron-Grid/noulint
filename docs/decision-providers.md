# System Oneプロバイダーの実装とreadiness

このページはプロバイダー保守担当者向けです。現在の正規境界、監査完全性の検証、モデルごとのadmission予算、readinessをまとめます。実APIの結果は、日付と実行経路を確認してから別途記録してください。

## 現在のreadiness

| Provider / model | 選択 | Readiness |
| --- | --- | --- |
| TypeSafe / Jev `jev-latest` | 既定 | `baseline`。`self-audited`（certificate readiness `ready`）は2026-10-11の`jev-1.13.0`実行を記録する。当時はpartition-local評価であり、現在のsource snapshotやmodelの判定精度を保証しない。`jev-latest`は現在別のバージョンを指している可能性がある。Noulint coreの本番承認とは別。 |
| Cloudflare / Clef | `NOULINT_PROVIDER=cloudflare` | `experimental-opt-in`。CLIでは`--experimental-provider`が必要。 |
| Cloudflare / Clef-flash | Cloudflare model binding | `experimental-opt-in`。CLIでは`--experimental-provider`が必要。 |
| User-defined System One | `~/.config/noulint/config.toml` | `baseline`または`experimental-opt-in`を宣言する。validationは`pending-evidence`で固定される。 |

限定API conformanceではadapter応答を確認しました。2026-10-10のproduction CLI full self-auditは、Jevのローカルbyte予算超過でfail-closedしました。20 obligationがすべて`ERROR`となり、questionは送信されず、aggregationとcertificateも発行されていません。

[Context partition](#context-partition)導入後の2026-10-11 self-auditは、当時のpartition-local契約のもとでexit 0となり、103 partition、103 HTTP request（全てHTTP 200）、2,060 evaluationを含むcertificateを公開しました（[記録](decision-provider-research.md#2026-10-11-production-cli-self-audit)）。このcertificateは現在のsource snapshotやmodelの判定精度を保証する証拠ではありません。Jevのreadiness記録も当時のbinding評価を示します。Noulint coreのproduction readinessは別の判断で、未承認のままです。詳細は[API verification](decision-provider-research.md#2026-10-10-production-adapter-api-verification)と[CLI self-audit](decision-provider-research.md#2026-10-10-production-cli-self-audit)を参照してください。過去の実API測定、合成fixture、現在の保証を混同しないでください。設計変更の根拠は[研究記録](decision-provider-research.md#current-decision-runtime-integrity)、時点別の実行記録は[実装計画](decision-provider-implementation-plan.md)にあります。

## 現在の検証状況

2026-10-12に記録したself-audit構造改善後の検証値は当時の履歴です。R01〜R04の現在の修正に対する回帰test、typecheck、Biome、buildおよび自己監査の結果は、完了後に研究記録へ追記します。過去の構造改善の判断は[研究記録](decision-provider-research.md#2026-10-12-jev-self-audit-structural-improvements)を参照してください。

## ユーザー設定のカスタムprovider

System One互換APIを試す場合は、`~/.config/noulint/config.toml`で選択と接続を定義します。CLIだけがこのファイルを読みます。libraryの`runReview`は、これまでどおり明示的な接続optionを使います。

```toml
version = 1
model_provider = "team-api"
model = "review-model"

[model_providers.team-api]
base_url = "https://system-one.example"
model = "vendor-model-v1"
env_key = "TEAM_SYSTEM_ONE_API_KEY"
response_model = { match = "prefix", prefix = "vendor-model-" }

[model_providers.team-api.http_headers]
"X-Client" = "noulint"

[model_providers.team-api.env_http_headers]
"X-Tenant" = "TEAM_SYSTEM_ONE_TENANT"

[model_providers.team-api.readiness]
eligibility = "experimental-opt-in"
```

ルートの`model_provider`と`model`は、選択するprovider IDと論理model IDです。provider table内の`model`は送信するmodel名です。カスタムbindingではそれぞれ`custom-provider:<provider ID>`、`custom-model:<logical model ID>`というcanonical IDになります。IDは`[a-z][a-z0-9_-]{0,63}`に合う文字列です。`typesafe`と`cloudflare`は予約IDで、カスタム定義へ登録できません。組み込みは`typesafe`と`jev`、または`cloudflare`と`clef`／`clef-flash`の組み合わせで選びます。

TOMLのrootでは`version = 1`、`model_provider`、`model`が必須です。`model_providers`と`exclude`は任意です。rootと全nested tableで未知のkeyを拒否します。ユーザー設定は`~/.config/noulint/config.toml`から読みます。repository内の設定ファイルはprovider選択に使いません。設定ファイルが存在して必須root項目が欠けている場合もエラーです。ユーザー設定に`exclude`がある場合、CLIはリポジトリ設定より優先し、空配列も明示的な指定として扱います。

カスタムprovider tableは次のkeyを受け付けます。

| Key | 型と条件 |
| --- | --- |
| `base_url` | 必須のHTTPS絶対URL。認証情報、query、fragment、空白、制御文字、backslash、不正なportを拒否し、末尾のslashを正規化する。 |
| `model` | 必須の非空文字列。前後の空白と制御文字を含めない。requestのmodel名として送る。 |
| `env_key` | 任意の環境変数名。省略時はAuthorizationを送らない。指定時は送信前に値を要求する。 |
| `response_model` | 任意の`{ match = "exact", model = "..." }`または`{ match = "prefix", prefix = "..." }`。既定は送信modelとのexact一致。 |
| `readiness` | 任意の`{ eligibility = "baseline" }`または`{ eligibility = "experimental-opt-in" }`。既定はexperimental。`validation`は指定できない。 |

次のkeyも任意です。各tableはこれ以外のkeyを受け付けません。

| Key | 型 |
| --- | --- |
| `http_headers` | header nameと静的文字列値のmap |
| `env_http_headers` | header nameと環境変数名のmap |
| budget fields | 下表の整数値 |
| `max_questions` | 指定する場合は正の安全な整数。省略時は個別上限なし。 |

`http_headers`は静的な文字列値のmap、`env_http_headers`は環境変数名のmapです。header nameはHTTP token構文、valueは前後空白のない表示可能ASCII文字列に限ります。重複名は大小文字を無視して拒否します。次のheader名は使用できません。

| 拒否するheader | 名前 |
| --- | --- |
| 認証・形式 | `Authorization`, `Content-Type`, `Accept` |
| 接続先・body | `Host`, `Content-Length`, `Content-Encoding`, `Transfer-Encoding` |
| 接続制御 | `Connection`, `Keep-Alive`, `TE`, `Trailer`, `Upgrade`, `Expect` |
| proxy | `Proxy-*` |

カスタムのbudget keyは次のとおりです。いずれも省略できます。

| Key | 既定値 |
| --- | ---: |
| `context_window_tokens` | 64,000 |
| `context_safety_margin_tokens` | 16,000 |
| `max_input_bytes` | 48,000 |
| `max_state_plus_longest_question_tokens` | 32,000 |
| `state_question_safety_margin_tokens` | 8,000 |

| Key | 既定値 |
| --- | ---: |
| `max_body_bytes` | 1,048,576 |
| `max_response_bytes` | 1,048,576 |
| `max_questions` | 個別上限なし（`null`） |
| `timeout_ms` | 30,000 |

上限は正の安全な整数、safety marginは0以上かつ対応する上限未満です。`timeout_ms`の最大値は2,147,483,647です。`max_questions`は、指定する場合に正の安全な整数です。これらはローカルのadmission制限であり、provider側のcapacityを保証しません。

カスタムbindingは`noul`、`choice`、`score` question typeとquestion IDのpreserveを使います。request bodyは`{ model, state, questions }`で、送信先は`<base_url>/v1/systemone`です。Cloudflare envelope解除やscore補正、TypeSafe固有の入力上限判定は適用しません。応答は共有のstrict System One validatorで検査します。

カスタムbindingは`modelFamily = "system-one"`、`modelVersion = "unversioned"`、`providerVersion = "user-defined-v1"`、`capabilityVersion = "system-one-custom-capabilities-v1"`を使います。limitationsは、既定値と利用者宣言のbudgetがproviderで検証されていないこと、live conformanceが確立していないこと、reported usageがcontext coverageを証明しないことを記録します。live conformanceがなくても`eligibility = "baseline"`は宣言できますが、readinessは`pending-evidence`のままです。

設定ファイルがある場合、`NOULINT_PROVIDER`が設定内の選択と異なるとエラーです。同じ選択は許可されます。Cloudflareの`NOULINT_CLOUDFLARE_MODEL`も、設定内のmodelと異なる場合はエラーです。Cloudflareまたはカスタムproviderでは、空値を含め`NOULINT_API_URL`か`NOULINT_API_KEY`が設定されているとエラーになります。TypeSafeでは既存の認証設定を使います。選択していないproviderのcredentialは参照しません。`NOULINT_API_URL`と`NOULINT_API_KEY`はTypeSafe専用で、将来削除予定です。

既定budget、明示budgetともにlocal safety limitです。custom capabilitiesはlive provider limitを裏付けません。カスタムbindingのvalidationは常に`pending-evidence`で、`baseline`を宣言してもcertificate readinessは`ready`になりません。

Custom certificateはversion 3で、bindingとuser-config provenance evidenceを含みます。built-in certificateはversion 2、certificate bundleはversion 1のままです。定義hashにはbinding、origin、base URL、header名、`env_key`に指定した環境変数名を含めます。API key、静的header値、環境変数から展開した値は、成功certificateと失敗証跡のどちらにも記録せず、hash化もしません。`--replan`はversion 3 certificate内のbindingを検証して使うため、現在のユーザー設定やcredentialを読みません。署名と、保存されたpayloadからplan全体を独立に再導出する検証は行いません。

## 正規のSystem One境界

provider、model、provider/model bindingを別のIDとして管理します。モデルを特定provider専属とはみなしません。接続先、認証、provider固有の応答補正はadapterとcatalogに置きます。共通のwire表現は`src/audit/system-one/wire.ts`に定義し、計画時の正確なbody予算測定とadapterで共有します。これにより予算判定がProviderの通信実装を参照せず、実際に送るbodyと同じbytesを測定できます。

```text
filesystem
→ immutable source snapshot
→ rule and question manifests
→ AuditObligations
→ ContextPlans
→ canonical System One request
→ provider adapter
→ validated evaluations
→ aggregation
→ certificate
```

正規interfaceは`SystemOneProvider`です。評価入力にはJSON stateと型付きquestionを使い、結果にはprovider、model、capability、回答ID、usage attempt、request hashを保持します。外部応答はuntrusted inputとして厳密に検証します。欠落、重複、未知ID、型不一致、範囲外の数値、壊れたJSON、部分失敗を成功扱いしません。

実装の責務と依存方向は次のとおりです。

| 配置 | 責務と依存 |
| --- | --- |
| `src/audit/` | ルール、source snapshotの値、MECE計画、contextとcoverage、回答とusageの検証、集約、証明書内容を所有します。Git、filesystem、HTTP、環境変数、console、具体的なProviderに依存しません。 |
| `src/engine/` | canonical Provider portを受け取り、計画順にrequestを実行して評価と試行台帳を集めます。監査規則と不変条件はAudit Coreから使い、非同期処理の共通helperは`src/shared/async.ts`から使います。不許可requestがあれば送信せず、最初の失敗後は残りを未送信として記録します。 |
| `src/adapters/`、`src/git/` | Provider通信、source収集、no-follow読取、Worker、Git、証明書の永続化を担当します。Providerの登録と認証は`src/adapters/providers/registry.ts`で組み立てます。 |
| `src/reporting/`、`src/cli/` | `src/reporting/row.ts`が表示専用のchannelを監査の判定型から分けます。reportingは判定から表示行・終了コードへ変換し、console出力とCLI引数を担当します。公開結果の`exitCode`は維持します。 |
| `src/review/` | 設定、adapter、Engine、reportingを組み立てます。`prepare.ts`が公開前の監査を完了し、`request.ts`がsnapshot検証を待ち、証明書callback、通常出力の順に公開します。 |
| `src/shared/` | `src/shared/async.ts`がengineとadaptersで使う、順序を保つ非同期処理と失敗を値として扱うhelperを提供します。 |

`src/index.ts`がpackageの公開APIです。`src/type/`は既存の型を所有元からnamed re-exportする互換窓口で、`src/type/review.ts`はreview結果・usageの既存型exportを維持します。内部moduleは所有元を直接importします。依存の許可範囲は`.agent/domain-map.json`に定義し、`test/architecture.test.ts`で所有範囲と許可依存を固定した契約と照合します。AdaptersからEngineへの参照はportに限定します。

依存先はプロジェクトの`tsconfig.json`を継承したTypeScriptのモジュール解決で判定します。通常のimport、型だけのimport、re-export、文字列リテラルのdynamic importとrequireを辺として記録し、ファイル単位とドメイン単位の循環を検査します。未解決の内部参照と、依存先を静的に決められないdynamic importやrequireは検査エラーにします。禁止module判定はprefix付きとbare builtin名を扱い、Audit CoreとEngineの外部I/O、時刻、乱数の直接参照も検査します。この二つのドメインでは、検証済みの`crypto`と`path/posix`以外の外部moduleも未検証として拒否します。`crypto`のruntime bindingは`createHash`の名前付きimport・re-exportに限定します。別名を介した任意の呼び出しや反射的なアクセス、`path/posix`のすべての呼び出しの純粋性まで証明する検査ではないため、意味的な責務はコードレビューで別途確認します。

証明書の内容とbundle serialization/hash validationは`src/audit/mece/certificate.ts`が所有します。`src/adapters/certificate.ts`は出力pathを検証し、bytesをstageしてsnapshot検証後に新規fileとして公開します。公開失敗時のrollbackと既知の競合範囲は[証明書の説明](../README-ja.md#使い方)を参照してください。

通常経路と旧SDK evaluatorは、同じ登録bindingの`jev-latest` aliasを送信します。通常経路は応答の`model`が`jev-`で始まることを検証し、1回の監査で異なるモデル名が混在すればERRORにします。旧SDK evaluatorは空でない`model`だけを検証します。旧SDK evaluatorのretryとtimeoutは引き続きSDK既定値です。Cloudflare adapterはカタログ上のモデルbindingを選びます。自動provider fallbackはありません。CLIの認証情報もproviderを自動選択しません。

## 組み込みbindingの実装手順

標準System One APIを使うユーザー定義providerは、ユーザー設定だけで登録できます。adapter code、catalog、core selection logicは追加しません。Noulint独自のtransportやresponse contractを持つprovider/modelを組み込みとして保守する場合は、次の手順を使います。

新しいbindingを追加するときは、次の境界に変更を閉じ込めます。

1. `src/audit/system-one/model.ts`でprovider/model IDとcanonical型、`src/engine/ports/system-one.ts`でProvider portを確認します。provider、model、provider/model bindingは別identityです。
2. `src/adapters/providers/system-one/catalog.ts`にprovider/model definition、binding、capability、limits、usage semantics、conformance mode、readinessを登録します。`src/adapters/providers/registry.ts`の`PROVIDER_ADAPTERS`に、そのproviderのmodel選択とadapter生成を1 entryとして登録します。selection処理にprovider別の分岐は追加しません。
3. `src/adapters/providers/<adapter>.ts`で`SystemOneWireProtocol`を定義し、`src/adapters/providers/system-one/adapter.ts`の`createSystemOneAdapter`で`SystemOneProvider`にします。protocolが持つのは、provider identity、endpoint、credential、成功payloadの正規化、usageの読取、入力上限による拒否の判定だけです。readinessとbudgetの判定、wire question IDとbodyの生成（`src/audit/system-one/wire.ts`）、HTTP試行、canonical resultへの写像、attempt ledgerは全providerで共有します。共通のstrict request/response validationは`src/audit/system-one/contract.ts`、hashing・immutable valueは`src/audit/system-one/foundation.ts`、JSON形状の述語は`src/audit/system-one/json-shape.ts`、共通errorは`src/audit/system-one/errors.ts`を使います。request hashの定義は`src/audit/system-one-request.ts`にあり、MECE coreとContextPlanはprovider moduleを経由せずにこれを使います。HTTP POSTの試行・bounded retry・usage attemptの記録・失敗分類は`src/adapters/providers/system-one/exchange.ts`の`exchangeSystemOneRequest`に共通化しています。bounded HTTP transport自体は`src/adapters/providers/system-one/http.ts`です。transportは`fetch`として明示的に渡します。adapter生成時にbindingを深くcopyしてfreezeし、protocolとtransportを保持する設定も独立したcopyへ固定するため、呼出側の後続変更で送信先や監査条件は変わりません。`runReview`の`ReviewOptions.fetch`と`ReviewOptions.output`で、HTTP transportと報告行の出力先を差し替えられます。省略時は、provider生成時に固定したglobal `fetch`の関数参照とconsoleを使います。生成後のglobal `fetch`差し替えは既存providerのtransportを変えません。`src/adapters/providers/system-one/core.ts`は既存のnamed exportを維持する互換窓口です。`src/adapters/providers/typesafe.ts`がcanonical Jev adapter、`src/adapters/providers/typesafe/decision.ts`が旧SDK evaluator、`src/adapters/providers/typesafe/input-limit.ts`が両経路の上限エラー判定を担当します。`src/adapters/providers/cloudflare-clef.ts`のHTTP実行と`src/adapters/providers/cloudflare-clef/response.ts`の応答正規化を分離し、provider固有の補正はこのadapter内に留めます。接続設定が増える場合は`src/config/model.ts`と`src/config/api-config.ts`（明示的なoptionの検証と正規化）を更新します。CLIの環境変数からoptionへの対応は`src/config/environment.ts`が担当し、どのproviderのresolverも同じ`runReview`接続option形を返します。CLI選択やopt-inが必要な場合はCLI optionの型とparserも更新します。
4. `test/system-one-test-helpers.ts`の`providerCases`へ追加し、`test/system-one.test.ts`と`test/provider-contract.test.ts`の共有adapter contract testsを通します。attempt/retryは`test/system-one-transport.test.ts`、binding/capabilityは`test/system-one-capabilities.test.ts`、bounded HTTPは`test/system-one-http.test.ts`で確認します。設定選択、CLI設定、監査フローはそれぞれ`test/provider-selection.test.ts`、`test/provider-cli-config.test.ts`、`test/provider-audit-flow.test.ts`で確認します。
5. `scripts/verify-system-one.ts`で承認された実API conformanceを確認し、実結果を研究記録とreadinessへ反映します。診断用の回答集計とサイズ制限付きJSON読取は`scripts/system-one-verification/diagnostics.ts`が担当します。offline fixtureはHosted evidenceの代わりになりません。adapter検証だけでfull self-auditやproduction readinessを宣言しません。

通常のconformance検証では、設定済みのローカルbyte上限を超える要求がHTTP送信前に拒否されることを確認します。上限が未設定のbindingは`local-byte-budget-not-configured`と報告し、小入力のAPI検証へ進みます。この報告は上限拒否の検証成功やprovider容量の証明を意味しません。

provider固有の分岐をaudit coreへ広げず、監査義務、aggregation、certificateの意味を変更しません。

## AuditObligationとContextPlan

既定の20 ruleはversion 3の`global` scopeで、`@target` source全体を必要とし、配送には標準で`source-partitions`を使います。project監査ではruleごとに1つ、change監査ではdiffごとに1つのobligationを決定的に作ります。rule・questionのID、version、definition hash、question hashを評価前に固定します。instructions、criteria、20個のquestion IDとquestion definition version 1は変えていません。組み込み質問は生成時に深くfreezeし、呼出側の変更で後続監査の意味が変わることを防ぎます。入力snapshot・custom rule・question・dependency relationは独立したcopyをplanへ固定し、呼出側の値をfreezeしません。不変化はproviderに依存しない`src/audit/immutable.ts`へ集約し、浅いfreezeと循環参照も扱います。

必要に応じてcustom ruleは`file`または`relation` scopeを指定できます。その場合は対象fileまたは依存relationごとにobligationを作ります。関係するsource pathとdependency relationはContextPlanへ記録します。fileごとの評価を複数回行っただけでは、file間の関係を評価した証拠になりません。

各ContextPlanは少なくとも次を固定します。

- obligation、rule、question、scopeのID
- 必須source、実際に選択したsource、欠落source
- dependency relation
- sourceごとの全byte範囲とcontent hash
- serialized stateとquestionのhash
- 選択bindingとcapability version
- 送信前のbyte budgetとadmission結果

ContextPlanは常に元のrequired contextを表し、各sourceを1つのfull-file chunkとして記録します。ContextPlanの`budget`と`capability`は、そのcontextを1 requestで送る場合の評価です。欠落source、truncated input、不完全なbyte coverage、budget以外のadmission失敗があれば、そのobligationは成功できません。

### Context partition

送信方法はContextPlanとは別の`ContextPartitionPlan`に記録します。同じsource、state、relation、rule policy、配送区分を持つContextPlanは1つのpartition planを共有し、各obligationはちょうど1つのpartition planに属します。built-in 20 ruleのversion 3は、標準で`source-partitions`を使います。partitionごとの結果を集約し、表示とcertificateに評価範囲を明記します。全source byteの被覆と評価集合の完全性は検証しますが、partitionをまたぐ意味的な関係を評価したとは扱いません。

- `whole-context`: 元のContextPlanのstateと全required sourceを1 partitionに保持します。小さい標準入力や、全文contextを明示的に要求するcustom ruleに使います。relation ruleもこの契約を維持します。
- `source-unit-packing`: `source-partitions`を使うruleのcontextが分割目安を超える場合、または不許可理由が`body-limit`、`input-byte-budget`、`state-plus-longest-question-budget`だけの場合に使います。missing source、truncation、dependency relation、experimental opt-in不足、unsupported question typeなどは分割で隠さず、不許可にします。

`ContextPartitionPlan.targetRequestBytes`には、serialized requestの分割目安24,000 bytesを記録し、plan IDとhashへ結び付けます。これはProvider capabilityや送信拒否の上限ではありません。Jevのrequest上限は`null`のままです。目安を超える分割不能な1行やquestionでも、bindingのadmissionが許せば送信します。有限のbinding予算は別に検証し、超過したrequestを送信しません。

partitionの計画は2層に分けます。`src/audit/partition.ts`はprovider非依存のpure moduleです。sourceをpath順に並べ、file、top-level block（空行の後のインデントなし行）、物理行の順に分割単位を細かくします。依存するsourceは、同じpartitionに収まる範囲でまとめます。`src/audit/mece/partition-plan.ts`は、送信時のadmissionと分割目安を別々に判定する`fits`を作ります。まず各予算への寄与が最大のquestionを個別に含めてsource contextを決め、後段でquestionを分割目安に収まるbatchへまとめます。questionの一括送信だけを理由に、個別なら収まるfileを分割しません。contextを大きく保つと、request件数や送信する本文の合計は増える場合があります。単一questionが目安を超えるだけでは拒否しません。provider固有の分岐はありません。change監査ではdiff全文を全partitionへ含め、周辺のcontext fileを分割します。

初期配置の後、分割されていないfileをsource ID順に一度ずつ見直します。移動元を空にせず、移動後の両partitionが`fits`を満たす場合だけfileを移動します。共置される静的依存の対の総数と、その両端が全文である対の数が、ともに増えることも条件です。最適配置や全依存の同時評価は保証しません。

被覆は次のように検証します。

- `verifyPartitionCoverage`: sourceごとにchunkを並べ、`[0, byteLength)`をgap、overlap、重複なしで覆うことを確認します。full chunkのhashはsnapshot manifestと照合し、pinned sourceは全partitionにfull chunkがあることを確認します。
- `assertPartitionContent`: plan作成時に、記録したbyte offsetだけからsnapshot本文を切り出します。chunk hash、行範囲、partition stateのhashを再計算します。
- `assertPartitionPlansIntegrity`: source本文なしで、partition planと各partitionのID binding、被覆記録、適用条件、rule policyを再検証します。各partitionが、割り当てられたobligationを1回ずつ質問することも確認します。
- `scripts/verify-certificate.ts`: 公開済みbundleを、監査coreを呼ばない独立実装で検証します。bundleのversion 1と既知kind、question definitionのversion 1を要求します。hash、source fileの再読込、chunk hash、被覆、request/partitionの対応、evaluationの組、集約を確認します。questionの親rule IDとversionを対応するenabled ruleへ照合し、partition IDもobligation集合・index・chunks・state hashから独立に再導出します。derived questionの親rule自体がmanifestに存在することは要求しません。`--replan`では現在のtreeからplanを作り直し、plan hashの一致も確認します。

`source-partitions`で分割するときに、1行を含むrequestや空partitionのrequestが有限予算に収まらない場合は、元のcontextを1 partitionとする`whole-context` planへ戻します。元のcontextがbindingのadmissionを満たす場合は全文を送信でき、満たさない場合は不許可にします。不許可のcontextには`context-partition-unit-exceeds-budget`（1行が入らない）または`context-partition-base-exceeds-budget`（空partitionでもquestionが入らない）を追加で記録し、そのquestionは`generated-not-sent`になります。`whole-context`を要求するruleは分割せず、予算を超えれば不許可にします。1件でも未許可requestがあれば全requestを送信しません。

evaluationは(obligation, partition)ごとに1件です。集約方法`max-over-partitions`は、各obligationについて全partitionの`answered` evaluationが1件ずつ揃ったときだけ、確率の最大値を結果にします。多数決はしません。最大値を出した`decisivePartitionIds`と、partition別結果の`partitionResultsHash`を残します。ERROR、未回答、欠落、重複、未知のpartition evaluationが1件でもあれば集約もcertificateも作りません。最大値を使うため、どこか1つのpartitionのBLOCKやUNCERTAINは、より低い値で上書きされません。

partition-localな評価では、異なるpartitionにあるコード同士の関係をまとめて評価しません。これは組み込みruleと、明示的に`source-partitions`を選んだcustom ruleで使う契約です。certificateの`evaluationScope: "partition-local"`がその範囲を示します。ファイル間の関係を全体として評価する必要があるruleは`whole-context`を要求し、予算を超えると成功扱いしません。

現行の`--details`はbuilt-in `DEFAULT` ruleから派生し、親ruleの`source-partitions`方針を継承します。候補位置を`contextAnchors`へ記録して該当partitionへ割り当て、候補位置と本文は質問にも含めます。detailのcertificateも評価範囲を`partition-local`として記録します。別途、明示的に`source-partitions`を選んだcustom ruleは、rule自身の`contextAnchors`を宣言できます。anchorは検証され、該当行を含むpartitionへのassignmentに使われます。この仕組みはcustom ruleを`--details`の派生ruleの親として扱うものではありません。旧certificateは当時記録したpartition-local契約に対する証跡であり、現在のsource snapshotやmodelの判定精度を保証しません。[S10の再現と現在のfail-closed動作](decision-provider-research.md#2026-10-22-s10の文脈分割と未許可要求の影響)を参照してください。

この範囲を検証できるよう、`src/audit/dependencies.ts`がsnapshot内のfile間の静的import依存を抽出します（`static-import-scan-v1`）。JSONC設定とpath aliasの解釈は`src/audit/dependencies/path-aliases.ts`が担当し、snapshotに収録された設定本文だけを使います。対象は相対pathとroot `tsconfig.json`の`compilerOptions.paths`で、`extends`はたどりません。以前は設定の解析失敗を「aliasなし」と扱っていましたが、現在は不正なJSONCやalias設定を明示的な失敗として返し、provider送信前に監査を止めます。一方、Git ignoreまたはTOMLの除外設定でroot `tsconfig.json`を除外した場合は設定本文がsnapshotに収録されないため、aliasなしとして扱い、エラーにはしません。このときalias経由の依存は記録されず、groupingにも使われません。重複keyも拒否し、完全一致のaliasを長いspecifierへ誤適用しません。文字列literalを引数に持つimport()/require()は、keyword・括弧・引数の間の空白とblock/line commentを読み飛ばして抽出します。計算されたspecifierやoptions付きdynamic importを含む全構文の網羅は保証しません。抽出は字句解析なので、文字列やcomment内のimport風の記述も依存に数えることがあります。package importは数えません。依存はpartitionのgroupingに使い、partition planの`dependencies`に全件を記録します。各依存には、両端のfileを同じpartitionが含むかどうか（`colocated`）と、分断数`splitCount`を付けます。`assertPartitionContent`は依存をsnapshotから再抽出し、`assertPartitionPlansIntegrity`は`colocated`をchunkから再計算します。依存の記録は分断を証明可能にするものです。分断された関係を評価したという証拠にはなりません。

過去には「global ruleは常に全文を1 requestで送り、超えれば送信前にERRORにする。source partition fallbackは行わない」としていました。2026-10-10のself-auditでは、約1.3 MBのglobal contextがJevの予算を超え、HTTP 0件・certificateなしでfail-closedしました（[自己監査記録](decision-provider-research.md#2026-10-10-production-cli-self-audit)）。2026-10-11にはpartition-localな評価をrule policyとして導入しましたが、source byteの被覆と回答集合の検証だけでは、異なるpartition間の意味上の関係を評価した証拠にならないことを確認しました。2026-10-22にはbuilt-in 20 ruleをversion 2の`whole-context`へ変更しました。2026-10-24には、汎用linterとしてソース分割を標準で使う要件に合わせ、version 3で`source-partitions`を標準へ戻しました。各部分の結果を集約し、評価範囲が部分単位であることと、部分間の意味的な関係は未証明であることを表示します。provider failure後にrequestを分割し直すことはありません。通常評価の再試行は、同じrequestを最大4 attemptまで送ります。

計画、評価、集約、certificateのobligation ID集合は重複なく一致しなければなりません。unknown、missing、duplicate、unsupported、unverifiable stateはERRORです。モデルが返した確率は判定精度の結果であり、pipeline完全性の証拠とは分けます。

## MECEの正式定義

MECEは、各pipeline段階の期待集合と実際の証跡を独立に照合する契約です。後段のもっともらしいmodel answerで前段の欠落を補えません。収集入口は`src/adapters/source.ts`です。`src/adapters/source/audit-snapshot.ts`は完全snapshotと同期・非同期の再検証を提供します。同期の`collectReviewInput`を維持し、`runReview`は内部の`collectReviewInputAsync`で条件に合うworking treeの読み取り・UTF-8復号・hash生成を並列化します。stagedのblob一括取得、snapshotのclosing pass、certificate公開前後の同期検証は維持します。MECEの内部実装は`src/audit/mece/`にあり、`source-manifest.ts`がsource manifest、`rule-manifest.ts`がrule/question定義、`obligations.ts`が義務と必須source、`plan.ts`がContextPlanとrequestの計画、`partition-plan.ts`がContextPlanの配送（whole-contextまたはsource partition）の計画と本文再検証、`plan-integrity.ts`が計画全体とrequestの再検証、`context-plan-integrity.ts`が個々のContextPlanのidentity・source/chunk coverage・capability検証、`partition-plan-integrity.ts`がpartition planの被覆と適用条件の検証を担当します。`evaluation.ts`と`evaluation-evidence.ts`が評価と証跡検証、`failure-report.ts`が未完了の証跡、`aggregation.ts`がpartition結果の集約、`certificate.ts`がcertificate生成と検証を担当します。provider非依存のpartition packingと被覆証明は`src/audit/partition.ts`にあります。`src/audit/mece.ts`は検証済みplanの作成入口です。`src/review/mece.ts`と`src/review/audit.ts`は既存のnamed exportを維持します。抽出moduleは内部実装であり、package entrypointの公開APIは`src/index.ts`のままです。

### Audit universe

まずsource modeとscopeを適用し、その後に obligation universe `U` を決定的に作ります。これはsourceとruleの単純なCartesian productではありません。

- `global`: enabled ruleごとに、projectまたはdiff scopeのobligationを1つ作ります。
- `file`: enabled ruleごとに、収集済みsource fileごとのobligationを作ります。
- `relation`: enabled ruleが宣言したdependency relationごとにobligationを作ります。

適用scopeに属さない組は`U`に入りません。obligation IDはscopeとrule/relationから決定的に作り、重複を許しません。

### 8つの独立した完全性条件

| Artifact | 期待集合と成功条件 | fail-closed条件 |
| --- | --- | --- |
| Source | 固定候補inventory `expectedSources`を、included filesと理由付きexclusionsへ一度ずつ分類します。included pathはsnapshot filesとactual sourcesに一致し、content hashも一致します。diff inputもbyte lengthとhashで固定します。TOMLによる除外は`reason: "configured"`と設定項目のpointerを記録し、snapshotは適用した設定のpath、content hash、filesystemまたはGit identity、exclude listも固定します。 | unknown、missing、duplicate、未分類path、truncated source、snapshot不一致はERRORです。`unsupported`または`read-error` exclusionがある監査はcertificateを作れません。 |
| Rule | built-in universeではexpected rule IDsとmanifest IDsが一致します。custom universeは呼出側が渡したrule definitionsから成り、definition、scope、required sources、relationsを検証します。disabled ruleは明示的な理由を持ちます。 | 欠落・未知・重複ID、重複question ID、不正なscope/relation、理由のないdisabled ruleはplan failureです。未提供のcustom ruleをcoreが推測することはできません。 |
| Question | enabled ruleが要求するquestion ID集合とquestion definitionsが完全一致し、型、version、parent rule、hashがplanに固定されます。 | missing/unknown/duplicate IDまたは不正なquestion definitionはplan failureです。質問definitionの欠落はevaluation lifecycleの`generated-not-sent`とは別の失敗です。 |
| AuditObligation | `U`から決定的に作ったobligation ID集合がplanned setです。各IDはscope、rule、対応するquestionへ一意に結び付きます。 | planned set内のduplicate、unknown、missing IDやscope適用の不一致はERRORです。 |
| Context | obligationごとにContextPlanを1つ作ります。required sources、source IDs、missing sources、dependency relations、included chunks、全byte範囲、content/state/question hashes、bindingとbudgetを照合します。各obligationはちょうど1つのpartition planに属し、そのpartitionが全source byteを1回ずつ被覆します。成功にはrequired sourceの欠落がなく、byte coverageがcompleteで、partition planと全requestがadmittedであることが必要です。 | source/relation不一致、hash不一致、duplicate/unknown chunk、partition間のgap/overlap、missing source、truncation、byte coverage不完全、capability不一致、分割不能なbudget超過はERRORです。 |
| Evaluation | (obligation, partition)ごとにterminal evaluationを1件だけ記録し、planned request、partition、ContextPlan、question、provider/model、hashへ結びます。成功certificateでは全件が`answered`で、確率とstatusが妥当です。 | `ERROR`または未回答evaluation、invalid probability/status、request/partition/context/question/evidenceの不一致はsuccessful certificateを禁止します。 |
| Aggregation | 成功時は各obligationを、そのpartition planの全partition結果の最大値として1件ずつ集約します。probabilityはfiniteな`0..1`で、statusは同じ確率のclassificationと一致します。 | missing/unknown/duplicate obligationまたはpartition evaluation、ERROR partition、無効probability、status不一致はERRORです。 |
| Certificate | manifests、snapshot、obligations、contexts、partition plans、evaluations、aggregation、request evidenceと各hashを再検証します。certificateのlifecycleは全obligationでcompleteです。provider readinessは別項目として記録します。 | 集合差、hash/evidence mismatch、ERROR/未回答、未admitted requestまたはpartition plan、certificate self-verification failureはcertificateを発行しません。 |

successful certificateでは、各項目のID配列から作る集合について、次がすべて等しく、各配列に重複がありません。

```text
planned
= contextPlanned
= evaluated
= aggregated
= certificate obligations
= U
```

`contextPlanned`はContextPlanの`obligationId`、`aggregated`はaggregation resultの`obligationId`、`certificate obligations`はcertificate内のobligation ID集合です。evaluationは、partition planごとの`obligationIds × partitions`の組の集合と、重複なく一致しなければなりません。certificateの`planned`、`evaluated`、`aggregated` fieldもそれぞれ同じ集合でなければなりません。件数が同じだけでは十分ではありません。

ContextPlanはruleが宣言したrequired sourcesとdependency relationsを正確に満たすか検証します。ただし、rule作者が意味上必要なsourceやdependencyを宣言し忘れていないことまでは自動証明しません。rule定義とdependency宣言の正しさは別の設計責務です。

contextの構築は`context-plan.ts`、選択bindingへの送信可否の判定は`capabilities.ts`が担当します。送信可否は予算・binding identity・readiness・必要機能・source不足・byte coverageを同じ関数で確認し、MECEのcontext整合性検査もその判定を再計算します。`context-plan.ts`からの既存の判定関数exportは維持しています。

`questionState`の現行値は`generated-not-sent`、`sent-unanswered`、`answer-malformed`、`answered`です。request admission failureまたは未送信は`generated-not-sent`、provider評価失敗は`sent-unanswered`、応答validation failureは`answer-malformed`になります。plan作成前のrule/question definition欠落はこれらのstateへ丸めません。`createMeceFailureReport`がERRORのterminal lifecycleを記録する場合でも、aggregationとcertificateは`not-issued`です。ERROR recordの存在は成功監査ではありません。audit completenessとmodel judgment accuracyも別です。

## Capability予算

以下はcatalogに登録したローカルadmission制限です。byte数はtokenizer換算やHosted service limitの保証ではありません。requestは送信前にシリアライズし、質問数、supported question type、設定された有限のbyte予算を検査します。request予算の`null`は、その項目のローカル上限を設定しないことを意味し、Providerの容量が無制限であることを意味しません。有限のinput予算とcontext予算がある場合は、その小さい方を使います。

| Binding | 登録context window | input byte上限 | state + 最長question上限 | body上限 | question数上限 |
| --- | ---: | ---: | ---: | ---: | ---: |
| TypeSafe / Jev `jev-latest` | ローカル上限なし | ローカル上限なし | ローカル上限なし | ローカル上限なし | なし |
| Cloudflare / Clef | 65,536 tokens、16,384 margin | 49,152 bytes | 追加制約なし | 13 MiB | 64 |
| Cloudflare / Clef-flash | 24,576 tokens、6,144 margin | 18,432 bytes | 追加制約なし | 13 MiB | 64 |

以前のJev登録値は、body 1 MiB、input 48,000 bytes、stateと最長questionの合計24,000 bytesでした。2026-10-10には117 source files・1,263,567 source bytesから最低1,327,569-byte state/questionと1,327,640-byte bodyが必要となり、HTTP送信前にERRORとなりました。これらは当時のローカル予算と測定値です。2026-10-24の制限解除により、組み込みJevのcapabilityは`system-one-capabilities-v2`となり、requestに関する四つの上限を`null`、marginを0にしています。Cloudflareとユーザー定義Providerの有限予算は変更していません。

Jevの標準監査はソースを分割して送信し、Providerの上限超過応答はattemptを記録してERRORにします。[TypeSafeの公式仕様](https://docs.typesafe.ai/models.md#context-length)には通常64k tokens/request・32k tokens/question、[HTTP bodyの上限](https://docs.typesafe.ai/api/errors.md)には32 MiBが定められています。この変更ではLong Context headerを追加しません。response 1 MiB、timeout 30秒、最大4回のretry、厳密な回答検証、完全性検証、失敗時のcertificate抑止は維持します。

標準ruleと明示的なcustom `source-partitions` policyは、送信拒否とは独立した目安でpartitionを計画します（[Context partition](#context-partition)）。有限のbinding予算がある場合は、それも検証します。1行や空partitionが有限の予算を超える場合は監査成功を返しませんが、分割目安を超えるだけでは拒否しません。builtin certificateはversion 2のままで、capability versionと`null`の予算はplan・context evidenceに結び付けられます。library利用者は`ModelCapabilities`のnullableなrequest上限を数値として無条件に計算しないでください。ユーザー定義Providerとそのversion 3 certificateでは、引き続き有限の数値を必須とします。

Capabilityにあるusageはprovider報告値です。usage増加はmodel-visible contextの完全性を証明しません。通常のproduction経路はcalibration probeを追加送信しません。providerごとのusage意味論、retry、quota、HTTP errorはadapter/catalogとevidenceに限定し、coreの完全性規則へ一般化しません。

## Snapshotとcertificate

Git実行境界は、`GIT_DIR`、`GIT_WORK_TREE`、`GIT_INDEX_FILE`など、Gitが[`--local-env-vars`](https://git-scm.com/docs/git-rev-parse)として列挙するrepository-local環境変数が設定されていればERRORにします。明示されたcwdとは別のrepositoryやindexを暗黙に監査しないため、これらを設定したhookやshellでは解除してから実行します。通常のGit worktreeの`.git` fileは引き続き扱えます。環境変数の値はエラーへ含めません。

CLIは`source.ts`を入口に、`source/git.ts`でGit index/diff I/O、`source/inventory.ts`でsource inventoryとcollection stability、`snapshot/filesystem.ts`でfilesystem identity取得とno-follow読取、`snapshot.ts`でimmutable snapshotの生成・照合を扱います。完全なsource contextを収集し、path、content hash、filesystemまたはGit identity、expected source set、exclusionsをsnapshot manifestへ記録します。適用したTOML設定は、設定fileのpath、content hash、identity、exclude listをsnapshotに固定します。inventoryの候補pathは`expectedSources`に残し、一度だけ除外へ分類します。Git ignoreと設定が同時に一致するときはGit ignoreを理由にします。設定pathはGitのliteral pathspecにも渡し、diff本文として収集せず、source contextにも含めません。除外一覧はローカルのsnapshot evidenceであり、provider payloadには別途含めません。Git ignore、configured、sensitive path、generated path、unsupported sourceなどの除外を明示します。ruleが必要とするsourceを利用できなければfail-closedにします。差分本文にも機密情報が含まれる可能性があるため、除外はsecret scanの代わりではありません。

`.noulint/config.toml`はGit rootの厳密なTOML設定で、`exclude`配列だけを受け付けます。ユーザー設定`~/.config/noulint/config.toml`にも同じ配列を指定できます。各項目は正規化したroot相対literal file path、または末尾が`/`のdirectory pathです。`*`、`?`、先頭`!`、backslashは拒否し、`[]`は通常文字として扱います。不正TOML、unknown field、型違反、空path、絶対path、Windows drive path、`.`・`..` segment、制御文字、設定file自体のsymlink、除外path上のsymlinkはprovider request前に拒否します。CLIではユーザー設定に`exclude`キーがあればリポジトリ設定に優先し、空配列も優先指定です。library APIはユーザー設定を自動読込しません。`diff`、`working-tree`、`project`はrepository設定をworking treeから読み、`staged`はindex内の設定とindex path typeだけを使います。staged modeではdirty working treeのsymlink状態を参照しません。Git ignore ruleは全modeでworking treeから評価します。旧`.noulint.json`は無視されます。移行しない場合、旧除外pathが監査対象になり得ます。

filesystem readerとidentity captureは同期FS capabilityを明示的に受け取り、production gatewayでNode.js実装を合成します。`snapshot/node-filesystem.ts`がNode固有の操作と既定関数の構築を担当し、`snapshot/policy.ts`がidentity検証と読取workflowを担当し、`snapshot/filesystem.ts`は旧export pathを保つ互換窓口です。capability型はpolicyが使うフィールドと操作だけを要求します。相対rootは操作の入口で一度だけ絶対pathへ解決します。読み取り前後のFD identityと、読み取り後のpath・祖先identityを照合し、開いたFDは`finally`で閉じます。読み取り途中の親directory差し替えと、読み取り前のFD不一致を決定的なテストで確認しています。filesystem identityはbigintの`lstat`値から取得し、`dev`、`ino`、`mode`、`size`、`mtimeNs`、`ctimeNs`を文字列としてsnapshotへ保存します。directory identityには`dev`、`ino`、`mode`、`mtimeNs`、`ctimeNs`を記録し、Git source identityには`mode`、object ID、stageを使います。

projectとsupplementary source contextでは、機密pathを従来どおりsource collectionから除外します。diffまたはstaged sourceでは、Git ignoreまたはTOML設定で除外されていない機密pathが変更対象にあれば、diff本文の収集・送信前にERRORにします。設定による除外はpath selectionであり、ファイル内容中の任意のsecretを検出しません。

収集処理中にsource inventoryを照合します。最初のprovider request前と、certificate公開前にも入力を再収集してsnapshotを照合します。file addition、deletion、rename、contentまたはmembershipの差異があればERRORです。filesystemとGitを同一時点に固定するtransactionではありません。ABA変更を含め、全ての同時変更を排除できるとは主張しません。

成功certificateにはsnapshot、rule/question、obligation、ContextPlan、partition plan、evaluation、request evidence、usage、aggregation、readinessを含め、hashを検証します。built-in providerのcertificateはversion 2です。custom providerのcertificateはversion 3で、bindingとuser-config provenance evidenceを含みます。partition planには、各chunkのsource ID、path、byte範囲、行範囲、content hash、sourceごとの被覆、partitionのstate hashを記録します。request evidenceには`partitionId`と、検証済み回答の`responseHash`を記録します。source本文やcredentialは含めません。certificate bundleはversion 1です。証明書のNode/process操作は`certificate/node-filesystem.ts`に分離しています。相対出力pathは明示されたcwd capabilityを基準に解決し、絶対pathの解決ではcwdを読みません。filesystemが返すcwd・repository・出力先parentは絶対pathであることを確認し、暗黙のprocess cwdへのfallbackを拒否します。CLIの`--certificate`はreal Git rootと出力先の既存parentのrealpathを使い、解決後の新しいpathがrepository外にあることを要求します。出力先が既存なら拒否し、同じparent内でstageしたfileをlinkして公開した直後にsnapshotを再検証します。再検証に失敗した場合はdestinationの`dev`と`ino`がstage済みfileと一致するときだけrollbackし、他者による置換先は削除しません。rollback errorは明示します。artifactが一時的に見えること、identity確認とunlinkの間の競合、rollback失敗後にartifactが残る可能性があり、強いatomicity保証はありません。公開後の一時directory cleanup失敗ではcertificateを残し、warningと`published-with-cleanup-failure`状態を返します。audit integrityがverifiedでもprovider readinessがpendingまたはexperimentalのことがあります。

configured exclusionの詳細と設定snapshotもcertificateのローカルevidenceに含めます。独立certificate verifierは保存済みsource、coverage、evidence hashを検証し、設定を再読込して判定しません。requestとevaluationのusage一致、attempt ledgerの連結、数量と合計の安全な数値範囲を検査し、単位別・phase別・retry・失敗のusageと件数もcoreから独立して再計算します。project modeの`--replan`は当時のeffective exclusion policyを再構築します。

## Transportと失敗時の扱い

独立certificate verifierは、expected sourceがactual sourceとexclusionに一度ずつ分類され、snapshotのfile一覧とcontent hashがmanifestに対応することも確認します。manifestとsnapshot metadataのhashを再計算し、検証済みsource bytesを持たない通常chunkは拒否します。diff chunkは、保存されたdiff全体の長さとhashに一致する場合だけ許可します。

各partition planのcoverageは、対応するContextPlanが要求するsource集合と一致させ、各sourceの全長・content hashをmanifestへ照合します。coverageのchunk一覧とmodeも実際のpartitionに対応させます。file scopeなどの監査では、そのContextPlanが要求する部分集合を検証します。

配送方式と評価範囲も独立に照合します。成功certificateのplanはadmittedで理由が空であることを要求し、共有するContextPlanのscope・state・source・依存関係とruleのcontext policyを確認します。whole-contextは単一partitionで元contextのstateと全文chunkを保持し、source-unit-packingはpartition-local評価として、分割目安を超えるcontextと許可されたbudget不足を分割します。分割目安を使うplanでは、その値が固定の24,000 bytesと一致し、policyと元contextの測定値が分割を正当化することも検証します。各contextのbudgetとcapabilityのadmission・理由も一致させますが、request本文を持たない証明書だけでbudgetの全計測値を再導出する検証ではありません。source-partitionsを許すruleでも全文が収まればwhole-contextで送れます。複数partitionを残したまま方式と評価範囲をwhole-contextへ書き換え、関連hashを更新した証跡は拒否します。

requestのContextPlan ID集合は、そのrequestが評価するobligationごとのContextPlanと一致させます。各evaluationのpartition planとContextPlan参照もrequestへ結び付け、別のobligationのContextPlanへの差し替えを拒否します。

request IDはplan ID・partition plan ID・partition ID・obligation ID配列・ContextPlan ID配列から再計算し、scopeも対応するpartition planへ照合します。各evaluationのrequest・state・question-set hashはrequest recordの3項目と完全一致させ、canonical SHA-256の小文字hex形式も確認します。別partitionのstate hashだけを評価証跡へ差し込むことや、request IDと従属参照を任意のIDへまとめて置き換えることは拒否します。この検査は保存されたhash間の対応の検証であり、証明書にないrequest本文やbudgetを含むplanned-request payloadから`plannedRequestHash`を再導出するものではありません。

期待assignmentはruleのanchorとpartitionのchunk範囲から独立に導出します。anchorのないobligationは全partitionで評価し、anchorがある場合はpathと行範囲が重なるpartitionの集合へ割り当てます。一致がなければ全partitionへ戻します。anchorのpath・整数行範囲・context policyを検査し、file chunkのpathと開始行・終端行も検証済みsource bytesへ照合します。空ファイルは0行として扱い、LF・CRLF・CRと末尾改行のない行を区別します。証明書内のassignmentだけを狭めて評価を削り、集約と関連hashを更新しても受理しません。

rule manifestのhashは本体から再計算し、証明書とintegrity metadataの値へ照合します。予定ruleのID、有効ruleのID、無効ruleの記録と除外理由が、それぞれrule一覧に対応することも確認します。各ruleの定義hashも再計算します。

期待obligationは有効ruleのscopeから独立に再導出し、保存されたobligationのIDと各フィールドを照合します。globalはprojectまたはdiff単位、fileはactual sourceごと、relationは宣言された依存関係ごとに生成します。file scopeには0 byteファイルも含め、除外pathは含めません。空の期待集合、不明なscope、対象sourceのないfile scope、依存関係のないrelation scopeは拒否します。各stageの集合が一致するだけでは、ruleからobligationへの網羅性を保証しません。

ContextPlanのrequired sourceもrule・obligation・snapshotから独立に導出し、source ID、欠落source、依存関係と照合します。ContextPlan IDは内容から再計算し、chunkはmanifest上の各source全体を一度ずつ覆い、byte coverageが一致することを要求します。必要sourceの欠落や切り詰めがあれば拒否します。関連IDと外側のhashを再計算しても、必要source一覧を削った証跡は受理しません。

question定義一覧のmanifest hashを再計算し、integrity metadataの値とも照合します。plan IDもsnapshot・rule・questionのhashから再導出します。定義のquestion ID集合は、有効ruleのquestion ID集合と重複なく一致させます。無効ruleは定義を要求しません。証明書はquestion本文を含まないため、本文から定義hashを再計算する検証ではありません。

各evaluationのquestion IDはobligationが要求するquestion IDへ、そのquestion hashは対応する定義hashへ照合します。別の有効questionのIDとhashを組み合わせても、そのobligationの回答としては受理しません。確率は0以上1以下の有限数値に限定し、範囲外の値、null、数値文字列も拒否します。

evaluationのprovider ID・model ID・capability versionは、そのobligationのContextPlanに保存されたbindingと一致させ、空文字や空白だけの値も拒否します。検証時のregistryへ固定しないため、保存された過去のcapability versionも照合できます。requested/reported modelも非空の文字列であることを確認します。ただし、この証明書形式にはrequest modelと許容response modelのbinding定義がないため、その名前がbindingで許可されるかを証明書単体で再現する検証ではありません。監査coreは元の不変planのbindingへこれらも照合します。署名のない証明書の整合性検査は、providerが応答した事実の認証ではありません。

request生成時にprovider選択とexperimental opt-inを固定します。呼出側が後から元のoption objectを変更しても、既存requestの許可条件は変わりません。共通HTTP deadlineとretry waitは`node:timers`の関数を使い、global timerの差し替えによって監査中のtimeoutやretryが変わることを防ぎます。

TypeSafeとCloudflareの各bindingは、timeout、retry、request/response size、question type、usage unitを別々に宣言します。通常評価では、HTTP 200以外のすべてのstatus、timeout、不正なHTTP 200応答、DNS・到達不可・拒否接続以外の例外を、最大4 attempt（初回を含む）まで同じrequestで再試行します。DNS解決失敗、ネットワーク到達不可、接続拒否は再試行せず、その時点で停止します。詳細監査のbatchも同じ規則を使います。各attemptの成功、失敗、status、usageを証跡に残し、不正応答のusageも保持して最終結果の完全性を再検証します。再試行間隔は初期100 ms、倍率2の指数backoffです。`Retry-After` / `Retry-After-Ms`の値とbackoffの大きい方を使い、待ち時間は1秒を上限とします。1 attemptあたりのdeadlineはbinding設定どおりで、TypeSafeは30秒、ClefとClef-flashは120秒です。別providerへのfallbackはしません。conformance requestは再試行せず、Clef診断も既存の診断用規則のままです。

provider非依存の評価証跡と証明書は、`credits`などの小数usageもunitごとに保持します。数量と合計は有限・非負かつ安全な数値範囲に限ります。

成功したMECE評価と証明書では、requestごとのattemptが1から欠番なく並び、最後のattemptだけが成功していることも検証します。先行attemptの失敗や結果不明は記録に残します。独立certificate verifierも同じ順序・終了条件を検査します。

ERROR時もusage attempt ledgerを保持します。finalization、usage合計overflow、certificate公開の失敗後も個々のattemptを残します。合計値が安全に計算できない場合は不完全なusage合計を出さず、attempt ledgerだけを保持します。provider errorのusageと、ledgerが保持する成功結果は、入力とは独立した深いcopyをfreezeして保存します。呼出側が元の値や返却recordを変更しても、記録済み証跡は変わりません。結果をsnapshotできない場合もfinalization failureとして記録し、取得できたattemptとusageを保持します。状態を持つ記録処理は`request-recorder.ts`、記録済み値からの集計は`request-records.ts`に分離し、`request-ledger.ts`で旧export pathを維持しています。

Oversized request、unsupported capability、source mutation、provider error、invalid response、missing evaluation、aggregation mismatch、certificate mismatchは正常なPASS/WARN/BLOCKを出さずERRORにします。計画済みrequestに不許可のものが1つでもあれば、HTTPは1件も送りません。4 attemptの失敗または接続段階の失敗が確定した後は、通常評価の残りrequestと詳細監査の後続batchを送りません。未送信分を`request-not-sent`（`generated-not-sent`）として記録し、不正応答を含む全attemptとusageを保持します。成功以外のattemptのusageが不明な場合もrequest evidenceに残します。usage集計は料金請求額ではありません。

### Clefのscore回答正規化

Clef bindingだけが、scoreの`score`値とprobability distributionから計算したweighted scoreの丸め差を扱います。response shapeとprobability値を先に検証し、reported scoreとの差が0.0005以下で、reported scoreがweighted scoreを小数第3位へ丸めた値と完全一致する場合に限り、共通response validationへ渡すscoreをweighted scoreへ正規化します。Clef-flashや他providerには適用せず、他の応答検証も緩めません。[今回のClef測定](decision-provider-research.md#2026-10-10-production-adapter-api-verification)では`1.819`と`1.8191`の差を確認し、正規化後の再requestが成功しました。

`--experimental-provider`はCloudflare bindingを明示的に許可します。opt-inはprovider readinessやinput coverageの証明ではありません。選択したCloudflare modelはHosted conformanceが未確立なので、CLIはexperimentalと表示します。

## Clef usage diagnostics

`createClefUsageDiagnostics`と`createClefUsageDiagnosticsEvaluator`は、usage診断用の結果を返します。

```ts
{
    kind: "usage-diagnostic",
    completeness: "not-proven",
    observedResult,
    telemetry,
}
```

診断transportは`cloudflare-clef/diagnostics.ts`、plain JSONの信頼境界検証は`clef/input-json.ts`、Clef固有の入力整形は`clef/input.ts`、応答検証は`clef/response.ts`、usage校正は`clef/usage-calibration.ts`、診断の実行制御は`clef/integrity.ts`にあります。入力準備の`checkClefInput`は成功または不正入力の型付き結果を返します。既存の`prepareClefInput`は成功値を返し不正入力でthrowする互換boundaryとして残し、内部の診断はcheck側を使います。診断evaluatorは不正入力を`invalid-input` outcomeとして返し、HTTPは送信しません。plateauの未検出・再確認の不成立、usageの不安定、増加量の不一致などの測定不成立は、取得済みusageを含む`inconclusive` outcomeとして返し、そのrunの後続診断を送信なしで無効化します。共有校正の試行は開始側の呼出しへ一度だけ計上します。transport、response schema、request budget、actual input limitの失敗は従来どおりrejectします。JSON入力はdata descriptorの値を検証と同時に独立したsnapshotへコピーし、送信stateとrequest hashを同じsnapshotから作ります。これにより、検証後のProxy読取が別の値を返して両者が食い違うことを防ぎます。calibration cacheはlookup closureだけが所有し、実行制御へ可変Mapを渡しません。この結果は通常の`ReviewResult`でも、完全性がverifiedされた監査証跡でもありません。`scripts/verify-clef-hosted.ts`も`not-proven-diagnostic`を出力します。いずれも通常のprovider registry評価経路ではなく、通常評価に校正probeを追加しません。

過去の仮定、観測根拠、現在の判断は[研究記録](decision-provider-research.md#current-decision-runtime-integrity)にあります。今回の限定API conformance結果とproduction CLI self-auditは[研究記録](decision-provider-research.md#2026-10-10-production-adapter-api-verification)および[実装計画](decision-provider-implementation-plan.md)に記録しました。
