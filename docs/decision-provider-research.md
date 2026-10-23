# System One providerの調査根拠とreadiness

コードの現在の配置と依存境界は[provider設計](decision-providers.md)を参照してください。日付付きの記録にある`src/review/`の内部パスは、その測定時点の配置です。監査ロジックは`src/audit/`、実行は`src/engine/`、外部I/Oは`src/adapters/`と`src/git/`、表示は`src/reporting/`が所有します。

現在の判断は[Current decision: runtime integrity](#current-decision-runtime-integrity)です。providerやmodelが監査完全性を定義することはありません。Noulint coreがsource、rule、question、obligation、context、evaluation、aggregation、certificateを検証し、不完全または不明ならERRORにします。production adapterの限定API conformance evidenceを[2026-10-10の記録](#2026-10-10-production-adapter-api-verification)へ追加しました。これは全体監査やproduction readinessの証拠ではありません。現在のJev bindingはbaseline eligibility、Cloudflareの2 modelはexperimental opt-inです。現行仕様は本書末尾と[provider設計](decision-providers.md)を参照してください。

この文書には2026-10-07からの設計・調査履歴を残しています。初回のコード参照基準は`599928e`の未コミット作業ツリーで、`405fe62`と2026-10-09のHosted測定は以前の実装に対する時点別記録です。これらの過去の測定値を、現在のadapterのproduction evidenceとして扱わないでください。実装計画と時点別の検証は[実装計画](decision-provider-implementation-plan.md)を参照してください。

## 2026-10-07の調査方法と限界

以下は初回調査時の状態です。日付別の追記では、それぞれの時点で確認した事実と未解決事項を区別しています。

- 現行ソース、関連テスト、README、インストール済みTypeSafe SDK `0.6.0`の型・実装を読んだ。
- TypeSafeとCloudflareの公式文書、モデルページ、JSONスキーマを参照した。
- 認証付き推論APIは呼んでいない。キーやリポジトリのコードを外部へ送っていない。
- 以下は公開仕様とローカルコードからの確認結果。実応答、性能、費用、tokenizer、個別モデルのSLAは実測していない。

文書上の制約、実APIの挙動、設計上の推奨を区別して読みます。モデル、価格、権限、上限は変わるため、実装時には参照先を再確認してください。

## TypeSafe側で確認できた仕様

[HTTP API](https://docs.typesafe.ai/api.md)は`POST https://api.typesafe.ai/v1/systemone`にBearer認証で`model`、`state`、`questions`を送る形式です。質問には`type`を使い、回答は同じIDで返ります。

| 項目 | 調査時の仕様 |
| --- | --- |
| 既定モデル | `jev-latest`。調査時は`jev-1.13.0`を指す。返却`model`は実際のモデル名なので、要求aliasとの文字列一致を要求しない。 |
| 入力 | テキスト、JSON object、array。Jevは画像・音声・動画非対応。 |
| 上限 | 合計64k tokens、さらに`state`と単一の最長質問で32k tokens。 |
| Noul回答 | `type: "noul"`と`noul: 0..1`。独立した`confidence`はない。 |
| メタデータ | `model`、`usage.input_tokens`、`usage.output_tokens`。 |

根拠: [モデル](https://docs.typesafe.ai/models.md)、[state](https://docs.typesafe.ai/concepts/state.md)、[confidence](https://docs.typesafe.ai/confidence.md)、[JavaScript SDK](https://docs.typesafe.ai/sdk/javascript.md)。

インストール済みSDK `0.6.0`では、`noul()`は質問オブジェクトを作るだけです。`systemOne()`はJSONを解析して返しますが、要求IDとの完全一致や回答フィールドの実行時検証は行いません。型定義の保証と実行時検証を混同しないでください。

SDKの既定値は1試行10秒、初回の後に最大2回の再試行です。`408`、`429`、`5xx`、接続・タイムアウト失敗を再試行対象とし、`Retry-After`等を扱います。今回の推奨案はSDKを維持し、本体からSDK型・エラー依存を取り除く形です。根拠となるローカルファイルは`node_modules/@typesafe-ai/sdk/dist/index.d.mts`と`index.mjs`です。

## Clef側で確認できた仕様

[Clefモデルページ](https://developers.cloudflare.com/workers-ai/models/clef/)と[Clef-flashモデルページ](https://developers.cloudflare.com/workers-ai/models/clef-flash/)にはREST呼び出し例があります。Bun固有の例は確認していませんが、CLIから通常のHTTPS POSTで呼べるため、Workerのデプロイは必須ではありません。

| 項目 | 調査時の仕様 |
| --- | --- |
| Clef識別子 | `@cf/cloudflare/clef`。モデル説明は27B。 |
| Clef-flash識別子 | `@cf/cloudflare/clef-flash`。モデル説明は9B。 |
| REST | `POST https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef`。Flashは`@cf/cloudflare/clef-flash`を使う。両方のmodel pageでこの形式を確認した。 |
| 認証 | `Authorization: Bearer`でCloudflare API Tokenを渡す。 |
| body | `model`、`state`、`questions`が必須。Clefの例は`input`wrapperを使わない。 |

[入力スキーマ](https://developers.cloudflare.com/workers-ai/models/clef/schema-input.json)の`model`は、パターン`^\s*(clef|clef-flash)\s*$`です。bodyには短い`clef`または`clef-flash`を渡し、URL側のカタログ識別子と整合させます。`jev-latest`や`@cf/cloudflare/clef`をbodyに流用しません。

### 質問と回答の制約

| 項目 | 調査時の仕様 |
| --- | --- |
| 質問数 | 1〜64問。Noulintは通常20問、詳細は1バッチ最大16問。 |
| 質問ID | 説明文では英数字、`_`、`.`、`-`、最大100文字。キーに対する`pattern`や`propertyNames`はスキーマにない。 |
| 型 | `noul`、`choice`、`score`。Noulintの初期対応はNoulだけ。 |
| 回答payload | `model`、`answers`、`usage`。NoulはTypeSafeと同じ`type`と`noul`。 |
| HTTP封筒 | Cloudflare RESTの一般形式は`result`、`success`、`errors`、`messages`。Clef固有の実応答JSONは未取得。 |

根拠: [入力スキーマ](https://developers.cloudflare.com/workers-ai/models/clef/schema-input.json)、[出力スキーマ](https://developers.cloudflare.com/workers-ai/models/clef/schema-output.json)、[Run API](https://developers.cloudflare.com/api/resources/ai/methods/run/)。

Noulintの詳細質問IDには`F01_SHARED_MUTABLE_STATE:c1`のように`:`が入ります。公開説明の許容文字に含まれません。実APIで必ず拒否されるかは未確認ですが、アダプター内で`q0`等へ変換し、応答時に内部IDへ戻す案を推奨します。単純な文字置換は衝突する可能性があります。

### 入力切り詰めは公開前に解決する

両モデルのcontext window表示は65,536 tokensです。入力スキーマの`state`説明には次の原文があります。

> Long text state is truncated to fit the model's token limit.

切り詰め方、質問込みの正確な計数方法、切り詰め発生フラグ、context超過の専用エラーは確認できませんでした。[Workers AI索引](https://developers.cloudflare.com/workers-ai/llms.txt)と[AI API](https://developers.cloudflare.com/api/resources/ai/)を確認した範囲では、独立した事前tokenize REST endpointも見つかっていません。未掲載APIの不存在を示す調査ではありません。

Noulintは現在、HTTP `400`かつ`detail.error_type === "max_tokens_exceeded"`を受けてからプロジェクトを分割します。Clefが切り詰めて成功するなら、その経路には入りません。バイト数・文字数の上限は厳密なトークン計数の代替と断言できず、`usage`だけで切り詰めを確実に検出できる根拠もありません。

### 認証・失敗・再試行

[RESTガイド](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)はWorkers AIのReadとEdit権限を案内します。一方、[Run API](https://developers.cloudflare.com/api/resources/ai/methods/run/)にはReadまたはWriteとの記載があります。[権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)の名称とも差があるため、Readだけで十分とは断定しません。対象アカウントにスコープしたトークンで、必要な権限を確認する作業が残っています。

[Workers AIエラー一覧](https://developers.cloudflare.com/workers-ai/platform/errors/)の主な例:

| コード / HTTP | 意味 | 設計上の扱い |
| --- | --- | --- |
| `3006` / `413` | リクエストサイズ超過 | context超過と区別する。無条件でトークン分割へ変換しない。 |
| `3036` / `429` | 無料枠の消費 | 短い再試行で解消する一時容量不足と区別する。 |
| `3040` / `429` | 一時的な容量不足 | 上限付きbackoffの候補。 |
| `3007` / `408` | タイムアウト | 重複実行・課金の可能性を考慮する。 |
| `3042` / `404` | 不正なモデルID | 設定・要求の失敗として扱う。 |

Clef固有の失敗JSON、コードが毎回`errors[]`に現れるか、`Retry-After`の有無、POSTのidempotency保証は未確認です。未知の`400`や全`429`を同じ再試行・分割対象にしません。Bearer tokenを含む要求では、現在のリダイレクト拒否を維持します。

### 画像・価格・安定性

入力スキーマにはPNG、JPEG、WebPの`images`配列があります。最大4画像、各4 MiB・16 megapixels、合計8 MiB decoded、body最大13 MiB、リモートURL非対応と記載されています。モデル説明には動画への言及がありますが、RESTでの渡し方は確認できません。これらはプロバイダーの能力差の調査結果であり、Noulintへの画像・動画機能追加は今回の対象外です。

調査時の入力1M tokens当たりの公開価格は、TypeSafe Jev `$0.042`、Clef `$0.24`、Clef-flash `$0.09`です。TypeSafeは出力無料、Cloudflareの価格表にはClefの出力単価が掲載されていません。Noulintの実測総コストの比較ではありません。根拠: [TypeSafeモデル](https://docs.typesafe.ai/models.md)、[Workers AI価格](https://developers.cloudflare.com/workers-ai/platform/pricing/)。

Workers AI全体のGA表示と、Clef個別の互換性・SLA保証は別です。個別モデルの保証は今回確認していません。[上限](https://developers.cloudflare.com/workers-ai/platform/limits/)や価格は実装時に再確認してください。

## 2026-10-07のコードから確認した注意点

| 箇所 | 確認結果 |
| --- | --- |
| `src/review/client.ts` | SDK固定、`jev-latest`固定。`buildReviewState`には保持すべきレビュー方針がある。 |
| `src/review/rules.ts`、`details.ts`、`src/type/review/request.ts` | `noul()`、`NoulQuestion`、`Fetch`等でSDK依存が本体に残る。 |
| `src/type/review/response.ts` | `ReviewResult`はSDK非依存。内部回答は`{ noul: number }`で、wire上の`type`を含まない。 |
| `src/review/details.ts:85-130` | 詳細応答はID完全一致、型、確率を検証する。通常応答に同等の検証を追加する必要がある。 |
| `src/cli/cli.ts` | help/versionは設定解決より先。環境・レビュー関数の注入とHTTPの`fetch`注入が使える。 |

プロジェクトは全ファイルを送る一方、差分モードの補足ソースには既存の切り詰め上限と`truncated`情報があります。今回の「切り詰めを許さない」要件は、特にプロジェクト全文と、API側の未知の切り詰めを完全なレビューとして扱わないことです。既存の差分文脈方針を勝手に変更しません。

記録時、`src/config/api-config.ts:1`は`apikexport`で始まり、前段の診断でも構文エラーを確認しています。修正していません。実装開始時に再確認し、既存変更の由来を決めつけず、検証の障害なら報告してください。

次に確認するのは、Clefの実応答形式、入力上限と切り詰めを扱う安全な対応範囲、必要なトークン権限です。これらは[実装計画P0](decision-provider-implementation-plan.md)にまとめています。

## 2026-10-07 P0再確認とP1の採用判断

### 作業ツリーと実行環境

HEADは`599928e`のまま。開始時点で`.gitignore`と両READMEに変更があり、`docs/`は未追跡でした。これらを戻していません。

`src/config/api-config.ts:1`のエディタ内容は`apikexport`で、診断でも構文エラーを確認しました。一方、ディスク上とHEADは正常な`export`で、変更前の`bun --no-env-file run typecheck`は成功しました。この差の由来は判断せず、当該ファイルは編集していません。ディスクの検証成功はエディタ診断の解消を意味しません。

環境変数の有無だけを、dotenvを読み込まないBunで確認しました。TypeSafeキー、カスタム接続用キー・URL、Cloudflareアカウント・トークンはいずれも未設定でした。値の表示・保存、認証付き推論、リポジトリコードの外部送信は行っていません。

### Clefの入力完全性は未解決

[Clef](https://developers.cloudflare.com/workers-ai/models/clef/)と[Flash](https://developers.cloudflare.com/workers-ai/models/clef-flash/)のモデルページ、両方の入力・出力スキーマを再確認しました。context表示は65,536 tokensで、長いstateを切り詰める記載も残っています。出力の必須項目に切り詰めフラグや元の入力token数はありません。

[Workers AI索引](https://developers.cloudflare.com/workers-ai/llms.txt)と[AI API一覧](https://developers.cloudflare.com/api/resources/ai/)の調査では、stateと全質問、サービス側プロンプトの合計を事前計数する公開契約を確認できませんでした。非公開APIの不存在を断言するものではありません。`usage.input_tokens`や回答ID完全一致だけでは、state全体を処理したことは確認できません。

バイト・文字数上限は厳密なtoken保証に採用しません。小さい入力であっても、公開資料だけから保証できる非空の入力予算を数値で定めていません。差分・詳細にも同じ問題があるため、プロジェクトだけを無効にする案も採用していません。

**P0は未完了です。** 次の確認候補は、Clefの選択とRESTアダプターをオフラインで実装・試験しつつ、完全性の根拠が得られるまで送信対象のあるClefレビューを送信前にERRORにする制限です。この案はまだユーザー未承認で、実装していません。推論を行う限定対応や完全対応として受け入れたことにはしません。

### REST契約と未確認事項

| 項目 | 再確認結果 |
| --- | --- |
| URL/body | ClefはURL `@cf/cloudflare/clef`、body `model: clef`。Flashもそれぞれ`@cf/cloudflare/clef-flash`と`clef-flash`。wrapperは使わない。 |
| ID | 1〜64問。ID説明は英数字・`_`・`.`・`-`、最大100文字。詳細IDの`:`はP2でwire IDへ対応付ける計画のまま。 |
| 封筒 | RESTガイドは`result/success/errors/messages`、Run APIの200例は`result`のみ。Clef固有の実応答、返却model名、権限は未実測。 |
| 権限 | RESTガイドのRead/EditとRun APIのRead/Writeに表記差が残る。最小権限は未確定。 |
| 失敗 | `3006/413`はbody超過、`3036/429`は日次枠、`3040/429`は一時容量不足。timeout後のPOST再送、Retry-After、idempotencyは未確認。再試行方針もP2未着手。 |

根拠は[RESTガイド](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)、[Run API](https://developers.cloudflare.com/api/resources/ai/methods/run/)、[エラー一覧](https://developers.cloudflare.com/workers-ai/platform/errors/)、[上限](https://developers.cloudflare.com/workers-ai/platform/limits/)、[権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)です。入力・出力スキーマへのリンクは上のClef調査節を参照してください。

### P1で採用した変更

TypeSafeの[公式API](https://docs.typesafe.ai/api.md)、[SDK](https://docs.typesafe.ai/sdk/javascript.md)、[Noul](https://docs.typesafe.ai/primitives/noul.md)と、インストール済みSDKを再確認しました。SDKは維持し、本体のNoul質問・Fetch型からSDK依存を外しました。新規依存は追加していません。

詳細用の回答検証をアダプター境界へ移し、通常・分割にも要求ID完全一致を適用しました。型・確率に加えてmodelとusageを必須検証し、内部には`type`やconfidenceを持ち込みません。`jev-latest`に対して返却実モデル名が異なることは許可します。

API失敗はSDK例外を外へ渡さず、入力上限だけを専用エラーにします。その他はHTTPステータスなどの固定メッセージにし、コードやキーを含み得る生の応答を表示しません。SDKのタイムアウト・再試行設定は変更していません。

通常の正常fixtureは20問の完全な合成回答に変更しました。失敗ケースとして部分回答を残し、CLI・公開API・分割のERRORを検証しました。これらは実測fixtureではありません。

P1の関連テストは82件成功。全テストは198成功・5スキップ・失敗なしで、型検査とホスト向けbuildも成功しました。`linux-arm64`の生成バイナリは認証を除いた環境でhelp/versionとも終了コード0でした。初回テストの2失敗と修正経過を含むコマンド結果は[進捗記録](decision-provider-implementation-plan.md#2026-10-07-実装進捗)に保存しています。

これらはP1のオフライン確認です。Clef実応答・権限・入力完全性・モデル品質は未確認のままで、P2/P3はユーザーの対応範囲確認待ちです。

## 2026-10-07 無料枠内の実API試験に向けた準備

ユーザーから、テスト用envを用意する旨と、料金を請求されない無料枠内でClefを試験・修正する指示を受けました。これは無料枠内の小規模な実API試験への許可であり、有料実行や入力完全性に関する制限の承認とは扱いません。

[公式料金表](https://developers.cloudflare.com/workers-ai/platform/pricing/)を再確認しました（ページ更新日2026-10-01）。Workers Free/Paidとも無料枠は1日10,000 Neuronsで、00:00 UTCにリセットされます。Freeでは上限後の操作はエラーになり、Paidでは超過分に料金が発生します。ClefとFlashは、現在の有料支払方法必須モデルの一覧には含まれていません。

請求を避ける試験には、対象アカウントのWorkersプランがFreeであることをダッシュボードで確認します。ドメインのFreeプランとは別です。Paidアカウントでの無料枠残量の推測や、少数リクエストであることだけを無課金保証とは扱いません。AI Gatewayのクレジット課金経路、プラン変更、Workerデプロイは使いません。

必要な環境変数は`CLOUDFLARE_ACCOUNT_ID`と`CLOUDFLARE_API_TOKEN`です。[RESTガイド](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)のWorkers AIトークン作成手順を使い、対象アカウントに限定します。手動作成の場合の公式案内はWorkers AI Read/Editです。Global API KeyやTypeSafeキーは使いません。dotenvの自動読み込みは有効にせず、値はチャット・コード・記録に保存しません。

今回も環境変数は有無だけを確認し、両方とも未設定でした。実APIへのリクエストはありません。準備後の初回試験は、短い無害なテキスト・Noul最大2問でFlashとClefを各1回、合計最大2 POST、並列送信・自動再試行なしとします。失敗や枠不足なら止めます。前後のNeuron使用量はダッシュボードで確認し、追加の実送信が必要なら予算と回数を再確認します。巨大入力や故意の失敗は固定fixtureで試験します。

この小規模試験で封筒・model・usage・ID往復を確認できても、大きい入力の完全性は証明できません。認証とWorkers Freeの確認が得られるまで、実API試験と、それに基づく修正は未実施です。

## 2026-10-08 実装再開時の確認

### 認証は準備済み、無課金条件は未確認

ユーザーから`.env`に`CLOUDFLARE_ACCOUNT_ID`と`CLOUDFLARE_API_TOKEN`を準備した旨と、作業完了の指示を受けました。許可は引き続き無料枠内の試験に限られます。値は表示・保存せず、`bun --no-env-file`下で`node:util`の`parseEnv`を使ってメモリ上だけで明示的に読みました。通常CLI・テスト・ビルドのdotenv自動読み込みは変更していません。

Workersプランの確認に、認証付きの読み取り専用`GET /accounts/{account_id}/subscriptions`を1回実行しました。結果はHTTP `403`、`success: false`、エラーコード`10000`でした。この結果からプランや推論権限の有無は確定できません。リトライや推論POSTは行っていません。

[料金表](https://developers.cloudflare.com/workers-ai/platform/pricing/)は再確認時も、Workers Freeでは10,000 Neurons/日を超えるとエラー、Workers Paidでは超過分に課金する契約でした。少数リクエストやキーの用意を無課金の証拠にしません。ドメインのFreeプランとも区別します。ダッシュボードで対象のWorkers Freeを確認できるまで、推論試験は停止します。

### 公開モデル実装から分かったこと

[Clefの`joint_schema_model.py`](https://huggingface.co/Cloudflare/clef/blob/main/joint_schema_model.py)と[Flashの同ファイル](https://huggingface.co/Cloudflare/clef-flash/blob/main/joint_schema_model.py)も確認しました。ここから分かるのは公開モデル実装の処理であり、Hosted RESTが同一コード・設定を使うという保証ではありません。

- `encode_record`は質問・criteriaのschema、system prompt、suffixを先にtoken化し、その合計を`fixed_length`とします。
- `state_ids[: max_length - fixed_length]`でstateを切り詰めます。任意の`max_state_tokens`指定でも切り詰めます。
- `usage.input_tokens`は切り詰め後の`encoded.input_ids`の長さです。元のstate長や欠落を示しません。
- 公開helperの既定`max_length`は16,384ですが、Hostedモデルページは65,536です。片方をもう片方の上限・設定とみなせません。

[Clef入力schema](https://developers.cloudflare.com/workers-ai/models/clef/schema-input.json)にも長いstateを切り詰める記載が残っています。[Flash出力schema](https://developers.cloudflare.com/workers-ai/models/clef-flash/schema-output.json)にも完全性フラグはありません。全質問・サービス側プロンプトを含むHosted RESTの正確な予算、切り詰め拒否オプション、信頼できる切り詰め通知は確認できませんでした。

このため、文字数・UTF-8バイト数から安全なトークン予算を主張しません。末尾のsentinelを質問するだけでも、モデル判断を入力完全性の証明にはできません。小さい成功例の実測が得られても、この契約上の未解決事項は残ります。

### 採用した限定実装と未受入事項

1. P1の共通境界を維持し、CLIと公開APIに明示的な選択設定を接続しました。TypeSafeの旧オプション・SDK既定値・閾値・分割・詳細は維持します。
2. Clef/FlashのREST、封筒検証、wire ID変換は内部`createClefProbe`として実装しました。固定HTTP fixtureだけで確認します。16 KiBの診断body上限は送信量制限であり、トークン数・料金・完全性の保証ではありません。
3. 通常レビューは`evaluateClefReview`を通り、対象がある全モードでHTTP前にERRORとなります。自動転送や公開の解除オプションは設けません。診断関数は公開indexからexportしませんが、ソースへの直接importを防ぐセキュリティ境界ではありません。
4. 再試行は0回、body読み取りを含む10秒のdeadline、redirect拒否を採用しました。日次枠と一時容量不足は区別し、`413`からトークン分割を推測しません。
5. これはP0完了後の実接続対応ではなく、安全停止を維持したオフライン準備です。無料枠内の試験許可や「全部終わらせる」という指示を、未検証の限定対応を完成品として受け入れる承認とは扱いません。

TypeSafeの[SDK文書](https://docs.typesafe.ai/sdk/javascript.md)と[Noul仕様](https://docs.typesafe.ai/primitives/noul.md)も再確認し、SDK `0.6.0`を維持しています。confidenceは追加していません。

### 構文エラーと検証の扱い

P3の設定編集前には、ディスク上にも`api-config.ts:1`の`apikexport`が確認されました。設定拡張と合わせて構文を修正しました。由来や保存した人は断定しておらず、ほかの既存変更は戻していません。P1時点の「エディタだけの差」という記録と区別します。

型検査では統合途中に戻り値リテラルの拡大によるエラーが出たため、既存契約への`satisfies`で修正しました。その後の型検査は成功しています。Clef契約試験の初回は`result`欠落の期待値が誤っており、60成功・1失敗でした。実装は封筒エラーとして拒否しており、テストをその契約へ修正しました。

CLI・公開API・無対象・分割・詳細の回帰を追加し、HTTP境界以外はmockしていません。追加テストの期待値の型でも2エラーが出ましたが、リテラルの型を維持して修正しました。

この段階の結果は、関連127成功、全体243成功・5スキップ・0失敗、型検査・ホストbuild・生成バイナリhelp/version成功です。エディタ診断もエラー・警告なしでした。コマンド、スキップ理由、文書検査の未実行事項は[実装計画](decision-provider-implementation-plan.md#2026-10-08-限定実装と検証)に記録しています。この時点では実API応答・最小権限・請求額・モデル品質は未測定でした。

## 2026-10-08 承認後の実API試験

ユーザーから「無課金条件を確認できていません」という説明への応答として「問題ない、実行して」と明示指示がありました。課金条件の確認待ちを今回の小規模試験について解除し、事前に示した最大2 POSTだけを実行しました。契約GETの403が解消したわけではなく、Workers Freeと確認したことにもしていません。

`createClefProbe`で、state `The sky is blue. The grass is green.`を送信しました。質問は`Is the sky described as blue?`と`Is the sky described as red?`の2つです。内部ID`sky:blue`・`sky.blue`を`q0`・`q1`に対応付けました。リポジトリコードは送りませんでした。

| 確認項目 | Flash | Clef |
| --- | --- | --- |
| HTTP | `200` | `200` |
| `success` / `errors` / `messages` | `true` / `[]` / `[]` | `true` / `[]` / `[]` |
| 返却model | `clef-flash` | `clef` |
| 青についてのNoul | `0.9761` | `0.9892` |
| 赤についてのNoul | `0.0568` | `0.0282` |
| `usage.input_tokens` / `output_tokens` | `237` / `0` | `237` / `0` |

実装済みの応答検証を通り、wire IDから内部IDへの復元に成功しました。順次実行で合計2 POST、再試行なしです。アダプターに修正が必要な契約差は見つかりませんでした。当該トークンでのrun成功は確認できましたが、最小権限の構成や失敗応答は実測していません。

秘密値と生のHTTP応答は保存せず、上記の必要な検証済みフィールドだけを記録しました。固定fixtureはそれらから再構成したもので、raw HTTPの完全な記録ではありません。新しいオフライン再生テストを`test/cloudflare-clef.test.ts`に追加し、合成fixtureと区別しています。

今回の確認は短い入力のREST契約に限ります。usageを入力完全性の証明には使わず、長いstate・差分・分割・詳細の安全停止は維持します。実際の請求額、無料枠残量、モデル品質、判定閾値の同等性は未確認です。追加送信はしていません。

実測fixture追加後の専用テストは31成功、全体は245成功・5スキップ・0失敗でした。型検査、ホストbuild、バイナリhelp/version、差分・ローカル文書リンク検査も成功しました。コマンドとスキップ理由は[実装計画の実API試験節](decision-provider-implementation-plan.md#2026-10-08-承認後の実api試験)に記録しました。

## 2026-10-08 HEAD 405fe62でのP0再調査

**安全にレビューを有効化できる根拠は得られませんでした。** サービス自身のschemaにも自動切り詰めが残り、完全性を制御・確認する契約は未確認です。productionコードは変更していません。P0を未完了のままP2/P3の正常レビュー経路へ進めず、全モードの送信前ERRORを維持します。この停止措置を完成品として受け入れたことにはしません。

今回の開始HEADは`405fe62`、作業ツリーはクリーン、ホストはLinux AArch64、Bunは1.4.2でした。指定の3文書を順に読み、実装と呼び出し元を確認しました。`createReviewRequest`から通常・分割・詳細のすべてが共通の判断境界を通り、Cloudflareでは`evaluateClefReview`の例外になります。過去の`599928e`上の未コミット状態や構文エラーを現状とみなしていません。

### Hosted RESTと公開helperの契約は一致を保証できない

| 確認対象 | Clef・Flashの確認結果 |
| --- | --- |
| 公式モデルページ | 両方ともcontext windowは65,536 tokens。stateに割り当てられる固定予算とは書かれていません。 |
| 公開入力schemaと認証付きschema GET | 入力の宣言済みフィールドは`model/state/questions/images`。長いstateの切り詰めを明記。質問は1〜64問。切り詰めを無効化・拒否する項目は宣言されていません。 |
| 公開出力schemaと認証付きschema GET | `model/answers/usage`が必須。usageは`input_tokens/output_tokens`のみ。切り詰め前の入力長・切り詰めフラグは宣言されていません。 |
| 公開`encode_record` | system prompt、質問ID・instructions・criteriaを含むschema、suffixのtoken数を先に予約。残りへstateを切り詰めます。固定部分だけで上限を超えた場合は例外です。 |
| 上限の違い | helperの既定`max_length`は16,384。公開モデルとtokenizerの設定値は262,144。Hostedの65,536と同じ制約ではありません。 |

一次資料: [Clefモデル](https://developers.cloudflare.com/workers-ai/models/clef/)、[Flashモデル](https://developers.cloudflare.com/workers-ai/models/clef-flash/)、[Clef入力](https://developers.cloudflare.com/workers-ai/models/clef/schema-input.json)・[出力](https://developers.cloudflare.com/workers-ai/models/clef/schema-output.json)、[Flash入力](https://developers.cloudflare.com/workers-ai/models/clef-flash/schema-input.json)・[出力](https://developers.cloudflare.com/workers-ai/models/clef-flash/schema-output.json)。

公開helperはClef revision `ed3eed331870db2eff4b0db01237128ede8a00ce`とFlash revision `fde727a287004204b7518dcc983fe64379776712`を確認しました。両方の`joint_schema_model.py`は同一blobです。[Clefの103〜190行](https://huggingface.co/Cloudflare/clef/blob/ed3eed331870db2eff4b0db01237128ede8a00ce/joint_schema_model.py#L103)と[Flashの対応箇所](https://huggingface.co/Cloudflare/clef-flash/blob/fde727a287004204b7518dcc983fe64379776712/joint_schema_model.py#L103)では、`fixed_length`の予約後に`state_ids[: max_length - fixed_length]`を実行します。構造化stateもJSONへ変換してtoken化します。`max_state_tokens`は切り詰め量を変えるhelper引数で、拒否指定でもHostedの公開入力項目でもありません。

[`systemone`の547〜576行](https://huggingface.co/Cloudflare/clef/blob/ed3eed331870db2eff4b0db01237128ede8a00ce/joint_schema_model.py#L547)で返すusageは、切り詰め後の`encoded.input_ids`の長さです。公開tokenizerは`Qwen2Tokenizer`ですが、Hostedが同じrevision・template・予算で動く保証は確認できませんでした。根拠は[Clef tokenizer設定](https://huggingface.co/Cloudflare/clef/blob/ed3eed331870db2eff4b0db01237128ede8a00ce/tokenizer_config.json)、[モデル設定](https://huggingface.co/Cloudflare/clef/blob/ed3eed331870db2eff4b0db01237128ede8a00ce/config.json)、[Flash tokenizer設定](https://huggingface.co/Cloudflare/clef-flash/blob/fde727a287004204b7518dcc983fe64379776712/tokenizer_config.json)、[モデル設定](https://huggingface.co/Cloudflare/clef-flash/blob/fde727a287004204b7518dcc983fe64379776712/config.json)です。

[Run API](https://developers.cloudflare.com/api/resources/ai/methods/run/)と[AI API一覧](https://developers.cloudflare.com/api/resources/ai/)、[Workers AI索引](https://developers.cloudflare.com/workers-ai/llms.txt)にも、Clefの全入力を事前計数する公開契約は見つかりませんでした。Run APIの`max_tokens`は生成量、`raw`はchat templateの制御です。[`rejectIfBusy`](https://developers.cloudflare.com/workers-ai/features/reject-if-busy/)は容量待ちの拒否であり、入力切り詰めの拒否とは別です。未掲載の機構が存在しないとまでは断定しません。

### 構造化stateでの実API確認は成功、完全性は未確認

ユーザーは課金条件が未確認であることを理解したうえで、追加の少量・無害入力試験を許可しました。`.env`は`bun --no-env-file`のプロセス内で`node:util`の`parseEnv`を使い、明示的にメモリへ読みました。値・生レスポンス・アカウントIDは保存や出力をしていません。通常動作のautoload設定も変えていません。

[モデルschema取得API](https://developers.cloudflare.com/api/resources/ai/subresources/models/subresources/schema/methods/get/)へ、`model=@cf/cloudflare/clef-flash`と`model=@cf/cloudflare/clef`を指定して各1 GETしました。両方HTTP 200で、上表の入力4フィールドと出力契約を確認しました。契約・無料枠残量を照会するGETは再実行していません。

続いて内部`createClefProbe`へ、state `{"description":"A color sample.","sample":{"sky":"blue","grass":"green"}}`と2問を渡しました。質問は`Is the sky described as blue?`と`Is the sky described as red?`、内部IDは`sky:blue`と`sky.blue`です。wireの`q0/q1`へ変換し、検証後に復元しました。

| 項目 | Flash | Clef |
| --- | --- | --- |
| HTTP / success | `200` / `true` | `200` / `true` |
| JSON bodyのUTF-8サイズ | 253 bytes | 247 bytes |
| 返却model | `clef-flash` | `clef` |
| 青 / 赤のNoul | `0.9748` / `0.0472` | `0.9893` / `0.0267` |
| input / output tokens | `244` / `0` | `244` / `0` |

両方とも`errors/messages`は空で、`result`のフィールドは`model/answers/usage`の3つだけでした。回答ID完全一致、wire type、確率、model、usageの検証は成功しました。今回は順次実行の2 GET＋2 POST、再試行0回です。推論usage合計は入力488・出力0 tokensでした。以前の文字列stateによる2 POST（各237入力tokens）とは別の実測で、既存の実応答由来fixtureは更新していません。

この実測は短い構造化stateのREST確認です。長い入力の切り詰め条件・発生時の挙動は試験せず、リポジトリコードも送っていません。HTTP 200、ID往復、usageを完全性の証明には使いません。[料金表](https://developers.cloudflare.com/workers-ai/platform/pricing/)の無料枠は引き続き10,000 Neurons/日ですが、対象アカウントのプラン、残量、実際の請求額は未確認です。

### Cloudflareへの確認事項と再開条件

**旧前提の記録: 以下の契約を実装再開の必須条件にする要件は撤回済みです。** 現行の停止条件は[Noulint側の実行時検証](#current-decision-runtime-integrity)です。次の照会項目は将来の簡素化候補として残します。

当時はHosted RESTで次のいずれかを確認する必要があると判断しました。現状では、通常・差分・詳細のどれにも非空ソースを安全に送れる数値予算を設定できません。

- **切り詰め拒否の契約:** 両モデルで有効な要求形式と、state・質問・内部promptの合計超過を黙って切り詰めずエラーにする保証。未対応オプションが無視されないことも確認します。
- **確実な検出の契約:** モデルの推測回答ではなく、サービスの前処理がstateや質問の欠落を通知する応答フィールドと意味。欠落・通知不備はERRORにする必要があります。
- **事前予算の契約:** Hostedのtokenizer・シリアライズ・templateのrevision、内部prompt等の予約量、全質問込みの上限と変更管理。事前計数APIがある場合は、推論時の処理との一致保証も必要です。

分割は送信対象を欠落なく配る手段ですが、各分割がHostedの予算内である根拠を作るものではありません。詳細質問は候補コードも含み、短いstate・少ない質問数だけを見て判断できません。公開helperで質問側が切り詰められないことを利用してstateをinstructionsへ移す案も、Hostedでの拒否保証と評価の意味を確認できないため採用していません。

実装再開後は、保証された予算に基づく拒否・分割、全区分の完了確認、範囲外ERRORを契約テストで固定します。限定対応になる場合は、その安全な対応範囲と未保証事項を説明し、完了扱いにする前にユーザーの明示確認を得ます。今回の依頼を切り詰めリスクや無条件ERRORの受入承認とは扱いません。

## 2026-10-08 完全性保証を利用条件にしない方針へ変更

**中間方針の履歴です。警告だけで続行する下記実装も、現在は実行時fail-closed検証へ置き換えています。**

上記調査の後、ユーザーは「Cloudflareが契約として入力完全性を保証しないように修正」「typesafe ai jevとcloudflare clefが使えりゃいよ」と指定しました。これを、完全性を保証しないことを明示したうえでClefを利用できるようにする方針変更として採用しました。Cloudflareの仕様が変わったわけではありません。

通常レビューを`createClefEvaluator`へ接続し、`createClefProbe`とは送信量の上限だけを分けてREST処理を共有します。通常bodyは13 MiB、probeは16 KiBです。13 MiBはモデルの入力schemaに記載されたrequest body上限で、token数や切り詰め防止の保証ではありません。アダプターは収集済みstateを追加で切り詰めず送ります。既存の差分補足context上限は変更しません。

通常・差分・詳細のどれも、対象のあるCloudflareレビューでは送信前に完全性警告を1回出します。PASSは検証済みの返却判断を既存閾値で集計した結果に限り、全文評価済みとは表現しません。回答欠落・不正値・HTTP失敗・body超過は引き続きERRORです。独自のtoken分割やHTTP 413からの分割は追加しません。TypeSafe SDK、公開API、認証不要経路、秘密非表示、再試行0回、別サービスへの自動転送禁止を維持します。

以前のP0再調査と送信前停止の記録は履歴として残します。この中間実装時点の試験と、下記の現行方式の検証は区別してください。

## Current decision: runtime integrity

### Previous assumption

初期設計ではHosted RESTのreject-on-overflow、切り詰め通知、または正確な入力予算の契約を受け入れ条件にしました。その後、一時的に完全性の不明を警告として続行する案もありました。どちらも現在の仕様ではありません。

### Evidence that changed the decision

2026-10-08に公式ClefとClef Flashのmodel page、Hosted REST schema、revisionを固定した公開実装を照合しました。schemaは長いstateを切り詰めると説明しますが、usageの計数位置、切り詰め方向、全入力の受理を保証していません。公開`encode_record`は質問とsystem文を先に用意し、残りへstateを入れます。公開`systemone`実装のusageは切り詰め後の入力列を数えます。これはHostedが同じ実装、tokenizer、上限を使う証拠ではありません。

2026-10-08の短い実API試験と2026-10-09の旧校正測定はRESTの応答形式や当時のusage挙動の記録です。通常入力のcoverageを証明せず、現在のadapterのproduction readinessも証明しません。測定の時刻、入力、未達条件は[履歴記録](#2026-10-09-hosted-calibration-and-current-verification-status)を参照してください。

### Current decision

Noulint coreがproviderに依存せず監査完全性を定義します。providerはcanonical requestを処理するadapterです。Noulintは正式なCloudflare保証やusage counterだけを根拠にせず、sourceからcertificateまでのplanned/evaluated/aggregated obligationを決定的に照合します。確認できない監査はERRORにし、警告だけで通常判定へ進めません。

通常経路のCloudflare adapterは差分校正probeを送信しません。`createClefUsageDiagnostics`と`createClefUsageDiagnosticsEvaluator`は`kind: "usage-diagnostic"`、`completeness: "not-proven"`の診断結果を返し、通常の`ReviewResult`やverified evidenceではありません。`scripts/verify-clef-hosted.ts`も`not-proven-diagnostic`を出力します。これらは通常のprovider registry経路ではありません。usageはattemptと費用追跡のaudit metadataで、model-visible coverageの証明ではありません。完全性とmodel judgmentのaccuracyは別々に扱います。

### Current checks

- Source: 完全な収集snapshot、path membership、除外理由、content hash、filesystemまたはGit identityを固定し、送信前とcertificate公開前に照合する。
- Rule and question: source modeに対応するrule/question ID、version、definition hash、question hashを評価前に固定する。
- Obligation and context: global、file、relation scopeからexpected obligationsを生成し、requiredSources、dependency relation、全byte範囲、content hashをContextPlanへ記録する。
- Evaluation: requestとbindingをhashで結び、answer ID、型、model、数値、usageを検証する。provider errorや部分応答を成功として扱わない。
- Aggregation and certificate: planned、evaluated、aggregated、request evidenceの集合を照合し、全obligationが完了した場合だけ検証済みcertificateを作る。certificateはlink後にもsnapshotを再検証する。失敗時のrollbackはdestinationの`dev`と`ino`がstage済みfileと一致する場合だけ行い、競合置換を削除しない。link後にartifactが一時的に見えること、identity確認とunlinkの間の競合、rollback errorやartifact残留の可能性があり、強いatomicity保証はない。

不足source、分割できないcontext予算超過、unsupported capability、response不正、重複または未知ID、snapshot変化、evaluationやaggregationの欠落はERRORです。暗黙のsource partition fallbackや別providerへのfallbackで完全性不足を隠しません。2026-10-11以降の予算超過時のpartitionは、HTTP前に決定論的に計画し、被覆と集約をcertificateで証明するものに限ります（[2026-10-11記録](#2026-10-11-deterministic-context-partitions)）。

### Residual risks

ローカルbyte coverageとrequest hashは、Cloudflareが全入力を内部で利用したことの暗号学的証明ではありません。providerの隠れた前処理や誤ったusage報告をNoulintが完全に検出することはできません。filesystemの再収集は単一transactionではなく、任意のABA変更を防ぐ保証でもありません。ContextPlanのbyte coverageはモデル判断の正しさを保証しません。

### Revisit conditions

canonical protocol、provider behavior、model binding、capability budget、snapshotまたはcertificate形式が変わった場合に再調査します。新しいproduction API結果は、実際に走らせたbindingと経路、usage、failed request、自己監査のevidenceを区別して記録します。古い校正結果やoffline fixtureを新しい成功証拠へ読み替えません。

## 2026-10-09 Hosted calibration and current verification status

### Historical test scope and endpoints

この節は旧`createClefEvaluator`校正経路で行った時点別の測定記録です。現在のprovider registry経路ではこの校正helperを使いません。数値は当時のHosted挙動の履歴として保持し、現在のadapterのconformanceやreadinessの根拠には使いません。

初回測定は2026-10-09 JST、最終確認は2026-10-10 JSTです。UTCでは初回が2026-10-08 22:29から2026-10-09 00:05、修正後の旧evaluatorとCLIの追試が2026-10-09 06時台です。約13時間後の同日19時台にも、両modelを`--cache`付きで再確認しました。成功したraw requestsには10.8から16.3秒を要したものがあり、長いFlash要求は49秒かかりました。当時のadapter timeoutは120秒でした。実際のアカウントplan、残りNeurons、請求額は確認できていません。校正には短い合成sourceとsynthetic paddingを使い、repository sourceは使っていません。

両モデルページで次の公式REST pathを確認しました。

- Clef: `POST /client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef`
- Clef-flash: `POST /client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef-flash`

### Differential usage results

`U0`は空baseline、`U1`はactual、`U2`はactualに1,041-byteのsuffix probeを加えたusageです。質問は両モデルとも1問で、`Does the state contain a TypeScript function that adds two numbers?`を使いました。52文字のsourceは`export const add = (a: number, b: number) => a + b;`と末尾の改行です。4,160文字の入力はこのsourceを80回繰り返しました。

| 入力 | Clef | Clef-flash | 結果 |
| --- | ---: | ---: | --- |
| 同一質問、52文字のsynthetic source | U0 149, U1 168, U2 392 | U0 149, U1 168, U2 392 | probe-only 374。actual＋probeの増分224、probe-only増分225、差1。 |
| 同一入力の反復 | input usage一致 | input usage一致 | 反復値は安定。output usageは別の値として扱う。 |
| 4,160文字の入力 | U1 1,669, U2 1,893 | U1 1,669, U2 1,893 | 両モデルで同じ増分。 |

ASCII alphabet paddingでも両モデルは同じusageを返しました。

| Padding文字数 | input usage |
| --- | --- |
| 64から131,072まで2倍ごと | 163, 177, 205, 261, 373, 597, 1,045, 1,941, 3,733, 7,317, 14,485, 28,821 |
| 262,144 | 57,493 |
| 294,912 | 64,661 |
| 327,680 | 71,829 |
| 524,288と1,048,576 | 両モデルともHTTP 413 / code 5021 |

`a`を524,288回繰り返した要求もHTTP 413 / code 5021でした。これらのbodyは13 MiBを大きく下回るため、body byte limitではなく入力context超過として扱います。

`0 `を繰り返すdense inputでは、両モデルとも65,536文字で65,685 tokens、131,072文字で131,221 tokensでした。196,608文字ではFlashが196,757 tokens、ClefがHTTP 529 / code 5012でした。262,144文字ではFlashのusageが256,000になりましたが、これは飽和候補であり、3点plateauの確認ではありません。

### Quota and acceptance status

境界確認では両モデルともHTTP 429 / code 4006を返し、`Retry-After`はありませんでした。code 3036は公式文書に基づく対応コードであり、今回の実測値ではありません。UTC 00:05、06時台、19時台の再確認でも両モデルは429を返しました。19時台の試験も最初の要求で停止したため、cache検証には到達していません。失敗POSTは自動再試行していません。

必要な3点plateauは確認できていません。したがって、Hostedに対する通常inputのaccept、cache recheck、実測ceilingに達した場合のsaturation rejectionはすべて未検証です。cache recheckは4096-byte刻みを2回追加する実装であり、padding doublingではありません。Flashの256,000を設定値や確定ceilingに使ってはいけません。productionの通常Clef監査が成功し、certificateを発行した実測はありません。成功応答のusage異常や反復不安定も今回のHosted試験では観測していません。その拒否経路はoffline fixtureで確認したもので、Hostedで異常を再現した結果ではありません。

### Request and usage accounting

今回のClef REST通信は、合成入力試験とrepository自己監査を合わせて81 requestsです。

| Model | Requests | Known usage responses | Known input tokens | Known output tokens |
| --- | ---: | ---: | ---: | ---: |
| Clef-flash | 42 | 32 | 937,405 | 0 |
| Clef | 39 | 29 | 455,827 | 0 |

合計20 requestsはusage不明です。これには単発quota診断1件、06時台と19時台のproduction evaluatorの429が各モデル2件、repository自己監査の413が各モデル1件を含みます。unknownにはHTTP失敗やresponseを受け取れないtransport status `0`を含みます。request totalsには拒否・再試行を含めますが、この計測でHTTP失敗の自動再試行はありません。raw requestとcredentialは保存していません。usage集計は請求額を示しません。

### Separate TypeSafe production self-audit

初回はTypeSafeのproduction CLIを`--project --details 3`で実行しました。36 HTTP requestsのうち27件はusage既知で、入力568,211、出力12,247 tokensでした。9件は`limit 400`でusage不明でした。18 partitionが完了し、blockedとincompleteは各0件です。非PASS判定24件から詳細対象3件を選択しました。report/request orchestrationに関するUNCERTAIN指摘を実装と照合しましたが、独立した設計欠陥は実証されませんでした。これはモデルによる判定であり、監査完全性の不備とは区別します。9件のunknown usageをCLIが誤って扱うbugは修正済みです。

最終コードでUTC 06:22に同じ当時のproduction CLI経路を再実行し、PASS（終了コード0）でした。18 partitions完了、未完了0、BLOCK 0、非PASS判定23件から詳細3件を評価しました。36 HTTP requestsのうち27件はusage既知で、入力587,891、出力12,331 tokens、9件のHTTP 400はusage不明です。CLIの集計は独立したHTTP計測と一致し、unknown 9件も表示されました。`request.ts`の監査進行と`report.ts`の表示構築に対するUNCERTAINを再確認しましたが、独立した設計欠陥は確認できず、判定を変えるためだけの修正はしていません。TypeSafeの2回分の合計は72 requests、既知入力1,156,102・出力24,578 tokens、usage不明18 requestsです。この結果は以前のCLI経路の履歴であり、現在のpinned Jev System One bindingの自己監査結果ではありません。

このTypeSafe実行はClefの完全性確認ではなく、Clef形式のcertificateも発行しません。旧Clef CLI経路によるrepository自己監査はUTC 06:16に各modelで1回実行し、どちらも最初の全体要求がHTTP 413で拒否されました。追加partition要求は送らず、ERROR（終了コード2）で停止しました。通常判定もcertificateも生成していません。この記録は現在のSystem One adapterを検証した結果ではありません。以前の最終検証内容は[実装計画](decision-provider-implementation-plan.md#2026-10-09-hosted-calibration-and-validation-status)に残しています。

## Current implementation status (2026-10-10)

この節は2026-10-10時点の状態です。context partition導入後の判断と検証は[2026-10-11記録](#2026-10-11-deterministic-context-partitions)を参照してください。

現在の実装は、provider、model、provider/model bindingを分けたcanonical `SystemOneProvider`経路を使います。TypeSafeの既定bindingは`jev-1.13.0`です。Jevは`baseline` eligibilityで、manifest validationは`verified-adapter`です。certificate readinessはfull self-auditが必要なため`pending-evidence`のままで、production-readyではありません。ClefとClef-flashは`experimental-opt-in`で、Hosted input coverageは証明されていません。

Capability catalogのbyte予算は、サービス保証ではなく送信前admission用の保守的な上限です。Jevは総input 48,000 bytes、stateと最長questionの合計24,000 bytes、request body 1,048,576 bytesを上限にします。Clefは49,152 input bytes、Clef-flashは18,432 input bytesです。各値は登録context windowから25%のmarginを差し引いています。2026-10-10のself-audit時点では、117 source files・1,263,567 source bytes（約1.3 MB）から、minimum state/question 1,327,569 bytes、request body 1,327,640 bytesが必要と計測しました。Jevの3つの上限を超えたため、source partitionを行わず送信前にERRORとなりました。これらの総量は測定時のsource inventoryに対する値で、documentation更新後は変わります。

通常のproduction provider registry経路はusage plateau校正を呼ばず、calibration probeを送りません。`createClefUsageDiagnostics`と`createClefUsageDiagnosticsEvaluator`は`not-proven` usage diagnosticのみを返し、normal review resultやverified evidenceを返しません。`scripts/verify-clef-hosted.ts`は`not-proven-diagnostic`を出力します。request/response、source snapshot、rule/question、obligation、ContextPlan、evaluation、aggregation、certificateは各providerで共通のMECE検証を通します。ContextPlanが必要とするsourceの欠落、budget超過、provider response不正、snapshot変更、義務集合の不一致はfail-closedです。Usage counterは入力全体の到達を証明しません。

## 2026-10-10 production-adapter API verification

`scripts/verify-system-one.ts`からproduction provider adapterを直接呼び、retryを0回に設定して7 POSTを実行しました。これは制御したSystem One adapter conformance確認で、CLIによるrepository全体の監査やNoulint self-auditではありません。個々の実行時刻は記録されていません。秘密情報、raw response、repository sourceは記録していません。

| Binding / case | POST | 結果 | HTTP status | Usage input / output |
| --- | ---: | --- | ---: | ---: |
| Jev: Noul、Choice、Scoreの3 questionsとUTF-8 state | 1 | adapter evaluation成功 | 記録なし | 425 / 71 |
| Jev: invalid auth | 1 | 認証拒否を確認 | 401 | 不明 |
| Jev: `questions: []`のinvalid-wire request | 1 | 期待したwire拒否を確認 | 422 | 不明 |
| Clef: score正規化を追加する前のrequest | 1 | HTTP成功後、score整合性検証で失敗 | 200 | 322 / 0 |
| Clef: score差の診断request | 1 | `score` 1.819、weighted score 1.8191、差 -0.0001を観測 | 200 | 記録なし |
| Clef: adapter正規化後のrequest | 1 | Score 1.8191で成功 | 記録なし | 322 / 0 |
| Clef-flash: valid request | 1 | adapter evaluation成功 | 記録なし | 322 / 0 |
| **合計** | **7** | retryなし |  | **既知: 1,391 / 71** |

合計7 POSTのうち、usage既知は4件、usage不明は2件、diagnostic requestのusageは未記録です。未記録のdiagnostic usageをunknown usage値や推定値として合計していません。成功したJev/Clef/Clef-flash requestが示すのはこの小さな入力でのadapter応答です。Hosted input全体のcoverage、model judgment accuracy、CLIのMECE全工程は証明しません。

Clef adapterは、この観測に対応するためClef bindingのScore回答だけを限定正規化します。probabilityから計算したweighted scoreとの差が0.0005以下であり、reported scoreがweighted scoreの小数第3位丸めと完全一致する場合だけ、weighted scoreを正規response validationへ渡します。今回の`1.819`対`1.8191`はこの条件に一致しました。Clef-flash、他provider、他の応答検証条件は変更しません。

回帰testは`bun --no-env-file run test`で435 passed、5 skipped、0 failed、計440 tests・29 filesでした。skipはPowerShell/Windows環境が必要なtestです。typecheckとbuildは成功し、Linux ARM64 binaryの`--version`は`noulint 0.1.0`を表示しました。Biome lintの`src/scripts/test`は102 files・0 errorsで、変更58 TypeScript filesのcheckも0 errorsでした（non-blocking warningsとinfosあり）。全tree checkの40 errorsは未変更31 filesのformat/import-order診断で、JSON diagnosticsでは`changedErrorFiles=[]`です。一括修正は行っていません。小規模CLI fixture用の`git init`は実行toolに拒否されて未実施で、回避実行はしていません。

## 2026-10-10 production CLI self-audit

production CLIを次の経路で実行しました。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "/tmp/noulint-system-one-self-audit-2026-10-10.json"
```

結果はexit code `2`です。20 obligationsすべてが`ERROR`となり、全questionsは`generated-not-sent`でした。HTTP requestは0件、usage attempt ledgerは`[]`です。aggregationとcertificateは`not-issued`で、確認時に出力pathのfileはありませんでした。原因はbody limit、input byte budget、state plus longest question budgetを超えたことです。これはproviderからの拒否ではなく、送信前admissionによるfail-closedです。

self-audit時点のlocal planは117 source files、1,263,567 source bytes（約1.3 MB）でした。minimum state plus questionは1,327,569 bytes、request bodyは1,327,640 bytesと計測されました。Jevの上限はstate plus longest question 24,000 bytes、total input 48,000 bytes、body 1,048,576 bytesです。documentation更新でsource inventoryのbyte数は変わるため、記載値はこの実行時点の測定値です。

この結果はcoreが不完全な監査をPASSやcertificateにしなかったことを示します。一方、full Noulint self-auditの完了やsuccess certificate発行は達成していません。Noulint coreのproduction readinessは未承認です。Jev manifest validationは`verified-adapter`ですがcertificate readinessは`pending-evidence`のままで、ClefとClef-flashはexperimental opt-inです。オフラインのcertificate testは、このproduction CLI self-auditとは別の検証です。fixture用`git init`も実行toolに拒否され未実施です。

残る完了条件は、ruleの意味を保ったままglobal ruleに必要なcontextを小さくする正当なcontext/dependency planを定義するか、必要なcontextを受け入れられる十分なconformant bindingを用意することです。暗黙のsource partitioningや予算緩和では回避しません。rootはdocumentation完了後、現行作業ツリーに対する最終コード監査を再実行して確認します。

## 2026-10-11 deterministic context partitions

### Previous assumption

global ruleは全文contextを1 requestで送り、予算を超えたら送信前にERRORにする。暗黙のfallbackで完全性不足を隠さないため、source partitionは行わない。

### Evidence that changed the decision

2026-10-10のproduction CLI self-auditでは、全20 obligationが同じ約1.3 MBのglobal contextを要求しました。Jevのstate+最長question 24,000 bytes、input 48,000 bytes、body 1,048,576 bytesをすべて超え、HTTP 0件・certificateなしで停止しています。直前のrefactorより前のHEAD相当でも同じ超過で、refactorによる回帰ではありません。

コード上の原因は3段階にあります。既定ruleは`requiredSources: ["@target"]`を宣言し、`resolveRuleSources`がそれを全actual sourceへ展開します。`createContextPlan`はその全文を1つのstateに入れます。request planningはquestion batchを分けるだけで、stateを縮小しません。

予算の緩和、sourceの切り詰め、監査対象やquestionの削減、provider変更は、いずれも監査保証を弱めるため採用しません。

### Current decision

- ruleごとに`contextPolicy`を宣言します。既定20 ruleは`source-partitions`です。未指定のcustom ruleは`whole-context`のままです。relation ruleは`source-partitions`を宣言できません。
- ContextPlanは元のrequired context（full-file chunk）を表し続けます。配送方法は`ContextPartitionPlan`に分けて記録します。全文が収まるときの配送とrequestは従来と同一です。
- partitionの計画は決定論的です。path順に、file、top-level block、物理行の順で分割単位を細かくします。予算判定だけを、選択bindingのcapability manifestと既存の`assessSystemOneRequestBudget`に委ねます。packing自体はprovider非依存です。
- sourceごとに、gapとoverlapのない完全被覆を証明します。chunk hash、行範囲、partition stateは、plan作成時にsnapshotから再計算します。change監査ではdiffを全partitionへpinします。
- 集約`max-over-partitions`は、全partitionの`answered` evaluationが1件ずつ揃った場合だけ最大値を採ります。ERROR、欠落、重複、未知が1件でもあれば、集約もcertificateも作りません。
- 計画済みrequestに不許可のものがあれば、HTTPは1件も送りません。provider errorの後は残りを送らず、`request-not-sent`として記録します。provider errorを理由に再分割やfallbackはしません。
- certificateはversion 2です。partition plan、request別の`partitionId`と`responseHash`、`decisivePartitionIds`を含みます。provider readinessはこの変更を理由に変更していません。

### Residual risks and limits

- partition-localな評価では、異なるpartitionにあるコード同士の関係を同じrequestで評価しません。certificateの`evaluationScope: "partition-local"`がこの範囲を明示します。関係の評価が必要なruleは、relation scopeでdependency relationを宣言してください。
- 最大値による集約では、1つのpartitionで出た誤検知もそのまま結果に残ります。これはmodel judgmentの精度の問題で、監査完全性とは分けて扱います。
- `--details`の評価はpartitionしません。全文が予算を超えるprojectでは、詳細監査はERRORになります。
- partition数は登録予算に依存し、request数とusageもそれに比例して増えます。

### 2026-10-11 production CLI self-audit

partition実装後、production CLIを次の経路で実行しました。certificateの出力先はrepository外のsession作業directoryです。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<repository外>/noulint-self-audit-2026-10-11.json"
```

UTC 07:43:06から07:43:48に実行し、exit code `0`で検証済みcertificateを公開しました。

| 段階 | 結果 |
| --- | --- |
| Source | 167 files、1,422,846 bytes。`.env.example`はsensitive、`bun.lock`はgeneratedとして除外を記録 |
| Rule / Question | 既定20 rule、20 question。全ruleが`source-partitions` |
| AuditObligation | 20件。全ContextPlanは単一requestではbudget理由で不許可 |
| ContextPlan / partition | 1つの`source-unit-packing` plan、`partition-local`、103 partition。全sourceをgap・overlapなしで被覆 |
| Provider evaluation | 103 HTTP POST、全てHTTP 200、retry 0。各requestは20 question。evaluationは2,060件（20 × 103）で全て`answered` |
| Usage | known usage 103 requests、input 727,720 / output 49,131 tokens、unknown usage 0 |
| Aggregation | `max-over-partitions`。PASS 9、UNCERTAIN 11、WARN 0、BLOCK 0。最大はF09の0.62。各obligationの`decisivePartitionIds`は1件 |
| Certificate | version 2、integrity `verified`。plan `mece:ba0650ee67972338a9981f6f1953f5890a4f76bbad291b240f9b6825bab2828e`、planHash `b8e2bf893d722b51ac7242c3d9b3dcd35fafad64cf1afe418e1c5e26546a039c`、snapshotHash `c725f4a8c84c15a3757c6d4ce9318e95912296348428770d38f71db7c76318e4`、certificateHash `31bfbab611d08133e0fc6a29eca393954d767cc8a7d7f6661923ecf4410b004a` |

exit code `0`だけを完了の根拠にはしていません。CLI実装とは別の検証scriptで、公開bundleを次の項目について再検証しました。

- bundle hashとcertificate hash
- 167 sourceを読み直したbyte長とhash
- 全chunkのbyte範囲・hash・開始行
- sourceごとのgap・overlapなしの完全被覆
- 各partitionで20 obligationを1回ずつ質問していること
- requestとpartition stateのhashの対応
- 2,060件のevaluationの組が厳密に揃っていること
- 最大値による集約と`decisivePartitionIds`

すべて一致しました。

UNCERTAINのdecisive partitionは、主に既存の`source-manifest.ts`、`source.ts`/`source/git.ts`、`scripts/verify-system-one.ts`/`cli.ts`、provider transportでした。これはmodel judgmentであり、監査完全性の欠陥ではありません。判定を変えるためのコード修正はしていません。

certificate bundleは12.7 MBです。内訳はsnapshot manifestが5.8 MB、partition単位のevaluation証跡が3.1 MB、partition planが0.17 MBでした。readinessは`pending-evidence`のままです。この作業だけを理由にJevやNoulint coreのreadinessを変更していません。readinessの昇格は別の判断です。

この記録とREADME・関連文書の結果欄は、self-audit後に追記しました。certificateのsnapshotは、この追記前の作業ツリーに対応します。この不一致への対応は[後続の判断](#2026-10-11-follow-up-partition-limits)を参照してください。

## 2026-10-11 follow-up: partition limits

初回のpartition導入後に残った4つの制約を、次のように扱いました。1と3は利用者が方針を選びました。

### 1. partition間の関係

- 以前の前提: partition間の関係は評価せず、certificateの`partition-local`で範囲を宣言するだけでした。
- 根拠: 当時のHEAD（`93f2a54`）での計測では、TypeScriptのimport依存568件のうち525件（92%）が別々のpartitionにありました。そのうち178組は、2 fileを合わせると1 partition（約18 KB）に収まりません。
- 判断（利用者の選択）: import依存でfileをgroupingし、残る分断をcertificateに全件記録します。分断した組を追加評価する案は採りませんでした。request数がおよそ倍になるためです。収まらない組をERRORにすると、このrepositoryのself-auditは成功できなくなります。
- 結果（計画時の計測）: 570件中462件が分断、partitionは102でした（groupingなしでは103）。依存graphが密で、多くのfileから使われるmoduleがあるため、groupingで減らせる分断は一部です。分断はcertificateとCLI出力で件数と組が分かります。

### 2. `--details`

- 以前の前提: 詳細評価はpartitionしないため、全文が予算を超えるprojectでは詳細監査がERRORになりました。
- 判断: 詳細質問は親ruleのpolicyを継承し、候補の現在の行範囲をanchorとして持ちます。各質問は、その行を含むpartitionだけで評価します。全partitionで評価するとrequest数がpartition数倍になり、候補と無関係なcontextでの判定が混ざるためです。anchorを含むpartitionがない候補（削除行のみなど）は、安全側として全partitionで評価します。

### 3. readiness

- 以前の前提: full-repository self-auditの証跡がないため、Jevは`verified-adapter`、certificate readinessは`pending-evidence`でした。
- 根拠: 同日07:43のproduction CLI self-auditが成功し、独立した検証scriptでも確認しました。
- 判断（利用者の選択）: Jevのvalidationを`self-audited`に昇格しました（certificate readinessは`ready`）。Noulint coreの本番承認は別の判断で、変更していません。Clef/Clef-flashはexperimentalのままです。

### 4. certificateと記録したtreeの不一致

- 以前の前提: self-audit結果を同じtreeのdocumentationへ追記していたため、certificateのsnapshotは記録後のtreeと一致しませんでした。
- 根拠: tree内の文書が、そのtree自身の監査結果を含むことはできません。追記すると監査対象が変わります。
- 判断: `scripts/verify-certificate.ts`を追加しました。公開済みbundleを、監査coreに依存しない独立実装で、任意のcheckoutと照合します。変更されたsource fileはpath付きで報告し、`--replan`ではplan hashの再現も確認します。監査結果は、監査したcommitの後の別の変更で記録します。どのtreeに対するcertificateかは、この検証scriptで誰でも確認できます。

## 2026-10-12 Jev self-audit structural improvements

HEAD `4ff1676`のTypeSafe/Jev self-auditでは、PASS 8、UNCERTAIN 12、BLOCK 0でした（106 partition、106 HTTP request、全てHTTP 200）。目的は、Jevの判定を変える操作ではなく、判定が指す設計上の問題を実装で改善することです。threshold、question・criteria、score normalization、aggregation、partition policy、source exclusion、certificate検証は変更していません。Clefはこの作業で一度も呼び出していません。

### 以前の前提

- 個々のUNCERTAINはmodel judgmentであり、監査完全性の欠陥ではありません。この位置づけは変わりません。
- 最大score partitionの位置だけでは原因を断定できません。

### 根拠

各UNCERTAINについて、最大score partitionのコードを読み、obligationの意味と照合しました。次の仮説は、production planとstate builderで作ったrequestを該当partitionまたはfile単体に送って確認しました。悪化した変更は採用していません。コードで確認できた主な問題は次のとおりです。

- 収集境界（`source.ts`）が`GIT_EXTERNAL_DIFF`を直接読み、snapshotの開閉・file読取・diff provenance・snapshot構築を1関数で扱っていた。
- TypeSafeとCloudflareのadapterが、HTTP試行・retry・usage attempt記録・失敗分類をほぼ同一の約120行で重複して持っていた。
- `resolveReviewProvider`が旧来のtop-level optionと`provider` optionを`provider?.x ?? x`で混ぜて解決していた。env resolverもproviderごとに異なる形を返し、利用側が形を判定していた。
- `provider-registry.ts`が、providerを追加するたびにmodel選択とadapter生成の分岐を変更する構造だった。
- `buildMecePlan`、`createContextPlan`、`buildSourceManifest`、`validateEvaluationSet`、`createReviewRequest`、`planContextPartitions`、`createMeceCertificate`などが、複数の変換や検証責務を1関数に持っていた。
- 失敗の識別を失う表現が残っていた。例として、例外messageの文字列照合で失敗種別を戻していた（`unsupported ancestor`）。path状態のデータを例外へ戻し、再びデータへ変換していた。検証以外の例外も`answer-malformed`として再分類していた。`Math.max([])`の`-Infinity`を空判定に使っていた。合計予算の超過時に残りfileを印なしで落としていた。
- `evaluateReviewDetails`が、`DetailWork`の`failed`と`locations`を複数の段階から更新していた。
- `aggregateMeceEvaluations`は、計画外の(obligation, partition)組を拒否すると説明しながら、件数しか比べていなかった。partitionごとの記録statusも、確率の分類と一致するか確かめずに写していた。
- Clefの使用量診断は、締切付きHTTP処理を共通transportと別に重複して実装していた。
- certificateの独立検証で、checkout内のfileを読めない理由（範囲外、通常fileでない、読取不可）がすべて「missing」として報告されていた。

### 判断

上記をそれぞれ小さな関数、または責務別moduleへ分けました。主な追加moduleは`source/collection-pass.ts`、`providers/system-one/exchange.ts`、`config/environment.ts`、`partition-coverage.ts`、`mece/partition-content.ts`、`mece/partition-dependencies.ts`です。意味の保存は次の方法で確認しました。

- 実repositoryのsnapshot hash・plan hashが、変更前のcodeと一致すること。
- 合成入力での新旧planとcertificateの差分比較。
- usage集計、`classify`、`sanitizeUsage`のrandom比較。
- 改竄したcertificate bundleに対する、新旧独立検証scriptの出力比較。

利用者から見える挙動の変化は次の5点で、いずれもfail-closedを弱めません。

- `collectReviewInput`は環境変数を読みません。complete contextではない詳細collectionで`GIT_EXTERNAL_DIFF`を考慮するには、呼び出し側が`gitExternalDiff`を渡します。`runReview`はcomplete contextで外部diffを無効化するため、影響を受けません。
- 制限付きsource context（complete contextではない旧経路）で合計予算を使い切った後のfileは、省略せず`truncated: true`として記録します。
- provider結果の検証で生じた失敗だけを`answer-malformed`とします。検証以外の予期しない例外は`provider-evaluation-failed`として記録します。
- 集約は、計画外の組と、確率の分類に一致しないpartition statusを、それぞれ明示的なerrorとして拒否します。
- `scripts/verify-certificate.ts`は、checkout外のpath、通常fileでないpath、読めないfileを、missingと区別して報告します。

### 残る制約

次の3 obligationは、この作業の制約内ではPASSにできないと判断しました。

- F02: `providers/clef/integrity.ts`のrun-local calibration cacheと`disabled`状態が残ります。これは意図された設計です。監査用の変種で、これらを外してもscoreは0.30以下になりませんでした。
- F05: `scripts/install.ps1`は`$LASTEXITCODE`に依存します。PowerShellの実機検証ができない環境では変更しません。
- F06: filesystem・Git・HTTPのgatewayは、mtimeによる同一性確認、`mkdtemp`の乱数名、timerを使います。これらはsnapshot変更の検出と競合への耐性のための設計です。決定的なstaging名に変えるとscoreは下がりますが、安全性を弱めるため採りません。

変更後のself-audit結果は、README記載の方針どおり、監査したtreeとは別の変更で記録します。

## 2026-10-12 Clef self-audit structural improvements

Cloudflare Clefのself-audit certificate（81921c5相当のtreeに対するもの）では、PASS 7、UNCERTAIN 13、BLOCK 0でした。上記のJev作業と同じく、目的はClefの判定が指す設計上の問題を実装で改善することです。threshold、question・criteria、評価方針、score normalization、aggregation、partition policy、source exclusion、certificate検証、provider readinessは変更していません。この作業ではJev / TypeSafe APIを一度も呼び出していません。

### 以前の前提

- 個々のUNCERTAINはmodel judgmentであり、監査完全性の欠陥ではありません。この位置づけは変わりません。
- certificateにはmodelの自然言語の理由がありません。最大score partitionの位置は原因の候補を示すだけで、どの関数が原因かは断定できません。

### 根拠

作業途中のtreeに対するClef self-audit（2026-10-12 10:20 UTC、202 request、既知input 2,324,536 tokens）では、PASS 6、UNCERTAIN 14、BLOCK 0でした。certificateは独立検証を通り、`--replan`でplan hashを再現しました。partitionごとのscoreとコードを照合し、次の問題を確認しました。

- 失敗を例外やsentinelで表す箇所が残っていた。例として、partition被覆の検証、core rangeの検証、packerの分割不能判定（`null`）、usage不明（`undefined`）、checkout読取の欠落（`undefined`）、tsconfigの解析失敗、provider応答の検証。
- `parseStrictJson`は「失敗はthrowせず返す」と説明しながら、深くネストした入力では`RangeError`を投げていた。呼び出し側2箇所は、これを防御的なtry/catchで吸収していた。
- 共有するprovider/model catalogが、実行時には変更可能なobjectだった。
- 実行時の値を暗黙に読む箇所があった。CLIの`main`は既定引数で`process.argv`・`process.cwd()`・`process.env`を読んでいた。installer testのshimは`FIXTURE_*`環境変数を読んでいた。repositoryを監査するtestは実行時のcwdに依存していた。
- request記録の可変配列を、呼び出し側とwrapperで共有していた。
- `verify-certificate.ts`、`scripts/build.ts`、`evaluateReviewDetails`、`scripts/install.sh`が、計算と副作用を1つの手続きにまとめていた。

### 判断

上記をそれぞれ、結果を値で返す関数、明示的な引数、または責務別の関数へ分けました。

- `checkPartitionCoverage`、`checkCoreRanges`、`parseDecisionResponse`、`checkClefResponse`は失敗理由を値で返します。従来の`verifyPartitionCoverage`、`validateCoreRanges`、`validateDecisionResponse`、`parseClefResponse`は、その結果を例外に変える境界として残しました。検査の順序とmessageは変えていません。（2026-10-19追記：`validateDecisionResponse`は、この変更で呼び出し元がなくなり、その後も参照されていなかったため削除しました。）
- `parseStrictJson`は、parserが最後まで読めない入力（stackを超えるネストなど）も`invalid-json`として返します。呼び出し側のtry/catchは不要になりました。
- provider/model catalogは、定義時にcloneしてdeep freezeします。
- Clefの3桁rounding復元は、可変の集計変数をやめて純粋な関数の合成にしました。復元する条件と値は変えていません。
- request記録は`createReviewRequestRecorder`の内部に閉じ、外部には記録の読取とledgerだけを公開します。
- CLIの`main`は引数をすべて明示的に受け取ります。process値を読むのはentrypointだけです。
- installerは、タグ検証、platform判定、artifact選択、取得、digest照合を名前付きの関数に分けました。signal処理とrollbackは変更していません。

意味の保存は次の方法で確認しました。

- 実repositoryのplan hashが、HEADのplanner codeと現在のcodeで一致すること。
- 書き換えた関数について、HEAD版との差分比較を行ったこと。主な対象はpartition被覆、core range、packing、canonical JSON、usage集計、JSON形状判定、diff解析、provider応答の検証、Clefのrounding復元です。
- 同じtreeに対する独立検証scriptの出力が、HEAD版と一致すること。
- installer testがbash（`/bin/sh`）とdashの両方で通ること。

利用者から見える挙動の変化は次の2点で、いずれもfail-closedを弱めません。

- `scripts/verify-certificate.ts`の引数誤りは、捕捉されない例外ではなく、usageを標準エラーへ出して終了コード1を返します。
- `runReview`の`output`と`fetch`は、報告行の出力先とprovider HTTP transportを明示的に差し替えるoptionです。省略時の挙動は従来どおりです。

### Clefの日次枠

- r2の後に続けて実行した監査は14 requestの後にHTTP 429となり、fail-closedのERRORになりました。その時点までのknown inputは合計2,487,707 tokensです。その後の再試行もHTTP 429でした。
- 11:28 UTCの単発確認では、HTTP 429・code 4006（daily free allocation）で、`Retry-After`はありませんでした。通常の評価経路はCloudflareのerror codeを記録しないため、他の429のcodeは分かりません。
- 2026-10-13 00:20 UTCと03:01 UTCの単発確認も、HTTP 429・code 4006でした。公式料金表にある00:00 UTCのリセットは、このaccountでは観測できていません。以前の記録にある00:05 UTCの429とも一致します。リセットの仕組みは未確認です。usage analyticsは、API tokenに権限がないため読めませんでした。
- r2のrequest単位のusageからの線形近似では、input tokensは約「0.154 × partition bytes + 81 × question数 + 5,142」/requestです。現在のtreeのplan（231 request）では約2.66M tokensと見積もられ、上の観測量を超えます。これは見積もりです。Hosted context ceilingや確定した枠の値ではありません。
- 枠はaccount単位のprovider制約です。監査coreの完全性やJevのreadinessとは独立しています。枠の不足で監査が途中で止まった場合は、certificateを出さずにERRORになります。

### 残る制約

- `scripts/install.ps1`と、そのtestのPowerShell部分は変更していません。この環境ではPowerShellで検証できないためです。
- integrity moduleの`assert*`系検証は、例外でfail-closedにする設計を維持しています。呼び出し側が失敗の結果を見落として成功扱いにする危険を避けるためです。
- aggregationのコードは、規則が不変であることを明確にするため変更していません。score normalization（Clefの3桁rounding復元）は、構造だけを変えました。HEAD版との差分比較で、出力が一致することを確認しています。

変更後のself-audit結果は、README記載の方針どおり、監査したtreeとは別の変更で記録します。

## 2026-10-16 prompt-quality baseline

### 目的と前提

これまでプロンプト品質を確かめる手段は、Noulint自身へのself-auditだけでした。self-auditはTypeScriptの単一repositoryが対象で、プロンプト調整の対象そのものでもあるため、汎用linterとしての品質は測れません。そこで、Noulint以外のコードからなる評価データセット（[`eval/prompt-quality/`](../eval/prompt-quality/README.md)）とハーネス（`scripts/eval-prompt-quality.ts`）を追加し、現行プロンプトの基準値を測りました。後続のプロンプト修正（固有前提の除去、言語中立化、質問の単純化）は、この基準値との前後比較で判断します。

- データセット: TypeScript・Python・Rustの3言語 × dev/test × 20 rule × `violation`/`clean`で、各組に1件、計240件です。`clean`の各言語40件のうち37件は境界例（必要で慣用的なmutation、composition root、有限のstatus mappingなど）です。Noulint自身のコードからは派生させていません。
- 評価経路: サンプルごとにcommitのない一時Git repositoryを作り、公開API `runReview`（`source: "project"`）で既定の20 ruleを監査します。監査coreは変更していません。certificateを`scripts/certificate-verification/verify.ts`で独立に検証し、snapshotがサンプルのファイルだけを含むことを確かめてから、対象ruleの確率を読みます。採点するのは対象ruleだけです。
- 対象ruleだけに絞る評価は採用していません。既存の派生rule機構（`createReviewRequest`の`questionOverride`）を使えばMECE coreを変えずに絞れます。ただしこの機構は公開APIから使えず、使うには`ReviewOptions`と`runReview`の変更が必要です。今回は本番と同じ「1 requestに20 question」の構成で測っています。
- 閾値は`src/review/analysis.ts`のPASS ≤ 0.3、UNCERTAIN 0.3超0.7未満、WARN ≥ 0.7、BLOCK ≥ 0.9です。正解は「`violation`でWARN/BLOCK」または「`clean`でPASS」、誤検出は「`clean`でWARN/BLOCK」、見逃しは「`violation`でPASS」です。

### 実行条件

| 項目 | 値 |
| --- | --- |
| 日付 | 2026-10-16（dev: UTC 01:47:58〜01:49:35、test: UTC 01:49:46〜01:51:23） |
| tree | HEAD `a26d26f`に、未コミットのデータセットとハーネスを追加した作業ツリー。`src/`（プロンプトを含む）は`a26d26f`から変更なし |
| provider / model | TypeSafe / `jev-latest`。全240応答の報告modelは`jev-1.13.0` |
| prompt fingerprint | `8ae4df747b76aa13b616f646ef425f32b33113b82cd89ced9bc72a128c144870`（project question全20件と、source以外のproject stateのhash） |
| request | dev 120、test 120、計240 HTTP request。すべてHTTP 200、retry 0、unknown usage 0。1サンプル1 request（各requestに20 question） |
| request本文 | dev 2,089,028 bytes、test 2,081,039 bytes |
| usage | dev input 426,372 / output 57,240 tokens、test input 424,123 / output 57,240 tokens |
| 監査完全性 | 240件すべてでcertificateを発行し、独立検証に成功。ERROR 0件 |

実行コマンドは次のとおりです。認証情報はprocess環境変数から読み、結果ファイルにはcredential、Authorization header、provider応答の本文を保存していません。

```sh
bun --env-file=.env scripts/eval-prompt-quality.ts run --split dev --out eval/prompt-quality/results/2026-10-16-jev-dev.jsonl
bun --env-file=.env scripts/eval-prompt-quality.ts run --split test --out eval/prompt-quality/results/2026-10-16-jev-test.jsonl
```

結果のJSONLは`eval/prompt-quality/results/`にあります。このディレクトリはGit ignoreの対象なので、repositoryには含まれません。以下の集計値が、repositoryに残る基準値の記録です。

### 結果

| split | 区分 | 件数 | 正解率 | UNCERTAIN率 | 誤検出 | 見逃し |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| dev | 全体 | 120 | 81.7% | 17.5% | 0/60 | 1/60 |
| dev | `clean` | 60 | 96.7% | 3.3% | 0/60 | - |
| dev | `violation` | 60 | 66.7% | 31.7% | - | 1/60 |
| test | 全体 | 120 | 75.8% | 22.5% | 0/60 | 2/60 |
| test | `clean` | 60 | 100.0% | 0.0% | 0/60 | - |
| test | `violation` | 60 | 51.7% | 45.0% | - | 2/60 |

| split | 言語 | 正解率 | UNCERTAIN率 | 誤検出 | 見逃し |
| --- | --- | ---: | ---: | ---: | ---: |
| dev | TypeScript | 85.0% | 12.5% | 0/20 | 1/20 |
| dev | Python | 82.5% | 17.5% | 0/20 | 0/20 |
| dev | Rust | 77.5% | 22.5% | 0/20 | 0/20 |
| test | TypeScript | 75.0% | 22.5% | 0/20 | 1/20 |
| test | Python | 80.0% | 17.5% | 0/20 | 1/20 |
| test | Rust | 72.5% | 27.5% | 0/20 | 0/20 |

分類の内訳は、devの`violation`がBLOCK 7、WARN 33、UNCERTAIN 19、PASS 1、`clean`がPASS 58、UNCERTAIN 2でした。testの`violation`はBLOCK 5、WARN 26、UNCERTAIN 27、PASS 2、`clean`はPASS 60でした。確率の平均は、devの`violation` 0.698、`clean` 0.115、testの`violation` 0.661、`clean` 0.106です。

rule別の結果です（各splitで1 ruleあたり6件。3言語 × `violation`/`clean`）。

| Rule | dev 正解 | dev UNC | dev 誤検出 | dev 見逃し | test 正解 | test UNC | test 誤検出 | test 見逃し |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `F01_SHARED_MUTABLE_STATE` | 6/6 | 0 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `F02_MUTATION_SCOPE` | 3/6 | 3 | 0 | 0 | 3/6 | 3 | 0 | 0 |
| `F03_EFFECT_SEPARATION` | 6/6 | 0 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `F04_EFFECT_LOCALITY` | 6/6 | 0 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `F05_HIDDEN_STATE_DEPENDENCY` | 6/6 | 0 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `F06_NONDETERMINISTIC_INPUT` | 4/6 | 2 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `F07_EXPLICIT_DATA_FLOW` | 3/6 | 3 | 0 | 0 | 3/6 | 2 | 0 | 1 |
| `F08_VALUE_TRANSFORMATION` | 5/6 | 1 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `F09_FUNCTION_COMPOSITION` | 3/6 | 3 | 0 | 0 | 3/6 | 3 | 0 | 0 |
| `F10_FAILURE_AS_DATA` | 6/6 | 0 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `S01_TYPE_MODULE_RESPONSIBILITY` | 6/6 | 0 | 0 | 0 | 3/6 | 3 | 0 | 0 |
| `S02_FUNCTION_RESPONSIBILITY` | 6/6 | 0 | 0 | 0 | 4/6 | 2 | 0 | 0 |
| `S03_VARIANT_EXTENSION` | 3/6 | 2 | 0 | 1 | 3/6 | 2 | 0 | 1 |
| `S04_BEHAVIOR_EXTENSION` | 3/6 | 3 | 0 | 0 | 3/6 | 3 | 0 | 0 |
| `S05_LSP_PRECONDITIONS` | 6/6 | 0 | 0 | 0 | 4/6 | 2 | 0 | 0 |
| `S06_LSP_POSTCONDITIONS` | 5/6 | 1 | 0 | 0 | 6/6 | 0 | 0 | 0 |
| `S07_LSP_BEHAVIORAL_COMPATIBILITY` | 6/6 | 0 | 0 | 0 | 3/6 | 3 | 0 | 0 |
| `S08_CONSUMER_INTERFACE` | 3/6 | 3 | 0 | 0 | 3/6 | 3 | 0 | 0 |
| `S09_IMPLEMENTATION_INTERFACE` | 6/6 | 0 | 0 | 0 | 5/6 | 1 | 0 | 0 |
| `S10_DEPENDENCY_INVERSION` | 6/6 | 0 | 0 | 0 | 6/6 | 0 | 0 | 0 |

### 読み取れること

- 誤検出はdev・testとも0件です。境界例を含む`clean`は、dev 60件中58件、test 60件中60件がPASSでした。
- 主な誤差は`violation`側の確信度不足です。誤りの大半は見逃しではなくUNCERTAINです（dev 19件、test 27件）。両splitで`F02`、`F07`、`F09`、`S03`、`S04`、`S08`の正解が3/6以下です。
- devの見逃し1件は`ts-dev-s03-violation`（支払い方法ごとの分岐が3関数に重複）です。testの見逃しは件数だけを記録し、個別サンプルは分析していません。testをプロンプト調整の材料にしないためです。
- 言語別では、両splitでRustの正解率が最も低く、UNCERTAIN率が最も高い結果でした。

これらはmodel judgmentの精度に関する結果で、監査完全性とは別です。240件すべてで監査は完了し、certificateは独立検証に成功しています。

### 制約と今後の比較方法

- 1 ruleあたり各split 6件しかないため、rule別の数字は粗い傾向を示すだけです。全体・ラベル別・言語別の値を主な比較対象にします。
- `jev-latest`は将来別のバージョンを指す可能性があります。前後比較では、報告modelが同じであることを確認します。異なる場合は、プロンプトを変えずに基準値を取り直します。
- プロンプトを修正した後は、まずdevで比較します。testは修正方針を確定した後に一度だけ実行し、この表と比較します。
- このbaselineを測定した時点では、サンプルはself-auditから除外していませんでした。結果ディレクトリだけをGit ignoreで除外していました。

### 評価データセットのself-audit除外

現在はrepository rootの`.noulint.json`で`eval/prompt-quality/`を除外します。このpathにはサンプル、manifest、dataset registry、READMEが含まれます。評価ハーネスは各サンプルを一時Git repositoryへコピーし、そのrepositoryで公開API `runReview`と独立certificate verifierを実行します。親repositoryの`.noulint.json`はコピーされないため、サンプル評価では除外設定は適用されず、既定のrule universeをそのまま評価します。ハーネス実装`scripts/eval-prompt-quality.ts`はself-auditの対象に残します。

## 2026-10-16 プロジェクト固有前提の除去

### プロンプト変更前のself-audit基準値

評価データを除外した状態で、プロンプトを編集する前にproduction CLIのself-auditを実行しました。結果はPASS 9件、UNCERTAIN 11件、WARN・BLOCK・ERROR 0件です。この測定を、固有前提の除去後のself-auditとの比較基準にします。汎用linterとしての判定精度は、上記のprompt-quality dev baselineと別に比較します。

| 項目 | 値 |
| --- | --- |
| 日付 | 2026-10-16 UTC 12:58頃から13:00まで |
| tree | HEAD `68cca5134e0a90a779aba071f64ada39ef37a981da475384551f1bb9f686d01f`、変更なし |
| 除外条件 | rootの`.noulint.json`で`eval/prompt-quality/`全体を除外。実際のsnapshotにも同pathのsourceは含まれない |
| source | 225 files、1,920,907 bytes |
| provider / model | TypeSafe / `jev-latest`、全evaluationの報告modelは`jev-1.13.0` |
| prompt fingerprint | `8ae4df747b76aa13b616f646ef425f32b33113b82cd89ced9bc72a128c144870`（上記dev baselineと同じ） |
| request / usage | 134 request、すべてHTTP 200、retry 0、unknown usage 0。input 977,022 / output 63,918 tokens |
| 監査完全性 | 20 rule、20 question、20 obligation、20 ContextPlan、1 partition plan、134 partition、2,680 evaluation、20 aggregation result。certificateの独立検証と、同じツリーからのplanHash再現に成功 |
| certificate hash | `0f599a2d47eb4653721413981a794b0174b27a235d2cfefbecffe4336840bf2e` |
| snapshot hash | `c7ca400312cfc04464dbf4866127e3762d9f3537f5f5831814c104a99499d4b3` |
| 証跡 | `/private/tmp/noulint-prompt-neutrality-6aEVF4/before-certificate.json`、同directoryの`before-self-audit-network.log`（ローカルの一時成果物） |

実行と独立検証のコマンドです。認証情報は`.env`からprocessへ読み、credential、Authorization header、providerのraw responseは保存していません。

```sh
bun --env-file=".env" "src/cli/cli.ts" --project --certificate "/private/tmp/noulint-prompt-neutrality-6aEVF4/before-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "/private/tmp/noulint-prompt-neutrality-6aEVF4/before-certificate.json" --repo "." --replan
```

最初のsandbox内の実行は、最初の1 attemptでHTTP応答を得られず、exit 2で停止しました。usageはunknown 1件、20 obligationはERROR、aggregationとcertificateは未発行です。この失敗を判定基準値には使わず、承認済みのsandbox外再実行が完了した結果を採用しています。

| Rule | 変更前の判定 | 変更前の確率 |
| --- | --- | ---: |
| `F01_SHARED_MUTABLE_STATE` | UNCERTAIN | 0.310 |
| `F02_MUTATION_SCOPE` | UNCERTAIN | 0.410 |
| `F03_EFFECT_SEPARATION` | PASS | 0.290 |
| `F04_EFFECT_LOCALITY` | PASS | 0.290 |
| `F05_HIDDEN_STATE_DEPENDENCY` | UNCERTAIN | 0.610 |
| `F06_NONDETERMINISTIC_INPUT` | UNCERTAIN | 0.610 |
| `F07_EXPLICIT_DATA_FLOW` | UNCERTAIN | 0.340 |
| `F08_VALUE_TRANSFORMATION` | PASS | 0.290 |
| `F09_FUNCTION_COMPOSITION` | PASS | 0.290 |
| `F10_FAILURE_AS_DATA` | UNCERTAIN | 0.430 |
| `S01_TYPE_MODULE_RESPONSIBILITY` | UNCERTAIN | 0.470 |
| `S02_FUNCTION_RESPONSIBILITY` | UNCERTAIN | 0.370 |
| `S03_VARIANT_EXTENSION` | PASS | 0.190 |
| `S04_BEHAVIOR_EXTENSION` | UNCERTAIN | 0.320 |
| `S05_LSP_PRECONDITIONS` | PASS | 0.250 |
| `S06_LSP_POSTCONDITIONS` | PASS | 0.200 |
| `S07_LSP_BEHAVIORAL_COMPATIBILITY` | UNCERTAIN | 0.310 |
| `S08_CONSUMER_INTERFACE` | PASS | 0.250 |
| `S09_IMPLEMENTATION_INTERFACE` | PASS | 0.150 |
| `S10_DEPENDENCY_INVERSION` | UNCERTAIN | 0.410 |

判定確率はpartitionごとの最大値です。異なるpartitionに分かれた関係の同時評価を証明するものではありません。変更前後で報告modelが異なる場合は、self-auditの悪化・改善を比較しません。

### 全プロンプトの確認と削除理由

`src/review/rules.ts`の全20 ruleとtarget別criteria、`src/review/state.ts`のtask・scope・partition・共通方針、`src/review/details/questions.ts`のfocus方針・候補質問・criteriaをすべて確認しました。削除対象と判断した文は次のとおりです。

| 場所 | 対象の文・句 | 対応と理由 |
| --- | --- | --- |
| `state.ts` COMMON_POLICY | `Review source variants are selected through an explicit strategy registry; adding a strategy without changing the shared review pipeline is an intended extension.` | 削除しました。監査対象に同じsource variants・registry・review pipelineが存在するとは限らないためです。 |
| 同 | `A coordinator that delegates input collection, request execution, and result presentation has one orchestration responsibility; do not require artificial splitting solely to remove delegation.` | 削除しました。Noulintの処理段階に沿った役割の列挙であり、それらをまとめた任意の関数を一責務と断定できないためです。 |
| 同 | `` `runReview` and executable entrypoints are intentional composition roots; sequencing dedicated helpers and translating their outcome to a process exit status is one workflow responsibility, not a collection of unrelated responsibilities. `` | 削除しました。特定の関数名とその設計上の役割を全監査対象の前提にしているためです。 |
| 同 | `Do not classify a composition root as an S02 violation unless it directly implements unrelated domain behaviors with independent reasons to change; delegating technical stages is not such a violation.` | 削除しました。S02本体は独立した責務の所有と調整を対象にしており、直接domain処理を実装した場合だけに違反を限定すると、独立した技術的責務の調整まで免除し得るためです。 |
| `rules.ts` S01 | `including source variants of one collection policy` | この句を削除し、`Several closely related operations over the same concern remain one module responsibility.`を残しました。同じ関心事に属する操作の凝集性は一般原則ですが、特定のcollection policy構成を仮定する必要はないためです。 |

追加の除外規定は設けていません。既存の一般的な規定は次の理由で維持しています。

| 規定 | 維持する理由 |
| --- | --- |
| 一つの操作に属するvalidation・setup・cleanup・delegation | 同じ操作に属するという条件があり、特定プロジェクトの関数を無条件に一責務と認定しないためです。 |
| S10と共通方針のcomposition rootにおける選択・配線 | 依存先の選択と抽象への配線は一般的な構成上の役割であり、S02の責務判定を免除する規定ではないためです。 |
| 有限のprotocol・status・CLI grammar mapping、局所的なaccumulatorやparser state | 一般的な実装例であり、監査対象に特定のregistryやpipelineが存在すると主張していないためです。 |
| entrypointなどのI/O境界、adapterからworkflow境界へのエラー伝播 | 副作用の実行や伝播だけを違反理由としない条件付き規定であり、特定の関数名やモジュール構成を前提にしないためです。 |
| optional設定・unsupported variant・truncation marker、callback・union・構造的なcapability | 一般的なデータ表現や契約に対する適用条件であり、Noulint固有の型や実装を免除していないためです。 |

`details/questions.ts`には監査対象プロジェクトの識別子や構成を前提とする文は見つからず、変更していません。候補ID・path・行番号とscopeの指示は、入力された監査範囲を示すために必要です。元のrule questionは`questionForSource`から取得するため、S01の変更はdetail questionにも反映されます。

変更はプロンプト文とpayloadテストの期待値に限定しています。関数型10 rule・SOLID 10 ruleの数とID、判定ロジック、閾値、aggregation、partition、MECE検証は変更していません。question hashは現在の質問定義から導出されます。固定hashのCLEFテストは独自の最小質問を使っており、今回の文言に依存しないため更新していません。

### 変更後の測定

変更後dev 120 requestとself-audit 126 request、概算合計145万tokensを提示し、承認を得て実行しました。modelが変わった場合の旧dev再測定120 requestも承認対象でしたが、両測定とも全回答の報告modelが`jev-1.13.0`で一致したため、再測定は不要でした。test splitは実API評価していません。

devの正解は98/120件から99/120件に増え、誤検出0件・見逃し1件は同じでした。self-auditでは4 ruleがPASSからUNCERTAINになり、1 ruleがUNCERTAINからPASSになりました。結果を受けたプロンプトの巻き戻しや除外規定の追加は行っていません。

| 項目 | 変更後dev | 変更後self-audit |
| --- | --- | --- |
| 実行時刻（UTC） | 2026-10-16 13:09:35から13:11:10 | 2026-10-16 13:09:34から13:10:29 |
| provider / model | TypeSafe / `jev-latest`、報告modelは全120件で`jev-1.13.0` | TypeSafe / `jev-latest`、全2,520 evaluationで`jev-1.13.0` |
| prompt fingerprint | `b631a57c4ab2a5fde50f037ba6044c4c7e4e0aaa305e024c303ad040c68d1eb1` | 同じ質問・共通方針。partition用stateはcertificateのstateHashで記録 |
| request | 120、すべてHTTP 200、retry 0、unknown usage 0 | 126、すべてHTTP 200、retry 0、unknown usage 0 |
| request本文 | 1,986,308 bytes | 4,022,814 bytes（送信前のproduction serializerによる計画値） |
| usage input / output | 408,132 / 57,240 tokens | 933,611 / 60,102 tokens |
| 監査完全性 | 120件すべてで20 ruleを監査し、certificateを独立検証。ERROR・missing 0件 | 225 source files、20 rule・question・obligation・ContextPlan、126 partition、2,520 evaluation、20 aggregation result。certificate独立検証とplanHash再現に成功 |
| 保存先 | `eval/prompt-quality/results/2026-10-16-jev-neutralized-dev.jsonl`（Git ignore対象） | `/private/tmp/noulint-prompt-neutrality-6aEVF4/after-certificate.json`、同directoryの`after-self-audit.log`と`after-verification.json` |

承認された変更後測定の実usage合計はinput 1,341,743 / output 117,342、計1,459,085 tokensです。credential、Authorization header、providerのraw responseは保存していません。devは一時成果物に出力し、完了後に上記のGit ignore対象へコピーしました。

```sh
bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "/private/tmp/noulint-prompt-neutrality-6aEVF4/after-dev.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-16-jev-neutralized-dev.jsonl"
bun --env-file=".env" "src/cli/cli.ts" --project --certificate "/private/tmp/noulint-prompt-neutrality-6aEVF4/after-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "/private/tmp/noulint-prompt-neutrality-6aEVF4/after-certificate.json" --repo "." --replan
```

#### devの前後比較

変更前は「2026-10-16 prompt-quality baseline」のdev 120件です。保存済みJSONLも現在のmanifestと照合でき、sample content hashは変更後の120件すべてと一致しました。報告modelが同じなので、この基準値と比較しています。

| 区分 | 変更前の正解率 | 変更後の正解率 | 変更前のUNCERTAIN率 | 変更後のUNCERTAIN率 | 誤検出（前後同じ） | 見逃し（前後同じ） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 全体120件 | 81.7% | 82.5% | 17.5% | 16.7% | 0/60 | 1/60 |
| `clean` 60件 | 96.7% | 98.3% | 3.3% | 1.7% | 0/60 | - |
| `violation` 60件 | 66.7% | 66.7% | 31.7% | 31.7% | - | 1/60 |
| TypeScript 40件 | 85.0% | 85.0% | 12.5% | 12.5% | 0/20 | 1/20 |
| Python 40件 | 82.5% | 85.0% | 17.5% | 15.0% | 0/20 | 0/20 |
| Rust 40件 | 77.5% | 77.5% | 22.5% | 22.5% | 0/20 | 0/20 |

rule別の正解数・UNCERTAIN数が変わったのはF06だけです。正解4/6・UNCERTAIN 2件から、正解5/6・UNCERTAIN 1件になりました。`py-dev-f06-clean`が0.430（UNCERTAIN）から0.270（PASS）へ変わったためです。他19 ruleの正解数・UNCERTAIN数・誤検出数・見逃し数は、上記dev baselineのrule別表と同じです。見逃しは引き続き`ts-dev-s03-violation`です。

`violation`の分類内訳はBLOCK 7→9、WARN 33→31、UNCERTAIN 19→19、PASS 1→1です。`clean`はPASS 58→59、UNCERTAIN 2→1でした。WARNとBLOCKの間の移動は採点上どちらも正解なので、正解数を変えていません。

これは単回測定で、各ruleは6件だけです。正解1件の増加を汎用的な精度改善の証明とは扱いません。今回の目的である固有前提の除去後も、このdevでは誤検出や見逃しの件数は増えていません。

#### self-auditの前後比較

除外条件は変更前と同じrootの`.noulint.json`です。変更後snapshotにも`eval/prompt-quality/`は含まれません。sourceは225 files・1,929,298 bytesで、変更前より8,391 bytes増えています。プロンプト・テストの差分と、変更前基準値などの文書追記を含むツリーを監査しました。以下の結果を記録する追記は、certificateの独立検証とplan再現が完了した後に行っています。

rule manifest hashは前後とも`2627761db61975b422b2f922dde966b078de526fec558463cc015c3e2b3fa174`です。変更後certificate hashは`5d97abcd4c6c04c133fe6dd56d0b437dc5a32589d072d1920d06d4479be1a9ea`、snapshot hashは`96a6aa2cf9c0a7d25af0a18a6f9d8bb0a94fdaad31f22d87fce844efd50f698f`です。

| Rule | 変更前の判定・確率 | 変更後の判定・確率 | 確率差 |
| --- | --- | --- | ---: |
| `F01_SHARED_MUTABLE_STATE` | UNCERTAIN 0.310 | PASS 0.290 | -0.020 |
| `F02_MUTATION_SCOPE` | UNCERTAIN 0.410 | UNCERTAIN 0.420 | +0.010 |
| `F03_EFFECT_SEPARATION` | PASS 0.290 | UNCERTAIN 0.370 | +0.080 |
| `F04_EFFECT_LOCALITY` | PASS 0.290 | UNCERTAIN 0.310 | +0.020 |
| `F05_HIDDEN_STATE_DEPENDENCY` | UNCERTAIN 0.610 | UNCERTAIN 0.600 | -0.010 |
| `F06_NONDETERMINISTIC_INPUT` | UNCERTAIN 0.610 | UNCERTAIN 0.640 | +0.030 |
| `F07_EXPLICIT_DATA_FLOW` | UNCERTAIN 0.340 | UNCERTAIN 0.330 | -0.010 |
| `F08_VALUE_TRANSFORMATION` | PASS 0.290 | PASS 0.300 | +0.010 |
| `F09_FUNCTION_COMPOSITION` | PASS 0.290 | UNCERTAIN 0.390 | +0.100 |
| `F10_FAILURE_AS_DATA` | UNCERTAIN 0.430 | UNCERTAIN 0.530 | +0.100 |
| `S01_TYPE_MODULE_RESPONSIBILITY` | UNCERTAIN 0.470 | UNCERTAIN 0.530 | +0.060 |
| `S02_FUNCTION_RESPONSIBILITY` | UNCERTAIN 0.370 | UNCERTAIN 0.490 | +0.120 |
| `S03_VARIANT_EXTENSION` | PASS 0.190 | UNCERTAIN 0.380 | +0.190 |
| `S04_BEHAVIOR_EXTENSION` | UNCERTAIN 0.320 | UNCERTAIN 0.450 | +0.130 |
| `S05_LSP_PRECONDITIONS` | PASS 0.250 | PASS 0.250 | 0.000 |
| `S06_LSP_POSTCONDITIONS` | PASS 0.200 | PASS 0.210 | +0.010 |
| `S07_LSP_BEHAVIORAL_COMPATIBILITY` | UNCERTAIN 0.310 | UNCERTAIN 0.360 | +0.050 |
| `S08_CONSUMER_INTERFACE` | PASS 0.250 | PASS 0.210 | -0.040 |
| `S09_IMPLEMENTATION_INTERFACE` | PASS 0.150 | PASS 0.160 | +0.010 |
| `S10_DEPENDENCY_INVERSION` | UNCERTAIN 0.410 | UNCERTAIN 0.410 | 0.000 |

集計ではPASS 9→6、UNCERTAIN 11→14です。確率は14 ruleで上昇、4 ruleで低下、2 ruleで同値でした。WARN・BLOCK・ERRORは前後とも0件です。終了コードは前後とも0ですが、それだけを監査完全性の根拠にはしていません。

#### 悪化した判定の対象と限界

以下は変更後の最大確率を返したpartitionをcertificateから取り出した結果です。回答理由文は保存されていないため、対象のコードや文書と、modelがその確率を返した理由は区別します。

| Rule | 変更後の最大値を返した入力 | 指摘内容として確認できる範囲 |
| --- | --- | --- |
| F03 | `scripts/eval-prompt-quality.ts:1-412` | 副作用と計算の分離に関する不確実判定です。このハーネスはdatasetの検査・評価、JSONL追記、進捗出力、集計を担当しますが、どの処理の混在を問題視したかは回答から特定できません。 |
| F04 | `src/review/providers/clef/integrity.ts:100-548` | 副作用の局所性に関する不確実判定です。この範囲では診断API送信、usage測定、calibration cache、安定性判定を扱いますが、どの呼出しを隠れた副作用と評価したかは未確認です。 |
| F09 | `docs/decision-provider-research.md:422-581` | 関数合成に関する不確実判定の最大値が、コードではなく過去の調査記録を含むpartitionから出ています。この結果だけで実装上の欠陥とは判断できません。 |
| S03 | 同じ調査記録の`422-581`行 | variant追加時の分岐変更に関する不確実判定です。文書だけのpartitionなので、具体的な実装上の分岐や拡張境界はこの結果から特定できません。 |

S01は0.470→0.530、S02は0.370→0.490へ上昇しましたが、いずれもUNCERTAINのままです。S01の最大値はpath policy関連の5ファイルと`src/review/source.ts`を含むpartitionです。S02の最大値は変更前のcertificate/review関連から、変更後は`capabilities.ts`・System One adapter・wire関連のpartitionへ移りました。確率差を`runReview`など一つの関数の責務へ帰属させることはできません。

共通方針の短縮によりpacking予算内のsource量が増え、partition数は134から126へ変わりました。文書の追記とpartition境界の変化も含むため、報告modelが同じでもself-auditの確率差をプロンプトだけの効果とは断定できません。これはmodel judgmentの変化であり、独立検証に成功した監査証跡の完全性とは別です。追加の例外や判定ロジックの変更で数値を抑える対応はしていません。

#### 最終検証

関連22テストと`bun run typecheck`、`bun run test`、`bunx --no-install biome check .`、`bun run build`が成功しました。全テストは625 pass・5 skip・0 fail（630 tests、51 files）です。PowerShell／Windows依存の5 skipと、それらに対するBiomeの警告5件は変更前から存在します。これらの検証後に変更したのは測定結果を記録する文書だけです。変更後のNoulint実API検証も、上記のとおり監査証跡を独立検証して完了しました。

## 2026-10-17 評価プロンプトの言語中立化とtarget別の質問文

### 目的と変更前の基準値

Noulintは、多くの言語のソースコードに使う汎用linterを目指しています。この変更では、評価プロンプトから特定の言語の構文・型システム・用語に依存する表現を除きました。あわせて、change用とproject用の質問文を別々に定義しました。関数型10 rule・SOLID 10 ruleの数とID、各ruleが違反とする対象は変えていません。閾値、aggregation、partition、MECE検証、provider adapter、`.noulint.json`も変更していません。

変更前の基準値には、「2026-10-16 プロジェクト固有前提の除去」の変更後devを使います。編集前のHEAD `fc999a8`でprompt fingerprintを計算すると`b631a57c4ab2a5fde50f037ba6044c4c7e4e0aaa305e024c303ad040c68d1eb1`になり、この記録と一致しました。保存済みの`eval/prompt-quality/results/2026-10-16-jev-neutralized-dev.jsonl`は120件すべてが同じfingerprintで、報告modelは`jev-1.13.0`です。現在のmanifestと照合した`summarize`の結果も、同節の変更後devの値と一致しました。送信なしの`plan`による本文byte数（1,986,308 bytes）も記録と同じです。

### 言語依存表現の洗い出し

`src/review/rules.ts`、`src/review/state.ts`、`src/review/details/questions.ts`の全文を確認しました。特定の言語の構文・型システム・用語に依存すると判断した表現と、その対応は次のとおりです。

| 場所 | 変更前の表現 | 依存している言語・型システム | 変更後 |
| --- | --- | --- | --- |
| `rules.ts` F10 | `exceptions` | 例外機構を持つ言語（Java、Python、JavaScript、C#など）。RustやGoでは同じ役割の非局所的な脱出がpanic | `exceptions, panics` |
| 同 | `in the return value or type system` | 静的な型システム。動的型付け言語（Python、Ruby、JavaScriptなど）は戻り値の型を宣言しないことが多い | `in the return value or its declared type` |
| `rules.ts` S03 | `switch statements` | C系の構文（C、Java、JavaScript、Go）。Rust・Scala・Pythonは`match`、Haskell・Ruby・Elixirは`case` | `multi-way branches such as switch, match, or case constructs` |
| `rules.ts` S07 | `A callback that returns one of the result variants allowed by its function type` | 静的型の関数型（TypeScriptの関数型など）とunion型 | `A callback, closure, or other function value that returns one of the outcomes allowed by its declared signature` |
| `rules.ts` S08 | `interface methods, operations, data, or capabilities` | interface構文を持つ言語（Java、TypeScript、Go、C#）。Rustはtrait、Swift・Pythonはprotocol | `methods of an interface, trait, protocol, or similar abstraction, or on other operations, data, or capabilities` |
| `rules.ts` S09 | `interface methods or capabilities` | 同上 | `methods of an interface, trait, protocol, or similar abstraction, or other capabilities` |
| `rules.ts` S10 | `A parameter object of callback capabilities or a structural function type` | JavaScript・TypeScriptのparameter objectと、構造的型付けの関数型 | `A parameter that supplies behavior as function values, such as a callback, a closure, or a record of functions` |
| 同 | `do not require a class or nominal interface` | 公称型のinterfaceを持つ言語（Java、C#など） | `do not require a class or a named interface, trait, or protocol` |
| `state.ts` 共通方針 | `exceptions`（必要で慣用的なものは違反ではない、という列挙） | 例外機構を持つ言語 | `exceptions or panics` |
| 同 | `output arrays` | 配列を出力の既定とする言語。Pythonのlist、RustのVec、Goのsliceが相当 | `output collections` |
| 同 | `an exception, sentinel, null-like value, or implicit state`（F10の適用条件） | 例外機構を持つ言語 | `an exception, panic, sentinel, null-like value, or implicit state` |
| 同 | `may throw an operational failure`、`define a domain result type` | `throw`は例外構文の語（Pythonは`raise`、Rust・Goはエラー値を返す）。result typeは静的型が前提 | `may propagate an operational failure to its caller, for example by throwing or raising an exception or by returning an error value`、`define a domain-specific result representation` |
| 同 | `callbacks, discriminated unions` | discriminated unionはTypeScript（とF#）の用語。Rust・Swiftのenum、Haskell・MLのsum type、Cのtagged unionが相当 | `function values such as callbacks or closures, sum types such as tagged unions or enums` |

`details/questions.ts`には該当する表現がありませんでした。候補位置の指示とcriteriaは、言語に依存しない語だけで書かれています。

次の表現は確認したうえで維持しました。

| 表現 | 維持した理由 |
| --- | --- |
| F01 `functions, objects, components, threads, tasks, or execution contexts`、S01 `type, class, struct, object, or module` | 複数の言語・パラダイムの単位をすでに並べているため |
| F05 `singleton state` | 設計パターンの名前で、特定の言語の構文ではないため。`global state`とも並べている |
| S02 `function or method`、F10 `sentinel values`・`null-like values` | 一般的な語で、null・None・nil・undefinedなどをまとめて指しているため |
| S05〜S07 `implementation or subtype`・`abstraction or contract`、共通方針の`subtype contracts`・`interfaces` | Liskovの置換原則とインターフェース分離の原則そのものの用語で、特定の言語の構文ではないため |
| `executable entrypoint`、`composition root`、`infrastructure adapter`、`CLI grammar` | 言語ではなく、プログラム上の役割を表す語のため |

前節で維持すると判断した規定（callback・union・構造的なcapabilityなど）も、規定の内容は変えずに、上表のとおり言語中立な語へ書き換えています。

### change用とproject用の文面

- 以前の前提: project用の質問は、change用の文面にある`the staged change`を`the supplied project source`へ`replaceAll`して作っていました。
- 変更の理由: 置換後も`Does the supplied project source introduce ...`のように変更を前提にした動詞が残り、project用criteria（`exhibits`）や評価方針（`A YES answer means the supplied project source exhibits ...`）と意味がずれていました。
- 最初の設計: `RULE_INSTRUCTIONS`に、ruleごとに`change`と`project`の2つの文面を並べて明示的に定義し、`replaceAll`による生成をやめました。project用はすべて`Does the supplied project source exhibit ...`の形にし、criteriaと同じ動詞を使いました。
- 設計を変えた根拠: devの測定で、project用の動詞を`exhibit`の形にする変更が、F02・F07・S03の見逃しと、F06の`clean`のUNCERTAINを増やしていました（「動詞の変更だけを入れた版の測定」「project用の動詞の変更を戻した版の測定」）。
- 現在の設計: `RULE_INSTRUCTIONS`は、ruleごとに`change`と`project`の2つの文面を並べて明示的に定義します。`replaceAll`による生成は使いません。project用の文面は、change用と同じ動詞を使い、主語だけを`the supplied project source`にします。送信される文面は、変更前に`replaceAll`で作っていたものと同じ形です。そのため、project用の質問文の動詞は、criteria（`exhibits`）と一致しません（「採用の判断」）。target別に異なる冒頭の句だけを別の行にし、共通する後半は2つの文面で同じ行にそろえているので、行単位で見比べられます。

change用の文面は、20 rule中14 ruleでHEADの送信文面と完全に一致することを確認しました。変更したのは、上記の言語中立化を行った6 rule（F10、S03、S07、S08、S09、S10）だけです。criteriaとruleの順序は変えていません。評価ハーネスはproject mode（`source: "project"`）だけを測るため、change用の文面はこのデータセットでは計測できていません。

`test/review-rules.test.ts`を追加しました。全20 ruleにchange用とproject用の文面があり、両者が異なること、project用の質問とcriteriaに変更やdiffを指す語（`staged`、`worsen`、`the supplied change`、`diff`など）がないこと、質問と評価方針に上表の言語固有の語が戻っていないことを検証します。最初の設計では、`introduce`も禁止し、project用の文面が`exhibit`の形であることも検査していました。採用した版では、この2つの検査を外しています（「採用の判断」）。

### ruleの意味への影響

違反とする対象を変えたruleはありません。判断の理由は次のとおりです。

- F10の`panics`: 変更前の`another indirect mechanism`に含まれていた手段を、RustやGoの語で明示しただけです。
- F10の`its declared type`: 変更前の`type system`は、戻り値とその型で失敗を明示することを指すと解釈しました。動的型付け言語では、従来どおり戻り値が対象です。
- S03: `switch`以外の多分岐構文（`match`、`case`）を例示しただけで、対象のdispatch logicは同じです。
- S07: 静的型の言語では、`declared signature`は関数型と同じものを指します。宣言のない言語でこの除外が適用されないのも、変更前と同じです。
- S08・S09: `interface methods`を、trait・protocolなどの同等の抽象のmethodへ広げて表しただけです。operations・data・capabilitiesの範囲は変えていません。
- S10: 抽象境界として認める例を、各言語の語で並べ直しただけです。「classや名前付きのinterfaceを要求しない」という条件も同じです。
- 共通方針: `output collections`には配列以外の出力用コレクション（map、setなど）も含まれます。ただし、狭いスコープの局所的な蓄積に限るという条件は同じです。エラー値を返して伝播する手段の追記は、Rust・Goの書き方でも同じ扱いになることを示すためです。エラー値の返却は、もともとF10の違反ではありません。
- project用の動詞（`introduce`・`cause`・`make`・`allow`・`create or expand`を`exhibit`へ）: 最初の設計での変更です。project modeの評価方針は、すでにYESを「供給されたソースが違反を示している」と定義していました。質問文をその定義に合わせただけです。S03とS10の`introduced`・`introducing`は、将来variantや抽象を追加するという仮定の文脈の語です。project用では`added`・`adding`に置き換えました。採用した版では、dev比較の結果を受けて、この動詞の変更を戻しています（「採用の判断」）。

文言の変化によって、modelの判定が変わる可能性はあります。その影響を次のdev比較で測りました。

### 変更後の測定

実行前に、変更後dev 120 request（概算 約48万tokens）を提示しました。あわせて、報告modelが変わった場合だけ行う、HEADのプロンプトでの変更前dev再測定120 request（概算 約47万tokens）も提示し、両方の承認を得ました。self-audit（概算 約126〜130 request、約100万tokens）も選択肢として示しましたが、実行しないことになりました。変更後の報告modelは全120件で`jev-1.13.0`となり、変更前と一致したため、再測定は行っていません。test splitは実API評価していません。

| 項目 | 値 |
| --- | --- |
| 実行時刻 | 2026-10-16 UTC 15:59:31〜16:01:12（JST 2026-10-17 00:59〜01:01） |
| tree | HEAD `fc999a8`に、この変更（`src/review/rules.ts`、`src/review/state.ts`、テスト、README類）を加えた未コミットの作業ツリー |
| provider / model | TypeSafe / `jev-latest`。全120応答の報告modelは`jev-1.13.0` |
| prompt fingerprint | 変更前`b631a57c4ab2a5fde50f037ba6044c4c7e4e0aaa305e024c303ad040c68d1eb1`、変更後`4bff2d597910ebf26f9c1ef3e7088baa80573d975c024e85cf9e5aaf771154e6` |
| request | 120。すべてHTTP 200、retry 0、unknown usage 0 |
| request本文 | 2,053,988 bytes（変更前の1,986,308 bytesから67,680 bytes増加） |
| usage | input 421,932 / output 57,240 tokens（変更前はinput 408,132 / output 57,240） |
| 監査完全性 | 120件すべてで20 ruleを監査し、certificateを独立検証。ERROR・missing 0件 |
| 保存先 | `eval/prompt-quality/results/2026-10-17-jev-language-neutral-dev.jsonl`（Git ignore対象） |

devはセッション用の一時ディレクトリに出力し、完了後に上記のGit ignore対象へコピーしました。結果ファイルにはcredential、Authorization header、providerのraw responseを保存していません。

```sh
bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "<一時ディレクトリ>/after-dev.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-17-jev-language-neutral-dev.jsonl"
```

#### devの前後比較

報告modelが同じで、sample content hashも120件すべて一致したため、上記の基準値と比較しています。

| 区分 | 変更前の正解率 | 変更後の正解率 | 変更前のUNCERTAIN率 | 変更後のUNCERTAIN率 | 誤検出（前→後） | 見逃し（前→後） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 全体120件 | 82.5% | 83.3% | 16.7% | 10.0% | 0/60→0/60 | 1/60→8/60 |
| `clean` 60件 | 98.3% | 96.7% | 1.7% | 3.3% | 0/60→0/60 | - |
| `violation` 60件 | 66.7% | 70.0% | 31.7% | 16.7% | - | 1/60→8/60 |
| TypeScript 40件 | 85.0% | 82.5% | 12.5% | 12.5% | 0/20→0/20 | 1/20→2/20 |
| Python 40件 | 85.0% | 85.0% | 15.0% | 7.5% | 0/20→0/20 | 0/20→3/20 |
| Rust 40件 | 77.5% | 82.5% | 22.5% | 10.0% | 0/20→0/20 | 0/20→3/20 |

正解は99件から100件に増え、UNCERTAINは20件から12件に減りました。一方で、見逃しは1件から8件に増えています。`violation`の分類内訳はBLOCK 9→10、WARN 31→32、UNCERTAIN 19→10、PASS 1→8です。`clean`はPASS 59→58、UNCERTAIN 1→2でした。確率の平均は、`violation`が0.717→0.707、`clean`が0.112→0.120です。

正解数・UNCERTAIN数・見逃し数のいずれかが変わったruleと、確率の平均が大きく動いたS04は次のとおりです。ほかの12 ruleは、正解数・UNCERTAIN数・誤検出数・見逃し数が変更前と同じでした。

| Rule | 正解 | UNCERTAIN | 見逃し | `violation`の確率平均 | `clean`の確率平均 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `F02_MUTATION_SCOPE` | 3→3 | 3→2 | 0→1 | 0.457→0.327 | 0.057→0.053 |
| `F06_NONDETERMINISTIC_INPUT` | 5→4 | 1→2 | 0→0 | 0.900→0.913 | 0.340→0.420 |
| `F07_EXPLICIT_DATA_FLOW` | 3→3 | 3→1 | 0→2 | 0.367→0.293 | 0.090→0.090 |
| `F08_VALUE_TRANSFORMATION` | 5→6 | 1→0 | 0→0 | 0.743→0.753 | 0.157→0.167 |
| `S03_VARIANT_EXTENSION` | 3→3 | 2→1 | 1→2 | 0.320→0.260 | 0.050→0.060 |
| `S04_BEHAVIOR_EXTENSION` | 3→3 | 3→3 | 0→0 | 0.380→0.503 | 0.127→0.130 |
| `S06_LSP_POSTCONDITIONS` | 5→6 | 1→0 | 0→0 | 0.780→0.813 | 0.203→0.227 |
| `S08_CONSUMER_INTERFACE` | 3→3 | 3→0 | 0→3 | 0.387→0.263 | 0.060→0.050 |

分類が変わったサンプルは13件です。

| サンプル | 変更前 | 変更後 | 採点上の変化 |
| --- | --- | --- | --- |
| `ts-dev-f06-clean` | PASS 0.240 | UNCERTAIN 0.340 | 正解→UNCERTAIN |
| `ts-dev-s08-violation` | UNCERTAIN 0.390 | PASS 0.280 | UNCERTAIN→見逃し |
| `py-dev-f07-violation` | UNCERTAIN 0.350 | PASS 0.280 | UNCERTAIN→見逃し |
| `py-dev-s03-violation` | UNCERTAIN 0.340 | PASS 0.190 | UNCERTAIN→見逃し |
| `py-dev-s08-violation` | UNCERTAIN 0.400 | PASS 0.290 | UNCERTAIN→見逃し |
| `rs-dev-f02-violation` | UNCERTAIN 0.450 | PASS 0.210 | UNCERTAIN→見逃し |
| `rs-dev-f07-violation` | UNCERTAIN 0.350 | PASS 0.280 | UNCERTAIN→見逃し |
| `rs-dev-s08-violation` | UNCERTAIN 0.370 | PASS 0.220 | UNCERTAIN→見逃し |
| `rs-dev-f08-violation` | UNCERTAIN 0.690 | WARN 0.700 | UNCERTAIN→正解 |
| `rs-dev-s06-violation` | UNCERTAIN 0.690 | WARN 0.770 | UNCERTAIN→正解 |
| `ts-dev-f06-violation` | WARN 0.880 | BLOCK 0.900 | 正解のまま |
| `py-dev-f03-violation` | WARN 0.870 | BLOCK 0.900 | 正解のまま |
| `rs-dev-f10-violation` | BLOCK 0.910 | WARN 0.850 | 正解のまま |

#### 言語別の悪化

3言語とも見逃しが増えました。UNCERTAINは非PASSの判定で、WARNと同じwarnチャネルに出力され、`--details`の対象にもなります。PASSは違反なしとして扱われます。そのため、UNCERTAINから見逃しへの変化は検出漏れの増加です。正解が1件増えたことより重い悪化として扱います。

- TypeScript: 正解率が85.0%から82.5%に下がりました。`ts-dev-f06-clean`（時刻をentrypointだけが読む境界例）がPASSからUNCERTAINになったためです。見逃しも1件から2件に増えました（`ts-dev-s08-violation`）。
- Python: 正解率は85.0%で同じですが、見逃しが0件から3件に増えました（F07・S03・S08の`violation`がUNCERTAINからPASSへ）。
- Rust: 正解率は77.5%から82.5%に上がりました（F08・S06の`violation`がUNCERTAINからWARNへ）。一方で、見逃しは0件から3件に増えました（F02・F07・S08）。

S08の`violation`は、3言語ともUNCERTAIN（0.370〜0.400）からPASS（0.220〜0.290）になりました。3件は同じシナリオで、住所の参照だけが必要な関数が、注文の作成・取消・返金・削除などを含む7操作のrepositoryに依存しています。repositoryは、TypeScriptではinterface、PythonではProtocol、Rustではtraitで書かれています。新しい文面はinterface・trait・protocolを例示していますが、確率は下がりました。project用の文面は、使役形の`make a consumer depend on`から`exhibit a consumer that depends on`に変わっています。共通方針は、インターフェース分離の原則の適用を「使わない操作への依存を強いられる場合」に限っています。modelが`depends on`を「呼び出している」の意味で読んだ可能性があります。ただし、これは仮説です。後に動詞の変更だけを入れた版を測ったところ、S08の3件は0.05〜0.07下がったもののUNCERTAINのままで、PASSになったのは言語中立化を加えた段階でした（「動詞の変更だけを入れた版の測定」）。そのため、この仮説だけではS08の見逃しを説明できません。

#### 解釈と限界

- 新しい見逃し7件は、いずれも変更前に0.34〜0.45のUNCERTAINだった弱い検出です。うち4件は0.12以下の低下で閾値0.3を下回りました（0.35→0.28など）。残る3件は0.45→0.21、0.34→0.19、0.37→0.22と大きく下がっています。
- この測定では、言語中立化（6 ruleと共通方針）とproject用の動詞の変更（全20 rule）を同時に測っています。この測定だけでは、どちらの効果かを分離できません。F02とF07は動詞だけが変わったruleで、S08とS03は両方が変わったruleです。2つの効果は、後の「動詞の変更だけを入れた版の測定」で分けて測りました。
- 上記の比較は、変更前・変更後とも1回ずつの測定です。その後、変更後のプロンプトで再測定した結果を「同じプロンプトでの再測定」に記録しています。変更前のプロンプトは1回しか測っていません。各ruleは6件だけです。
- これらはmodel judgmentの精度に関する結果で、監査完全性とは別です。120件すべてで監査は完了し、certificateの独立検証に成功しています。
- この作業では、結果を受けたプロンプトの巻き戻し、追加の調整、除外規定の追加は行っていません。S08の文面（例: 使わない操作への依存を「強いられる」ことを質問に含める）や動詞の変更を見直す場合は、別途承認を得てdevで測定します。testはその後の最終確認でだけ使います。
- change用の文面は、この測定の対象外です。

#### 同じプロンプトでの再測定

見逃し8件が再現するかを確かめるため、プロンプトを変えずに（fingerprint `4bff2d59…`）devをもう1回測定しました。実行前に120 request・概算 約48万tokensを提示し、承認を得ています。プロンプトの採用やS08の見直しは、この時点では行っていません。

| 項目 | 値 |
| --- | --- |
| 実行時刻 | 2026-10-16 UTC 16:28:34〜16:30:11（JST 2026-10-17 01:28〜01:30） |
| tree | 1回目の後に`RULE_INSTRUCTIONS`の改行位置を整え、文書を追記した作業ツリー。送信される質問・評価方針は1回目と同一 |
| provider / model | TypeSafe / `jev-latest`。全120応答の報告modelは`jev-1.13.0` |
| prompt fingerprint | `4bff2d597910ebf26f9c1ef3e7088baa80573d975c024e85cf9e5aaf771154e6`（1回目と同じ） |
| request | 120。すべてHTTP 200、retry 0、unknown usage 0 |
| request本文 / usage | 2,053,988 bytes、input 421,932 / output 57,240 tokens（1回目と同じ） |
| 監査完全性 | 120件すべてで20 ruleを監査し、certificateを独立検証。ERROR・missing 0件 |
| 保存先 | `eval/prompt-quality/results/2026-10-17-jev-language-neutral-dev-repeat.jsonl`（Git ignore対象） |

集計値は1回目と同じでした。正解100/120、UNCERTAIN 12件、誤検出0件、見逃し8件です。ラベル別・言語別の正解数・UNCERTAIN数・誤検出数・見逃し数も、1回目とすべて一致しました。

ただし、見逃しの内訳は1件ずつ入れ替わりました。1回目の見逃し8件のうち7件は再現しました。再現しなかったのは`ts-dev-s08-violation`です（PASS 0.280→UNCERTAIN 0.310）。代わりに`ts-dev-f07-violation`が見逃しになりました（UNCERTAIN 0.320→PASS 0.300）。変更前と比べて新たに見逃しになった7件では、6件が再現しています。

| サンプル | rule | 変更前 | 変更後1回目 | 変更後2回目 | 変更前→2回目の確率差 |
| --- | --- | --- | --- | --- | ---: |
| `ts-dev-s08-violation` | S08 | UNCERTAIN 0.390 | PASS 0.280 | UNCERTAIN 0.310 | −0.080 |
| `py-dev-s08-violation` | S08 | UNCERTAIN 0.400 | PASS 0.290 | PASS 0.300 | −0.100 |
| `rs-dev-s08-violation` | S08 | UNCERTAIN 0.370 | PASS 0.220 | PASS 0.190 | −0.180 |
| `ts-dev-f07-violation` | F07 | UNCERTAIN 0.400 | UNCERTAIN 0.320 | PASS 0.300 | −0.100 |
| `py-dev-f07-violation` | F07 | UNCERTAIN 0.350 | PASS 0.280 | PASS 0.270 | −0.080 |
| `rs-dev-f07-violation` | F07 | UNCERTAIN 0.350 | PASS 0.280 | PASS 0.270 | −0.080 |
| `py-dev-s03-violation` | S03 | UNCERTAIN 0.340 | PASS 0.190 | PASS 0.220 | −0.120 |
| `ts-dev-s03-violation` | S03 | PASS 0.250 | PASS 0.180 | PASS 0.190 | −0.060 |
| `rs-dev-f02-violation` | F02 | UNCERTAIN 0.450 | PASS 0.210 | PASS 0.250 | −0.200 |

同じプロンプトの1回目と2回目では、120件中50件の確率が完全に一致しました。確率差の平均は0.011、最大は0.060です。分類が変わったのは4件で、いずれも閾値の近くでした（BLOCKとWARNの境界0.90付近の2件、PASSとUNCERTAINの境界0.30付近の2件）。一方、変更前と比べて確率が0.06を超えて変わったサンプルは、1回目で16件、2回目で15件ありました。新たに見逃しになった7件の確率低下（変更前→2回目）は0.08〜0.20で、いずれも同じプロンプトでの最大差0.060を上回っています。

- 見逃しの増加（1件→8件）と、該当サンプルの確率低下は再現しました。同じプロンプトでの回ごとの差より大きいため、測定のばらつきだけでは説明できません。
- ただし、閾値0.3の近くにあるサンプルは、回によってPASSとUNCERTAINが入れ替わります。個々のサンプルの分類は、1回の測定では確定できません。
- F07は、2回目で3言語の`violation`がすべて見逃しになりました（0.270〜0.300）。F07は、project用の動詞だけが変わったruleです。
- 変更前のプロンプトは1回しか測っていないため、変更前側の回ごとのばらつきは確認していません。

#### 動詞の変更だけを入れた版の測定

見逃しの増加が、project用の動詞の変更と言語中立化のどちらで起きたのかを分けるため、動詞の変更だけを入れた版を作り、devを1回測定しました。実行前に120 request・概算 約47万tokensを提示し、承認を得ています。この版は原因を分けるための測定用で、採用していません。現行版のchange用・project用の文面の分離と動詞の変更も、この時点では採用を保留していました（採否は「採用の判断」に記載しています）。

この版は、変更前（fingerprint `b631a57c…`）のプロンプトに、change用・project用の文面の分離と、project用の動詞の変更だけを入れたものです。project用の質問文は、現行版の文面から言語中立化の書き換えだけを元に戻して作りました。

| 部分 | 動詞だけの版の内容 |
| --- | --- |
| project用の質問文 | ruleごとにchange用・project用の2文面を明示的に定義し、`replaceAll`を使わない。project用は`Does the supplied project source exhibit ...`の形で、S03の`added`とS10の`adding`も含む。言語中立化した6 rule（F10、S03、S07、S08、S09、S10）は、変更前の語（`switch statements`、`interface methods`など）のまま |
| change用の質問文 | 変更前と同一（20 rule） |
| 評価方針（`state.ts`） | 変更前と同一。共通方針の言語中立化（5行）は入れていない |
| criteria・ruleの順序 | 変更前・現行版と同一 |

送信される質問と評価方針をJSONに書き出し、3版の差を確認しました。change用の質問文と評価方針は、変更前と一致します。project用の質問文は、20 ruleすべてが変更前と異なり、言語中立化した6 ruleを除く14 ruleで現行版と一致します。したがって、変更前→動詞だけの版の差はproject用の動詞の変更、動詞だけの版→現行版の差は言語中立化（6 ruleの質問文と共通方針）です。ただし、各requestには20 rule分の質問がすべて含まれます。そのため、あるruleの判定は、同じrequest内のほかのruleの質問文や共通方針の変化からも影響を受けることがあります。

| 項目 | 値 |
| --- | --- |
| 実行時刻 | 2026-10-16 UTC 16:38:25〜16:40:01（JST 2026-10-17 01:38〜01:40） |
| tree | 現行版の作業ツリーで、`src/review/rules.ts`と`src/review/state.ts`だけを上記の版に一時的に置き換えたもの |
| provider / model | TypeSafe / `jev-latest`。全120応答の報告modelは`jev-1.13.0` |
| prompt fingerprint | `53cbfc7c0e8a8d616b909e0210cdcf4affeb4456cd480a8e8657ef5eb8c56894` |
| request | 120。すべてHTTP 200、retry 0、unknown usage 0 |
| request本文 / usage | 2,000,708 bytes、input 410,292 / output 57,240 tokens |
| 監査完全性 | 120件すべてで20 ruleを監査し、certificateを独立検証。ERROR・missing 0件 |
| 保存先 | `eval/prompt-quality/results/2026-10-17-jev-verb-only-dev.jsonl`（Git ignore対象） |

devはセッション用の一時ディレクトリに出力し、完了後に上記のGit ignore対象へコピーしました。結果ファイルにはcredential、Authorization header、providerのraw responseを保存していません。報告modelとsample content hashは、変更前・現行版の2回と一致しました。

```sh
bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "<一時ディレクトリ>/verb-only-dev.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-17-jev-verb-only-dev.jsonl"
```

3版の集計は次のとおりです。各セルは「正解率・UNCERTAIN件数・見逃し件数」です。誤検出は、3版とも全区分で0件でした。現行版は1回目と2回目の集計値が同じため、1列にまとめています。

| 区分 | 変更前 | 動詞だけの版 | 現行版 |
| --- | --- | --- | --- |
| 全体120件 | 82.5%・20・1 | 81.7%・17・5 | 83.3%・12・8 |
| `clean` 60件 | 98.3%・1・- | 95.0%・3・- | 96.7%・2・- |
| `violation` 60件 | 66.7%・19・1 | 68.3%・14・5 | 70.0%・10・8 |
| TypeScript 40件 | 85.0%・5・1 | 82.5%・6・1 | 82.5%・5・2 |
| Python 40件 | 85.0%・6・0 | 82.5%・5・2 | 85.0%・3・3 |
| Rust 40件 | 77.5%・9・0 | 80.0%・6・2 | 82.5%・4・3 |

動詞だけの版の`violation`の分類内訳は、BLOCK 8、WARN 33、UNCERTAIN 14、PASS 5です。`clean`はPASS 57、UNCERTAIN 3でした。

変更前と比べて新たに見逃しになった7件と、関連する2件を3版で比べると、次のとおりです。

| サンプル | rule | 変更前 | 動詞だけの版 | 現行版1回目 | 現行版2回目 | 見逃しになった段階 |
| --- | --- | --- | --- | --- | --- | --- |
| `py-dev-f07-violation` | F07 | UNCERTAIN 0.350 | PASS 0.270 | PASS 0.280 | PASS 0.270 | 動詞の変更 |
| `rs-dev-f07-violation` | F07 | UNCERTAIN 0.350 | PASS 0.280 | PASS 0.280 | PASS 0.270 | 動詞の変更 |
| `py-dev-s03-violation` | S03 | UNCERTAIN 0.340 | PASS 0.210 | PASS 0.190 | PASS 0.220 | 動詞の変更 |
| `rs-dev-f02-violation` | F02 | UNCERTAIN 0.450 | PASS 0.290 | PASS 0.210 | PASS 0.250 | 動詞の変更 |
| `ts-dev-s08-violation` | S08 | UNCERTAIN 0.390 | UNCERTAIN 0.340 | PASS 0.280 | UNCERTAIN 0.310 | 言語中立化（1回目だけ） |
| `py-dev-s08-violation` | S08 | UNCERTAIN 0.400 | UNCERTAIN 0.330 | PASS 0.290 | PASS 0.300 | 言語中立化 |
| `rs-dev-s08-violation` | S08 | UNCERTAIN 0.370 | UNCERTAIN 0.320 | PASS 0.220 | PASS 0.190 | 言語中立化 |
| `ts-dev-f07-violation` | F07 | UNCERTAIN 0.400 | UNCERTAIN 0.330 | UNCERTAIN 0.320 | PASS 0.300 | 現行版2回目だけ |
| `ts-dev-s03-violation` | S03 | PASS 0.250 | PASS 0.160 | PASS 0.180 | PASS 0.190 | 変更前から見逃し |

- 4件（F07のPython・Rust、S03のPython、F02のRust）は、動詞の変更だけで見逃しになりました。動詞の変更による低下は0.07〜0.16です。動詞だけの版と現行版の差は、`rs-dev-f02-violation`を除いて0.02以内でした。
- `py-dev-s03-violation`は、現行版では動詞と言語中立化の両方が変わったS03のサンプルです。しかし、動詞だけの版ですでに見逃しになっていました。S03の`violation`の確率平均は、動詞の変更で0.320→0.233に下がり、言語中立化を加えると0.260・0.257でした。S03の見逃しは、多分岐構文の書き換え（`switch statements`→`multi-way branches such as switch, match, or case constructs`）を入れる前の段階で起きています。
- S08の3件は、動詞の変更だけでは0.05〜0.07下がり、UNCERTAIN（0.320〜0.340）のままでした。言語中立化を加えると、さらに0.03〜0.13下がってPASSになりました（`ts-dev-s08-violation`は2回目では0.310のUNCERTAIN）。S08の`violation`の確率平均は0.387→0.330→0.263・0.267で、2つの段階でほぼ同じ幅だけ下がっています。
- S08の各段階の変化のうち、同じプロンプトでの最大差0.060を超えたのは、Pythonの動詞の変更の段階（−0.070）と、Rustの言語中立化の段階（−0.100・−0.130）だけです。ほかの変化（0.03〜0.06）は、同じプロンプトでの差の範囲内です。ただし、3言語とも、2つの段階のどちらでも下がっています。言語中立化の段階では、S08の質問文、共通方針、同じrequest内のほかの5 ruleの質問文が同時に変わっています。そのため、どれが影響したのかは分けられません。
- `ts-dev-f07-violation`も、動詞の変更で0.400→0.330に下がりました。現行版では0.320・0.300で、閾値0.3の近くにあります。F07は、動詞だけの版と現行版で質問文が同じruleです。F07の`violation` 3件の確率は、2版の間で0.03以内しか変わっていません。
- F02も、動詞だけの版と現行版で質問文が同じruleです。しかし、`ts-dev-f02-violation`（UNCERTAIN 0.460→0.390・0.380）と`rs-dev-f02-violation`（0.290→0.210・0.250）は、現行版でさらに下がりました。F02の`violation`の確率平均は0.457→0.377→0.327・0.340です。言語中立化の段階で変わったのは、共通方針と、同じrequest内の6 ruleの質問文です。どれが影響したのか、回ごとのばらつきなのかは、この測定では分けられません。

見逃し以外の主な変化も、多くは動詞の変更の段階で起きていました。

- S04の`violation`の確率平均は、動詞の変更で0.380→0.500に上がりました（現行版は0.503・0.480）。3件とも、3版を通じてUNCERTAINのままです。
- F06の`clean`の確率平均は、動詞の変更で0.340→0.450に上がりました（現行版は0.420・0.417）。`ts-dev-f06-clean`（0.240→0.310）と`py-dev-f06-clean`（0.270→0.370）は、PASSからUNCERTAINになりました。現行版で記録したTypeScriptの正解率の低下（`ts-dev-f06-clean`のPASSからUNCERTAINへの変化）は、動詞の変更の段階で起きています。`py-dev-f06-clean`は、現行版ではPASS（0.290・0.230）でした。
- Rustで正解が増えた2件のうち、`rs-dev-s06-violation`（UNCERTAIN 0.690→WARN 0.710）は動詞の変更の段階、`rs-dev-f08-violation`（UNCERTAIN 0.690→WARN 0.700・0.710）は言語中立化の段階で変わりました。どちらも、UNCERTAINとWARNの境界0.70付近の変化です。

確率の変化の大きさで比べても、動詞の変更の段階のほうが大きく動きました。

| 比較 | 確率差の平均 | 最大 | 0.06を超えたサンプル | 分類が変わったサンプル |
| --- | ---: | ---: | ---: | ---: |
| 変更前→動詞だけの版 | 0.0242 | 0.160 | 14 | 10 |
| 動詞だけの版→現行版1回目 | 0.0163 | 0.100 | 6 | 9 |
| 動詞だけの版→現行版2回目 | 0.0152 | 0.140 | 4 | 7 |
| 現行版1回目→2回目（同じプロンプト） | 0.0110 | 0.060 | 0 | 4 |

動詞だけの版→現行版の確率差の平均は、言語中立化した6 ruleのサンプル（36件）で0.0203・0.0175、ほかの14 ruleのサンプル（84件）で0.0146・0.0142でした。同じプロンプトでの差は、それぞれ0.0133・0.0100です。

解釈と限界は次のとおりです。

- 変更前と比べた見逃しの増加（1件→8件）のうち、4件は動詞の変更で起きました。残る3件（S08）は、動詞の変更で確率が下がり、言語中立化を加えた段階でPASSになりました。言語中立化した6 ruleのうち、言語中立化の段階で見逃しが増えたのはS08だけです。
- 言語別では、動詞の変更で、TypeScriptとPythonの正解率が1件分ずつ下がりました（F06の`clean`がUNCERTAINに）。PythonとRustでは、見逃しが2件ずつ増えました。言語中立化の段階では、3言語ともS08の見逃しが1件ずつ増えました（TypeScriptは1回目だけ）。言語中立化の段階で、特定の言語だけが悪化する傾向は見られませんでした。ただし、S08の低下はRustで最も大きく、Rustのサンプルのrepositoryはtraitで書かれています。
- 動詞だけの版と変更前は、1回ずつしか測っていません。この2版の回ごとのばらつきは、現行版の同じプロンプトでの差（最大0.060）と同程度と仮定して比べています。各ruleは6件だけです。
- これらはmodel judgmentの精度に関する結果で、監査完全性とは別です。
- この結果を受けたプロンプトの採用、巻き戻し、追加の調整は行っていません。

測定後、`src/review/rules.ts`と`src/review/state.ts`を現行版に戻しました。2ファイルのSHA-256と`git diff -- src`のSHA-256が、置き換え前に保存した値と一致することを確認しています。prompt fingerprintも`4bff2d597910ebf26f9c1ef3e7088baa80573d975c024e85cf9e5aaf771154e6`に戻りました。

#### project用の動詞の変更を戻した版の測定

動詞だけの版に続いて、逆の組み合わせも測りました。現行版から、project用の動詞の変更だけを元に戻した版です。change用・project用の文面を別々に定義する構造と、言語中立化の書き換え（共通方針を含む）は残しています。実行前に120 request・概算 約48万tokensを提示し、承認を得ています。測定後も、作業ツリーはこの版のままにしました。この版は、後の「採用の判断」で採用しています。

この版のproject用の文面は、現行版のchange用の文面から、主語だけを`the supplied project source`に置き換えたものです。変更前に`replaceAll`で作っていた文面と同じ形で、S03の`introduced`とS10の`introducing`も戻っています。送信される質問と評価方針をJSONに書き出し、次の点を確認しました。

- change用の質問文、評価方針（言語中立化した共通方針を含む）、criteria、ruleの順序は、現行版と同一です。
- project用の質問文は、20 ruleすべてで現行版と異なります。言語中立化の書き換えを元に戻すと、20 ruleすべてが変更前のproject用の質問文と一致します。
- したがって、送信される文面は「変更前＋言語中立化」です。4つの版は、動詞の変更と言語中立化の有無の組み合わせになります。

| | 言語中立化なし | 言語中立化あり |
| --- | --- | --- |
| 動詞の変更なし | 変更前（`b631a57c…`） | 動詞を戻した版（`078ec654…`） |
| 動詞の変更あり | 動詞だけの版（`53cbfc7c…`） | 現行版（`4bff2d59…`、2回測定） |

`src/review/rules.ts`では、project用の各行のほか、`RULE_INSTRUCTIONS`の説明コメントも、この版の内容に合わせて直しました。送信される文面には影響しません。`src/review/state.ts`は変更していません。

| 項目 | 値 |
| --- | --- |
| 実行時刻 | 2026-10-16 UTC 20:05:17〜20:06:43（JST 2026-10-17 05:05〜05:06） |
| tree | 現行版の作業ツリーで、`src/review/rules.ts`のproject用の文面と説明コメントだけを変えたもの |
| provider / model | TypeSafe / `jev-latest`。全120応答の報告modelは`jev-1.13.0` |
| prompt fingerprint | `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0` |
| request | 120。すべてHTTP 200、retry 0、unknown usage 0 |
| request本文 / usage | 2,039,588 bytes、input 419,772 / output 57,240 tokens |
| 監査完全性 | 120件すべてで20 ruleを監査し、certificateを独立検証。ERROR・missing 0件 |
| 保存先 | `eval/prompt-quality/results/2026-10-17-jev-verb-reverted-dev.jsonl`（Git ignore対象） |

request本文のbyte数は、変更前の1,986,308 bytesに、動詞だけの版から現行版への増加分（53,280 bytes）を足した値と一致しました。input tokensも、変更前の408,132に、同じ区間の増加分（11,640）を足した値と一致しています。devはセッション用の一時ディレクトリに出力し、完了後に上記のGit ignore対象へコピーしました。結果ファイルにはcredential、Authorization header、providerのraw responseを保存していません。報告modelとsample content hashは、ほかの4回と一致しました。

```sh
bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "<一時ディレクトリ>/verb-reverted-dev.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-17-jev-verb-reverted-dev.jsonl"
```

4版の集計は次のとおりです。各セルは「正解率・UNCERTAIN件数・見逃し件数」です。誤検出は、4版とも全区分で0件でした。現行版は1回目と2回目の集計値が同じため、1列にまとめています。

| 区分 | 変更前 | 動詞だけの版 | 動詞を戻した版 | 現行版 |
| --- | --- | --- | --- | --- |
| 全体120件 | 82.5%・20・1 | 81.7%・17・5 | 83.3%・16・4 | 83.3%・12・8 |
| `clean` 60件 | 98.3%・1・- | 95.0%・3・- | 98.3%・1・- | 96.7%・2・- |
| `violation` 60件 | 66.7%・19・1 | 68.3%・14・5 | 68.3%・15・4 | 70.0%・10・8 |
| TypeScript 40件 | 85.0%・5・1 | 82.5%・6・1 | 85.0%・5・1 | 82.5%・5・2 |
| Python 40件 | 85.0%・6・0 | 82.5%・5・2 | 85.0%・4・2 | 85.0%・3・3 |
| Rust 40件 | 77.5%・9・0 | 80.0%・6・2 | 80.0%・7・1 | 82.5%・4・3 |

動詞を戻した版の`violation`の分類内訳は、BLOCK 8、WARN 33、UNCERTAIN 15、PASS 4です。`clean`はPASS 59、UNCERTAIN 1でした。見逃し4件は、`ts-dev-s03-violation`（変更前から）、`py-dev-s03-violation`、`py-dev-s04-violation`、`rs-dev-s08-violation`です。

S08の3件とF06の`clean`は次のとおりです。F06は、参考として`rs-dev-f06-clean`も示します。

| サンプル | 変更前 | 動詞だけの版 | 動詞を戻した版 | 現行版1回目 | 現行版2回目 |
| --- | --- | --- | --- | --- | --- |
| `ts-dev-s08-violation` | UNCERTAIN 0.390 | UNCERTAIN 0.340 | UNCERTAIN 0.430 | PASS 0.280 | UNCERTAIN 0.310 |
| `py-dev-s08-violation` | UNCERTAIN 0.400 | UNCERTAIN 0.330 | UNCERTAIN 0.430 | PASS 0.290 | PASS 0.300 |
| `rs-dev-s08-violation` | UNCERTAIN 0.370 | UNCERTAIN 0.320 | PASS 0.280 | PASS 0.220 | PASS 0.190 |
| `ts-dev-f06-clean` | PASS 0.240 | UNCERTAIN 0.310 | PASS 0.210 | UNCERTAIN 0.340 | UNCERTAIN 0.380 |
| `py-dev-f06-clean` | PASS 0.270 | UNCERTAIN 0.370 | PASS 0.290 | PASS 0.290 | PASS 0.230 |
| `rs-dev-f06-clean` | UNCERTAIN 0.510 | UNCERTAIN 0.670 | UNCERTAIN 0.520 | UNCERTAIN 0.630 | UNCERTAIN 0.640 |

- S08のTypeScriptとPythonは、動詞を戻すとUNCERTAIN 0.430になり、変更前（0.390・0.400）より少し高くなりました。言語中立化だけでは、この2件は下がっていません。2件が見逃しになるのは、動詞の変更と組み合わさった場合だけです。
- S08のRustは、動詞を戻した版でもPASS 0.280でした（変更前の0.370から−0.090）。Rustでは、言語中立化が、動詞の変更の有無にかかわらず確率を下げています（動詞の変更なしで−0.090、ありで−0.100・−0.130）。Rustのrepositoryはtraitで書かれており、言語中立化した文面はtraitを例示しています。言語中立化の段階ではS08の質問文と共通方針が同時に変わるため、どちらの影響かは分けられません。
- S08の`violation`の確率平均は、変更前0.387、動詞だけの版0.330、動詞を戻した版0.380、現行版0.263・0.267です。動詞の変更による低下は、言語中立化なしで−0.057、言語中立化ありで−0.115でした。2つの変更を組み合わせると、それぞれの効果の和より大きく下がっています。
- F06の`clean`は、動詞を戻すと2件ともPASSに戻りました（`ts-dev-f06-clean` 0.210、`py-dev-f06-clean` 0.290）。F06の`clean`の確率平均は0.340で、変更前と同じです。動詞の変更による上昇は、言語中立化なしで+0.110、ありで+0.078でした。言語中立化による変化は0.000と−0.032です。F06の`clean`の上昇は、動詞の変更によるものです。ただし、`py-dev-f06-clean`の0.290は閾値0.3の近くです。

ruleごとの確率平均を4版で比べると、2つの変更の効果は次のように分かれました。対象は、どちらかの効果が0.03を超えたruleです。現行版は2回の平均で効果を計算しています。同じプロンプトの2回の間で、ruleごとの確率平均は最大0.027変わりました。

| rule（対象） | 変更前 | 動詞だけの版 | 動詞を戻した版 | 現行版 | 動詞の変更の効果（言語中立化なし・あり） | 言語中立化の効果（動詞の変更なし・あり） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| F02（`violation`） | 0.457 | 0.377 | 0.413 | 0.327・0.340 | −0.080・−0.080 | −0.043・−0.043 |
| F03（`clean`） | 0.163 | 0.200 | 0.153 | 0.183・0.193 | +0.037・+0.035 | −0.010・−0.012 |
| F06（`clean`） | 0.340 | 0.450 | 0.340 | 0.420・0.417 | +0.110・+0.078 | 0.000・−0.032 |
| F07（`violation`） | 0.367 | 0.293 | 0.357 | 0.293・0.280 | −0.073・−0.070 | −0.010・−0.007 |
| F10（`violation`） | 0.880 | 0.843 | 0.877 | 0.840・0.817 | −0.037・−0.048 | −0.003・−0.015 |
| S02（`violation`） | 0.773 | 0.810 | 0.763 | 0.793・0.800 | +0.037・+0.033 | −0.010・−0.013 |
| S03（`violation`） | 0.320 | 0.233 | 0.317 | 0.260・0.257 | −0.087・−0.058 | −0.003・+0.025 |
| S04（`violation`） | 0.380 | 0.500 | 0.367 | 0.503・0.480 | +0.120・+0.125 | −0.013・−0.008 |
| S05（`violation`） | 0.827 | 0.853 | 0.807 | 0.843・0.860 | +0.027・+0.045 | −0.020・−0.002 |
| S06（`violation`） | 0.780 | 0.767 | 0.823 | 0.813・0.793 | −0.013・−0.020 | +0.043・+0.037 |
| S06（`clean`） | 0.203 | 0.220 | 0.193 | 0.227・0.223 | +0.017・+0.032 | −0.010・+0.005 |
| S08（`violation`） | 0.387 | 0.330 | 0.380 | 0.263・0.267 | −0.057・−0.115 | −0.007・−0.065 |
| S09（`violation`） | 0.750 | 0.760 | 0.793 | 0.780・0.773 | +0.010・−0.017 | +0.043・+0.017 |

- F07の低下とS04の上昇は、言語中立化の有無にかかわらず、動詞の変更でほぼ同じ幅でした。
- F02は、動詞の変更（−0.080）と言語中立化（−0.043）の両方で下がり、2つの効果はほぼ足し算どおりでした。F02の質問文は言語中立化で変わっていないため、言語中立化の効果は、共通方針か同じrequest内のほかのruleの質問文によるものです。どちらによるものかは分けられません。
- S08は、2つの変更を組み合わせたときに大きく下がりました。S06の`violation`は、言語中立化で上がりました。
- `clean`では、F06とF03の確率が動詞の変更で上がりました。どちらも、言語中立化ではほとんど変わっていません。

確率の変化の大きさは次のとおりです。動詞の変更のほうが、言語中立化より大きく判定を動かしています。

| 比較 | 変わった要素 | 確率差の平均 | 最大 | 0.06を超えたサンプル | 分類が変わったサンプル |
| --- | --- | ---: | ---: | ---: | ---: |
| 変更前→動詞を戻した版 | 言語中立化（動詞の変更なし） | 0.0152 | 0.100 | 8 | 5 |
| 動詞だけの版→現行版1回目・2回目 | 言語中立化（動詞の変更あり） | 0.0163・0.0152 | 0.100・0.140 | 6・4 | 9・7 |
| 変更前→動詞だけの版 | 動詞の変更（言語中立化なし） | 0.0242 | 0.160 | 14 | 10 |
| 動詞を戻した版→現行版1回目・2回目 | 動詞の変更（言語中立化あり） | 0.0263・0.0288 | 0.170・0.170 | 11・16 | 12・10 |
| 現行版1回目→2回目 | なし（同じプロンプト） | 0.0110 | 0.060 | 0 | 4 |

解釈と限界は次のとおりです。

- 動詞を戻した版の見逃しは4件で、現行版（8件）より4件少なく、変更前（1件）より3件多くなりました。正解率は現行版と同じ83.3%で、`clean`の正解率は変更前と同じ98.3%です。UNCERTAINは16件で、変更前（20件）と現行版（12件）の間です。
- 現行版で新たに見逃しになった7件のうち、5件（F07のPython・Rust、F02のRust、S08のTypeScript・Python）は、動詞を戻した版では見逃しではありません。残る2件は`py-dev-s03-violation`と`rs-dev-s08-violation`です。
- 変更前と比べて増えた見逃し3件のうち、`rs-dev-s08-violation`（−0.090）は、言語中立化がRustのS08を下げる傾向と一致します。`py-dev-s03-violation`（0.340→0.260、−0.080）も言語中立化だけを入れた段階で下がりましたが、同じS03の`rs-dev-s03-violation`は+0.080上がり、S03の平均（0.320→0.317）はほとんど変わっていません。`py-dev-s04-violation`（0.320→0.290、−0.030）は、同じプロンプトでの差の範囲内の、閾値付近の変化です。
- 言語別では、TypeScriptは変更前と同じ値でした。Pythonは、正解率が同じで、見逃しが2件増えました。Rustは、正解率が上がり、見逃しが1件増えました。言語中立化の両条件で一貫して悪化したのは、RustのS08です。
- 動詞を戻した版は1回しか測っていません。閾値の近くにあるサンプル（`rs-dev-s08-violation` 0.280、`py-dev-s04-violation` 0.290、`py-dev-f06-clean` 0.290など）は、回によって分類が変わる可能性があります。各ruleは6件だけです。
- この版のproject用の文面は、`introduce`などの変更を前提にした動詞を含み、project用criteria（`exhibits`）と動詞が一致しません。project用の文面をcriteriaと同じ形にするという、この作業の当初の条件は満たしていません。
- これらはmodel judgmentの精度に関する結果で、監査完全性とは別です。
- この測定の時点では、採否の決定や追加の調整は行っていません。採否は「採用の判断」に記載しています。

測定の時点の作業ツリーでは、`bun run typecheck`、`bunx --no-install biome check .`、`bun run build`が成功しました。Biomeの警告は、既存の5件だけです。`bun run test`は624 pass・5 skip・4 failでした（633 tests、52 files）。指示により、その時点ではテストを変更していません。失敗した4件は次のとおりです。採用後の更新は「採用の判断」に記載しています。

| テスト | 失敗の内容 |
| --- | --- |
| `test/review-rules.test.ts`「every rule has separately written change and project questions」 | project用の文面が`/\bdoes the supplied project source exhibit\b/i`に一致しない。最初のF01で停止し、受け取った文面は`Does the supplied project source introduce ...` |
| `test/review-rules.test.ts`「project questions and criteria do not presuppose a change」 | 変更を前提にした語`introduc`が、F01、S03、S05、S06、S07、S10のproject用の文面に見つかった |
| `test/review-request-payload.test.ts`「baseline payloads stay unchanged and detail overrides retain full source context」 | F01のproject用の文面として`exhibit`の文を期待したが、`introduce`の文を受け取った（337行） |
| `test/review-detail-requests.test.ts`「PASS and missing candidates remain unlocated or unsupported」 | 詳細質問に含まれる元の質問文として`exhibit`の文を期待したが、`introduce`の文を受け取った（611行） |

`test/review-rules.test.ts`の言語固有の語の検査は成功していました。また、`README.md`と`README-ja.md`の詳細出力の例は、project用の質問文を`exhibit`の形で示しており、この版の実際の質問文（`introduce`）とは一致していませんでした。測定の時点では、採否が決まるまで変更しませんでした。

#### 採用の判断

4版の比較を受けて、project用の動詞の変更を戻した版を採用しました。

- 採用した版: prompt fingerprint `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0`の版です。change用・project用の文面を別々に定義する構造と、言語中立化の書き換え（6 ruleの質問文と共通方針）は残しています。project用の文面は、change用の文面から主語だけを`the supplied project source`に置き換えたもので、動詞は変更前と同じです。
- project用の動詞を`exhibit`の形にしなかった理由: 動詞の変更で、F02・F07・S03の見逃しと、F06の`clean`のUNCERTAINが増えたためです。動詞だけの版では、`rs-dev-f02-violation`、`py-dev-f07-violation`、`rs-dev-f07-violation`、`py-dev-s03-violation`が見逃しになり、`ts-dev-f06-clean`と`py-dev-f06-clean`がUNCERTAINになりました。ruleごとの確率平均では、動詞の変更は、言語中立化の有無にかかわらず、`violation`のF02を0.08、F07を約0.07、S03を0.06〜0.09下げ、F06の`clean`を0.08〜0.11上げています。
- 当初の作業条件との関係: この作業の当初の条件は、project用の文面を「供給されたソースが〜を示しているか」の形にし、criteriaと一致させることでした。採用した版のproject用の文面は、`introduce`・`cause`・`make`などの変更を前提にした動詞を使うため、criteria（`exhibits`）と一致しません。この点で、当初の条件は満たしていません。
- 変更前より増えた見逃し3件の扱い:
  - `rs-dev-s08-violation`（0.370→0.280）: 言語中立化による一貫した低下として扱います。言語中立化を入れると、動詞の変更の有無にかかわらず、この確率は下がりました（動詞の変更なしで−0.090、ありで−0.100・−0.130）。
  - `py-dev-s03-violation`（0.340→0.260）と`py-dev-s04-violation`（0.320→0.290）: 閾値0.3付近の変化として扱います。S03の確率平均はほとんど変わらず（0.320→0.317）、`py-dev-s04-violation`の変化は同じプロンプトでの差の範囲内です。
- 今後の扱い: `rs-dev-s08-violation`は、次の作業（複合条件と主観語の削減）で、S08の見直しとして扱います。この作業では、S08の文面と共通方針をこれ以上変えていません。

採用に伴い、次の更新をしました。実APIは呼んでいません。

- テスト: 失敗していた4件を、この版の文面に合わせました。`test/review-rules.test.ts`では、project用の質問とcriteriaの検査から`introduce`の禁止を外し、検査の名前を「project questions and criteria do not refer to a change or diff」に変えました。project用の文面に`exhibit`を期待していた正規表現は、主語`does the supplied project source`の確認に変えました。`test/review-request-payload.test.ts`と`test/review-detail-requests.test.ts`では、`exhibit`の文面を期待していた3か所を、実際の文面（F01の`introduce`、S01の`cause ... to contain`）に合わせました。change用とproject用を別々に定義していることの検査（ruleのキー、change用の主語、両者が異なること、criteria）と、言語固有の語の検査は変えていません。
- README: `README.md`と`README-ja.md`の詳細出力の例を、この版の実際の質問文（`Does the supplied project source introduce ...`）に合わせました。

#### 最終検証

測定後に`RULE_INSTRUCTIONS`の改行位置だけを変え、change用とproject用の共通部分を同じ行にそろえました。送信される質問・評価方針のJSONは測定時と同一で、fingerprintも`4bff2d597910ebf26f9c1ef3e7088baa80573d975c024e85cf9e5aaf771154e6`のままであることを確認しています。

当初の最終ツリー（fingerprint `4bff2d59…`）で、`bun run typecheck`、`bun run test`、`bunx --no-install biome check .`、`bun run build`が成功しました。全テストは628 pass・5 skip・0 fail（633 tests、52 files）です。変更前の625 pass（630 tests、51 files）から、`test/review-rules.test.ts`の3 testが増えました。PowerShell／Windows依存の5 skipと、それらに対するBiomeの警告5件は、変更前から存在します。self-auditは実行していません。

動詞だけの版の測定後、現行版に戻した作業ツリーで、`bun run typecheck`、`bun run test`、`bunx --no-install biome check .`、`bun run build`を再実行し、すべて成功しました。全テストは628 pass・5 skip・0 fail（633 tests、52 files）です。Biomeの警告は、`test/install-ps1.test.ts`の`noSkippedTests` 5件だけでした。

その後、project用の動詞の変更を戻した版を採用し、テストとREADMEをこの版の文面に合わせました（「採用の判断」）。この最終ツリー（fingerprint `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0`）で、`bun run typecheck`、`bun run test`、`bunx --no-install biome check .`、`bun run build`が成功しました。全テストは628 pass・5 skip・0 fail（633 tests、52 files）です。Biomeの警告は、`test/install-ps1.test.ts`の`noSkippedTests` 5件だけです。採用の後は、実APIを呼んでいません。self-auditは実行していません。

## 2026-10-17 rule質問の複合条件と主観語の削減

20 ruleすべてを1 ruleずつ比較し、4 ruleでは第2案も測定しました。採用はF07・S08・S03の3 ruleです。最終devは正解100→107/120、UNCERTAIN 16→13、誤検出0→0、見逃し4→0でした。最終testは1回だけ実行し、指定された旧baselineに対して正解91→96/120、UNCERTAIN 27→24、誤検出0→0、見逃し2→0です。最終prompt fingerprintは`22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d`、全測定の報告modelは`jev-1.13.0`です。

（後日の訂正）上の最終devは、24案から選んだ試行23の測定値です。testの比較対象は、devと異なる基準です。また、詳細評価の質問は全20 ruleで変わっています。同じ基準でのtest比較、選択に使っていないdevの追加測定、揺れの再推定、詳細評価の変更範囲は、「2026-10-17 TASK 5 フォローアップ（測定基盤）」節に記録しました。現行版のtestは、その後に手動でもう1回実行しました（「2026-10-17 test splitの手動実行（現行版2回目）」節）。

### 現行プロンプトを再測定した結果

変更前の値には、前節の「project用の動詞の変更を戻した版」のdevを使いました。現行のproject questionと評価方針から計算したfingerprintは`078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0`で、この記録と一致します。保存済みの`2026-10-17-jev-verb-reverted-dev.jsonl`を現行manifestと照合し、120 sampleの内容と集計値が一致することも確認しました。

その後、質問文と評価方針を変えずにdevをもう1回測定しました。120応答すべての報告modelは、変更前と同じ`jev-1.13.0`です。120件すべてでcertificateの独立検証に成功しました。両測定のrequest数は各120、本文は各2,039,588 bytes、usageは各input 419,772 / output 57,240 tokensです。retry、unknown usage、ERROR、missingはいずれも0件でした。

| 測定 | 正解 | UNCERTAIN | 誤検出 | 見逃し |
| --- | ---: | ---: | ---: | ---: |
| 保存済みの変更前dev | 100/120 | 16 | 0 | 4 |
| 同じプロンプトの再測定 | 100/120 | 18 | 0 | 2 |

sample IDとcontent hashを照合して比較しました。確率が完全に一致したのは49/120件、確率差の絶対値の平均は0.011583、最大は0.100でした。分類が変わったのは次の4件です。すべてのsampleについて、前後の確率と分類の差をローカルの比較記録に保存しています。

| sample | 保存済みの判定・確率 | 再測定の判定・確率 | 確率差 |
| --- | --- | --- | ---: |
| `py-dev-f06-clean` | PASS 0.290 | UNCERTAIN 0.310 | +0.020 |
| `py-dev-s04-violation` | PASS 0.290 | UNCERTAIN 0.330 | +0.040 |
| `rs-dev-f08-violation` | UNCERTAIN 0.680 | WARN 0.700 | +0.020 |
| `rs-dev-s08-violation` | PASS 0.280 | UNCERTAIN 0.310 | +0.030 |

最大差0.100は、`rs-dev-f06-clean`の0.520から0.620への変化です。この2回だけで将来の変動幅や統計的な信頼区間は求められません。今回の採否判定では、観測した最大差を保守的な基準として使います。

### 1 ruleずつ変更し、揺れを超えた改善だけを採用する

最初の比較対象は保存済みの変更前devです。再測定は揺れを求めるために使い、基準値の置き換えには使いません。各試行では1 ruleのchange用・project用のinstructionsとcriteriaだけを変更し、他19 ruleの質問と評価方針が同一であることを、送信前のJSONで確認しました。共通の`evaluation_policy`は変更していません。

各案は、対象ruleの6件だけでなく、dev全120件で測定します。1 requestに20 questionが入るため、他ruleへの影響も含めて確認するためです。採用条件は次の2つです。

- 比較対象との確率差が0.100以内のsampleを「変化なし」として数え直し、対象ruleの正解が増える、または正解が同じでUNCERTAINが減る。
- 同じく差が0.100以内のsampleを「変化なし」としたdev全体で、誤検出と見逃しが比較対象より増えない。

採用した案のdevを次の比較対象にします。不採用の案はそのruleの変更を正確に戻し、次の案を測ります。報告model、sample content hash、fingerprint、120件の回答、独立検証済みcertificateがそろわない測定は採否に使いません。全試行で、予定request数と本文byte数が実測と一致することも確認しました。

instructionsには違反の中心となる判断を残し、適用除外と境界条件をrule別のcriteriaへ移す案を作りました。`reasonably`などの主観語は、供給コードから確認できる入力、依存、共有範囲、変更箇所などで表します。明瞭さや合成の便益そのものがruleの意味である場合は、その判断をcriteriaへ残します。質問を分割せず、関数型10 rule・SOLID 10 ruleのIDと順序を維持します。

criteriaの移動に合わせ、詳細評価のcandidate questionにも元のYES/NO criteriaを渡すようにしました。以前は元のinstructionsだけを引用し、criteriaは候補位置用の文へ置き換えていたため、移動した境界条件が詳細評価で失われました。候補位置を判定するcriteriaは維持し、元ruleの定義を質問内の文脈として渡します。

評価ハーネスはproject mode（`source: "project"`）だけを測ります。change用の文面は同じ方針で変更しますが、その判定精度はこのデータセットでは計測できません。詳細評価のcriteria継承はunit testで確認しました。詳細位置判定の精度は、このdev測定では未検証です。

### 採用した変更とruleの意味

20 ruleすべてで1案ずつ比較し、低精度だったF02・F09・S03・S04では第2案も比較しました。24案のうち、S08の第1案、F07の第1案、S03の第2案を採用しました。他17 ruleの最終的な送信質問は、change用・project用とも変更前と同一です。（後日の訂正）この「送信質問」はrule評価の質問だけを指します。詳細評価の質問には元criteriaの引用が加わったため、17 ruleを含む全20 ruleで、change用・project用とも変わりました（「2026-10-17 TASK 5 フォローアップ（測定基盤）」節）。

- F07: instructionsを「変換の間で値が暗黙・間接の経路を通るか」に絞りました。YES側で隠れた状態変更、呼出順に依存する伝達、ほかの間接経路を示し、NO側で明示されたデータ依存と局所的な実装を区別します。元の`difficult to trace`は、依存が明示されていても複雑で追跡しにくいフローを含み得ました。新しい文面はその場合を対象外にするため、この範囲ではruleの意味を狭めています。主観的な追跡の難しさを、コードから確認できる経路へ置き換えるための変更です。
- S08: instructionsを「consumerが使わない操作・データ・capabilityを要求されるか」に絞りました。YES側は未使用のmemberも供給する必要がある依存、NO側は使う範囲に限られた依存です。`need`を`use`へ具体化し、既存の共通方針の`forced to depend on operations it does not use`に合わせました。特定の言語のinterface名や構文には依存しません。
- S03: instructionsにはvariant別の条件分岐によるdispatchを残し、拡張可能な概念と既存dispatchの編集が必要であることをYES側へ、有限のprotocol・CLI grammar・status・input-state mappingなどの除外をNO側へ移しました。元のopen-ended familyと有限mappingの区別を維持します。共通方針の`scattered stable-consumer changes`も変更していないため、単一dispatch箇所だけの例を必ず検出するという保証はありません。（後日の訂正）この第2案は、後で加えた採用条件3（cleanのUNCERTAINが増えない）を満たしません。共通方針の有限mappingの文は、その後共通方針から外してS03のcriteriaに統合しました。この文はS04にも当てはまる文面で、外した後にS04の確率が上がりました（「2026-10-17 TASK 5 フォローアップ（プロンプト修正）」節）。

採用時点の対象ruleの変化は次のとおりです。確率差はいずれも観測した揺れを超えています。

| rule | sample | 比較対象 | 採用案 |
| --- | --- | --- | --- |
| S08 | `ts-dev-s08-violation` | UNCERTAIN 0.430 | WARN 0.790 |
| S08 | `py-dev-s08-violation` | UNCERTAIN 0.430 | WARN 0.860 |
| S08 | `rs-dev-s08-violation` | PASS 0.280 | WARN 0.810 |
| F07 | `ts-dev-f07-violation` | UNCERTAIN 0.370 | WARN 0.830 |
| F07 | `py-dev-f07-violation` | UNCERTAIN 0.350 | WARN 0.800 |
| F07 | `rs-dev-f07-violation` | UNCERTAIN 0.350 | WARN 0.750 |
| S03 | `ts-dev-s03-violation` | PASS 0.230 | UNCERTAIN 0.620 |
| S03 | `py-dev-s03-violation` | PASS 0.290 | WARN 0.760 |
| S03 | `rs-dev-s03-violation` | UNCERTAIN 0.410 | WARN 0.770 |

S03では、`py-dev-s03-clean`もPASS 0.060からUNCERTAIN 0.380へ変わりました。対象6件の正解は3件から4件へ増え、見逃しは2件から0件へ減りましたが、UNCERTAINは1件から2件へ増えています。`ts-dev-s03-clean`も0.050から0.290へ上がり、PASSの閾値に近づきました。

F07の採用時、全体の見逃しは実測では1件から2件へ増えました。増分は`py-dev-s03-violation`のUNCERTAIN 0.310からPASS 0.290への変化です。確率差0.020は揺れの範囲内なので、採否判定では変化なしとし、見逃し1件のまま数えています。実測値自体は変更せず、比較表へ両方記載します。

不採用案のうち、S06の第1案は正解6件から2件へ、S09の第1案は6件から4件へ悪化しました。S04の第2案は正解3件のままUNCERTAINが3件から2件へ減りましたが、見逃しが0件から1件へ増え、揺れを除いても残るため不採用です。単純化すれば精度が上がるとは限りません。F02・F09は2案とも採用条件を満たさず、元の文面を維持しています。

### 24案の採否とfingerprint

各セルは正解/UNCERTAIN/誤検出/見逃しの件数です。「判定用」は確率差0.100以内を比較対象と同じ評価として数え直した値で、API実測値とは区別します。（後日の訂正）24案は、その後、揺れ0.090とcleanのUNCERTAINを含む3条件で判定し直しました。判定が変わったのは試行23だけで、不採用になります（「2026-10-17 TASK 5 フォローアップ（プロンプト修正）」節）。

| 試行 | rule | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | 採否 |
| ---: | --- | --- | --- | --- |
| 1 | S03 | 3/1/0/2 → 3/1/0/2 → 3/1/0/2 | 100/16/0/4 → 99/18/0/3 → 100/16/0/4 | 不採用 |
| 2 | S04 | 3/2/0/1 → 3/3/0/0 → 3/3/0/0 | 100/16/0/4 → 100/17/0/3 → 100/17/0/3 | 不採用 |
| 3 | S08 | 3/2/0/1 → 6/0/0/0 → 6/0/0/0 | 100/16/0/4 → 102/17/0/1 → 103/14/0/3 | 採用 |
| 4 | F02 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 102/17/0/1 → 103/16/0/1 → 102/17/0/1 | 不採用 |
| 5 | F07 | 3/3/0/0 → 6/0/0/0 → 6/0/0/0 | 102/17/0/1 → 106/12/0/2 → 105/14/0/1 | 採用 |
| 6 | F09 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 不採用 |
| 7 | F06 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 不採用 |
| 8 | F08 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 106/12/0/2 → 105/14/0/1 → 106/12/0/2 | 不採用 |
| 9 | F01 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 107/10/0/3 → 106/12/0/2 | 不採用 |
| 10 | F03 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 104/14/0/2 → 105/13/0/2 | 不採用 |
| 11 | F04 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 105/14/0/1 → 106/12/0/2 | 不採用 |
| 12 | F05 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/11/0/3 → 106/12/0/2 | 不採用 |
| 13 | F10 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/11/0/3 → 106/12/0/2 | 不採用 |
| 14 | S01 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 105/14/0/1 → 106/12/0/2 | 不採用 |
| 15 | S02 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 不採用 |
| 16 | S05 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 不採用 |
| 17 | S06 | 6/0/0/0 → 2/4/0/0 → 2/4/0/0 | 106/12/0/2 → 102/16/0/2 → 102/16/0/2 | 不採用 |
| 18 | S07 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 107/10/0/3 → 106/12/0/2 | 不採用 |
| 19 | S09 | 6/0/0/0 → 4/2/0/0 → 4/2/0/0 | 106/12/0/2 → 104/14/0/2 → 104/14/0/2 | 不採用 |
| 20 | S10 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/13/0/1 → 106/12/0/2 | 不採用 |
| 21 | F02 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 106/12/0/2 → 105/13/0/2 → 106/12/0/2 | 不採用 |
| 22 | F09 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 106/12/0/2 → 105/13/0/2 → 106/12/0/2 | 不採用 |
| 23 | S03 | 3/1/0/2 → 4/2/0/0 → 4/2/0/0 | 106/12/0/2 → 107/13/0/0 → 107/13/0/0 | 採用 |
| 24 | S04 | 3/3/0/0 → 3/2/0/1 → 3/2/0/1 | 107/13/0/0 → 105/14/0/1 → 107/12/0/1 | 不採用 |

全応答の報告modelは`jev-1.13.0`です。各試行の比較対象は次表の「変更前fingerprint」で特定できます。

| 試行 | 変更前fingerprint | 測定したfingerprint |
| ---: | --- | --- |
| 1 | `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0` | `d823ea9b6c662df0cda3bd8a733d9a3ebf00540f64042f1f2ef24f930469a141` |
| 2 | `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0` | `17cb41847f230764d070cbf8b2636342961c5221c74484f4aff4fc64389f5f88` |
| 3 | `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0` | `3a94209f28c4bbaadab814a94bdaaa31edddd388afb2e2433fc38da944fba948` |
| 4 | `3a94209f28c4bbaadab814a94bdaaa31edddd388afb2e2433fc38da944fba948` | `26f9e3cf2636e291c52a6bb9aa8f89007b46912fb0e31ab9f4fc5b7de3ec157a` |
| 5 | `3a94209f28c4bbaadab814a94bdaaa31edddd388afb2e2433fc38da944fba948` | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` |
| 6 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `43e4c145482f2becf77df4c78cd1c3b696c8a7a8b92a9e295ad195e67c36323f` |
| 7 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `8ac4935a0d1685f30b75bbd20e38c36bf0ea4269c7f7f9cdf24d294b10b22eeb` |
| 8 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `254c0cf6b826a28236dd632571dade3cbcd7702e24c9b6bc802c6870f09cfb54` |
| 9 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `5e086f3b6a9e80987db09e6fa45393626cd4a4162cd6d6c71b8804f2305ea73a` |
| 10 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `1d058a7980de94dd659774a6094fea1af49ab495c3a7cdc5aecf055a1ab16bf3` |
| 11 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `a504edb19e89944664e0e2510eea9fa6c0ae01e7cebbda5479ad01925ac783be` |
| 12 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `5fd27723565f94e707409e9ec4145ac3d21126059e1ef05f67fe86700ca9d5e5` |
| 13 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `1e6b23eddfa30a3907493bd52014cfb4f60fc3a340f7fa60f064ddb36fa61b3c` |
| 14 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `a3dc61dc3b15afa492f8ac7021c92ac95b088d68e9e97502259fdf47831721de` |
| 15 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `c1dee6889bc19cbe92483a2041736e01961ddff345e377f8973fb7312d2968ba` |
| 16 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `9abc3779ceb91d908339a1427fae6ca37960bb50960040a15a97aa78a5b2267e` |
| 17 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `297326a6314bee05e97ee670f7dbed9ef97876aebc6d78a0b6e842c2fd80e119` |
| 18 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `a583f31f3f58867812e85f957107bc42811469e270edf69e569999a8f4120f5e` |
| 19 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `24c07ffd1f9aa9c8b232c444cc00b9e4e06bf6bb39a0d790baf28572dfb4f787` |
| 20 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `d9bad397ffff438996428aea0756c554f5a42a948ce077336a011c5d4b1b070d` |
| 21 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `fbf2908f5e6ff57482c82d35e47753097f08eef4663e962f2f305e4ec2709349` |
| 22 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `3cafc85e52ef40cb77e849e4d5912aa813d17e901a2a51201de2d88687c10314` |
| 23 | `49911298d510a3ee5ec37849ede352fa41be9be9522fe586843654d50f45edfe` | `22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d` |
| 24 | `22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d` | `b0282913f1558b3fad173f98a9cf4ab4beab6e0d5f7436af8005f93f624d592c` |

### dev全体の変更前後

各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。最終devは最後に採用した案の測定値であり、不採用案の結果は含めません。（後日の訂正）この最終devは採否の判断に使った試行23そのものなので、選択による偏りを含みます。選択に使っていない追加測定の値は、「2026-10-17 TASK 5 フォローアップ（測定基盤）」節にあります。

| 区分 | 変更前 | 最終dev |
| --- | --- | --- |
| 全体120件 | 100/16/0/4 | 107/13/0/0 |
| clean 60件 | 59/1/0/0 | 57/3/0/0 |
| violation 60件 | 41/15/0/4 | 50/10/0/0 |
| typescript 40件 | 34/5/0/1 | 36/4/0/0 |
| python 40件 | 34/4/0/2 | 35/5/0/0 |
| rust 40件 | 32/7/0/1 | 36/4/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 5/1/0/0 | 4/2/0/0 |
| F07_EXPLICIT_DATA_FLOW | 3/3/0/0 | 6/0/0/0 |
| F08_VALUE_TRANSFORMATION | 5/1/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 |
| S03_VARIANT_EXTENSION | 3/1/0/2 | 4/2/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/2/0/1 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 6/0/0/0 | 6/0/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 6/0/0/0 | 6/0/0/0 |
| S08_CONSUMER_INTERFACE | 3/2/0/1 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 6/0/0/0 | 6/0/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 |

### test splitの最終確認（1回のみ）

各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。比較対象は指定された「2026-10-16 prompt-quality baseline」のtestです。（後日の訂正）この基準はdevの比較対象（`078ec654…`）と異なります。同じ基準でのtest比較は「2026-10-17 TASK 5 フォローアップ（測定基盤）」節にあり、この表は参考として残します。

| 区分 | 2026-10-16 baseline | 最終test |
| --- | --- | --- |
| 全体120件 | 91/27/0/2 | 96/24/0/0 |
| clean 60件 | 60/0/0/0 | 58/2/0/0 |
| violation 60件 | 31/27/0/2 | 38/22/0/0 |
| typescript 40件 | 30/9/0/1 | 31/9/0/0 |
| python 40件 | 32/7/0/1 | 33/7/0/0 |
| rust 40件 | 29/11/0/0 | 32/8/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 6/0/0/0 | 6/0/0/0 |
| F07_EXPLICIT_DATA_FLOW | 3/2/0/1 | 5/1/0/0 |
| F08_VALUE_TRANSFORMATION | 6/0/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 3/3/0/0 | 3/3/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 4/2/0/0 | 3/3/0/0 |
| S03_VARIANT_EXTENSION | 3/2/0/1 | 4/2/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/3/0/0 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 4/2/0/0 | 4/2/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 3/3/0/0 | 3/3/0/0 |
| S08_CONSUMER_INTERFACE | 3/3/0/0 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 5/1/0/0 | 5/1/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 |

### 測定結果の解釈と制限

最終devの実測は正解107/120（89.2%）、UNCERTAIN 13/120（10.8%）、誤検出0、見逃し0です。変更前の100/120（83.3%）、UNCERTAIN 16、誤検出0、見逃し4に対して改善しました。ただし、変更していないruleでも同じrequest内の質問変更や実行ごとの揺れによって値が変わるため、全体の差を採用ruleだけの効果とはみなしません。

最終testは120件を1回だけ実行し、正解96/120（80.0%）、UNCERTAIN 24/120（20.0%）、誤検出0、見逃し0でした。指定された2026-10-16 baselineは正解91/120（75.8%）、UNCERTAIN 27、誤検出0、見逃し2です。baselineのfingerprintは`8ae4df747b76aa13b616f646ef425f32b33113b82cd89ced9bc72a128c144870`、最終版は`22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d`で、報告modelは両方とも`jev-1.13.0`です。この比較には今回より前の言語中立化などの差も含まれるため、今回の単純化だけによる改善とは断定できません。test結果を見た後はプロンプトを変更していません。

- 各ruleのdev/testはそれぞれ6件で、同じ意図のclean/violationを3言語で実装しています。幅広い独立した6状況を測っているわけではなく、ほかの設計・言語・プロジェクトへの一般化は未検証です。
- 揺れの基準0.100は、同じ現行プロンプトを測った2回の最大差です。全sampleへ同じ幅を保守的に適用しました。統計的な信頼区間や、今後の最大変動幅を示す値ではありません。（後日の訂正）最終版を3回測定して再推定した値は、「2026-10-17 TASK 5 フォローアップ（測定基盤）」節にあります。
- 補助調査の検索出力にtest manifestの説明文が一部含まれました。候補の作成・採否判断には使っていませんが、testの説明まで完全に未見の評価とは主張しません。testの実API測定は最終確認の1回だけです。（後日の訂正）この作業の後、現行版のtestを手動でもう1回実行しました。プロンプトの調整には使っていません（「2026-10-17 test splitの手動実行（現行版2回目）」節）。
- 複合条件とUNCERTAINの因果関係を分離した実験ではありません。instructionsだけでなくcriteriaも変え、F07では意味の境界も限定したためです。
- 閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter、rule数・ID、`.noulint.json`とGit ignore設定は変更していません。評価データセットにも変更はありません。既存のsource exclusionsを使い、findingを消すための除外は追加していません。
- 変更前後の送信質問を比較し、採用した3 rule以外の17 ruleが両modeで同一であること、共通の`evaluation_policy`がbyte単位で不変であること、整形後の最終fingerprintが採用測定と同じであることを確認しました。（後日の訂正）この比較はrule評価の質問だけが対象です。詳細評価の質問は全20 ruleで変わりました。このfingerprintにも詳細評価の質問は含まれていません。

instructionsを短くしても、境界をcriteriaへ加えたためrequest全体は増えました。最終devの本文は2,115,428 bytes（変更前2,039,588）、input tokensは431,892（変更前419,772）です。usageは監査metadataとして記録し、監査完全性の証拠には使いません。

### 実APIの使用量と保存した記録

現行版の再測定、24案のdev、最終test、自己監査で使った量です。保存済みの比較対象を読む処理と、通信なしの計画・集計は含めません。

| 段階 | HTTP requests | 本文bytes | input tokens | output tokens |
| --- | ---: | ---: | ---: | ---: |
| 現行版の再測定 | 120 | 2,039,588 | 419,772 | 57,240 |
| 24案のdev比較 | 2,880 | 50,914,992 | 10,382,328 | 1,373,760 |
| 最終test（1回） | 120 | 2,107,439 | 429,643 | 57,240 |
| production経路の自己監査 | 133 | 4,364,654 | 1,013,815 | 63,441 |
| 合計 | 3,253 | 59,426,673 | 12,245,558 | 1,551,681 |

全段階の報告modelは`jev-1.13.0`です。retry、failed attempt、unknown usage、ERROR、missingは0件でした。各API段階の前にrequest数と概算tokensを提示しました。途中から、以後は同じ承認を求めないというユーザーの指示に従い、承認済みの測定を続行しています。

各runのJSONLと比較記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-17-jev-simplification-`のprefixで保存しました。ファイル一覧とhashは同prefixの`artifacts.json`に記録しています。

- `baseline-repeat.jsonl`と`baseline-comparison.json`: 同一プロンプトの再測定と全120 sampleの差分。
- `F01-dev.jsonl`など20ファイル、`F02-v2-dev.jsonl`など4ファイル、`test-final.jsonl`: 24案のdevと最終testの結果。
- `sequence.json`、`final-comparison.json`、`independent-first24-final-test.json`: 各案、採否、全sampleの確率差、比較対象、fingerprint、model、独立再集計。
- `candidates-initial.json`、`candidates-v2.json`、`final-prompts.json`: 試した文面と、変更前・最終版の両modeの質問。
- `self-certificate.json`、`self-audit-summary.json`、`self-audit.log`: 自己監査のcertificate、要約、CLI出力。

保存したのは正規化した評価結果と監査metadataです。credential、Authorization header、providerのraw responseは保存していません。commit、push、branch作成は行っていません。

実行したコマンドの形は次のとおりです。`<案名>`は24案ごとに別名を使い、同じruleの第2案にも別名を使いました。

```sh
bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "<一時ディレクトリ>/<案名>-dev.jsonl"
bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split test --out "<一時ディレクトリ>/test-final.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "<一時ディレクトリ>/S03-v2-dev.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split test "<一時ディレクトリ>/test-final.jsonl"
bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/self-certificate.json" --repo "." --replan
```

### 最終検証と自己監査

最終プロンプトを固定した後、`bun run typecheck`、`bun run test`、`bunx --no-install biome check .`、`bun run build`が成功しました。全テストは630 pass・5 skip・0 fail（635 tests、52 files）です。追加した2 testは、change用・project用の詳細質問に元criteriaが残り、候補位置用のcriteriaも維持されることを確認します。PowerShell／Windows依存の5 skipと、Biomeの`noSkippedTests`警告5件は既存のものです。

Noulintの自己監査は、実際のJev production adapterを使って実行し、exit code 0で終了しました。判定は6 ruleがPASS、14 ruleがUNCERTAIN、WARN・BLOCKは0です。UNCERTAINを減らすための追加修正はしていません。監査完全性とmodel judgmentの精度は区別します。

certificateを保存した後、現行checkoutに対する独立検証と`--replan`を実行し、`verified`と`planHash reproduced`を確認しました。226 source（2,014,724 bytes）、20 rule・question・obligation・ContextPlan、133 partition/request、2,660 evaluation、20 aggregationを照合しています。planned/evaluated/aggregatedのobligation ID集合は一致し、全20件のevaluation/aggregation/certificate状態は`complete`です。provider/model、request/state/question hash、source hash、usageもcertificateに残しています。

- plan ID: `mece:f6265d6b40fc07693397c8be4fc494adb0d783f6f25980989a3d91e4456eb5c9`
- plan hash: `343fa024f4f21501974dee419dbbec017af6b3eb157d6f7055cb4d80b3492c2e`
- snapshot hash: `75608cbf4208466e57990cc2473e822642ea470f23d0adc06414e326c72a290e`
- question manifest hash: `cd04a63f79b62b3cee864ad0560f124054fab2bf4ed7f458e8382265fa73cc56`
- certificate hash: `02ba92e57d40ebff8489f9d369a5f3388e69f76ca6b931ca8b8424a20bdda173`

この自己監査は既存のpartition方式です。検出された869依存関係のうち717はpartitionをまたぎ、同じ評価へ一緒には入りません。今回確認したのはsource byte coverageと実行・集約・証明書の整合性です。その717関係の意味の同時評価は未検証です。この制限を解消する変更は今回の範囲に含めていません。

自己監査と独立検証が終わった後に、この研究記録とGit ignore対象の測定artifactを追記しました。したがって上のsnapshot hashは追記直前の監査対象を表します。監査後に実装・テスト・プロンプトは変更していません。

## 2026-10-17 TASK 5 フォローアップ（測定基盤）

前節（TASK 5）のレビューで、測定基盤と比較基準について指摘を受けました。この節では、評価プロンプトを変えずに記録方法と比較基準を直し、測り直した結果を記録します。rule質問、criteria、`evaluation_policy`、詳細評価の質問、閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter、評価データセット、`.noulint.json`、Git ignore設定は変更していません。

- 指摘1: e622424では詳細評価の質問が全20 ruleで変わりましたが、測定とprompt fingerprintの対象外でした。結果記録に、change用の質問と詳細評価の質問を識別するfingerprintを追加しました。
- 指摘3: testの比較基準がdevと異なり、最終devは24案から選んだ試行23の値そのものでした。揺れの基準も、同じプロンプトの2回の測定だけから決めていました。変更前の質問（`078ec654…`）でtestを1回測り、現行版（`22ce7a37…`）のdevを2回追加で測りました。
- 同じ基準でのtestは、正解89→96/120、UNCERTAIN 27→24、誤検出0→0、見逃し4→0です。
- 現行版のdevは、選択に使っていない追加測定で2回とも正解106/120、UNCERTAIN 14、誤検出0、見逃し0でした。試行23（107/13/0/0）より正解が1件少ない値です。
- 現行版のdev 3回から求めた揺れは0.090です。次の作業の採否判定には、この値を使います。
- 評価ハーネスの全360応答の報告modelは`jev-1.13.0`です。
- typecheck、Biome、全テスト、buildは成功しました。Noulintの自己監査（Jev）はexit code 0で終わり、certificateの独立検証は`verified`でした。作業ツリーの差分に対するchange reviewは、Jevの予算判定により送信前にERRORになりました。

### 詳細評価の質問の変更範囲とfingerprintの対象（指摘1）

#### 以前の前提

前節は「他17 ruleの最終的な送信質問は、change用・project用とも変更前と同一」としていました。これはrule評価の質問だけを比べた結果です。prompt fingerprint（`scripts/prompt-quality/results.ts`の`promptFingerprint`）も、project用の質問とproject stateだけのhashです。そのため測定記録からは、change用の質問と詳細評価の質問の版を区別できませんでした。

#### 変更の根拠

e622424の親commit `0edf45b`と現行の作業ツリー（srcはe622424と同一）で、ruleごとの質問のhashを比べました。詳細評価の質問は、後述の`detailPromptFingerprint`と同じ固定の合成候補から生成しています。

| 比較の対象 | 変わったrule |
| --- | --- |
| project用のrule質問 | 3/20（F07・S03・S08） |
| change用のrule質問 | 3/20（同じ3 rule） |
| project用の詳細評価の質問 | 20/20 |
| change用の詳細評価の質問 | 20/20 |
| source以外のstate（project、change、両modeの詳細評価） | なし |

17 ruleの詳細評価の質問では、元ruleの質問文の後に`Original review criteria:`の段落が加わったことだけが差でした。採用した3 ruleでは、引用する元ruleの質問文とcriteriaも変わっています。候補位置を判定するYES/NOのcriteriaは変わっていません。

評価ハーネスがproviderへ送るのは、project modeのrule評価だけです。change用の質問と詳細評価の質問は送らないため、前節のdev 24案と最終testは、どちらの判定精度も測っていません。前節で確認したのは、unit testによる元criteriaの引き継ぎだけです。

#### 現在の判断

結果記録のschemaを`noulint-prompt-quality/v2`に上げ、各行に2つのhashを加えました。既存の`promptFingerprint`の定義は変えていないので、過去の記録と値を比べられます。

| フィールド | hashの対象 |
| --- | --- |
| `promptFingerprint`（既存） | project用の質問と、source以外の分割しないproject state |
| `changePromptFingerprint` | change用の質問と、source以外の分割しない`git diff`レビューのstate |
| `detailPromptFingerprint` | 固定の合成候補1件（ID `c1`、1行）から全20 ruleについてproject用・change用の両方で生成した詳細評価の質問と、source以外の分割しない詳細評価のstate |

`summarize`は、3種類のfingerprintを表示します。どれかの値が混ざった記録は集計しません。v1の記録も読み、change用と詳細評価のfingerprintを`not recorded`と表示します。v1とv2の記録を混ぜた集計は拒否します。これらの動作は`test/prompt-quality.test.ts`で確認しました。保存済みのv1の記録（試行23と前節の最終test）も、変更後の`summarize`で集計できます。

| 版 | `promptFingerprint` | `changePromptFingerprint` | `detailPromptFingerprint` |
| --- | --- | --- | --- |
| 変更前（`0edf45b`） | `078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0` | `4b078d0163805a974661b197e1eab386590a23e51706104efe4d78f9dc72382d` | `4dfddfcde01f63131aa4729284a049eff9a187f5da5b7fda5549bd3cdace1cb5` |
| 現行（`e622424`） | `22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d` | `dc8d98dc3fc4af8c80a9ced33830e761c3320356a13e4603ba440bd8b1cd2148` | `654ecb0737ad9e6afbb74062903132bbbde07507b82fd9ac12fc1a37836510cb` |

change用の質問と詳細評価の質問は、今も評価ハーネスで測っていません。新しいfingerprintは、記録がどの版の質問で実行されたかを識別するためのものです。判定精度の証拠にはなりません。詳細評価の判定精度を測る評価ハーネスの作成は、この作業に含めていません。partitionを使う場合の評価方針の文、`staged`レビューのtaskに入る名前、候補位置の作り方は、どのfingerprintにも含まれません。

### 同じ基準でのtest比較（指摘3）

#### 以前の前提

前節の最終testは、指定された2026-10-16 baseline（`8ae4df74…`）と比べていました。devの比較対象は変更前の`078ec654…`です。そのためtestの差には、今回より前の言語中立化などの変更の効果も入っていました。

#### 変更の根拠

e622424の親commit `0edf45b`を`git archive`で一時ディレクトリへ展開しました。作業ツリーのsrcは変更していません。展開した版の元のハーネスで計算したprompt fingerprintは`078ec654c89e62b332bd66c3afc7768760c211fd0fbbaaf8fa824811324a36d0`で、devの比較対象と一致しました。評価データセットは現行と同一です。

ハーネスの2ファイル（`scripts/eval-prompt-quality.ts`と`scripts/prompt-quality/results.ts`）だけを今回の版に置き換え、3種類のfingerprintを記録できるようにしました。置き換え後も`promptFingerprint`は`078ec654…`のままです。この状態でtestを1回測りました。測定後、展開したsrcと評価データセットが`0edf45b`から変わっていないことを確認しています。

この1回のtestは、比較の基準値を得るための測定です。プロンプトの調整には使っていません。この作業でtestを実行したのはこの1回（120 sample、120 request）だけです。現行版のtestには、前節の1回の記録（`2026-10-17-jev-simplification-test-final.jsonl`）をそのまま使いました。test結果を見た後も、プロンプトは変更していません。

#### 現在の判断

testの比較基準をdevと同じ`078ec654…`にそろえ、次の表を正とします。各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。2026-10-16 baselineとの比較は、参考として右端の列に残します。

| 区分 | 変更前 `078ec654…`（この作業） | 現行 `22ce7a37…`（前節） | 参考: 2026-10-16 baseline `8ae4df74…` |
| --- | --- | --- | --- |
| 全体120件 | 89/27/0/4 | 96/24/0/0 | 91/27/0/2 |
| clean 60件 | 58/2/0/0 | 58/2/0/0 | 60/0/0/0 |
| violation 60件 | 31/25/0/4 | 38/22/0/0 | 31/27/0/2 |
| typescript 40件 | 28/10/0/2 | 31/9/0/0 | 30/9/0/1 |
| python 40件 | 32/6/0/2 | 33/7/0/0 | 32/7/0/1 |
| rust 40件 | 29/11/0/0 | 32/8/0/0 | 29/11/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F07_EXPLICIT_DATA_FLOW | 3/2/0/1 | 5/1/0/0 | 3/2/0/1 |
| F08_VALUE_TRANSFORMATION | 5/1/0/0 | 6/0/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 |
| S03_VARIANT_EXTENSION | 3/1/0/2 | 4/2/0/0 | 3/2/0/1 |
| S04_BEHAVIOR_EXTENSION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 4/2/0/0 | 4/2/0/0 | 4/2/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| S08_CONSUMER_INTERFACE | 3/2/0/1 | 6/0/0/0 | 3/3/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |

同じ基準での比較で、分類が変わったのは10件です。すべてviolation sampleで、違反を検出する方向へ変わりました。9件は採用した3 rule（F07・S03・S08）の3言語分で、確率差は+0.270〜+0.530です。残る1件は`ts-test-f08-violation`（UNCERTAIN 0.690→WARN 0.730、+0.040）で、後述の揺れ0.090の範囲内です。確率差が0.090を超えたsampleは12件で、すべてF07・S03・S08です。9件は上の違反sampleで、残る3件はS03のclean 3言語分です。clean 3件はPASSのままですが、確率は0.060から0.240〜0.290へ上がりました。

解釈: 同じ基準で見ると、testの差は採用した3 ruleに集まっています。2026-10-16 baselineとの比較で見えたcleanの変化（60→58）とS02の変化は、変更前の`078ec654…`の測定にもすでに表れています。今回の単純化より前の変更で生じた差と考えられます（各版1回の測定です）。一方、S03のclean 3件はPASSの閾値0.3に近づきました。devでも`rs-dev-s03-clean`が3回でPASS 0.280・UNCERTAIN 0.330・PASS 0.300と閾値をまたいでおり、同じ傾向です。testは各版1回だけなので、test上の揺れは測っていません。（後日の訂正）現行版のtestは、その後に手動でもう1回測りました。同じ版の2回で分類が変わったのは4件、対象ruleの確率の差は最大0.070です（「2026-10-17 test splitの手動実行（現行版2回目）」節）。

### 揺れの再推定と、選択に使っていないdevの値（指摘3）

#### 以前の前提

前節では、変更前（`078ec654…`）の同じプロンプトを2回測った最大差0.100を揺れの基準にしました。最終devの値には、24案から採用を決めた試行23の測定値（107/13/0/0）をそのまま使いました。

#### 変更の根拠

現行版（`22ce7a37…`）でdevを2回追加で測りました（以下、追加1・追加2）。試行23と合わせた3回で、120 sampleのIDとcontent hashはすべて一致します。3回の開始時刻は2026-10-16T21:26Z（試行23）、22:38Z（追加1）、22:40Z（追加2）です。

揺れは次の方法で求めました。

1. sampleごとに、対象ruleの確率について3回の最大値と最小値の差を求めます。この値は、3組の対ごとの差の絶対値のうち最大のものと同じです。
2. 120 sampleでの最大値を揺れとします。
3. 浮動小数点の誤差を避けるため、確率を0.001単位の整数に直して計算します。

| 項目 | 値 |
| --- | ---: |
| 揺れ（120 sampleの最大差） | 0.090 |
| 最大差のsample | `ts-dev-s04-violation`（試行23 0.340、追加1 0.430、追加2 0.400） |
| 対ごとの最大差 | 試行23と追加1 0.090、試行23と追加2 0.070、追加1と追加2 0.070 |
| sampleごとの差の平均・中央値 | 0.018・0.010 |
| 差が0のsample | 24/120 |
| 差が0.020以下・0.050以下のsample | 89/120・115/120 |

3回の間で分類が変わったのは次の7件です。差はすべて0.050以下で、閾値の近くにある値でした。正解・UNCERTAIN・見逃しの件数に影響したのは、`py-dev-f06-clean`、`rs-dev-f08-violation`、`rs-dev-s03-clean`の3件です。WARNとBLOCKの間の変化は、どちらも違反の検出なので件数を変えません。

| sample | 試行23 | 追加1 | 追加2 | 差 |
| --- | --- | --- | --- | ---: |
| `ts-dev-s01-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | 0.010 |
| `py-dev-f06-clean` | UNCERTAIN 0.310 | PASS 0.290 | UNCERTAIN 0.310 | 0.020 |
| `py-dev-f06-violation` | BLOCK 0.900 | WARN 0.890 | BLOCK 0.900 | 0.010 |
| `py-dev-s01-violation` | WARN 0.880 | BLOCK 0.900 | WARN 0.890 | 0.020 |
| `rs-dev-f06-violation` | BLOCK 0.900 | BLOCK 0.900 | WARN 0.890 | 0.010 |
| `rs-dev-f08-violation` | WARN 0.700 | UNCERTAIN 0.670 | UNCERTAIN 0.690 | 0.030 |
| `rs-dev-s03-clean` | PASS 0.280 | UNCERTAIN 0.330 | PASS 0.300 | 0.050 |

devの値は次のとおりです。各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。変更前の2回は、前節で比較対象にした保存済みのdevと、その再測定です。試行23は採否の判断に使った値なので、参考として右端の列に置きます。

| 区分 | 変更前 保存済み | 変更前 再測定 | 現行 追加1 | 現行 追加2 | 参考: 現行 試行23 |
| --- | --- | --- | --- | --- | --- |
| 全体120件 | 100/16/0/4 | 100/18/0/2 | 106/14/0/0 | 106/14/0/0 | 107/13/0/0 |
| clean 60件 | 59/1/0/0 | 58/2/0/0 | 57/3/0/0 | 57/3/0/0 | 57/3/0/0 |
| violation 60件 | 41/15/0/4 | 42/16/0/2 | 49/11/0/0 | 49/11/0/0 | 50/10/0/0 |
| typescript 40件 | 34/5/0/1 | 34/5/0/1 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 |
| python 40件 | 34/4/0/2 | 33/6/0/1 | 36/4/0/0 | 35/5/0/0 | 35/5/0/0 |
| rust 40件 | 32/7/0/1 | 33/7/0/0 | 34/6/0/0 | 35/5/0/0 | 36/4/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 5/1/0/0 | 4/2/0/0 | 5/1/0/0 | 4/2/0/0 | 4/2/0/0 |
| F07_EXPLICIT_DATA_FLOW | 3/3/0/0 | 3/3/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F08_VALUE_TRANSFORMATION | 5/1/0/0 | 6/0/0/0 | 5/1/0/0 | 5/1/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S03_VARIANT_EXTENSION | 3/1/0/2 | 3/1/0/2 | 3/3/0/0 | 4/2/0/0 | 4/2/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/2/0/1 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S08_CONSUMER_INTERFACE | 3/2/0/1 | 3/3/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |

#### 現在の判断

- 次の作業の採否判定に使う揺れは0.090です。算出方法は上記の3手順です。（後日の訂正）以前の前提: 揺れは0.090です。判断を変えた根拠: 2026-10-18に、後の版（`3a7a13cd…`）のdevを3回測ると、同じ3手順で0.120でした。現在の判断: 0.090は、この節と次の作業の採否に使った値として残し、過去の採否は判定し直していません。2026-10-18の作業の判定には、大きいほうの0.120を使いました（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。
- 現行版のdevの値は、試行23ではなく追加測定の値で示します。全体は2回とも106/14/0/0なので、範囲も平均も106/14/0/0です。clean 60件は57/3/0/0、violation 60件は49/11/0/0で、これも2回で同じでした。
- 変更前のdevは、2回で100/16/0/4と100/18/0/2です。選択を含まない値どうしで比べると、正解は100から106へ増え、見逃しは2〜4件から0件になりました。
- 試行23は採否の記録として残します。追加測定との差は正解1件で、`rs-dev-f08-violation`が試行23だけWARN 0.700、追加測定ではUNCERTAIN 0.670と0.690でした。

解釈と制限:

- 0.090は3回の測定で観測した最大値です。統計的な信頼区間ではなく、今後の最大変動幅も保証しません。
- 変更前の版の2回で観測した最大差0.100（`rs-dev-f06-clean`、0.520と0.620）は、今回の0.090より大きい値です。版の違う測定を合わせると、観測した最大差は0.100です。0.090を使う判定は、前節の基準より狭い幅を「変化なし」とみなします。
- dev 3回は同じ日の約75分の間に測りました。日をまたいだ揺れや、modelの更新による変化は含みません。
- 前節の24案の採否は0.100で判定したものです。0.090で判定し直した場合の扱いは、次の作業に残します。（後日の訂正）判定し直した結果は「2026-10-17 TASK 5 フォローアップ（プロンプト修正）」節にあります。

### 実APIの使用量と保存した記録

評価ハーネスでproviderへ送ったrequestは、次の3回です。自己監査で送ったrequestは、後の「検証」に記録します。

| 段階 | HTTP requests | 本文bytes | input tokens | output tokens |
| --- | ---: | ---: | ---: | ---: |
| 変更前（`078ec654…`）のtest、1回 | 120 | 2,031,599 | 417,523 | 57,240 |
| 現行版（`22ce7a37…`）のdev、追加1 | 120 | 2,115,428 | 431,892 | 57,240 |
| 現行版のdev、追加2 | 120 | 2,115,428 | 431,892 | 57,240 |
| 合計 | 360 | 6,262,455 | 1,281,307 | 171,720 |

全360応答のprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。retry、failed attempt、unknown usage、ERROR、missingは0件でした。360件すべてが`answered`で、どれもcertificateの独立検証に成功しています（ハーネスは、検証済みのcertificateからだけ`answered`の記録を作ります）。実際のrequest数と本文byte数は、送信なしの`plan`と一致しました。変更前のtestの本文byte数は、`0edf45b`の元のハーネスによる`plan`とも一致しています。Jevは、この作業のユーザー指示に従い、承認を求めずに使いました。`NOULINT_PROVIDER=typesafe`を指定し、Cloudflare（Clef）は使っていません。

実行したコマンドの形は次のとおりです。

```sh
# 0edf45bを展開した一時ディレクトリで実行
NOULINT_PROVIDER=typesafe bun --env-file="<repository>/.env" "scripts/eval-prompt-quality.ts" run --split test --out "<repository>/eval/prompt-quality/results/2026-10-17-jev-measurement-basis-078ec654-test.jsonl"
# 作業ツリーで実行（2回目は出力名の末尾を-2にした）
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "eval/prompt-quality/results/2026-10-17-jev-measurement-basis-22ce7a37-dev-1.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split test "eval/prompt-quality/results/2026-10-17-jev-measurement-basis-078ec654-test.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-17-jev-measurement-basis-22ce7a37-dev-1.jsonl"
```

記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-17-jev-measurement-basis-`のprefixで保存しました。このprefixは既存のファイルと重なりません。

| ファイル（prefixの後） | 内容 |
| --- | --- |
| `078ec654-test.jsonl` | 変更前の質問でのtest（1回） |
| `22ce7a37-dev-1.jsonl`、`22ce7a37-dev-2.jsonl` | 現行版のdevの追加測定 |
| `prompt-identity.json` | 両版のruleごとの質問hash、state hash、3種類のfingerprint |
| `analysis.json` | 揺れの計算（全sampleの差）、devとtestの集計、testの全sample比較 |
| `self-certificate.json`、`self-audit-summary.json`、`self-audit.log`、`self-verify.json` | 自己監査のcertificate、要約、CLI出力、独立検証の出力 |
| `artifacts.json` | 上記ファイルと、読み取りだけに使った既存記録のbyte数とSHA-256 |

保存したのは、正規化した評価結果と監査metadataです。credential、Authorization header、providerのraw responseは保存していません。commit、push、branch作成は行っていません。

### 検証

コードの変更後に、`bun run typecheck`、`bunx --no-install biome check .`、`bun run test`、`bun run build`が成功しました。全テストは635 pass・5 skip・0 fail（640 tests、52 files）です。前節の630 pass（635 tests）から、この作業で追加した5 testの分が増えました。PowerShell／Windows依存の5 skipと、Biomeの`noSkippedTests`警告5件は既存のものです。

作業ツリーの差分に対するNoulintのchange review（Jev）は、providerへ送る前にfail closedしました（exit code 2）。研究記録を含む差分全体と、コード3ファイルだけの差分の両方で、20 obligationすべてが`request-not-admitted`のERRORになりました。certificateは発行されていません。理由は`context-partition-base-exceeds-budget`、`input-byte-budget`、`state-plus-longest-question-budget`です。change reviewでは、どのrequestにも差分全体が入ります。そのため、Jevのcapabilityの上限を超えました。上限は、request入力の48,000 bytesと、stateと最長の質問の合計の24,000 bytes（32,000から安全余裕8,000を引いた値）です。20 requestのどれにもusageの記録はなく、HTTP requestは送っていません。この予算判定は既存の動作で、今回は変えていません。

差分のreviewを使えないため、Noulintの検証にはproject全体の自己監査を使いました。研究記録の本文を確定した後、実際のJev production adapterで次のコマンドを実行しました。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/self-certificate.json" --repo "." --replan
```

自己監査はexit code 0で終了しました。判定は5 ruleがPASS、15 ruleがUNCERTAIN、WARN・BLOCKは0です。UNCERTAINを減らすための修正はしていません。監査完全性とmodel judgmentの精度は区別します。`--details`を指定していないので、詳細評価の質問は送っていません。

certificateを保存した後、研究記録を追記する前に、現行checkoutに対する独立検証と`--replan`を実行しました。結果は`verified`と`planHash reproduced`です。226 source（2,075,729 bytes、切り詰め0件）、20 rule・question・obligation・ContextPlan、136 partition/request、2,720 evaluation、20 aggregationを照合しています。obligation IDの集合は、obligation一覧、planned、ContextPlan、evaluated、evaluation記録、aggregated、aggregation結果、状態の8か所で一致しました。全20件のevaluation/aggregation/certificate状態は`complete`です。136 requestはすべてHTTP 200で成功し、retry、failed attempt、unknown usageは0件です。全2,720 evaluationのprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。

- plan ID: `mece:e14b2cd664f53cf0b76c7c6e3cacb7365f96db49e551c7544f53e21b260d1d56`
- plan hash: `b2bc6258c89215002859ed0ae9ad5b069bcb96ea5ece958cb25fac50a26cb16f`
- snapshot hash: `6abf615ce3b32e1da551e1cce01b9363132a99264a83274c2b9aece5d5ed158a`
- question manifest hash: `cd04a63f79b62b3cee864ad0560f124054fab2bf4ed7f458e8382265fa73cc56`
- certificate hash: `25cc01d2d70f516e4dc564ee76916fea7d3f83327424a844d7d86a7a5db7cc2c`

question manifest hashは前節の自己監査と同じです。srcもHEAD（e622424）から変えていないので、監査で送ったrule質問は前節と同じです。

自己監査のusageは136 request、input 1,050,869 tokens、output 64,872 tokensです。certificateにはrequestの本文byte数が記録されないため、自己監査の本文byte数は求めていません。評価ハーネスの3回と合わせると、この作業の合計は496 request、input 2,332,176 tokens、output 236,592 tokensです。

この自己監査は既存のpartition方式です。検出された874の依存関係のうち721はpartitionをまたぎ、同じ評価には一緒に入りません。今回確認したのは、source byte coverageと、実行・集約・certificateの整合性です。その721の関係を同時に評価したかどうかは未検証です。

自己監査と独立検証が終わった後に、次のものを研究記録へ追記しました。この節の要約の検証の項目、保存した記録の表の自己監査の行、この「検証」、次の「残る制約と未検証事項」です。Git ignore対象の`artifacts.json`も、その後に作りました。したがって、上のsnapshot hashは追記の直前の監査対象を表します。監査の後に、実装・テスト・プロンプトは変えていません。

### 残る制約と未検証事項

- change用の質問と詳細評価の質問の判定精度は、測っていません。新しいfingerprintで識別できるのは、質問の版だけです。自己監査も`--details`なしのproject reviewなので、詳細評価の質問は送っていません。
- 揺れ0.090は、現行版のdev 3回（同じ日の約75分）から求めた最大差です。testの揺れは測っていません。testの比較は、各版1回の測定です。（後日の訂正）現行版のtestは2回になり、2回の差は最大0.070でした。変更前の`078ec654…`と2026-10-16 baselineのtestは、各1回のままです（「2026-10-17 test splitの手動実行（現行版2回目）」節）。（後日の訂正）以前の前提: devの揺れは0.090です。判断を変えた根拠: 後の版（`3a7a13cd…`）のdev 3回では0.120でした。現在の判断: 0.090と並べて0.120を記録し、2026-10-18の作業の判定には0.120を使いました（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。
- 前節の24案の採否を0.090で判定し直す作業は、次の作業に残します。（後日の訂正）この作業は「2026-10-17 TASK 5 フォローアップ（プロンプト修正）」節で行いました。
- 変更前のtestは、`0edf45b`を展開したものに、この作業のハーネス2ファイルを入れて測りました。確認したのは、`promptFingerprint`が`078ec654…`であることと、送信なしの`plan`の本文byte数が元のハーネスと一致することです。
- partitionを使う場合の評価方針の文、`staged`レビューのtaskに入る名前、候補位置の作り方は、どのfingerprintにも含まれません。これらが変わっても、記録のfingerprintは変わりません。
- Jevでは、作業ツリーの差分に対するchange reviewが、予算判定によって送信前にERRORになります。このため、この作業の差分はchange reviewで評価していません。
- 自己監査で、partitionをまたぐ721の依存関係を同時に評価したかどうかは未検証です。

## 2026-10-17 test splitの手動実行（現行版2回目）

### 目的と回数

ユーザーが、現行版のtestを手動で1回実行しました（120 sample、120 request）。目的は、記録済みの結果を手元で再現できるかの確認です。プロンプトの調整には使っていません。この結果を見た後も、プロンプトは変更していません。

現行版（`22ce7a37…`）のtestは、「test splitの最終確認（1回のみ）」節の1回（`2026-10-17-jev-simplification-test-final.jsonl`）と合わせて2回になりました。`eval/prompt-quality/results/`にあるtestの記録は、版を問わず4回です（2026-10-16の`8ae4df74…`、2026-10-17の`22ce7a37…`、`078ec654…`、今回の`22ce7a37…`）。

### 実行条件

- 日時: 2026-10-17 08:18（JST、runId `2026-10-16T23:18:07.301Z`）
- commit: `3624735`（fix(eval): strengthen prompt measurement provenance）
- provider/model: `NOULINT_PROVIDER=typesafe`、全120応答の報告modelは`jev-1.13.0`
- prompt fingerprint: project `22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d`、change `dc8d98dc3fc4af8c80a9ced33830e761c3320356a13e4603ba440bd8b1cd2148`、detail `654ecb0737ad9e6afbb74062903132bbbde07507b82fd9ac12fc1a37836510cb`。3種類とも前回の現行版testと同じです。
- HTTP requests: 120（送信なしの`plan`の120と一致）
- 本文bytes: 2,107,439（`plan`と一致）
- usage: input 429,643 tokens、output 57,240 tokens
- ERROR、missing、retry、failed attemptは0件です。120件すべてが`answered`です。

```sh
bun --no-env-file scripts/eval-prompt-quality.ts plan --split test
NOULINT_PROVIDER=typesafe bun --env-file=".env" scripts/eval-prompt-quality.ts run --split test --out "eval/prompt-quality/results/2026-10-17-jev-manual-test.jsonl"
bun --no-env-file scripts/eval-prompt-quality.ts summarize --split test "eval/prompt-quality/results/2026-10-17-jev-manual-test.jsonl"
```

記録ファイルは`eval/prompt-quality/results/2026-10-17-jev-manual-test.jsonl`（200,232 bytes、SHA-256 `b0295990a030233fec79a636a18bba9ba5d7085216c055a53c7d13b338d25dd5`）です。

### 集計結果

各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。

| 区分 | 現行 `22ce7a37…` 1回目 | 現行 `22ce7a37…` 2回目（今回） |
| --- | --- | --- |
| 全体120件 | 96/24/0/0 | 97/23/0/0 |
| clean 60件 | 58/2/0/0 | 57/3/0/0 |
| violation 60件 | 38/22/0/0 | 40/20/0/0 |
| typescript 40件 | 31/9/0/0 | 33/7/0/0 |
| python 40件 | 33/7/0/0 | 32/8/0/0 |
| rust 40件 | 32/8/0/0 | 32/8/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 4/2/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 6/0/0/0 | 6/0/0/0 |
| F07_EXPLICIT_DATA_FLOW | 5/1/0/0 | 5/1/0/0 |
| F08_VALUE_TRANSFORMATION | 6/0/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 3/3/0/0 | 3/3/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 3/3/0/0 | 4/2/0/0 |
| S03_VARIANT_EXTENSION | 4/2/0/0 | 3/3/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/3/0/0 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 4/2/0/0 | 4/2/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 3/3/0/0 | 3/3/0/0 |
| S08_CONSUMER_INTERFACE | 6/0/0/0 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 5/1/0/0 | 5/1/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 |

### 1回目との差

分類が変わったのは4件です。

| sample | 1回目 | 2回目 |
| --- | --- | --- |
| `ts-test-f02-violation` | UNCERTAIN 0.640 | WARN 0.700 |
| `ts-test-s02-violation` | UNCERTAIN 0.680 | WARN 0.700 |
| `py-test-f05-violation` | WARN 0.890 | BLOCK 0.900 |
| `py-test-s03-clean` | PASS 0.290 | UNCERTAIN 0.310 |

`py-test-f05-violation`はどちらも正解です。対象ruleの確率の差は、全120 sampleで最大0.070（`rs-test-s08-violation`、`rs-test-s05-violation`）でした。dev 3回から求めた揺れ0.090を超えたsampleはありません。

解釈: 同じ版の2回の差は、閾値の近くにあるsampleの分類の入れ替わりにとどまっています。`py-test-s03-clean`の変化は、前節で述べたS03のcleanがPASSの閾値0.3に近づいた傾向と同じです。testの揺れは、この2回の比較だけからの値です。

## 2026-10-17 TASK 5 フォローアップ（プロンプト修正）

TASK 5の後のレビューで、2つの指摘を受けました。指摘2は、cleanのUNCERTAINが増えたのに、採用条件が誤検出と見逃しだけを見ていた点です。指摘4は、不採用の17 ruleに主観語が残っている点と、共通方針に残るS03向けの文が新しいS03のcriteriaと重なる点です。この節では、採用条件を加えてTASK 5の24案を判定し直し、評価プロンプトを修正した結果を記録します。

比較の起点は現行版（`22ce7a37…`）です。devの値には、前節の追加測定2回（どちらも106/14/0/0）を使いました。閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter、評価データセット、`.noulint.json`、Git ignore設定は変更していません。関数型10 rule・SOLID 10 ruleの構成も、rule IDと順序も変えていません。

- 指摘2: 採用条件に条件3（cleanのUNCERTAINが比較対象より増えない）を加えました。TASK 5の24案は、保存済みの記録だけで判定し直しました。判定が変わったのは試行23（S03の第2案）だけで、採用から不採用になりました。条件に反したsampleは`py-dev-s03-clean`（PASS 0.060→UNCERTAIN 0.380）です。採用済みのF07とS08は3条件を満たします。
- 指摘2・4: 共通方針から有限mappingの文を外し、S03のcriteriaに統合しました（試行1）。現行版のdev 2回のどちらと比べても3条件を満たしたので、採用しました。devのS03のclean 3件はすべてPASSになりました。
- 指摘4: 17 ruleの主観語を確認しました。11 ruleで置き換え案を作り、1案ずつ測りました。採用したのはF06の1案だけです。残る10案は不採用とし、文面を戻しました。10案のうち7案は、比較対象で対象ruleがすでに6/0/0/0だったため、条件1を満たし得ませんでした。主観語がない4 ruleと、主観語がruleの意味を表す2 ruleには、案を作っていません。
- 最終版（project fingerprint `3a7a13cd…`）のdevは、2回で107/13/0/0と109/11/0/0でした。現行版の追加測定は2回とも106/14/0/0です。cleanは2回とも59/1/0/0でした（現行版は57/3/0/0）。
- 最終版のtest（1回）は100/20/0/0でした。同じ基準の変更前（`078ec654…`）は89/27/0/4、現行版の2回は96/24/0/0と97/23/0/0です。testのcleanは58/2/0/0で、変更前・現行版1回目と同じ件数です。
- 共通方針から外した文は、open/closed違反一般についての文で、S04にも当てはまっていました。外した後、S04の確率が全体に上がりました。testでは`rs-test-s04-clean`がUNCERTAIN 0.310になりました。この分析はtestの後に行ったため、プロンプトは変えていません（「S04の確率の変化（testの後に確認）」）。（後日の訂正）以前の前提: S04の変化は共通方針の文の削除によるものと推定しましたが、切り分けていませんでした。判断を変えた根拠: S03のcriteriaを残したままこの文だけを戻すと、S04の分布が変更前に近い値に戻りました。現在の判断: 原因は共通方針の文の削除と特定しました。文を戻す案とS04のcriteria案は、どちらも採用条件を満たさず、プロンプトは変えていません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。（後日の訂正）以前の前提: S04のcriteria案は採用条件を満たさないとしていました。判断を変えた根拠: 回帰を元に戻す変更には、条件1の代わりに条件1Rを使うことにしました。devをさらに2回測り、3回の測定と比較対象3回の9組で判定すると、9組すべてで条件1R・2〜5を満たしました。現在の判断: S04のcriteria案を採用しました。共通方針の文は戻していません（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 試行1の採用は、揺れの幅0.090に依存しています。0.100以上で数え直すと、現行版の追加2との比較で条件1を満たしません。最終版のdev 3回の最大差は0.110でした。（後日の訂正）以前の前提: 揺れは0.090です。判断を変えた根拠: 最終版のdevを3回測り直すと、揺れは0.120でした。0.120では、現行版3回と変更前2回の6組のうち2組で条件1を満たしません。現在の判断: 2-Aの効果は「効果未確認」とします。2-AはS04の原因と特定されましたが、戻す案もS04のcriteria案も採用条件を満たさなかったため、2-Aは残っています。過去の採否は判定し直していません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。（後日の訂正）以前の前提: 戻す案もS04のcriteria案も、採用条件を満たさないとしていました。判断を変えた根拠: S04のcriteria案を、条件1Rと条件2〜5で、devの9組について判定し直しました。現在の判断: S04のcriteria案を採用しました。2-A自体は戻しておらず、「効果未確認」のままです（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 評価ハーネスの全1,800応答で、報告modelは`jev-1.13.0`でした。
- typecheck、Biome、全テスト、buildは成功しました。Noulintの自己監査（Jev）はexit code 0で終わり、certificateの独立検証は`verified`、`--replan`は`planHash reproduced`でした。自己監査の判定はPASS 3、UNCERTAIN 16、WARN 1（F06）です。作業ツリーの差分に対するchange reviewは、Jevの予算判定により送信前にERRORになりました。（後日の訂正）以前の前提: F06のWARNの原因は切り分けていませんでした。判断を変えた根拠: F06の文面だけを変更前に戻した自己監査ではF06がUNCERTAIN 0.640、同じ日の現行版の文面ではWARN 0.840で、指摘に当たる処理はコード上で確認できませんでした。現在の判断: このWARNは、F06の文面に起因すると判定しました。F06の文面の修正案は採用条件を満たさず、文面とコードは変えていません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。（後日の訂正）以前の前提: F06の文面を変えておらず、自己監査のF06のWARNは残っていました。判断を変えた根拠: F06にcriteriaを加える案（案B）が、devの3回で条件1〜6を満たしました（devのF06の12件は3回とも10/2/0/0、testは2回とも12/0/0/0）。案Bの版の自己監査では、F06はUNCERTAIN 0.570で、WARNを決めていたpartition（同じ内容、state hash `ea8908d6…`）は0.500でした。現在の判断: 案Bを採用しました。採否はdevの測定だけで判定し、自己監査の結果は判定に使っていません（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。

### 採用条件の追加と24案の再判定（指摘2）

#### 以前の前提

TASK 5の採用条件は次の2つでした。どちらも、確率差0.100以内のsampleを「変化なし」として数えます。

1. 対象ruleの正解が増える、または正解が同じでUNCERTAINが減る。
2. dev全体で、誤検出と見逃しが比較対象より増えない。

cleanのUNCERTAINは、条件に入っていませんでした。そのため、S03の第2案（試行23）は採用されました。この案では、devのcleanが59/1/0/0から57/3/0/0に変わり、`py-dev-s03-clean`もPASS 0.060からUNCERTAIN 0.380に上がっていました。

#### 判断を変えた根拠

2つの条件に、次の条件3を加えました。

3. 確率差が揺れの範囲内のsampleを変化なしとして数えたとき、cleanのUNCERTAINが比較対象より増えない。

揺れの範囲は、3条件とも前節で求めた0.090です。条件3の「clean」はdev全体のclean 60件を指します。対象ruleのclean 3件だけで数えても、24案の判定は同じでした。

TASK 5の24案は、保存済みの測定記録だけで判定し直しました。再測定はしていません。比較対象は、TASK 5で各案を判定したときと同じ記録です（`2026-10-17-jev-simplification-sequence.json`の`referencePath`）。

まず揺れ0.100と2条件で計算し、24案すべてでTASK 5の集計値（実測、判定用、比較対象）と採否が再現されることを確かめました。そのうえで、0.090と3条件で判定しました。確率は0.001単位の整数に直して比べています。

各セルは正解/UNCERTAIN/誤検出/見逃しの件数です。「判定用」は、確率差0.090以内のsampleを比較対象と同じ評価として数え直した値です。条件の列は、条件1・2・3を満たすものを○、満たさないものを×で示します。

| 試行 | rule | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | 条件1・2・3 | TASK 5の採否 → 再判定 |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | S03 | 3/1/0/2 → 3/1/0/2 → 3/1/0/2 | 100/16/0/4 → 99/18/0/3 → 99/17/0/4 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 2 | S04 | 3/2/0/1 → 3/3/0/0 → 3/3/0/0 | 100/16/0/4 → 100/17/0/3 → 100/17/0/3 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 3 | S08 | 3/2/0/1 → 6/0/0/0 → 6/0/0/0 | 100/16/0/4 → 102/17/0/1 → 103/14/0/3 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ○・○・○ | 採用 → 採用 |
| 4 | F02 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 102/17/0/1 → 103/16/0/1 → 102/17/0/1 | 58/2/0/0 → 59/1/0/0 → 58/2/0/0 | ×・○・○ | 不採用 → 不採用 |
| 5 | F07 | 3/3/0/0 → 6/0/0/0 → 6/0/0/0 | 102/17/0/1 → 106/12/0/2 → 105/14/0/1 | 58/2/0/0 → 59/1/0/0 → 58/2/0/0 | ○・○・○ | 採用 → 採用 |
| 6 | F09 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 7 | F06 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 8 | F08 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 106/12/0/2 → 105/14/0/1 → 106/12/0/2 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 9 | F01 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 107/10/0/3 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 10 | F03 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 104/14/0/2 → 105/13/0/2 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 11 | F04 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 105/14/0/1 → 106/12/0/2 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 12 | F05 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/11/0/3 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 13 | F10 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/11/0/3 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 14 | S01 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 105/14/0/1 → 106/12/0/2 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 15 | S02 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 16 | S05 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/12/0/2 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 17 | S06 | 6/0/0/0 → 2/4/0/0 → 2/4/0/0 | 106/12/0/2 → 102/16/0/2 → 102/16/0/2 | 59/1/0/0 → 55/5/0/0 → 56/4/0/0 | ×・○・× | 不採用 → 不採用 |
| 18 | S07 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 107/10/0/3 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 19 | S09 | 6/0/0/0 → 4/2/0/0 → 4/2/0/0 | 106/12/0/2 → 104/14/0/2 → 104/14/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 20 | S10 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 106/12/0/2 → 106/13/0/1 → 106/12/0/2 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 21 | F02 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 106/12/0/2 → 105/13/0/2 → 106/12/0/2 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 22 | F09 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 106/12/0/2 → 105/13/0/2 → 106/12/0/2 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | ×・○・○ | 不採用 → 不採用 |
| 23 | S03 | 3/1/0/2 → 4/2/0/0 → 4/2/0/0 | 106/12/0/2 → 107/13/0/0 → 107/13/0/0 | 59/1/0/0 → 57/3/0/0 → 58/2/0/0 | ○・○・× | 採用 → 不採用 |
| 24 | S04 | 3/3/0/0 → 3/2/0/1 → 3/2/0/1 | 107/13/0/0 → 105/14/0/1 → 107/12/0/1 | 57/3/0/0 → 56/4/0/0 → 57/3/0/0 | ○・×・○ | 不採用 → 不採用 |

判定が変わったのは試行23（S03の第2案）だけです。条件3を満たさず、採用から不採用に変わりました。ほかの23案の判定は変わりません。揺れの幅を0.100から0.090に変えたことで判定用の値が変わったのは、試行1の全体（100/16/0/4→99/17/0/4）だけです。試行1の採否は変わりません。参考として、揺れの幅を0.100と0.110にしても計算しました。どちらの幅でも、3条件を満たすのは試行3と試行5だけです。

試行23で条件3に反したsampleは`py-dev-s03-clean`です。比較対象ではPASS 0.060でしたが、UNCERTAIN 0.380に上がりました（+0.320）。`ts-dev-s03-clean`（0.050→0.290、+0.240）と`rs-dev-s03-clean`（0.050→0.280、+0.230）も揺れを超えて上がりましたが、PASSのままなので件数は変わりません。試行17（S06の第1案）も条件3に反します（`ts-dev-s06-clean`、`py-dev-s06-clean`、`rs-dev-s06-clean`）が、TASK 5でも不採用でした。

#### 現在の判断

- 採用済みのF07（試行5）とS08（試行3）は、3条件をすべて満たします。この2 ruleの文面は変えません。
- 採用済みのS03（試行23）は、条件3を満たしません。現行版にはこのS03の文面が入っているため、次項以降でS03を扱いました。
- この節で作った案は、1案ずつdev全120件で測り、3条件で採否を決めました。採用した案の測定を次の比較対象にしました。不採用の案は、採用済みのファイルへ正確に戻しました。

### S03のcleanの確率が上がった原因（指摘2）

S03の文面は、次の3版を測っています。いずれもproject用の文面です。

| 版 | instructions | criteria（ruleごとの部分） | 共通方針の有限mappingの文 |
| --- | --- | --- | --- |
| 元の版（`078ec654…`、`49911298…`） | `create or expand conditional branches, type checks, multi-way branches such as switch, match, or case constructs, or equivalent dispatch logic over an open-ended family that must repeatedly be modified whenever another variant of the same concept is introduced? Do not count a finite protocol, CLI grammar, status mapping, or input-state distinction.` | なし | あり |
| TASK 5の第2案（試行23、現行版`22ce7a37…`） | `encode variant-specific behavior in existing conditional dispatch?` | YES: `The code enumerates concrete variants in conditionals, type checks, or equivalent dispatch for a concept that permits additional variants. Supporting a new variant requires editing that existing logic.` NO: `The concept is closed, such as a finite protocol, CLI grammar, status set, or input-state mapping, or adding a variant does not require edits to existing dispatch logic.` | あり |
| この節の案2-A（後述の試行1） | 第2案と同じ | 後述 | なし |

共通方針の有限mappingの文は、`Finite exhaustive mappings for statuses, protocols, release targets, or CLI grammar are not open/closed violations merely because adding a variant updates the mapping; require evidence of an open-ended family with scattered stable-consumer changes.`です（変更前の`src/review/state.ts:34`）。

devのS03の確率は次のとおりです。右の2列は、S03以外のruleの114 sampleでのS03の確率です。これらのsampleはS03について採点していないため、誤検出とは数えません。文面がS03以外のコードにどの程度反応するかを見るために使います。

| 測定 | ts clean | py clean | rs clean | ts violation | py violation | rs violation | S03以外の平均 | S03以外で0.3超 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 元の版、保存済み（`078ec654…`） | 0.050 | 0.050 | 0.050 | 0.240 | 0.260 | 0.450 | 0.060 | 0/114 |
| 元の版、再測定（`078ec654…`） | 0.050 | 0.060 | 0.050 | 0.210 | 0.290 | 0.410 | 0.060 | 0/114 |
| 試行23の比較対象（試行5、`49911298…`） | 0.050 | 0.060 | 0.050 | 0.230 | 0.290 | 0.410 | 0.061 | 0/114 |
| 第2案、試行23（`22ce7a37…`） | 0.290 | 0.380 | 0.280 | 0.620 | 0.760 | 0.770 | 0.160 | 17/114 |
| 第2案、追加1（`22ce7a37…`） | 0.290 | 0.370 | 0.330 | 0.660 | 0.750 | 0.780 | 0.159 | 16/114 |
| 第2案、追加2（`22ce7a37…`） | 0.290 | 0.350 | 0.300 | 0.650 | 0.720 | 0.790 | 0.160 | 18/114 |

事実:

- 第2案では、S03のclean 3件が+0.230〜+0.320、violation 3件が+0.360〜+0.470上がりました。cleanだけが上がったのではなく、S03の確率が全体に上がっています。
- S03以外のsampleでも、S03の確率の平均は0.061から0.160に上がりました。0.3を超えるsampleは、0件から16〜18件になりました。最大は`rs-dev-f09-clean`の0.110→0.710（試行23）です。
- S03のcleanは、閉じた4つの注文状態を表示名に写すmappingと、状態を使う2つの判定関数です。dev manifestの`boundary`は`finite-status-mapping`です。

原因の解釈（criteriaの文面と上の確率からの推定です。文面の一部だけを変えて切り分ける測定はしていません）:

1. 第2案のinstructionsは、「既存の条件分岐のdispatchにvariant別の振る舞いを書いているか」だけを問います。open-ended familyという条件と有限mappingの除外は、criteriaに移りました。cleanの状態mappingも、文字どおりにはこのinstructionsに当てはまります。S03以外のsampleでも確率が上がったことは、この文面が条件分岐を含むコード全般に反応しやすくなったことと合います。
2. YES側の`a concept that permits additional variants`は、有限の状態集合を除外しません。状態集合にも後から状態を加えられ、そのときはmappingの編集が必要になるためです。cleanはYES側の`Supporting a new variant requires editing that existing logic`も満たします。一方で、NO側は`status set`を閉じた概念の例に挙げています。cleanはYES側とNO側の両方に部分的に当てはまります。0.28〜0.38という中間の確率は、このことと合います。
3. 共通方針の文は、「open-ended familyで、安定したconsumerの変更が散らばる」ことを求めます。第2案のcriteriaは、既存dispatchの編集だけを求めます。dispatchが1か所だけのコードでは、2つの基準の結論が食い違うことがあります。

### 有限mappingの文をS03のcriteriaに統合する案（試行1、指摘2・4）

#### 以前の前提

TASK 5では共通の`evaluation_policy`を変えず、S03の境界をcriteriaに移しました。その結果、S03の境界は2か所に書かれていました。

- 共通方針（`src/review/state.ts`）: 有限mappingはopen/closed違反ではない。open-ended familyで、安定したconsumerの変更が散らばることを求める。
- S03のcriteria: 既存dispatchの編集が必要なら違反。

この作業では指摘4に従い、共通方針のこの文をS03専用の文として扱いました。

#### 判断を変えた根拠

共通方針からこの文を外し、S03のcriteriaに統合する案2-Aを作りました。instructionsは変えていません。境界は、YES側とNO側で同じ1つの基準にしました。

- YES: open-ended familyの具体的なvariantを、条件分岐などで列挙している。variantを追加すると、既存dispatchの編集が必要になる。
- NO: 既存dispatchの編集が不要である。または、有限集合に対する網羅的なmappingである。有限mappingは、要素を追加するときにmappingを更新するとしても、open-ended familyではない。

前項の原因2に合わせ、YES側の`a concept that permits additional variants`を`an open-ended family`に置き換えました。共通方針の`release targets`は、NO側の例に移しました。共通方針の`scattered stable-consumer changes`は統合していません。指定された境界（有限mappingは対象外、既存dispatchの編集が必要）とは別の、2つ目の基準になるためです。

| 項目 | 変更前（`22ce7a37…`） | 2-A |
| --- | --- | --- |
| 共通方針の有限mappingの文 | あり | 削除 |
| criteria YES | `The code enumerates concrete variants in conditionals, type checks, or equivalent dispatch for a concept that permits additional variants. Supporting a new variant requires editing that existing logic.` | `The code enumerates concrete variants of an open-ended family in conditionals, type checks, or equivalent dispatch, so supporting another variant requires editing that existing dispatch logic.` |
| criteria NO | `The concept is closed, such as a finite protocol, CLI grammar, status set, or input-state mapping, or adding a variant does not require edits to existing dispatch logic.` | `Supporting another variant requires no edits to existing dispatch logic, or the dispatch is an exhaustive mapping over a finite set such as a protocol, CLI grammar, status set, release targets, or input-state distinction; such a mapping is not an open-ended family even when adding a member updates it.` |

criteriaは、change用とproject用で共通です。送信前のJSONを比べ、次の2点を確認しました。

- change用・project用・両modeの詳細評価で、変わった質問はS03だけである。
- stateの差は、共通方針の1文の削除だけである。

共通方針は全ruleの評価に入るため、dev全120件で判断しました。

比較対象は、現行版の追加測定2回（追加1・追加2）です。2回それぞれに対して3条件を判定し、両方で満たす場合だけ採用としました。

| 比較対象 | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | 条件1・2・3 |
| --- | --- | --- | --- | --- |
| 追加1 | 3/3/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 107/13/0/0 → 108/12/0/0 | 57/3/0/0 → 58/2/0/0 → 59/1/0/0 | ○・○・○ |
| 追加2 | 4/2/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 107/13/0/0 → 107/13/0/0 | 57/3/0/0 → 58/2/0/0 → 58/2/0/0 | ○・○・○ |

S03のsampleの確率は次のとおりです。

| sample | 追加1 | 追加2 | 2-A |
| --- | --- | --- | --- |
| `ts-dev-s03-clean` | PASS 0.290 | PASS 0.290 | PASS 0.180 |
| `py-dev-s03-clean` | UNCERTAIN 0.370 | UNCERTAIN 0.350 | PASS 0.250 |
| `rs-dev-s03-clean` | UNCERTAIN 0.330 | PASS 0.300 | PASS 0.160 |
| `ts-dev-s03-violation` | UNCERTAIN 0.660 | UNCERTAIN 0.650 | UNCERTAIN 0.620 |
| `py-dev-s03-violation` | WARN 0.750 | WARN 0.720 | WARN 0.710 |
| `rs-dev-s03-violation` | WARN 0.780 | WARN 0.790 | WARN 0.830 |

S03以外の114 sampleでのS03の確率は、平均が0.159・0.160から0.134に下がりました。0.3を超えるsampleは、16・18件から14件になりました。ただし、元の版（0.060、0件）よりは高いままです。

揺れの0.090を超えて変わったのは、S03のclean 3件と、S04のviolation 3件です。S04のviolationは`ts-dev-s04-violation`が0.430・0.400→0.670、`py-dev-s04-violation`が0.310・0.370→0.540、`rs-dev-s04-violation`が0.470・0.450→0.660で、3件ともUNCERTAINのままです。追加1との比較では、`rs-dev-s06-violation`（WARN 0.810→0.700）も揺れを超えましたが、WARNのままです。

#### 現在の判断

2-Aを採用しました（project fingerprint `4ebdd281a38c387c876b83e3b0fe683f0b117e0449ef208e0478b7957d18a8f0`、change `08e1a0838ac9334ccf82ebdce077de85db37bd4b4cb2188f2b0fba78651e07c3`、detail `524dac85bba6520cc3b3e7d70bf9297bae316ace1ef0dd610f699b18a54749a9`）。この測定を、次の試行の比較対象にしました。

- devのS03のclean 3件は、すべてPASSになりました。cleanのUNCERTAINは3件から2件に減りました。残る2件は、F06のcleanです（`py-dev-f06-clean` 0.320、`rs-dev-f06-clean` 0.570）。
- S03の境界は、S03のcriteriaだけに書かれています。共通方針と食い違う基準は残っていません。
- 解釈: S03以外のsampleでのS03の確率は、元の版より高いままです。前項の原因1（instructionsが条件分岐全般に当てはまる）を、この案では変えていないためと考えられます。instructionsの変更は、今回の範囲に含めていません。
- `py-dev-s03-violation`の0.710は、WARNの閾値0.7に近い値です。
- 共通方針の文を外したので、`test/review-request-payload.test.ts`の`sharedPolicy`からも同じ1文を削除しました。このtestは、方針の全文を期待値に持っています。
- 採否を決めた時点では、外した文がS04にも当てはまることを考えていませんでした。S04のviolation 3件が上がったことは上に記録しましたが、S04の件数は変わっていません。S04への影響は、後述の「S04の確率の変化（testの後に確認）」にまとめました。
- この採用は、揺れの幅0.090に依存しています（「測定結果の解釈と制限」）。（後日の訂正）以前の前提: 揺れは0.090です。判断を変えた根拠: 揺れを0.120として現行版の3回と変更前の2回を比べると、6組のうち2組で条件1を満たしません。現在の判断: 2-Aの効果は「効果未確認」とし、採用は判定し直していません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。

### 主観語の置き換え（指摘4）

#### 以前の前提

TASK 5の不採用案（`candidates-initial.json`、`candidates-v2.json`）は、3つの変更を同時に行っていました。instructionsの書き換え、境界のcriteriaへの移動、主観語の置き換えです。24案のどれもが、instructionsを書き直し、ruleごとのYES/NOのcriteriaを加えたものでした。不採用になった17 ruleには、`reasonably`、`unnecessarily`、`appropriate`、`meaningful`、`difficult`などが残っていました。

#### 判断を変えた根拠

S03の採否を決めた後に、17 ruleの文面を1語ずつ確認しました。今回は主観語の置き換えだけに限りました。質問の構造（1つのinstructions、criteriaの有無、文の順序、除外文）は変えていません。置き換えた語句は、change用とproject用の同じ行で同じにしました。

今回の案は、元のinstructionsの文と除外文を残し、該当語句だけを置き換えたものです。criteriaは加えていないので、TASK 5の不採用案と同じ変更ではありません。ただし、置き換え後の語句には、TASK 5の案のinstructionsに近い表現もあります（例: F06の第1案の`acquire nondeterministic inputs internally`）。

| rule | 確認した語句 | 対応 | 理由 |
| --- | --- | --- | --- |
| F01 | `not reasonably necessary` | 置き換え案 | 共有が必要かどうかを、値を明示的に渡せるかで表しました。 |
| F02 | `narrowest`、`reasonably required` | 置き換え案 | 状態を読み書きする関数・objectの外へ出るかで表しました。 |
| F03 | `unnecessarily`、`could reasonably remain independent` | 置き換え案 | 計算の結果が引数で渡せる値だけで決まるかで表しました。 |
| F04 | `hidden`、`surprising`、`difficult to identify`、`difficult to control` | 置き換え案 | 名前と宣言されたsignatureが副作用を示すか、呼び出し側が有効化・無効化・置き換えできるかで表しました。 |
| F05 | `hidden`、`implicit` | 案なし | 主観語はありません。`hidden`と`implicit`は、同じ文の`instead of making that dependency explicit`で定義されています。 |
| F06 | `could reasonably be supplied explicitly` | 置き換え案 | logicが自分で読むか、parameterや注入された依存として受け取るかで表しました。 |
| F08 | `would reasonably provide clearer and simpler data flow` | 維持 | より明瞭で単純なdata flowという便益が、このruleの意味そのものです。局所的なaccumulatorなどの境界は、共通方針の別の文が定めています。 |
| F09 | `meaningful`、`monolithic`（置き換え）、`coherent`、`would reasonably improve clarity, testability, or reuse`（維持） | 置き換え案 | `meaningful`と`monolithic`は、入出力の値が異なる複数の変換と、1つの手続きで表しました。合成の便益と、責務の範囲を示す`coherent`は、ruleの意味として残しました。 |
| F10 | `could reasonably be represented explicitly`（置き換え）、`expected and recoverable`（維持） | 置き換え案 | 失敗を確認・回復する呼び出し側が、戻り値やその宣言された型から失敗を読めるかで表しました。予期された回復可能な失敗という対象は、ruleの意味として残しました。 |
| S01 | `closely related operations over the same concern` | 維持 | 同じ関心事への凝集は、単一責任の原則の意味そのものです。「同じdataを読み書きする」などの代理条件にすると、同じdataを読む無関係な責務の集まりを凝集とみなすおそれがあります。 |
| S02 | なし | 案なし | `distinct responsibilities`は`different reasons to change`で定義されています。 |
| S04 | `appropriate`、`could reasonably allow`（置き換え）、`established`、`stable`（維持） | 置き換え案 | 実装をparameterやinterface・trait・protocolなどの抽象を通して渡せば変更せずに追加できるかで表しました。既存の振る舞いと安定したconsumerは、開放閉鎖の原則で修正しない対象を表すため残しました。 |
| S05 | なし | 案なし | 主観語はありません。 |
| S06 | なし | 案なし | 主観語はありません。 |
| S07 | `reasonable` | 置き換え案 | 抽象のdocumentation、宣言された契約、操作名が定める期待として表しました。 |
| S09 | `irrelevant`、`meaningless`、`inappropriate` | 置き換え案 | 抽象の契約どおりに実行できず、拒否・未実装・仮の結果しか返せないかで表しました。 |
| S10 | `appropriate`、`reasonably`、`meaningful` | 置き換え案 | 抽象へ依存すればpolicyを編集せずに別の実装を使えるかで表しました。 |

主観語がない4 rule（F05・S02・S05・S06）には、案を作っていません。ruleの意味そのものを表す語だけが残る2 rule（F08・S01）も同様です。残る11 ruleで、1案ずつ作りました。

#### 各案の文面

置き換えた語句は、change用とproject用で同じです。change用の文は、主語が`the supplied change`になる点だけが異なります。

| 試行 | rule | 置き換え前 | 置き換え後 |
| ---: | --- | --- | --- |
| 2 | F02 | `beyond the narrowest scope reasonably required for the operation?` | `beyond the function or object that reads and updates it?` |
| 3 | F06 | `non-deterministic input that could reasonably be supplied explicitly?` | `non-deterministic input that it reads itself instead of receiving it as a parameter or injected dependency?` |
| 4 | F09 | `couple multiple meaningful data transformations into a monolithic procedure where` | `couple multiple data transformations with different input and output values into one procedure where` |
| 5 | S04 | `core logic where an appropriate extension boundary could reasonably allow the new behavior to be added without those modifications?` | `core logic where passing the implementation through a parameter or an abstraction such as an interface, trait, or protocol would allow the new behavior to be added without those modifications?` |
| 6 | F01 | `or execution contexts when that sharing is not reasonably necessary?` | `or execution contexts when those parts could pass the values explicitly instead of sharing one mutable instance?` |
| 7 | F03 | `unnecessarily mix` … `mutation with computation that could reasonably remain independent of those effects?` | `mix` … `mutation with computation whose result depends only on values that could be passed to it as arguments?` |
| 8 | F04 | `in locations where those effects are hidden, surprising, difficult to identify, or difficult to control from the calling code?` | `in locations where the operation's name and declared signature do not indicate those effects, or where the calling code cannot enable, disable, or replace them?` |
| 9 | F10 | `where the failure could reasonably be represented explicitly in the return value or its declared type?` | `when callers that check for or recover from the failure could instead read it from the return value or its declared type?` |
| 10 | S07 | `invariants or reasonable behavioral expectations established by the abstraction it implements?` | `invariants or behavioral expectations established by the documentation, declared contract, or operation names of the abstraction it implements?` |
| 11 | S09 | `other capabilities, that are irrelevant, unsupported, meaningless, or inappropriate for that implementation?` | `other capabilities, that it cannot perform consistently with that abstraction's contract, so it can only reject them, leave them unimplemented, or return placeholder results?` |
| 12 | S10 | `that policy, where introducing or using an appropriate abstraction would reasonably reduce meaningful structural coupling?` | `that policy, where depending on an abstraction instead would let the policy use another implementation without editing the policy?` |

各案では、送信前のJSONを採用済みの版と比べ、次の2点を確かめました。

- change用・project用・両modeの詳細評価で、変わった質問は対象ruleだけである。
- source以外のstateは変わらない。

不採用の案は、採用済みの`src/review/rules.ts`をbyte単位で戻しました。3種類のfingerprintとruleごとのhashが採用済みの版と一致することを確かめてから、次の案へ進みました。予定のrequest数と本文byte数は、すべての案で送信なしの`plan`と一致しました。

#### 各案の結果

各セルは正解/UNCERTAIN/誤検出/見逃しの件数です。「判定用」は、確率差0.090以内のsampleを比較対象と同じ評価として数え直した値です。

- 比較対象の「追加1」「追加2」は、現行版のdevの追加測定です。
- 「試行1」「試行3」は、この節で採用した案の測定です。
- 試行1はS03の案2-Aです。2つの比較対象の両方で3条件を満たす場合だけ、採用としました。

| 試行 | rule | 比較対象 | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | violation 60件：基準 → 実測 → 判定用 | 条件1・2・3 | 採否 |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | S03 | 追加1 | 3/3/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 107/13/0/0 → 108/12/0/0 | 57/3/0/0 → 58/2/0/0 → 59/1/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ○・○・○ | 採用 |
| 1 | S03 | 追加2 | 4/2/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 107/13/0/0 → 107/13/0/0 | 57/3/0/0 → 58/2/0/0 → 58/2/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ○・○・○ | 採用 |
| 2 | F02 | 試行1 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 107/13/0/0 → 108/12/0/0 → 107/13/0/0 | 58/2/0/0 → 59/1/0/0 → 58/2/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 3 | F06 | 試行1 | 4/2/0/0 → 5/1/0/0 → 5/1/0/0 | 107/13/0/0 → 108/12/0/0 → 108/12/0/0 | 58/2/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ○・○・○ | 採用 |
| 4 | F09 | 試行3 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 108/12/0/0 → 108/12/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 5 | S04 | 試行3 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 108/12/0/0 → 108/12/0/0 → 108/12/0/0 | 59/1/0/0 → 58/2/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 6 | F01 | 試行3 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 108/12/0/0 → 106/14/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 47/13/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 7 | F03 | 試行3 | 6/0/0/0 → 4/2/0/0 → 4/2/0/0 | 108/12/0/0 → 105/15/0/0 → 106/14/0/0 | 59/1/0/0 → 57/3/0/0 → 57/3/0/0 | 49/11/0/0 → 48/12/0/0 → 49/11/0/0 | ×・○・× | 不採用 |
| 8 | F04 | 試行3 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 108/12/0/0 → 109/11/0/0 → 107/13/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 48/12/0/0 | ×・○・○ | 不採用 |
| 9 | F10 | 試行3 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 108/12/0/0 → 108/12/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 10 | S07 | 試行3 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 108/12/0/0 → 107/13/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 48/12/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 11 | S09 | 試行3 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 108/12/0/0 → 107/13/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 48/12/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |
| 12 | S10 | 試行3 | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | 108/12/0/0 → 109/11/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ×・○・○ | 不採用 |

3条件を満たしたのは、試行1（S03）と試行3（F06）です。

試行3では、対象6件が4/2/0/0から5/1/0/0になりました。`py-dev-f06-clean`がUNCERTAIN 0.320からPASS 0.140に変わったため、cleanのUNCERTAINも2件から1件に減りました。`rs-dev-f06-clean`はUNCERTAIN 0.570から0.590で、揺れの範囲内です。

不採用の10案は次のとおりです。

- F02（試行2）・F09（試行4）・S04（試行5）: 比較対象は3/3/0/0で、件数は変わりませんでした。F02では、violation 2件が揺れを超えて上がりました（`py-dev-f02-violation` 0.410→0.550、`rs-dev-f02-violation` 0.430→0.540）が、UNCERTAINのままです。S04では、`ts-dev-s04-violation`が0.650から0.510に下がりました。
- F03（試行7）: 対象6件が6/0/0/0から4/2/0/0に悪化し、条件3も満たしません。`ts-dev-f03-clean`（0.170→0.370）と`rs-dev-f03-clean`（0.130→0.310）が、UNCERTAINになりました。
- F01・F04・F10・S07・S09・S10（試行6・8〜12）: 対象6件は6/0/0/0のままでした。比較対象がすでに6/0/0/0なので、条件1（正解が増える、または正解が同じでUNCERTAINが減る）は満たせません。F04（試行8）では、判定用の全体が108/12/0/0から107/13/0/0になりました（`rs-dev-s06-violation` WARN 0.800→UNCERTAIN 0.690）。

各試行の3種類のfingerprintは次のとおりです。測定記録のfingerprintは、12案すべてで、送信前に計算した値と一致しました。全応答の報告modelは`jev-1.13.0`です。

| 試行 | rule | project | change | detail |
| ---: | --- | --- | --- | --- |
| 比較対象 | 現行版（`22ce7a37…`） | `22ce7a3744a45d5f87db2dfa7e058c5d2246826567f60439c3c1326d298d807d` | `dc8d98dc3fc4af8c80a9ced33830e761c3320356a13e4603ba440bd8b1cd2148` | `654ecb0737ad9e6afbb74062903132bbbde07507b82fd9ac12fc1a37836510cb` |
| 1 | S03 | `4ebdd281a38c387c876b83e3b0fe683f0b117e0449ef208e0478b7957d18a8f0` | `08e1a0838ac9334ccf82ebdce077de85db37bd4b4cb2188f2b0fba78651e07c3` | `524dac85bba6520cc3b3e7d70bf9297bae316ace1ef0dd610f699b18a54749a9` |
| 2 | F02 | `b0e4c46ff92766c23084d6f8d92fe2e06617c5d2958505e0da26b25a813d0eba` | `563f48175c52b953f220b40e7aac6a8e2cab6358ae8903c626a5eb0f5bfd5b89` | `2fed2f047f98a17bae078343d7562cc1a2c51c976cda9cd14be718e812523c61` |
| 3 | F06 | `3a7a13cdff0f01f25c7167825fb76282fda1f47e3de594ebb0815710ce650549` | `9583dcefe8378c895dd07ab7ab40d0e834721dbba67178052f796b77d6085552` | `a44d41ecafa36196e1598d86c02f12eea961314f22ea4910ce6853db378bc28c` |
| 4 | F09 | `d7fe807923cd527910ea893afe5823384f02db0fcd27daf0acd0fe90906dbc26` | `99fb109a41ca130a5553f5d3a13b0529c734f05f1624aa34de6acb3a61454d63` | `e260559328d72ef6b86caa7a2adf0402cd54dfdb51b3a49ed44ee69f041ec949` |
| 5 | S04 | `65cd6803086d46661525cd92b2dd10f64a33c2ecc236d72584c1c77336dcfeb8` | `1bdf2c7804e20f63109ff17cbbc1b47dcf66c219f05141fca7776dde1bfebf4b` | `7b402ef2eb830c3a661f3cdd620ef1903ea373de70fc3b126fa61a0ae841f17e` |
| 6 | F01 | `96758cfe6b19a91711b6a14917da7ba9922b65224ee1527347c5252796215fcf` | `bdddecc00f461ce2446f0c20bbbf46f88917aa249fbf3fbdb75c0d263741dba5` | `2237098932579a12cbd0ce7f3830123ca7cf00173dc8307f6fc93c80f0ad417b` |
| 7 | F03 | `fa5d6aaa7eb40347501397c6e488397295c8a68de618b130a04ae96887ae6740` | `a746fb4c576e1cecb284c8c416c94cadfed236b8081f88fc60a6cad4e3e72a45` | `31da9ad497cf6b4a9f20d4a68ca9e41cb565e50a8148d7948b5d65bc6223c166` |
| 8 | F04 | `322ee6c5268c7273f3bd4b9e1df58195c0b2e25103e752ee62d71884390695c6` | `06493cdc438fa566bf38feb049a183b411c058f67fa1fc492a65f531494531ce` | `c312bac18e06aaa791e9bcaed123fed95edd9341942d585ae813e262856da749` |
| 9 | F10 | `4dfd2debbe5d7b97b6246defaf45a2aaac073dae0e52d8f4bc952b7e33cb6def` | `2ae263a9e87081c6800070fbcadc25767e5ff03fdc14009a2dc3a588f70d8888` | `c184ef3290d7a143a4ec7a5ebc68566829c34eba81b3bae66e07748cb0889f53` |
| 10 | S07 | `d0d66b101f5c3c7e90762c3a470e630dfac09ff72394c208702f05fe109ebe13` | `a989340a08782aa7c70b4857f59ab51ba25714b9345e575e5dc5f19d1208b046` | `a50e1c5e5237341a8c71cee8695e0893d9583c0aa078ff8e710eadb07a5f03b7` |
| 11 | S09 | `f217c331cb19efa77515b84b8796e87c20bf9c7f773cd750be1300e82e07487e` | `631e4f42bb1ce77ba52b3ed554ed44fbb1f367c07cd0a5691c5510bdbaa340bd` | `95cf2ee9cf99af2d7797933670020bbb9d4c4da475de4d3caf3b3040d0925ec9` |
| 12 | S10 | `56758e48373e085c1ee2c24fcebaa246d06c9c9fdcefd9db846fdbc04d51ce50` | `29b979001a23a892dacb3c435b4a64c305abd304764fb4f79712ceaf88e4740f` | `3376dc2dbad5dd99f0f971d3ea6ad1341c1698ad388db39c98d3f4b5159668cb` |

次の表は、揺れの0.090を超えて変わったsampleと、分類が変わったsampleです。確率は、各sampleの対象ruleの値です。揺れの範囲内で分類が変わったものには、注記を付けました。全120 sampleの前後の値は、`2026-10-17-jev-prompt-revision-sequence.json`に保存しています。

| 試行 | rule | 比較対象 | sample | 比較対象の判定 | 測定の判定 | 差 |
| ---: | --- | --- | --- | --- | --- | ---: |
| 1 | S03 | 追加1 | `py-dev-f06-clean` | PASS 0.290 | UNCERTAIN 0.320 | +0.030（揺れの範囲内） |
| 1 | S03 | 追加1 | `py-dev-s03-clean` | UNCERTAIN 0.370 | PASS 0.250 | -0.120 |
| 1 | S03 | 追加1 | `py-dev-s04-violation` | UNCERTAIN 0.310 | UNCERTAIN 0.540 | +0.230 |
| 1 | S03 | 追加1 | `rs-dev-s03-clean` | UNCERTAIN 0.330 | PASS 0.160 | -0.170 |
| 1 | S03 | 追加1 | `rs-dev-s04-violation` | UNCERTAIN 0.470 | UNCERTAIN 0.660 | +0.190 |
| 1 | S03 | 追加1 | `rs-dev-s06-violation` | WARN 0.810 | WARN 0.700 | -0.110 |
| 1 | S03 | 追加1 | `ts-dev-s03-clean` | PASS 0.290 | PASS 0.180 | -0.110 |
| 1 | S03 | 追加1 | `ts-dev-s04-violation` | UNCERTAIN 0.430 | UNCERTAIN 0.670 | +0.240 |
| 1 | S03 | 追加2 | `py-dev-s03-clean` | UNCERTAIN 0.350 | PASS 0.250 | -0.100 |
| 1 | S03 | 追加2 | `py-dev-s04-violation` | UNCERTAIN 0.370 | UNCERTAIN 0.540 | +0.170 |
| 1 | S03 | 追加2 | `rs-dev-s03-clean` | PASS 0.300 | PASS 0.160 | -0.140 |
| 1 | S03 | 追加2 | `rs-dev-s04-violation` | UNCERTAIN 0.450 | UNCERTAIN 0.660 | +0.210 |
| 1 | S03 | 追加2 | `ts-dev-s03-clean` | PASS 0.290 | PASS 0.180 | -0.110 |
| 1 | S03 | 追加2 | `ts-dev-s04-violation` | UNCERTAIN 0.400 | UNCERTAIN 0.670 | +0.270 |
| 2 | F02 | 試行1 | `py-dev-f02-violation` | UNCERTAIN 0.410 | UNCERTAIN 0.550 | +0.140 |
| 2 | F02 | 試行1 | `py-dev-f06-clean` | UNCERTAIN 0.320 | PASS 0.240 | -0.080（揺れの範囲内） |
| 2 | F02 | 試行1 | `rs-dev-f02-violation` | UNCERTAIN 0.430 | UNCERTAIN 0.540 | +0.110 |
| 3 | F06 | 試行1 | `py-dev-f06-clean` | UNCERTAIN 0.320 | PASS 0.140 | -0.180 |
| 3 | F06 | 試行1 | `py-dev-s03-violation` | WARN 0.710 | UNCERTAIN 0.670 | -0.040（揺れの範囲内） |
| 3 | F06 | 試行1 | `rs-dev-f08-violation` | UNCERTAIN 0.680 | WARN 0.710 | +0.030（揺れの範囲内） |
| 3 | F06 | 試行1 | `rs-dev-s06-violation` | WARN 0.700 | WARN 0.800 | +0.100 |
| 3 | F06 | 試行1 | `ts-dev-s05-violation` | WARN 0.810 | WARN 0.710 | -0.100 |
| 4 | F09 | 試行3 | `py-dev-f09-clean` | PASS 0.150 | PASS 0.250 | +0.100 |
| 4 | F09 | 試行3 | `py-dev-s03-violation` | UNCERTAIN 0.670 | WARN 0.720 | +0.050（揺れの範囲内） |
| 4 | F09 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.680 | -0.030（揺れの範囲内） |
| 5 | S04 | 試行3 | `py-dev-s03-violation` | UNCERTAIN 0.670 | WARN 0.700 | +0.030（揺れの範囲内） |
| 5 | S04 | 試行3 | `py-dev-s06-clean` | PASS 0.290 | UNCERTAIN 0.310 | +0.020（揺れの範囲内） |
| 5 | S04 | 試行3 | `ts-dev-s04-violation` | UNCERTAIN 0.650 | UNCERTAIN 0.510 | -0.140 |
| 6 | F01 | 試行3 | `rs-dev-f01-violation` | WARN 0.790 | BLOCK 0.930 | +0.140 |
| 6 | F01 | 試行3 | `rs-dev-f06-clean` | UNCERTAIN 0.590 | UNCERTAIN 0.470 | -0.120 |
| 6 | F01 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.690 | -0.020（揺れの範囲内） |
| 6 | F01 | 試行3 | `ts-dev-f01-violation` | WARN 0.810 | BLOCK 0.940 | +0.130 |
| 6 | F01 | 試行3 | `ts-dev-s05-violation` | WARN 0.710 | UNCERTAIN 0.690 | -0.020（揺れの範囲内） |
| 6 | F01 | 試行3 | `ts-dev-s08-violation` | WARN 0.830 | WARN 0.720 | -0.110 |
| 7 | F03 | 試行3 | `py-dev-f03-clean` | PASS 0.140 | PASS 0.240 | +0.100 |
| 7 | F03 | 試行3 | `rs-dev-f03-clean` | PASS 0.130 | UNCERTAIN 0.310 | +0.180 |
| 7 | F03 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.680 | -0.030（揺れの範囲内） |
| 7 | F03 | 試行3 | `ts-dev-f03-clean` | PASS 0.170 | UNCERTAIN 0.370 | +0.200 |
| 8 | F04 | 試行3 | `py-dev-s03-violation` | UNCERTAIN 0.670 | WARN 0.710 | +0.040（揺れの範囲内） |
| 8 | F04 | 試行3 | `rs-dev-s04-violation` | UNCERTAIN 0.690 | WARN 0.710 | +0.020（揺れの範囲内） |
| 8 | F04 | 試行3 | `rs-dev-s06-violation` | WARN 0.800 | UNCERTAIN 0.690 | -0.110 |
| 9 | F10 | 試行3 | `py-dev-f10-violation` | WARN 0.870 | WARN 0.750 | -0.120 |
| 9 | F10 | 試行3 | `py-dev-s06-clean` | PASS 0.290 | PASS 0.180 | -0.110 |
| 9 | F10 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.680 | -0.030（揺れの範囲内） |
| 9 | F10 | 試行3 | `rs-dev-s04-violation` | UNCERTAIN 0.690 | WARN 0.700 | +0.010（揺れの範囲内） |
| 10 | S07 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.690 | -0.020（揺れの範囲内） |
| 11 | S09 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.680 | -0.030（揺れの範囲内） |
| 12 | S10 | 試行3 | `py-dev-s03-violation` | UNCERTAIN 0.670 | WARN 0.730 | +0.060（揺れの範囲内） |
| 12 | S10 | 試行3 | `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.670 | -0.040（揺れの範囲内） |
| 12 | S10 | 試行3 | `rs-dev-s04-violation` | UNCERTAIN 0.690 | WARN 0.700 | +0.010（揺れの範囲内） |

#### 現在の判断

- F06の案（試行3）を採用しました。`could reasonably be supplied explicitly`は、logicが自分で読むか、parameterや注入された依存として受け取るかで表します。解釈: 元の文面にあった「明示的に渡すのが妥当か」という判断はなくなります。除外は、既存の「実行entrypointが値を読み、明示的に渡す場合」の文だけになります。この範囲で、ruleの対象は広がった可能性があります。
- F01・F03・F04・F10・S07・S09・S10は、比較対象ですでに6/0/0/0だったため、条件1を満たし得ませんでした。これらのruleの主観語は残っています。主観語を残したことは、主観語が必要であることの証拠ではありません。今の採用条件とこのデータセットの件数では、置き換えの効果を判定できないということです。
- F02・F09・S04は3/3/0/0のままで、主観語も残っています。

### 最終版の測定

#### 文面とfingerprint

最終版は、現行版（`22ce7a37…`）に試行1（S03の案2-A）と試行3（F06）を加えたものです。

| ファイル | 変更 | SHA-256 |
| --- | --- | --- |
| `src/review/state.ts` | 共通方針から有限mappingの文を削除 | `6b328f141df9706c1012386f032759e2661e6292c70883249c9d855b8684ff41` |
| `src/review/rules.ts` | S03のcriteria、F06のchange用・project用のinstructions | `351806c576e09017cb7e08ee712930546f90dfe5bb5a9dfc3a36fb3cf382f893` |
| `test/review-request-payload.test.ts` | 共通方針の全文を期待値に持つ`sharedPolicy`から同じ1文を削除 | `08f04fa1a75427361aab98fd70ea2bb642448c7dcf2bbd256fa60aca8a473f1c` |

fingerprintは、project `3a7a13cdff0f01f25c7167825fb76282fda1f47e3de594ebb0815710ce650549`、change `9583dcefe8378c895dd07ab7ab40d0e834721dbba67178052f796b77d6085552`、detail `a44d41ecafa36196e1598d86c02f12eea961314f22ea4910ce6853db378bc28c`です。試行3の測定と同じ値です。最終版の各測定の前に、作業ツリーのproject fingerprintがこの値であることを確かめました。

現行版と比べて変わったrule質問は、S03（criteria）とF06（instructions）の2 ruleです。change用・project用・両modeの詳細評価のどれでも、この2 ruleだけが変わりました。詳細評価の質問は、元ruleの質問文とcriteriaを引用するためです。stateの差は、共通方針の1文の削除だけです。

#### dev（2回）

各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。最終版の2回は、プロンプトを固定した後の追加測定です。試行3は採否の判断に使った値なので、参考として右端の列に置きました。変更前の2回と現行版の2回は、前節の表と同じ記録です。

| 区分 | 変更前 保存済み | 変更前 再測定 | 現行 追加1 | 現行 追加2 | 最終 1回目 | 最終 2回目 | 参考: 最終 試行3 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 全体120件 | 100/16/0/4 | 100/18/0/2 | 106/14/0/0 | 106/14/0/0 | 107/13/0/0 | 109/11/0/0 | 108/12/0/0 |
| clean 60件 | 59/1/0/0 | 58/2/0/0 | 57/3/0/0 | 57/3/0/0 | 59/1/0/0 | 59/1/0/0 | 59/1/0/0 |
| violation 60件 | 41/15/0/4 | 42/16/0/2 | 49/11/0/0 | 49/11/0/0 | 48/12/0/0 | 50/10/0/0 | 49/11/0/0 |
| typescript 40件 | 34/5/0/1 | 34/5/0/1 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 |
| python 40件 | 34/4/0/2 | 33/6/0/1 | 36/4/0/0 | 35/5/0/0 | 36/4/0/0 | 37/3/0/0 | 36/4/0/0 |
| rust 40件 | 32/7/0/1 | 33/7/0/0 | 34/6/0/0 | 35/5/0/0 | 35/5/0/0 | 36/4/0/0 | 36/4/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 5/1/0/0 | 4/2/0/0 | 5/1/0/0 | 4/2/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 |
| F07_EXPLICIT_DATA_FLOW | 3/3/0/0 | 3/3/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F08_VALUE_TRANSFORMATION | 5/1/0/0 | 6/0/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S03_VARIANT_EXTENSION | 3/1/0/2 | 3/1/0/2 | 3/3/0/0 | 4/2/0/0 | 4/2/0/0 | 5/1/0/0 | 4/2/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/2/0/1 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S08_CONSUMER_INTERFACE | 3/2/0/1 | 3/3/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |

最終版のdev 3回（試行3、最終1回目、最終2回目）の揺れは、次のとおりです。算出方法は前節と同じです。

| 項目 | 値 |
| --- | ---: |
| 揺れ（120 sampleの最大差） | 0.110 |
| 最大差のsample | `rs-dev-s08-violation`（試行3 0.730、最終1回目 0.840、最終2回目 0.750） |
| 対ごとの最大差 | 試行3と最終1回目 0.110、試行3と最終2回目 0.050、最終1回目と最終2回目 0.100 |
| sampleごとの差の平均・中央値 | 0.017・0.010 |
| 差が0のsample | 24/120 |
| 差が0.020以下・0.050以下のsample | 93/120・115/120 |
| 差が0.090を超えたsample | 2/120（`rs-dev-s08-violation` 0.110、`rs-dev-f06-clean` 0.100） |

3回の間で分類が変わったのは、次の6件です。件数に影響したのは、`py-dev-s03-violation`、`rs-dev-f08-violation`、`rs-dev-s04-violation`の3件です。

| sample | 試行3 | 最終1回目 | 最終2回目 | 差 |
| --- | --- | --- | --- | ---: |
| `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | 0.010 |
| `py-dev-s03-violation` | UNCERTAIN 0.670 | UNCERTAIN 0.680 | WARN 0.710 | 0.040 |
| `rs-dev-f08-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.680 | 0.030 |
| `rs-dev-f10-violation` | BLOCK 0.910 | BLOCK 0.900 | WARN 0.890 | 0.020 |
| `rs-dev-s04-violation` | UNCERTAIN 0.690 | UNCERTAIN 0.670 | WARN 0.710 | 0.040 |
| `ts-dev-s01-violation` | BLOCK 0.900 | WARN 0.890 | WARN 0.880 | 0.020 |

cleanのUNCERTAINは、3回とも`rs-dev-f06-clean`の1件だけでした（0.590、0.520、0.620）。

#### test（1回）

testは、最終版で1回だけ実行しました。比較対象は、変更前（`078ec654…`）の1回と、現行版（`22ce7a37…`）の2回です。現行版の1回目は「test splitの最終確認（1回のみ）」節、2回目は「2026-10-17 test splitの手動実行（現行版2回目）」節の記録です。testの結果を見た後は、プロンプトを変更していません。

| 区分 | 変更前 `078ec654…` | 現行 `22ce7a37…` 1回目 | 現行 `22ce7a37…` 2回目 | 最終 `3a7a13cd…` |
| --- | --- | --- | --- | --- |
| 全体120件 | 89/27/0/4 | 96/24/0/0 | 97/23/0/0 | 100/20/0/0 |
| clean 60件 | 58/2/0/0 | 58/2/0/0 | 57/3/0/0 | 58/2/0/0 |
| violation 60件 | 31/25/0/4 | 38/22/0/0 | 40/20/0/0 | 42/18/0/0 |
| typescript 40件 | 28/10/0/2 | 31/9/0/0 | 33/7/0/0 | 33/7/0/0 |
| python 40件 | 32/6/0/2 | 33/7/0/0 | 32/8/0/0 | 35/5/0/0 |
| rust 40件 | 29/11/0/0 | 32/8/0/0 | 32/8/0/0 | 32/8/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F07_EXPLICIT_DATA_FLOW | 3/2/0/1 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 |
| F08_VALUE_TRANSFORMATION | 5/1/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 | 5/1/0/0 |
| S03_VARIANT_EXTENSION | 3/1/0/2 | 4/2/0/0 | 3/3/0/0 | 5/1/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 |
| S05_LSP_PRECONDITIONS | 4/2/0/0 | 4/2/0/0 | 4/2/0/0 | 4/2/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| S08_CONSUMER_INTERFACE | 3/2/0/1 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |

次の表は、最終版の値が現行版の2回の少なくとも一方と0.090を超えて違うsample、または現行版のどちらかと分類が違うsampleです。

| sample | 変更前 `078ec654…` | 現行 `22ce7a37…` 1回目 | 現行 `22ce7a37…` 2回目 | 最終 | 最終と現行2回の差 |
| --- | --- | --- | --- | --- | --- |
| `py-test-s03-clean` | PASS 0.060 | PASS 0.290 | UNCERTAIN 0.310 | PASS 0.200 | -0.090・-0.110（片方は揺れの範囲内） |
| `py-test-s03-violation` | PASS 0.300 | UNCERTAIN 0.620 | UNCERTAIN 0.680 | WARN 0.710 | +0.090・+0.030（片方は揺れの範囲内） |
| `py-test-s04-clean` | PASS 0.110 | PASS 0.120 | PASS 0.120 | PASS 0.280 | +0.160・+0.160 |
| `py-test-s04-violation` | UNCERTAIN 0.510 | UNCERTAIN 0.500 | UNCERTAIN 0.520 | WARN 0.720 | +0.220・+0.200 |
| `rs-test-f06-clean` | PASS 0.170 | PASS 0.190 | PASS 0.180 | PASS 0.070 | -0.120・-0.110 |
| `rs-test-s03-clean` | PASS 0.060 | PASS 0.240 | PASS 0.250 | PASS 0.140 | -0.100・-0.110 |
| `rs-test-s04-clean` | PASS 0.130 | PASS 0.130 | PASS 0.130 | UNCERTAIN 0.310 | +0.180・+0.180 |
| `rs-test-s04-violation` | UNCERTAIN 0.490 | UNCERTAIN 0.490 | UNCERTAIN 0.430 | WARN 0.710 | +0.220・+0.280 |
| `ts-test-f02-violation` | UNCERTAIN 0.690 | UNCERTAIN 0.640 | WARN 0.700 | UNCERTAIN 0.650 | +0.010・-0.050（片方は揺れの範囲内） |
| `ts-test-s02-clean` | UNCERTAIN 0.310 | UNCERTAIN 0.350 | UNCERTAIN 0.350 | PASS 0.290 | -0.060・-0.060（片方は揺れの範囲内） |
| `ts-test-s02-violation` | UNCERTAIN 0.670 | UNCERTAIN 0.680 | WARN 0.700 | WARN 0.700 | +0.020・+0.000（片方は揺れの範囲内） |
| `ts-test-s04-clean` | PASS 0.100 | PASS 0.120 | PASS 0.110 | PASS 0.250 | +0.130・+0.140 |
| `ts-test-s04-violation` | UNCERTAIN 0.390 | UNCERTAIN 0.430 | UNCERTAIN 0.370 | UNCERTAIN 0.600 | +0.170・+0.230 |

事実:

- 最終版の値が現行版の2回のどちらとも0.090を超えて違ったのは、8件です。S04の6件はすべて上がり、`rs-test-f06-clean`と`rs-test-s03-clean`の2件は下がりました。
- testのcleanのUNCERTAINは、`rs-test-s02-clean`（0.440）と`rs-test-s04-clean`（0.310）の2件です。`rs-test-s02-clean`は、4回すべてでUNCERTAIN（0.330〜0.440）でした。`ts-test-s02-clean`は、現行版の2回のUNCERTAIN 0.350から、PASS 0.290に変わりました。
- testのS03のclean 3件は0.140〜0.200で、現行版の2回（0.240〜0.310）より下がりました。変更前（0.060）よりは高い値です。

### S04の確率の変化（testの後に確認）

#### 以前の前提

指摘4は、共通方針の文をS03専用の文として挙げていました。この作業でもS03専用の文として扱い、試行1で共通方針から外しました。ほかのruleへの影響は、dev全体の3条件で確認するだけでした。

#### 判断を変えた根拠

外した文は`... are not open/closed violations ...`と、open/closed違反一般について述べています。S04（behavior extension）もopen/closedのruleです。S04の質問にはcriteriaがなく、有限mappingを除外する文は共通方針のこの文だけでした。

testの後に、S04の確率をdevとtestの全記録で比べました。右の2列は、S04以外のruleの114 sampleでのS04の確率です。これらのsampleはS04について採点していないため、誤検出とは数えません。

dev:

| 測定 | ts clean | py clean | rs clean | ts violation | py violation | rs violation | S04以外の平均 | S04以外で0.3超 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 変更前 保存済み | 0.110 | 0.120 | 0.140 | 0.390 | 0.290 | 0.420 | 0.204 | 19/114 |
| 現行 追加1 | 0.100 | 0.120 | 0.130 | 0.430 | 0.310 | 0.470 | 0.205 | 20/114 |
| 現行 追加2 | 0.110 | 0.120 | 0.130 | 0.400 | 0.370 | 0.450 | 0.205 | 19/114 |
| 試行1（2-A） | 0.110 | 0.130 | 0.160 | 0.670 | 0.540 | 0.660 | 0.338 | 54/114 |
| 試行3 | 0.120 | 0.130 | 0.160 | 0.650 | 0.550 | 0.690 | 0.339 | 54/114 |
| 最終1回目 | 0.120 | 0.120 | 0.160 | 0.670 | 0.590 | 0.670 | 0.336 | 54/114 |
| 最終2回目 | 0.120 | 0.120 | 0.160 | 0.650 | 0.550 | 0.710 | 0.338 | 56/114 |

test:

| 測定 | ts clean | py clean | rs clean | ts violation | py violation | rs violation | S04以外の平均 | S04以外で0.3超 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 変更前 `078ec654…` | 0.100 | 0.110 | 0.130 | 0.390 | 0.510 | 0.490 | 0.216 | 29/114 |
| 現行 `22ce7a37…` 1回目 | 0.120 | 0.120 | 0.130 | 0.430 | 0.500 | 0.490 | 0.214 | 29/114 |
| 現行 `22ce7a37…` 2回目 | 0.110 | 0.120 | 0.130 | 0.370 | 0.520 | 0.430 | 0.216 | 33/114 |
| 最終 `3a7a13cd…` | 0.250 | 0.280 | 0.310 | 0.600 | 0.720 | 0.710 | 0.340 | 50/114 |

事実:

- devのS04のviolation 3件は、現行版の0.31〜0.47から、試行1以降の0.54〜0.71に上がりました。clean 3件は、0.10〜0.16の範囲のままです。最終版の2回のS04の件数は、3/3/0/0と4/2/0/0です。
- S04以外のsampleでのS04の確率も、devで上がりました。平均は0.204〜0.205から0.336〜0.339に、0.3を超えるsampleは19〜20件から54〜56件になりました。変化は試行1で起き、その後の試行と最終版の2回でもほぼ同じ値です。（後日の訂正）以前の前提: 追加2の平均は0.205です（上の表も同じ）。判断を変えた根拠: 同じ記録から計算し直すと、正確な平均は0.20553で、小数第3位に丸めると0.206です。現在の判断: 変更前の範囲は0.204〜0.206と読み替えます。差は丸めによるもので、測定値と結論は変わりません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。
- testでは、S04のclean 3件が0.10〜0.13から0.25〜0.31に上がりました。`rs-test-s04-clean`はUNCERTAIN 0.310になりました。violation 3件は0.37〜0.52から0.60〜0.72に上がり、2件がWARNになりました。S04の件数は、3/3/0/0から4/2/0/0になりました。
- 試行1の時点のdevの記録だけでも、S04の確率の上昇は確認できました。S04のviolation 3件の上昇は試行1の項に記録しましたが、S04以外のsampleでの上昇と、外した文との関係は、testの後に調べました。

原因の解釈（推定です。試行1では、共通方針の文の削除とS03のcriteriaの変更を同時に行いました。切り分けの測定はしていません）: S04の質問には有限mappingの除外がなく、共通方針の文がS04の境界も担っていたと考えられます。文を外したことで、有限の分岐やmappingを持つコードに対して、S04の確率が上がりやすくなったと考えられます。（後日の訂正）以前の前提: 原因は推定で、切り分けていませんでした。判断を変えた根拠: S03のcriteriaを2-Aのままにして共通方針の文だけを戻すと、S04の分布が変更前に近い値に戻りました（S04以外の平均0.208、0.3超23件）。S04の質問は、変更前と最終版で同一です。現在の判断: 原因は共通方針の文の削除と特定しました。この文は、S03のviolationの検出も抑えていました（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。

#### 現在の判断

- testの結果を見た後なので、この作業ではプロンプトを変更しません。最終版のS04は、上の状態のままです。
- 共通方針から外した文は、S03専用ではなく、S03とS04に共通の境界だったと記録を改めます。この節では、この文を「有限mappingの文」と呼んでいます。
- 次の作業の候補は、S04に有限mappingの境界を戻す案（例えばS04のcriteriaに加える案）をdevで測ることです。解釈: そのときは3条件に加えて、対象rule以外のsampleでの確率の分布も確認する必要があると考えます。testは、採否を決めた後に1回だけ使います。（後日の訂正）以前の前提: この案は測っていませんでした。判断を変えた根拠: 共通方針の文を戻す案と、S04のcriteriaに加える案を、devで1回ずつ測りました。どちらも、条件4（ruleごとに、clean sampleの確率が比較対象より揺れを超えて上がらない）を加えた4条件を満たしませんでした。現在の判断: どちらも不採用とし、文面をbyte単位で戻しました。testは実行していません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。（後日の訂正）以前の前提: S04のcriteriaに加える案は不採用で、testは実行していませんでした。判断を変えた根拠: この案を、条件1Rと条件2〜5で、devの9組について判定し直しました。現在の判断: S04のcriteria案を採用し、採用後の版でtestを2回実行しました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。

### 測定結果の解釈と制限

- 試行1の採用は、揺れの幅0.090に依存します。0.100以上で数え直すと、追加2との比較で`py-dev-s03-clean`の差（0.350→0.250、-0.100）が揺れの範囲内になります。対象6件の判定用は4/2/0/0のままになり、条件1を満たしません。追加1との比較では、0.110まで3条件を満たします。試行3（F06）の採否と24案の再判定の結果は、0.100と0.110でも変わりません。（後日の訂正）以前の前提: 揺れは0.090で、0.110までを確認していました。判断を変えた根拠: 揺れを0.120として現行版の3回と変更前の2回を比べると、追加2との2組で条件1を満たしません（`py-dev-s03-clean`の差-0.120と-0.110が揺れの範囲内になるため）。現在の判断: 2-Aの効果は「効果未確認」です。過去の採否は判定し直していません（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。
- 一方で、S03のclean 3件の値は、版の間で重なっていません。現行版のdev 3回（試行23、追加1、追加2）は0.280〜0.380、案2-Aを含む版のdev 4回（試行1、試行3、最終1回目、最終2回目）は0.160〜0.250でした。testでも、現行版の2回の0.240〜0.310に対し、最終版は0.140〜0.200です。
- 最終版のdev 3回の最大差0.110は、採否の判定に使った0.090より大きい値です。版ごとに観測した最大差は、変更前0.100（2回）、現行版0.090（3回）、最終版0.110（3回）です。0.090は判定に使った基準で、今後の揺れの上限ではありません。（後日の訂正）以前の前提: 最終版の最大差は0.110です。判断を変えた根拠: 最終版をさらに3回測ると、最大差は0.120でした（6回でも0.120）。現在の判断: 最終版の最大差は0.120と記録し、2026-10-18の作業の判定に使いました（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。
- 条件1は、比較対象で対象ruleが6/0/0/0のときは満たせません。今回の11案のうち7案が、この状態でした。このようなruleでは、主観語の置き換えの効果を、このデータセットの件数では測れません。
- S03のinstructions（`encode variant-specific behavior in existing conditional dispatch?`）は変えていません。S03以外のsampleでのS03の確率は、最終版のdevで平均0.131〜0.132、0.3を超えるsampleは13件でした。変更前（0.060、0件）より高いままです。
- devとtestの全体の差を、採用した2 ruleだけの効果とはみなしません。1 requestに20 questionが入るため、変更していないruleの確率も変わります。S04がその例です。
- 評価ハーネスが測るのは、project modeのrule評価だけです。change用の質問と詳細評価の質問の判定精度は測っていません。F06の文面とS03のcriteriaは、両modeで同じように変えています。
- 各ruleのdev/testは6件で、同じ意図のclean/violationを3言語で実装したものです。ほかの設計・言語・プロジェクトへの一般化は未検証です。
- 最終版のdevの本文は2,104,748 bytes（現行版2,115,428）、input tokensは429,972（現行版431,892）です。共通方針の1文を外し、S03のcriteriaとF06の文が長くなった結果です。usageは監査metadataとして記録し、監査完全性の証拠には使いません。

### 実APIの使用量と保存した記録

評価ハーネスでproviderに送ったrequestは、次のとおりです。自己監査で送ったrequestは、後の「検証」に記録します。

| 段階 | HTTP requests | 本文bytes | input tokens | output tokens |
| --- | ---: | ---: | ---: | ---: |
| 試行1〜12のdev（12回） | 1,440 | 25,283,256 | 5,165,784 | 686,880 |
| 最終版のdev、2回 | 240 | 4,209,496 | 859,944 | 114,480 |
| 最終版のtest、1回 | 120 | 2,096,759 | 427,723 | 57,240 |
| 合計 | 1,800 | 31,589,511 | 6,453,451 | 858,600 |

全1,800応答のprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。retry、failed attempt、unknown usage、ERROR、missingは0件でした。1,800件すべてが`answered`で、どれもcertificateの独立検証に成功しています（ハーネスは、検証済みのcertificateからだけ`answered`の記録を作ります）。各測定の実際のrequest数と本文byte数は、送信なしの`plan`と一致しました。

測定は2026-10-17T01:22Z〜02:04Zに行いました。Jevは、この作業のユーザー指示に従い、承認を求めずに使いました。`NOULINT_PROVIDER=typesafe`を指定し、Cloudflare（Clef）は使っていません。

実行したコマンドの形は次のとおりです。

```sh
bun --no-env-file "scripts/eval-prompt-quality.ts" plan --split dev
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "eval/prompt-quality/results/2026-10-17-jev-prompt-revision-<案名>-dev.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-17-jev-prompt-revision-<案名>-dev.jsonl"
# 最終版（出力名は final-dev-1、final-dev-2、final-test）
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split test --out "eval/prompt-quality/results/2026-10-17-jev-prompt-revision-final-test.jsonl"
```

記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-17-jev-prompt-revision-`のprefixで保存しました。このprefixは、既存のファイルと重なりません。

| ファイル（prefixの後） | 内容 |
| --- | --- |
| `S03-policy-dev.jsonl` | 試行1（S03の案2-A）のdev |
| `F02-dev.jsonl`、`F06-dev.jsonl`、`F09-dev.jsonl`、`S04-dev.jsonl`、`F01-dev.jsonl`、`F03-dev.jsonl`、`F04-dev.jsonl`、`F10-dev.jsonl`、`S07-dev.jsonl`、`S09-dev.jsonl`、`S10-dev.jsonl` | 試行2〜12のdev |
| `final-dev-1.jsonl`、`final-dev-2.jsonl`、`final-test.jsonl` | 最終版のdev 2回とtest 1回 |
| `rejudge.json` | TASK 5の24案の再判定（0.100・2条件での再現、0.090・3条件の判定、全sampleの比較） |
| `candidates.json` | 試行1〜12の文面（置き換え前後）と、共通方針から外した文 |
| `sequence.json` | 試行1〜12の比較対象、fingerprint、`plan`と実測、3条件、集計、全sampleの確率差 |
| `prompt-identity.json` | 現行版・各試行・最終版の、ruleごとの質問hash、state hash、3種類のfingerprint。最終版の質問の全文 |
| `analysis.json` | 最終版のdev 3回の揺れ、testの全sample比較、S03・S04の確率の分布、揺れの幅を変えた再判定 |
| `self-certificate.json`、`self-audit-summary.json`、`self-audit.log`、`self-verify.json` | 自己監査のcertificate、要約、CLI出力、独立検証の出力 |
| `change-review.log` | 作業ツリーの差分に対するchange reviewのCLI出力（送信前のERROR） |
| `artifacts.json` | 上記ファイルと、読み取りだけに使った既存記録のbyte数とSHA-256 |

保存したのは、正規化した評価結果と監査metadataです。credential、Authorization header、providerのraw responseは保存していません。commit、push、branch作成は行っていません。

### 検証

プロンプトを固定した後に、`bun run typecheck`、`bunx --no-install biome check .`、`bun --no-env-file test --parallel --concurrent`、`bun run build`が成功しました。全テストは635 pass・5 skip・0 fail（640 tests、52 files）です。同じ全テストを`bun run test`（逐次実行）でも実行し、同じ件数でした。PowerShell／Windows依存の5 skipと、Biomeの`noSkippedTests`警告5件は既存のものです。

作業ツリーの差分に対するNoulintのchange review（Jev）は、providerへ送る前にfail closedしました（exit code 2）。差分は4ファイル、84,611 bytesで、研究記録の追記を含みます。20 obligationすべてが`request-not-admitted`のERRORになり、certificateは発行されていません。理由は前節と同じ`context-partition-base-exceeds-budget`、`input-byte-budget`、`state-plus-longest-question-budget`です。20 requestのどれにもusageとresponseの記録はなく、HTTP requestは送っていません。

差分のreviewを使えないため、Noulintの検証にはproject全体の自己監査を使いました。研究記録の本文を確定した後、実際のJev production adapterで次のコマンドを実行しました。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/self-certificate.json" --repo "." --replan
```

自己監査はexit code 0で終了しました。判定は3 ruleがPASS、16 ruleがUNCERTAIN、1 ruleがWARN（F06、0.820）で、BLOCKは0です。`--details`を指定していないので、詳細評価の質問は送っていません。

certificateを保存した後、研究記録を追記する前に、現行checkoutに対する独立検証と`--replan`を実行しました。結果は`verified`と`planHash reproduced`です。照合した内容は次のとおりです。

- 226 source（2,158,615 bytes、切り詰め0件）
- 20 rule・question・obligation・ContextPlan
- 140 partition/request、2,800 evaluation、20 aggregation

obligation IDの集合は、obligation一覧、planned、ContextPlan、evaluated、evaluation記録、aggregated、aggregation結果、状態の8か所で一致しました。全20件のevaluation/aggregation/certificate状態は`complete`です。140 requestはすべてHTTP 200で成功し、retry、failed attempt、unknown usageは0件です。全2,800 evaluationは`answered`で、provider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。

- plan ID: `mece:1c578e8977d6349c4566ef25646f120b43a453cd585997aa802887f37883b24f`
- plan hash: `12be4686d21da16b3a4e30b578c7c8db72cf2beaae24a6a7e5c94e9622928fa3`
- snapshot hash: `f2473e08c17bcca06fd6c46d48ff6d2209b1f5f224f36a4cbcf5f0c494e1893f`
- question manifest hash: `bd2a0c2259a1dd59b5e1361804694ffc7b6508dfa8c6ba78702732af2504c4a9`
- certificate hash: `88a078b5914487aa71b440bb5aaeb278bcb9630b68f91b0097f8abe3b9d3cb72`

question manifest hashは、前節の自己監査（`cd04a63f…`）から変わりました。S03とF06のrule質問を変えたためです。rule manifest hash（`2627761d…`）は前節と同じです。

前節の自己監査（現行版のプロンプト）と比べて、分類が変わったruleは次の3つです。sourceも変わっているため（研究記録の追記などで2,075,729→2,158,615 bytes、partitionは136→140）、プロンプトの変更だけによる差とはみなしません。S04はUNCERTAINのままですが、0.350から0.470に上がりました。

| rule | 前節の自己監査 | この自己監査 |
| --- | --- | --- |
| F01_SHARED_MUTABLE_STATE | PASS 0.300 | UNCERTAIN 0.330 |
| F04_EFFECT_LOCALITY | PASS 0.290 | UNCERTAIN 0.310 |
| F06_NONDETERMINISTIC_INPUT | UNCERTAIN 0.590 | WARN 0.820 |

F06のWARNを決めたpartitionは1つです。`src/git/command.ts`、`src/git/paths.ts`、`src/git/repository.ts`、`src/git/root.ts`、`src/type/git.ts`、`test/git-paths.test.ts`が入っていました。このpartitionで時刻・乱数・環境変数などを直接読む箇所を検索すると、`src/git/command.ts:30`の`process.env`の確認だけが見つかりました。Gitのrepository-local環境変数を拒否する処理です。このpartitionには、Gitを実行して結果を返す関数も入っています。`--details`を指定していないため、modelがどの箇所を根拠にしたかは記録にありません。

解釈: F06の文面から「明示的に渡すのが妥当か」という判断を外したため、外部プロセスを起動するadapterが環境を直接確認する処理も、対象に入りやすくなった可能性があります（「主観語の置き換え」の現在の判断）。このWARNはmodel judgmentの結果で、監査完全性の問題ではありません。自己監査の指摘を消す目的で、プロンプトやコードを変更してはいません。（後日の訂正）以前の前提: 文面による可能性を挙げましたが、切り分けていませんでした。判断を変えた根拠: F06の文面だけを変更前に戻して同じ対象を監査すると、F06はUNCERTAIN 0.640になりました。同じ日の現行版の文面ではWARN 0.840です。指摘に当たる処理は、このpartitionのコード上で確認できませんでした。現在の判断: このWARNは、F06の文面に起因すると判定しました（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。

自己監査のusageは140 request、input 1,101,290 tokens、output 66,780 tokensです。評価ハーネスの1,800 requestと合わせると、この作業の合計は1,940 request、input 7,554,741 tokens、output 925,380 tokensです。change reviewでは、requestを送っていません。

この自己監査は既存のpartition方式です。検出された874の依存関係のうち717はpartitionをまたぎ、同じ評価には一緒に入りません。今回確認したのは、source byte coverageと、実行・集約・certificateの整合性です。その717の関係を同時に評価したかどうかは未検証です。

自己監査と独立検証が終わった後に、次のものを研究記録へ追記しました。

- この節の要約の、検証の項目
- 保存した記録の表の`change-review.log`の行
- この「検証」のchange reviewと自己監査の部分
- 次の「残る制約と未検証事項」の、自己監査とchange reviewの項目

Git ignore対象の自己監査の記録と`artifacts.json`も、その後に保存しました。したがって、上のsnapshot hashは追記の直前の監査対象を表します。監査の後に、実装・テスト・プロンプトは変えていません。

### 残る制約と未検証事項

- S04: 共通方針から外した有限mappingの文は、S04の境界も担っていた可能性があります。最終版ではS04の確率が全体に上がり、testでは`rs-test-s04-clean`がUNCERTAINになりました。共通方針の文の削除とS03のcriteriaの変更のどちらによる変化かは、切り分けていません。S04に境界を戻す案は、測っていません。（後日の訂正）以前の前提: 原因を切り分けておらず、境界を戻す案も測っていませんでした。判断を変えた根拠: 切り分けの測定と2案の測定を行いました。現在の判断: 原因は共通方針の文の削除です。2案はどちらも採用条件を満たさず、S04は上の状態のままです（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。（後日の訂正）以前の前提: 2案はどちらも採用条件を満たさず、S04は上の状態のままとしていました。判断を変えた根拠: S04のcriteria案を、条件1Rと条件2〜5で、devの9組について判定し直しました。現在の判断: S04のcriteria案を採用しました。devのS04以外のsampleでのS04の平均は0.196〜0.199で、testの`rs-test-s04-clean`は最終版の2回ともPASS（0.150・0.160）です（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 試行1の採用は、揺れの幅0.090に依存します。0.100以上では、追加2との比較で条件1を満たしません。（後日の訂正）以前の前提: 揺れは0.090です。判断を変えた根拠: 揺れは0.120と再推定されました。現在の判断: 0.120では、2-Aの効果は「効果未確認」です（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。
- F01・F03・F04・F10・S07・S09・S10の主観語は、条件1の上限のため置き換えを採用できず、残っています。F02・F09・S04の主観語も残っています。このデータセットの件数で置き換えの効果を測る方法は、まだありません。
- S03のinstructionsは条件分岐全般に当てはまる文面のままで、S03以外のsampleでのS03の確率は変更前より高いままです。
- change用の質問と詳細評価の質問の判定精度は、測っていません。
- 最終版のtestは1回だけです。testの揺れは、現行版の2回の比較（最大0.070）しかありません。（後日の訂正）以前の前提: testの揺れは、`22ce7a37…`の2回の比較（最大0.070）しかありませんでした。判断を変えた根拠: 採用版（`8d981d0e…`）でtestを2回実行しました。現在の判断: 最終版の2回から求めたtestの揺れは0.110です。`3a7a13cd…`のtestは1回のままです（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- `rs-test-s02-clean`は、testの4回すべてでUNCERTAINです。S02は、この作業で変更していません。
- 自己監査のF06のWARN（0.820）が、F06の文面の変更によるものかどうかは切り分けていません。sourceも前節の自己監査から変わっています。（後日の訂正）以前の前提: 切り分けていませんでした。判断を変えた根拠: F06の文面だけを戻した自己監査と、同じ日の対照の自己監査を比べました。現在の判断: F06の文面に起因すると判定しました。修正案は採用条件を満たさず、WARNは残っています（「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節）。（後日の訂正）以前の前提: F06の文面を変えておらず、自己監査のF06のWARNは残っていました。判断を変えた根拠: F06にcriteriaを加える案（案B）が、devの3回で条件1〜6を満たしました（devのF06の12件は3回とも10/2/0/0、testは2回とも12/0/0/0）。案Bの版の自己監査では、F06はUNCERTAIN 0.570で、WARNを決めていたpartition（同じ内容、state hash `ea8908d6…`）は0.500でした。現在の判断: 案Bを採用しました。採否はdevの測定だけで判定し、自己監査の結果は判定に使っていません（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- Jevでは、作業ツリーの差分に対するchange reviewが、予算判定によって送信前にERRORになります。このため、この作業の差分はchange reviewで評価していません。
- 自己監査で、partitionをまたぐ717の依存関係を同時に評価したかどうかは未検証です。

## 2026-10-17 全テストの実行コマンド

今後の全テストは、`--parallel`と`--concurrent`を付けて実行します。

```sh
bun --no-env-file test --parallel --concurrent
```

`package.json`の`test` script、`README.md`、`README-ja.md`のコマンドも、この形に変更しました。`bun run test`を使う場合も、同じフラグで実行されます。

これより前の節に記録した全テストの結果は、記録した時点のコマンドによるものです。過去の記録なので、変更していません。

## 2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）

「2026-10-17 TASK 5 フォローアップ（プロンプト修正）」節（以下、プロンプト修正の節）の後のレビューで、次の5点を指摘されました。

- S04: プロンプト修正の節の試行1の時点で、devの記録にS04の確率の上昇が出ていました。採用条件が分類の件数だけを見ていたため通過し、testでは`rs-test-s04-clean`がUNCERTAINになりました。
- 2-A: 揺れを0.100以上として数えると、条件1を満たしません。揺れ0.090は、同じ日のdev 3回だけから求めた値です。
- F06: 主観語の置き換えで採用されたのはF06だけで、自己監査のWARN（0.820）もF06の1件だけです。原因は切り分けていませんでした。
- 指摘2: devのcleanは57/3から59/1に改善しましたが、testのcleanは58/2のままで、現行版1回目と同じです。
- 指摘4: 不採用の10案のうち7案は、比較対象がすでに6/0/0/0で、条件1を満たしようがありませんでした。

この節では、新しい測定と既存の記録で、これらを整理した結果を記録します。比較の起点は次の2つです。

- 現行版: プロンプト修正の節の最終版（project fingerprint `3a7a13cd…`）
- 変更前: TASK 5の最終版（`22ce7a37…`）。devの値には、「2026-10-17 TASK 5 フォローアップ（測定基盤）」節（以下、測定基盤の節）の追加測定2回（追加1・追加2、どちらも106/14/0/0）を使いました。

この作業で作った3案は、どれも採用条件を満たしませんでした。3案とも文面をbyte単位で戻したので、評価プロンプトは現行版のままです。`src/review/rules.ts`と`src/review/state.ts`は、HEAD（`6b40c56`）と同一です。閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter、評価データセット、`.noulint.json`、Git ignore設定、`AGENTS.md`は変更していません。test splitは一度も実行していません。（後日の訂正）以前の前提: 3案はどれも不採用で、評価プロンプトと評価データセットは変えず、testも実行していませんでした。判断を変えた根拠: 試行2を条件1Rと条件2〜5で判定し直しました。F06の評価データを追加して、試行3も測り直しました。現在の判断: 試行2を採用し、`src/review/rules.ts`はS04のcriteriaの分だけHEADと異なります。試行3は再び不採用です。評価データセットにはF06のsampleを12件加え、最終版でtestを2回実行しました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。

- 揺れ（作業1）: 現行版のdevを3回測ると、揺れは0.120でした（`rs-dev-f06-clean`、0.560・0.510・0.630）。0.090は、過去の採否に使った値として残します。作業2〜5の判定には、大きいほうの0.120を使いました。
- S04（作業2）: devのS04のviolation 3件は、変更前の2回より+0.150〜+0.280上がりました。現行版3回と変更前2回の6組すべてで、揺れを超えています。clean 3件の上昇は+0.000〜+0.040で、揺れの範囲内です。原因は、2-Aのうち、共通方針から有限mappingの文を外した変更です。戻す案（試行1）と、S04にcriteriaを加える案（試行2）を測りましたが、どちらも4条件を満たさず、不採用です。（後日の訂正）以前の前提: 試行2は条件1を満たさず、不採用としました。判断を変えた根拠: 回帰を元に戻す変更には条件1Rを使うことにして、devをさらに2回測りました。9組すべてで条件1R・2〜5を満たしました。現在の判断: 試行2を採用しました。devでは、S04以外のsampleでのS04の平均が0.196〜0.199になり、2-AによるS04の回帰は解消したと判断しました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 2-A（作業3）: 6組のうち、条件1を満たしたのは4組です。2-Aの効果は「効果未確認」です。2-AはS04の原因と特定されたので、作業2の結果に従いました。作業2で採用した案はないため、2-Aは現行版のまま残っています。（後日の訂正）以前の前提: 作業2で採用した案はありませんでした。判断を変えた根拠: 試行2を判定し直し、採用しました。現在の判断: 2-Aは戻しておらず、「効果未確認」のままです。2-AによるS04の回帰は、S04のcriteriaで補いました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- F06（作業4）: WARNを決めたのは、`src/git/command.ts`など6ファイルを含む1つのpartitionです。F06の文面だけを変更前に戻して自己監査を実行すると、F06はUNCERTAIN 0.640になりました。同じ日に現行版の文面で実行した対照は、WARN 0.840です。このpartitionで、指摘に当たる処理はコード上で確認できませんでした。そこで「F06の文面に起因する」と判定しました。F06の文面の修正案（試行3）は条件1を満たさず、不採用です。コードは変更していません。
- 指摘2（作業5）: 現行版のtestでUNCERTAINになったcleanは2件です。`rs-test-s02-clean`（0.440、変更前の2回との差+0.110・+0.090）は揺れの範囲内で、有意な悪化とは言えません。`rs-test-s04-clean`（0.310、差+0.180・+0.180）は揺れを超えました。ruleはS04_BEHAVIOR_EXTENSIONです。
- 指摘4（作業6）: 7案（F01・F03・F04・F10・S07・S09・S10）を、案ごとに「文面の変更のみで、効果は現行のデータでは測れない」と記録しました。これらの主観語は、不要と判定されたから残っているのではありません。置き換えの効果を判定できなかったため、残っています。
- 受け入れ条件（作業7）: 条件4（ruleごとに、clean sampleの確率が比較対象より揺れを超えて上がらない）を、今後のプロンプト変更の受け入れ条件として記録しました。過去の採否は、条件4で判定し直していません。条件4が以前はなかったことを、基準の穴として記録しました。
- 検証: typecheck、Biome、全テスト（`bun run test`）、buildは成功しました。全テストは635 pass・5 skip・0 failです。作業ツリーの差分に対するchange reviewは、Jevの予算判定により送信前にERRORになりました。最終の作業ツリーに対する自己監査（Jev）はexit code 0で終わり、certificateの独立検証は`verified`、`--replan`は`planHash reproduced`でした。判定はPASS 4、UNCERTAIN 15、WARN 1（F06、0.820）です。

### 揺れの再推定（作業1）

#### 以前の前提

測定基盤の節では、TASK 5の最終版（`22ce7a37…`）のdev 3回から、揺れを0.090と求めました。3回は、同じ日の約75分の間の測定です。プロンプト修正の節の採否は、この0.090で判定しました。同節の最終版（`3a7a13cd…`）のdev 3回（試行3、最終1回目、最終2回目）の最大差は0.110でしたが、判定には使っていません。

#### 判断を変えた根拠

プロンプトを変えずに、現行版（`3a7a13cd…`）でdev全120件を3回測りました（以下、現行1・現行2・現行3）。開始時刻は2026-10-17T21:01Z、21:03Z、21:05Zです（JSTでは2026-10-18）。3回とも、記録の3種類のfingerprintは現行版の値でした。120 sampleのIDとcontent hashも、3回で一致しました。

揺れは、測定基盤の節と同じ3手順で求めました。sampleごとに、対象ruleの確率の最大値と最小値の差を求めます。120 sampleでの最大値を揺れとします。確率は、0.001単位の整数に直して計算します。

| 項目 | 値 |
| --- | ---: |
| 揺れ（120 sampleの最大差） | 0.120 |
| 最大差のsample | `rs-dev-f06-clean`（現行1 0.560、現行2 0.510、現行3 0.630） |
| 対ごとの最大差 | 現行1と現行2 0.080、現行1と現行3 0.070、現行2と現行3 0.120 |
| sampleごとの差の平均・中央値 | 0.017・0.010 |
| 差が0のsample | 24/120 |
| 差が0.020以下・0.050以下のsample | 93/120・114/120 |
| 差が0.090を超えたsample | 1/120（`rs-dev-f06-clean`） |

参考として、現行版の6回でも最大差を求めました。プロンプト修正の節の3回（2026-10-17T01:32Z〜02:02Z）と、今回の3回です。最大差は0.120で、3回だけの値と同じでした（同じ`rs-dev-f06-clean`、0.590・0.520・0.620・0.560・0.510・0.630）。6回での、sampleごとの差の平均・中央値は0.026・0.020です。

3回の間で分類が変わったのは、次の3件です。件数に影響したのは、`rs-dev-f08-violation`と`rs-dev-s04-violation`の2件です。

| sample | 現行1 | 現行2 | 現行3 | 差 |
| --- | --- | --- | --- | ---: |
| `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | 0.010 |
| `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | 0.010 |
| `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | 0.020 |

devの値は次のとおりです。各セルは正解/UNCERTAIN/誤検出/見逃しの実測件数です。変更前の2回は、測定基盤の節の追加1・追加2と同じ記録です。右の3列は、作業2・4で測った案の値です（後述）。

| 区分 | 変更前 追加1 | 変更前 追加2 | 現行1 | 現行2 | 現行3 | 試行1 | 試行2 | 試行3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 全体120件 | 106/14/0/0 | 106/14/0/0 | 110/10/0/0 | 109/11/0/0 | 108/12/0/0 | 106/14/0/0 | 109/11/0/0 | 108/12/0/0 |
| clean 60件 | 57/3/0/0 | 57/3/0/0 | 59/1/0/0 | 59/1/0/0 | 59/1/0/0 | 59/1/0/0 | 59/1/0/0 | 59/1/0/0 |
| violation 60件 | 49/11/0/0 | 49/11/0/0 | 51/9/0/0 | 50/10/0/0 | 49/11/0/0 | 47/13/0/0 | 50/10/0/0 | 49/11/0/0 |
| typescript 40件 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 | 36/4/0/0 |
| python 40件 | 36/4/0/0 | 35/5/0/0 | 37/3/0/0 | 37/3/0/0 | 37/3/0/0 | 36/4/0/0 | 37/3/0/0 | 37/3/0/0 |
| rust 40件 | 34/6/0/0 | 35/5/0/0 | 37/3/0/0 | 36/4/0/0 | 35/5/0/0 | 34/6/0/0 | 36/4/0/0 | 35/5/0/0 |
| F01_SHARED_MUTABLE_STATE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F02_MUTATION_SCOPE | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F03_EFFECT_SEPARATION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F04_EFFECT_LOCALITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F05_HIDDEN_STATE_DEPENDENCY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F06_NONDETERMINISTIC_INPUT | 5/1/0/0 | 4/2/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 |
| F07_EXPLICIT_DATA_FLOW | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| F08_VALUE_TRANSFORMATION | 5/1/0/0 | 5/1/0/0 | 6/0/0/0 | 6/0/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 |
| F09_FUNCTION_COMPOSITION | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 |
| F10_FAILURE_AS_DATA | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S01_TYPE_MODULE_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S02_FUNCTION_RESPONSIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S03_VARIANT_EXTENSION | 3/3/0/0 | 4/2/0/0 | 5/1/0/0 | 5/1/0/0 | 5/1/0/0 | 3/3/0/0 | 5/1/0/0 | 5/1/0/0 |
| S04_BEHAVIOR_EXTENSION | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 | 3/3/0/0 |
| S05_LSP_PRECONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S06_LSP_POSTCONDITIONS | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S08_CONSUMER_INTERFACE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S09_IMPLEMENTATION_INTERFACE | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |
| S10_DEPENDENCY_INVERSION | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 | 6/0/0/0 |

#### 現在の判断

- 新しい値0.120を、0.090と並べて記録します。0.090は、測定基盤の節とプロンプト修正の節の採否に使った値として、そのまま残します。過去の採否は、0.120で判定し直していません。
- 作業2〜5の判定には、0.090と0.120のうち大きいほうの0.120を使いました。
- 版ごとに観測した最大差は、`078ec654…`が0.100（2回）、`22ce7a37…`が0.090（3回）、`3a7a13cd…`が0.110（プロンプト修正の節の3回）と0.120（今回の3回。6回でも0.120）です。

解釈と制限:

- 0.120も、観測した最大値です。統計的な信頼区間ではなく、今後の最大変動幅も保証しません。
- 最大差の`rs-dev-f06-clean`は、6回ともUNCERTAIN（0.510〜0.630）です。閾値0.3と0.7の間で揺れている値です。
- 今回の3回は、約5分の間に続けて測りました。プロンプト修正の節の3回とは約19時間離れています。報告modelは6回とも`jev-1.13.0`なので、modelの更新による変化は含みません。

### S04の確率の上昇（作業2）

#### 以前の前提

プロンプト修正の節は、S04の確率の上昇をtestの後に確認しました。原因は「共通方針から有限mappingの文を外したこと」と推定しました。ただし、同節の試行1（2-A）では文の削除とS03のcriteriaの変更を同時に行っており、切り分けの測定はしていませんでした。S04に境界を戻す案も、測っていませんでした（同節「S04の確率の変化（testの後に確認）」）。

#### 判断を変えた根拠

S04の6 sampleの確率は次のとおりです。差は、現行版3回と変更前2回の6組の差（現行版−変更前）の最小値と最大値です。

| sample | 変更前 追加1 | 変更前 追加2 | 現行1 | 現行2 | 現行3 | 差（6組） | 揺れ0.120との比較 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-s04-clean` | PASS 0.100 | PASS 0.110 | PASS 0.120 | PASS 0.110 | PASS 0.120 | +0.000〜+0.020 | 範囲内 |
| `py-dev-s04-clean` | PASS 0.120 | PASS 0.120 | PASS 0.140 | PASS 0.140 | PASS 0.130 | +0.010〜+0.020 | 範囲内 |
| `rs-dev-s04-clean` | PASS 0.130 | PASS 0.130 | PASS 0.170 | PASS 0.160 | PASS 0.170 | +0.030〜+0.040 | 範囲内 |
| `ts-dev-s04-violation` | UNCERTAIN 0.430 | UNCERTAIN 0.400 | UNCERTAIN 0.680 | UNCERTAIN 0.670 | UNCERTAIN 0.650 | +0.220〜+0.280 | 6組とも超える |
| `py-dev-s04-violation` | UNCERTAIN 0.310 | UNCERTAIN 0.370 | UNCERTAIN 0.530 | UNCERTAIN 0.520 | UNCERTAIN 0.540 | +0.150〜+0.230 | 6組とも超える |
| `rs-dev-s04-violation` | UNCERTAIN 0.470 | UNCERTAIN 0.450 | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | +0.220〜+0.260 | 6組とも超える |

S04の件数は、変更前が2回とも3/3/0/0、現行版が4/2/0/0・3/3/0/0・3/3/0/0です。violation 3件の上昇は、6組すべてで揺れの0.120を超えています。clean 3件の上昇は、6組すべてで揺れの範囲内です。

原因の変更を特定するため、記録のある全25回のdevで、S04の確率の分布を並べました。右の4列は、S04以外のruleの114 sampleでのS04の確率と、S03のclean 3件でのS04の確率です。S03のclean 3件は、有限で網羅的な注文状態の集合を、ラベルや判定に写す分岐です（manifestの`boundary`は3言語とも`finite-status-mapping`）。これらのsampleはS04について採点していないため、誤検出とは数えません。プロンプト修正の節の試行2〜12は、値の範囲で1行にまとめました。全25回の値は、`analysis.json`の`s04PerTrial`に保存しています。

| 測定 | project fingerprint | S04のclean（ts・py・rs） | S04のviolation（ts・py・rs） | S04以外の平均 | S04以外で0.3超 | S03のcleanでのS04（ts・py・rs） | S04の件数 |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| `078ec654…` 保存済み | `078ec654…` | 0.110・0.120・0.140 | 0.390・0.290・0.420 | 0.204 | 19/114 | 0.140・0.190・0.180 | 3/2/0/1 |
| `078ec654…` 再測定 | `078ec654…` | 0.110・0.130・0.130 | 0.410・0.330・0.470 | 0.201 | 22/114 | 0.140・0.180・0.170 | 3/3/0/0 |
| TASK 5の試行23 | `22ce7a37…` | 0.100・0.120・0.140 | 0.340・0.380・0.490 | 0.206 | 22/114 | 0.130・0.190・0.150 | 3/3/0/0 |
| 変更前 追加1 | `22ce7a37…` | 0.100・0.120・0.130 | 0.430・0.310・0.470 | 0.205 | 20/114 | 0.150・0.210・0.180 | 3/3/0/0 |
| 変更前 追加2 | `22ce7a37…` | 0.110・0.120・0.130 | 0.400・0.370・0.450 | 0.206 | 19/114 | 0.150・0.220・0.180 | 3/3/0/0 |
| プロンプト修正の試行1（2-A） | `4ebdd281…` | 0.110・0.130・0.160 | 0.670・0.540・0.660 | 0.338 | 54/114 | 0.280・0.330・0.300 | 3/3/0/0 |
| プロンプト修正の試行2〜12（11回） | 試行ごとに異なる | 0.090〜0.120・0.100〜0.140・0.130〜0.170 | 0.510〜0.690・0.500〜0.580・0.620〜0.710 | 0.322〜0.341 | 53〜57/114 | 0.230〜0.290・0.210〜0.360・0.260〜0.330 | 3/3/0/0（8回）、4/2/0/0（3回） |
| プロンプト修正の最終1回目 | `3a7a13cd…` | 0.120・0.120・0.160 | 0.670・0.590・0.670 | 0.336 | 54/114 | 0.280・0.340・0.300 | 3/3/0/0 |
| プロンプト修正の最終2回目 | `3a7a13cd…` | 0.120・0.120・0.160 | 0.650・0.550・0.710 | 0.338 | 56/114 | 0.290・0.350・0.330 | 4/2/0/0 |
| 現行1 | `3a7a13cd…` | 0.120・0.140・0.170 | 0.680・0.530・0.710 | 0.336 | 55/114 | 0.260・0.310・0.290 | 4/2/0/0 |
| 現行2 | `3a7a13cd…` | 0.110・0.140・0.160 | 0.670・0.520・0.690 | 0.338 | 55/114 | 0.310・0.310・0.290 | 3/3/0/0 |
| 現行3 | `3a7a13cd…` | 0.120・0.130・0.170 | 0.650・0.540・0.690 | 0.335 | 57/114 | 0.240・0.350・0.330 | 3/3/0/0 |
| この節の試行1（戻す案） | `4cdb9ac1…` | 0.110・0.120・0.130 | 0.410・0.320・0.470 | 0.208 | 23/114 | 0.150・0.230・0.150 | 3/3/0/0 |
| この節の試行2（criteria案） | `8d981d0e…` | 0.120・0.180・0.140 | 0.690・0.620・0.780 | 0.199 | 23/114 | 0.080・0.090・0.090 | 4/2/0/0 |
| この節の試行3（F06の案） | `5687db9d…` | 0.110・0.120・0.170 | 0.650・0.560・0.680 | 0.336 | 53/114 | 0.260・0.300・0.320 | 3/3/0/0 |

平均は、114 sampleの確率の合計から求めて、小数第3位に丸めました。変更前の追加2の正確な平均は0.20553で、小数第3位に丸めると0.206です。プロンプト修正の節の表は、同じ記録の値を0.205と記載しています。差は丸めによるもので、測定値は同じです。

事実:

- S04以外でのS04の平均は、2-Aを含まない5回で0.201〜0.206、0.3を超えるsampleは19〜22件です。2-Aを含む17回（プロンプト修正の節の試行1〜12、最終2回、現行版3回）では0.322〜0.341、53〜57件です。この節の試行3（2-Aを含む）も0.336、53件です。
- 変化は、2-Aを測ったプロンプト修正の節の試行1で始まり、その後のすべての測定で続いています。F06の変更（同節の試行3）は、変化が起きた後に加えたものです。
- S03のclean 3件でのS04の確率も、2-Aを含まない5回の0.130〜0.220から、2-Aを含む17回の0.210〜0.360に上がりました。
- 変更前と現行版で、S04の質問は同一です。ruleごとの質問のhash（change用・project用・両modeの詳細評価）が一致しました。送信前のJSONで違うのは、S03とF06の質問と、共通方針の有限mappingの文の有無だけです。S04の質問にはcriteriaがなく、有限mappingを除外する文は、共通方針のこの文だけでした。

2-Aは、共通方針の文の削除と、S03のcriteriaの変更からなります。どちらがS04を変えたかを切り分けるため、次の2案を作りました。

#### 戻す案と文面を直す案（試行1・試行2）

試行1（戻す案）は、共通方針に有限mappingの文を戻す案です。戻す位置は、2-Aで削除した位置（`Validation, parsing, setup, cleanup, and delegation …`の文の後）です。戻した後の`src/review/state.ts`は、2-Aを入れる前（`044c8dc`の親）のファイルとbyte単位で同一です（SHA-256 `39588ce0ddddc350c1c2160d22ddddf190994e8a58d5c31b0eb7f99703cff360`）。S03のcriteria（2-A）とF06の文面は、現行版のまま残しました。そのため試行1は、2-Aのうち文の削除だけを戻す測定です。

試行2（文面を直す案）は、S04にcriteriaを加える案です。instructionsと共通方針は変えていません。criteriaは、change用とproject用で共通です。

| 項目 | 現行版 | 試行2 |
| --- | --- | --- |
| criteria YES | なし | `The behavior has an open-ended set of implementations, and adding another implementation requires editing stable consumers or core logic that hard-code the existing implementations.` |
| criteria NO | なし | `Adding another implementation requires no edits to stable consumers or core logic, or the code is an exhaustive mapping over a finite set such as a protocol, CLI grammar, status set, release targets, or input-state distinction; such a mapping is not an open-ended set of implementations even when adding a member updates it.` |

YES側は、S04のinstructionsの`modification of stable consumers or core logic`を、既存の実装を固定で書いた箇所の編集として表しました。NO側は、共通方針から外した文と同じく、有限集合に対する網羅的なmappingを除外します。例の語は、2-AのS03のcriteriaと同じにしました。特定のプロジェクトの名前や構成、特定の言語の構文は含めていません。

各案では、送信前のJSONを現行版と比べ、次のことを確かめました。

- 試行1: 20 ruleの質問は同一で、stateの差は共通方針の1文だけである（project用、change用、両modeの詳細評価）。
- 試行2: 変わった質問はS04だけである（change用・project用・両modeの詳細評価）。stateは同一である。

採否は、プロンプト修正の節の3条件に条件4を加えた4条件で判定しました（揺れ0.120）。比較対象は現行1・現行2・現行3の3回で、3回すべてに対して4条件を満たす場合だけ採用とします。

各セルは正解/UNCERTAIN/誤検出/見逃しの件数です。「判定用」は、確率差0.120以内のsampleを比較対象と同じ評価として数え直した値です。条件の列は、条件1・2・3・4を満たすものを○、満たさないものを×で示します。

| 試行 | rule | 比較対象 | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | violation 60件：基準 → 実測 → 判定用 | 条件1・2・3・4 | 採否 |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | S04 | 現行1 | 4/2/0/0 → 3/3/0/0 → 3/3/0/0 | 110/10/0/0 → 106/14/0/0 → 107/13/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 51/9/0/0 → 47/13/0/0 → 48/12/0/0 | ×・○・○・○ | 不採用 |
| 1 | S04 | 現行2 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 109/11/0/0 → 106/14/0/0 → 107/13/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 50/10/0/0 → 47/13/0/0 → 48/12/0/0 | ×・○・○・× | 不採用 |
| 1 | S04 | 現行3 | 3/3/0/0 → 3/3/0/0 → 3/3/0/0 | 108/12/0/0 → 106/14/0/0 → 106/14/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 47/13/0/0 → 47/13/0/0 | ×・○・○・○ | 不採用 |
| 2 | S04 | 現行1 | 4/2/0/0 → 4/2/0/0 → 4/2/0/0 | 110/10/0/0 → 109/11/0/0 → 110/10/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 51/9/0/0 → 50/10/0/0 → 51/9/0/0 | ×・○・○・○ | 不採用 |
| 2 | S04 | 現行2 | 3/3/0/0 → 4/2/0/0 → 3/3/0/0 | 109/11/0/0 → 109/11/0/0 → 109/11/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 50/10/0/0 → 50/10/0/0 → 50/10/0/0 | ×・○・○・○ | 不採用 |
| 2 | S04 | 現行3 | 3/3/0/0 → 4/2/0/0 → 3/3/0/0 | 108/12/0/0 → 109/11/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ×・○・○・○ | 不採用 |

次の表は、揺れの0.120を超えて変わったsampleと、分類が変わったsampleです。確率は各sampleの対象ruleの値です。差は、現行1・現行2・現行3との差の順です。全120 sampleの値は`sequence.json`に保存しています。

| 試行 | sample | 現行1 | 現行2 | 現行3 | 測定 | 差（現行1・2・3） |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | `ts-dev-s03-violation` | UNCERTAIN 0.650 | UNCERTAIN 0.600 | UNCERTAIN 0.670 | UNCERTAIN 0.330 | -0.320・-0.270・-0.340 |
| 1 | `py-dev-s03-violation` | WARN 0.730 | WARN 0.700 | WARN 0.720 | UNCERTAIN 0.400 | -0.330・-0.300・-0.320 |
| 1 | `rs-dev-s03-violation` | WARN 0.830 | WARN 0.830 | WARN 0.840 | UNCERTAIN 0.620 | -0.210・-0.210・-0.220 |
| 1 | `ts-dev-s04-violation` | UNCERTAIN 0.680 | UNCERTAIN 0.670 | UNCERTAIN 0.650 | UNCERTAIN 0.410 | -0.270・-0.260・-0.240 |
| 1 | `py-dev-s04-violation` | UNCERTAIN 0.530 | UNCERTAIN 0.520 | UNCERTAIN 0.540 | UNCERTAIN 0.320 | -0.210・-0.200・-0.220 |
| 1 | `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | UNCERTAIN 0.470 | -0.240・-0.220・-0.220 |
| 1 | `rs-dev-f06-clean` | UNCERTAIN 0.560 | UNCERTAIN 0.510 | UNCERTAIN 0.630 | UNCERTAIN 0.640 | +0.080・+0.130・+0.010（現行2との差は条件4に反する） |
| 1 | `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | BLOCK 0.900 | +0.010・+0.010・+0.000（揺れの範囲内） |
| 1 | `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | -0.010・-0.010・+0.000（揺れの範囲内） |
| 2 | `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.780 | +0.070・+0.090・+0.090（揺れの範囲内） |
| 2 | `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | UNCERTAIN 0.670 | -0.030・-0.030・-0.020（揺れの範囲内） |
| 2 | `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | +0.000・+0.000・-0.010（揺れの範囲内） |

#### 現在の判断

- 判定: S04の確率の上昇は、violation 3件で揺れを超えています。clean 3件の上昇は、揺れの範囲内です。
- 原因: 2-Aのうち、共通方針から有限mappingの文を外した変更です。根拠は次の3点です。
  1. 変更前と現行版で、S04の質問は同一です。
  2. S04以外のsampleでのS04の分布は、2-Aを測った試行で変わり、その後のすべての測定で続いています。
  3. この文だけを戻した試行1では、S04の分布が変更前に近い値に戻りました（S04以外の平均0.208、0.3超23件、violation 0.320〜0.470、S03のcleanで0.150〜0.230）。2-Aを含まない5回の値は、0.201〜0.206、19〜22件、0.290〜0.490、0.130〜0.220です。S03のcriteriaは2-Aのままでした。
- 試行1は不採用です。3回の比較対象のすべてで条件1を満たさず、現行2との比較では条件4も満たしません（`rs-dev-f06-clean` +0.130）。文を戻すと、S03のviolation 3件も揺れを超えて下がり（-0.210〜-0.340）、S03の件数は5/1/0/0から3/3/0/0になりました。
- 試行2は不採用です。3回の比較対象のすべてで条件1を満たしません。条件2〜4は満たし、揺れを超えて変わったsampleはありませんでした。（後日の訂正）以前の前提: 試行2は、条件1を満たさないため不採用としました。判断を変えた根拠: 条件1は対象ruleの改善を求める条件で、回帰を元に戻す変更には合いません。条件1Rと条件5を測定の前に定め、devをさらに2回測って、3回の測定と比較対象3回の9組で判定しました。9組すべてで条件1R・2〜5を満たしました。現在の判断: 試行2を採用しました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 2案とも、変更したファイル（`src/review/state.ts`、`src/review/rules.ts`）をbyte単位で戻しました（SHA-256 `6b328f141df9706c1012386f032759e2661e6292c70883249c9d855b8684ff41`、`351806c576e09017cb7e08ee712930546f90dfe5bb5a9dfc3a36fb3cf382f893`）。戻した後、3種類のfingerprintとruleごとのhashが現行版と一致することを確かめてから、次の測定へ進みました。現行版のS04は、上の状態のままです。（後日の訂正）以前の前提: 現行版のS04は、上の状態のままでした。判断を変えた根拠: 試行2を、条件1Rと条件2〜5で判定し直して採用しました。現在の判断: `src/review/rules.ts`は試行2の文面です（SHA-256 `cff46853e4a38c30bda3800fe549713417ab0e3a8ba60161173ce4914943906a`）。`src/review/state.ts`は上のSHA-256のままです（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。

解釈:

- 試行1の結果から、有限mappingの文は、S04の境界だけでなく、S03のviolationの検出も抑えていたと考えられます。2-Aで文を外したとき、S03のcleanは下がり（「2-Aの効果（作業3）」）、S04のviolationと、S04以外のsampleでのS04は上がりました。
- 試行2は、S04以外のsampleでのS04の分布を、変更前に近い値に戻しました（平均0.199、0.3超23件。2-Aを含まない5回は0.201〜0.206、19〜22件）。S03のcleanでのS04も、0.080〜0.090になりました。S04のviolationは0.620〜0.780で、現行版の水準を保ちました。ただし、S04以外のsampleでの分布は4条件に入っていないため、採否の根拠にはしていません。
- 試行2で条件1を満たすには、比較対象でUNCERTAINだったS04のviolationのうち少なくとも1件が、揺れの0.120を超えて上がり、WARN以上になる必要がありました。

### 2-Aの効果（作業3）

#### 以前の前提

プロンプト修正の節は、2-A（同節の試行1）を、当時の比較対象（`22ce7a37…`の追加1・追加2）の両方に対して3条件を満たすとして採用しました。この採用は揺れ0.090に依存し、0.100以上では追加2との比較で条件1を満たさないことも、同節に記録していました。

#### 判断を変えた根拠

現行版の3回と変更前の2回の6組で、S03を対象ruleとして4条件を判定しました（揺れ0.120）。現行版には、2-AのほかにF06の変更（プロンプト修正の節の試行3）も入っています。対象6件はS03のsampleなので、主に2-Aの効果が表れると考えられます。ただし、1 requestに20 questionが入るため、F06の変更の影響も含み得ます。全体とcleanの値には、F06の変更の効果も入ります。

| 現行版 | 変更前 | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | violation 60件：基準 → 実測 → 判定用 | 条件1・2・3・4 |
| --- | --- | --- | --- | --- | --- | --- |
| 現行1 | 追加1 | 3/3/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 110/10/0/0 → 109/11/0/0 | 57/3/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 51/9/0/0 → 50/10/0/0 | ○・○・○・○ |
| 現行1 | 追加2 | 4/2/0/0 → 5/1/0/0 → 4/2/0/0 | 106/14/0/0 → 110/10/0/0 → 108/12/0/0 | 57/3/0/0 → 59/1/0/0 → 58/2/0/0 | 49/11/0/0 → 51/9/0/0 → 50/10/0/0 | ×・○・○・○ |
| 現行2 | 追加1 | 3/3/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 109/11/0/0 → 108/12/0/0 | 57/3/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ○・○・○・○ |
| 現行2 | 追加2 | 4/2/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 109/11/0/0 → 108/12/0/0 | 57/3/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ○・○・○・○ |
| 現行3 | 追加1 | 3/3/0/0 → 5/1/0/0 → 5/1/0/0 | 106/14/0/0 → 108/12/0/0 → 108/12/0/0 | 57/3/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ○・○・○・○ |
| 現行3 | 追加2 | 4/2/0/0 → 5/1/0/0 → 4/2/0/0 | 106/14/0/0 → 108/12/0/0 → 107/13/0/0 | 57/3/0/0 → 59/1/0/0 → 58/2/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ×・○・○・○ |

S03の6 sampleの確率は次のとおりです。差は、6組の差（現行版−変更前）の最小値と最大値です。

| sample | 変更前 追加1 | 変更前 追加2 | 現行1 | 現行2 | 現行3 | 差（6組） |
| --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-s03-clean` | PASS 0.290 | PASS 0.290 | PASS 0.180 | PASS 0.190 | PASS 0.190 | -0.110〜-0.100 |
| `py-dev-s03-clean` | UNCERTAIN 0.370 | UNCERTAIN 0.350 | PASS 0.230 | PASS 0.210 | PASS 0.240 | -0.160〜-0.110 |
| `rs-dev-s03-clean` | UNCERTAIN 0.330 | PASS 0.300 | PASS 0.170 | PASS 0.170 | PASS 0.170 | -0.160〜-0.130 |
| `ts-dev-s03-violation` | UNCERTAIN 0.660 | UNCERTAIN 0.650 | UNCERTAIN 0.650 | UNCERTAIN 0.600 | UNCERTAIN 0.670 | -0.060〜+0.020 |
| `py-dev-s03-violation` | WARN 0.750 | WARN 0.720 | WARN 0.730 | WARN 0.700 | WARN 0.720 | -0.050〜+0.010 |
| `rs-dev-s03-violation` | WARN 0.780 | WARN 0.790 | WARN 0.830 | WARN 0.830 | WARN 0.840 | +0.040〜+0.060 |

事実:

- 条件1を満たさない2組は、どちらも追加2との比較です。追加2の`py-dev-s03-clean`はUNCERTAIN 0.350です。現行1（0.230）と現行3（0.240）との差-0.120と-0.110は揺れの範囲内なので、判定用の対象6件が4/2/0/0のままになり、正解が増えません。
- 揺れを超えて変わったsampleは、S03のclean 2件（`py-dev-s03-clean`は4組、`rs-dev-s03-clean`は6組）、F06の`py-dev-f06-clean`（6組、-0.140〜-0.170）、S04のviolation 3件（6組）です。
- 揺れを超えて上がったcleanはありません。cleanの上昇の最大は、`rs-dev-f06-clean`の+0.110でした。

#### 現在の判断

- 2-Aの効果は、揺れの0.120を超えると確認できませんでした。「効果未確認」とします。
- 6組のすべてで、条件2〜4は満たしました。誤検出と見逃しは0件のままで、cleanのUNCERTAINは3件から1件に減り、揺れを超えて上がったcleanはありません。
- ただし作業2で、2-Aのうち共通方針の文の削除が、S04の確率の上昇の原因と特定されました。testでも、`rs-test-s04-clean`が揺れを超えて上がっています（作業5）。そのため、「主観表現の除去であり、揺れを超える悪化がない」という維持の理由は、2-Aには使っていません。この作業の手順では、2-AがS04の原因と特定された場合は、作業2の結果に従います。作業2では、文を戻す案もS04のcriteria案も、採用条件を満たしませんでした。2-Aは戻しておらず、現行版のまま残っています。（後日の訂正）以前の前提: 文を戻す案もS04のcriteria案も、採用条件を満たさないとしていました。判断を変えた根拠: S04のcriteria案を、条件1Rと条件2〜5で判定し直しました。現在の判断: S04のcriteria案を採用しました。2-Aは戻しておらず、「効果未確認」のままです（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 過去の採否（プロンプト修正の節で2-Aを採用したこと）は、0.120で判定し直していません。

### 自己監査のF06のWARN（作業4）

#### 以前の前提

プロンプト修正の節の自己監査では、WARNになったのはF06（0.820）だけでした。同節は、WARNを決めたpartitionの内容を記録しましたが、F06の文面の変更によるものかどうかは切り分けていませんでした。

#### 判断を変えた根拠

対象の位置と出力:

- CLIの出力は、`WARN      F06_NONDETERMINISTIC_INPUT: 0.820`の1行です。`--details`を指定していないため、行番号や理由の文は出力されていません。System One（Jev）の回答は、質問ごとの確率だけです。
- certificateでは、F06のaggregationを決めたpartition（`decisivePartitionIds`）は1つです（`partition:84041f07…`、140 partitionのうちindex 47）。このpartitionのF06のevaluationは`answered`、WARN、0.82です。
- このpartitionには、`src/git/command.ts`、`src/git/paths.ts`、`src/git/repository.ts`、`src/git/root.ts`、`src/type/git.ts`、`test/git-paths.test.ts`の6ファイルが入っています。

切り分けの方法:

- `src/review/rules.ts`のF06の文面だけを、change用・project用とも変更前（`22ce7a37…`）の文面に戻しました。

| 項目 | 現行版 | 戻した文面 |
| --- | --- | --- |
| F06のinstructionsの該当部分 | `non-deterministic input that it reads itself instead of receiving it as a parameter or injected dependency?` | `non-deterministic input that could reasonably be supplied explicitly?` |

- 戻した版のfingerprintは、project `4ebdd281…`、change `08e1a083…`、detail `524dac85…`です。プロンプト修正の節の試行1（2-A）と同じ値です。変更前に2-Aだけを加えた状態と、同じ質問になるためです。送信前のJSONで変わったのは、F06の質問（change用・project用・両modeの詳細評価）だけです。
- providerへ送らない監査（requestをローカルのstubで受け、partitionの確認用のcertificateだけを作る）で、partitionを先に確かめました。戻した版と現行版で、140 partitionのうち違うのは、`src/review/rules.ts`を含む2つ（index 94・95）だけです。WARNを決めたpartition（index 47）は、IDとstate hash（`ea8908d6…`）が3回の自己監査で同じです。
- 戻した状態で、production経路の自己監査を1回実行しました。その後`src/review/rules.ts`をbyte単位で戻し（SHA-256 `351806c5…`）、3種類のfingerprintとruleごとのhashが現行版と一致することを確かめました。
- 対照として、同じ日に現行版の文面でも自己監査を1回実行しました。対照は、作業2・4の3案を測って文面を戻した後に実行しました。2回の監査で、226 sourceのうち内容が違うのは`src/review/rules.ts`だけです。snapshot hashの差には、その間にGit ignore対象の測定記録が3件増え、除外の一覧が変わったことも含まれます。
- 対照のindex 47のrequestは、プロンプト修正の節の自己監査とrequest hashまで同一です（`58d27ee9…`）。同じrequestに対するF06の値は、0.820（プロンプト修正の節の自己監査）と0.840（対照）でした。

3回の自己監査の結果は次のとおりです。

| rule | プロンプト修正の節の自己監査 | F06だけを戻した版 | 対照（現行版の文面） |
| --- | --- | --- | --- |
| F01_SHARED_MUTABLE_STATE | UNCERTAIN 0.330 | UNCERTAIN 0.320 | UNCERTAIN 0.320 |
| F02_MUTATION_SCOPE | UNCERTAIN 0.430 | UNCERTAIN 0.430 | UNCERTAIN 0.430 |
| F03_EFFECT_SEPARATION | UNCERTAIN 0.350 | UNCERTAIN 0.380 | UNCERTAIN 0.360 |
| F04_EFFECT_LOCALITY | UNCERTAIN 0.310 | UNCERTAIN 0.320 | UNCERTAIN 0.320 |
| F05_HIDDEN_STATE_DEPENDENCY | UNCERTAIN 0.620 | UNCERTAIN 0.640 | UNCERTAIN 0.600 |
| F06_NONDETERMINISTIC_INPUT | WARN 0.820 | UNCERTAIN 0.640 | WARN 0.840 |
| F07_EXPLICIT_DATA_FLOW | UNCERTAIN 0.510 | UNCERTAIN 0.520 | UNCERTAIN 0.500 |
| F08_VALUE_TRANSFORMATION | UNCERTAIN 0.320 | UNCERTAIN 0.320 | UNCERTAIN 0.320 |
| F09_FUNCTION_COMPOSITION | UNCERTAIN 0.410 | UNCERTAIN 0.450 | UNCERTAIN 0.410 |
| F10_FAILURE_AS_DATA | UNCERTAIN 0.530 | UNCERTAIN 0.550 | UNCERTAIN 0.550 |
| S01_TYPE_MODULE_RESPONSIBILITY | UNCERTAIN 0.510 | UNCERTAIN 0.500 | UNCERTAIN 0.550 |
| S02_FUNCTION_RESPONSIBILITY | UNCERTAIN 0.480 | UNCERTAIN 0.540 | UNCERTAIN 0.530 |
| S03_VARIANT_EXTENSION | UNCERTAIN 0.590 | UNCERTAIN 0.580 | UNCERTAIN 0.570 |
| S04_BEHAVIOR_EXTENSION | UNCERTAIN 0.470 | UNCERTAIN 0.510 | UNCERTAIN 0.500 |
| S05_LSP_PRECONDITIONS | PASS 0.280 | PASS 0.300 | PASS 0.300 |
| S06_LSP_POSTCONDITIONS | PASS 0.230 | PASS 0.230 | PASS 0.220 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | UNCERTAIN 0.410 | UNCERTAIN 0.420 | UNCERTAIN 0.420 |
| S08_CONSUMER_INTERFACE | UNCERTAIN 0.320 | PASS 0.270 | UNCERTAIN 0.330 |
| S09_IMPLEMENTATION_INTERFACE | PASS 0.140 | PASS 0.140 | PASS 0.140 |
| S10_DEPENDENCY_INVERSION | UNCERTAIN 0.410 | UNCERTAIN 0.390 | UNCERTAIN 0.410 |

対照でF06の値が大きかった上位5つのpartitionの値は次のとおりです。partition IDは、3回の自己監査で同じです。

| partition index | プロンプト修正の節の自己監査 | F06だけを戻した版 | 対照 |
| ---: | --- | --- | --- |
| 47 | WARN 0.820 | UNCERTAIN 0.640 | WARN 0.840 |
| 39 | UNCERTAIN 0.650 | UNCERTAIN 0.420 | UNCERTAIN 0.680 |
| 64 | UNCERTAIN 0.580 | UNCERTAIN 0.350 | UNCERTAIN 0.590 |
| 99 | UNCERTAIN 0.690 | UNCERTAIN 0.400 | UNCERTAIN 0.670 |
| 100 | UNCERTAIN 0.650 | UNCERTAIN 0.320 | UNCERTAIN 0.660 |

事実:

- F06だけを戻すと、F06はWARN 0.840からUNCERTAIN 0.640になりました（対照との差-0.200）。戻した版でも、F06の最大はindex 47です。
- index 47以外の上の4つのpartitionでも、F06の値は対照より0.240〜0.340低くなりました。
- ほかの19 ruleの差（戻した版−対照）は-0.060〜+0.040です。分類が変わったのは、S08（UNCERTAIN 0.330→PASS 0.270）だけです。

コード上の確認:

- index 47のpartitionで、時刻、乱数、環境変数、process stateを直接読む箇所を検索しました。見つかったのは`src/git/command.ts:30`だけです。`runGit`が、Gitのrepository-localの環境変数（`GIT_DIR`など15個）が設定されていないかを確認し、設定されていればエラーにする処理です。`runGit`は、その後に外部の`git`プロセスを実行して出力を返します。
- `src/git/paths.ts`と`src/git/root.ts`は、Gitを実行する関数（`GitRunner`）とfilesystemの`stat`を、引数や依存のobjectとして受け取ります。実際の`runGit`と`statSync`を渡しているのは、`src/git/repository.ts`です。作業ディレクトリも引数で受け取ります。
- 解釈: `runGit`は、外部プロセスと環境を扱うこと自体が責務のadapterです。F06が対象とする「それ以外は決定的な業務・計算のlogic」が、非決定的な入力を自分で読む箇所は、このpartitionでは確認できませんでした。現行版の文面（`reads itself instead of receiving it as a parameter or injected dependency`）は、adapterが環境を確認する処理にも、字義どおりには当てはまります。戻した文面（`could reasonably be supplied explicitly`）では、明示的に渡すのが妥当かどうかをmodelが判断します。

判定: 文面を戻すとWARNが消え、指摘の内容はコード上で確認できませんでした。そこで、「F06の文面に起因する」と判定しました。

#### F06の文面の修正案（試行3）

文面に起因すると判定したので、F06の文面の修正案を作り、作業2と同じ4条件でdevを測りました。修正案は、除外の文に、外部とのやり取りが責務のinfrastructure adapterを加えるものです。change用とproject用で同じです。instructionsの前半（現行版の判定基準）は変えていません。

| 置き換え前 | 置き換え後 |
| --- | --- |
| `passes them explicitly into the operation that uses them.` | `passes them explicitly into the operation that uses them, or an infrastructure adapter whose own responsibility is to interact with the process, environment, clock, or another external system.` |

送信前のJSONを現行版と比べ、変わった質問はF06だけ（change用・project用・両modeの詳細評価）で、stateは同一であることを確かめました。採否の決め方と表の見方は、作業2と同じです。

| 試行 | rule | 比較対象 | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | violation 60件：基準 → 実測 → 判定用 | 条件1・2・3・4 | 採否 |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | F06 | 現行1 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 110/10/0/0 → 108/12/0/0 → 110/10/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 51/9/0/0 → 49/11/0/0 → 51/9/0/0 | ×・○・○・○ | 不採用 |
| 3 | F06 | 現行2 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 109/11/0/0 → 108/12/0/0 → 109/11/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 50/10/0/0 → 49/11/0/0 → 50/10/0/0 | ×・○・○・○ | 不採用 |
| 3 | F06 | 現行3 | 5/1/0/0 → 5/1/0/0 → 5/1/0/0 | 108/12/0/0 → 108/12/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 49/11/0/0 → 49/11/0/0 | ×・○・○・○ | 不採用 |

F06の6 sampleの確率は次のとおりです。

| sample | 変更前 追加1 | 変更前 追加2 | 現行1 | 現行2 | 現行3 | 試行3 |
| --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-f06-clean` | PASS 0.210 | PASS 0.210 | PASS 0.260 | PASS 0.240 | PASS 0.290 | PASS 0.220 |
| `py-dev-f06-clean` | PASS 0.290 | UNCERTAIN 0.310 | PASS 0.140 | PASS 0.150 | PASS 0.150 | PASS 0.160 |
| `rs-dev-f06-clean` | UNCERTAIN 0.530 | UNCERTAIN 0.520 | UNCERTAIN 0.560 | UNCERTAIN 0.510 | UNCERTAIN 0.630 | UNCERTAIN 0.550 |
| `ts-dev-f06-violation` | WARN 0.870 | WARN 0.890 | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.940 | BLOCK 0.920 |
| `py-dev-f06-violation` | WARN 0.890 | BLOCK 0.900 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.930 |
| `rs-dev-f06-violation` | BLOCK 0.900 | WARN 0.890 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.910 |

試行3で揺れを超えて変わったsampleは、ありません。分類が変わったのは次の4件で、どれも揺れの範囲内です。

| 試行 | sample | 現行1 | 現行2 | 現行3 | 測定 | 差（現行1・2・3） |
| ---: | --- | --- | --- | --- | --- | --- |
| 3 | `py-dev-s10-violation` | WARN 0.890 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | +0.010・+0.010・+0.010 |
| 3 | `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | UNCERTAIN 0.680 | -0.030・-0.010・-0.010 |
| 3 | `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | -0.010・-0.010・+0.000 |
| 3 | `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | +0.000・+0.000・-0.010 |

#### 現在の判断

- 自己監査のF06のWARNは、F06の文面に起因すると判定しました。Noulint自身のコードは変更していません。
- 試行3は、3回の比較対象のすべてで条件1を満たさず、不採用です。条件2〜4は満たしました。`src/review/rules.ts`をbyte単位で戻し、3種類のfingerprintとruleごとのhashが現行版と一致することを確かめました。F06の文面は現行版のままで、自己監査のWARNは残ります（対照で0.840）。（後日の訂正）以前の前提: F06の文面を変えておらず、自己監査のF06のWARNは残っていました。判断を変えた根拠: F06にcriteriaを加える案（案B）が、devの3回で条件1〜6を満たしました（devのF06の12件は3回とも10/2/0/0、testは2回とも12/0/0/0）。案Bの版の自己監査では、F06はUNCERTAIN 0.570で、WARNを決めていたpartition（同じ内容、state hash `ea8908d6…`）は0.500でした。現在の判断: 案Bを採用しました。採否はdevの測定だけで判定し、自己監査の結果は判定に使っていません（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- 自己監査の結果だけを理由に、文面は変えていません。試行3の採否は、devの4条件だけで決めました。試行3の文面では、自己監査を実行していません。

解釈と制限:

- devのF06の6件のうち、UNCERTAINは`rs-dev-f06-clean`だけです。このsampleは、揺れが最も大きいsampleでもあります（0.510〜0.630）。F06で条件1を満たすには、このsampleが比較対象の3回のどれからも揺れの0.120を超えて下がり、PASSになる必要があります。（後日の訂正）以前の前提: devのF06は6件で、条件1を満たす余地は`rs-dev-f06-clean`だけでした。判断を変えた根拠: F06のsampleを加え、devのF06は12件になりました。採用版では、`rs-dev-f06-clean`に加えて、追加したclean 3件もUNCERTAINです（0.530〜0.650）。現在の判断: 試行3では、追加したclean 3件が揺れの0.140を超えて下がりましたが、PASSにならず、条件1を満たしませんでした（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- devのF06のsampleは、時刻を読む業務計算（violation）と、entry functionが時刻を読んで計算に渡す例（clean、`boundary`は`entrypoint-reads-clock`）です。外部プロセスや環境を扱うadapterの例はありません。そのため、試行3の除外の文が、自己監査で見た判断を変えるかどうかは、devでは測れません。新しい評価データは追加していません。（後日の訂正）以前の前提: devにadapterの例がなく、試行3の効果をdevでは測れませんでした。判断を変えた根拠: F06の定義から、環境を読むadapterのclean（`boundary`は`adapter-reads-environment`）と、環境を自分で読むviolationを作り、3言語のdevとtestに1件ずつ加えました。試行3を新しいdevで3回測ると、追加したclean 3件は揺れを超えて下がりましたが、UNCERTAIN（0.330〜0.450）のままで、条件1を満たしませんでした。現在の判断: 試行3は不採用のままで、F06の文面は変えていません（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 文面ごとの自己監査は、現行版の文面が3回（0.820、0.840、最終の自己監査の0.820）、戻した文面が1回（0.640）です。（後日の訂正）以前の前提: 現行版のF06の文面での自己監査は3回でした。判断を変えた根拠: S04のcriteriaを加えた最終版で、自己監査をもう1回実行しました。F06の文面は現行版と同じです。現在の判断: 現行版のF06の文面での自己監査は4回（0.820、0.840、0.820、0.810）です。4回目もWARNで、WARNを決めたpartitionは同じ内容です（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。（後日の訂正）以前の前提: F06の文面ごとの自己監査は、現行版の文面が4回、戻した文面が1回でした。判断を変えた根拠: F06のinstructionsを現行版のままにしてcriteriaを加えた版（案B）で、自己監査を1回実行しました。現在の判断: 案Bの文面での自己監査は1回で、F06はUNCERTAIN 0.570です。現行版の文面でWARNを決めていたpartitionと同じ内容のpartitionは、0.500でした（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。

### testのcleanのUNCERTAIN（作業5、指摘2）

testは実行せず、既存の記録だけを使いました。変更前（`22ce7a37…`）のtestは、`2026-10-17-jev-simplification-test-final.jsonl`（1回目）と`2026-10-17-jev-manual-test.jsonl`（2回目）です。現行版のtestは、`2026-10-17-jev-prompt-revision-final-test.jsonl`（1回）です。3つの記録とも、全120応答の報告modelは`jev-1.13.0`で、fingerprintはそれぞれの版の値です。

現行版のtestでUNCERTAINになったclean sampleは、次の2件です。差は、変更前の1回目・2回目との差（現行版−変更前）です。

| sample | rule | 変更前 1回目 | 変更前 2回目 | 現行版 | 差 | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `rs-test-s02-clean` | S02_FUNCTION_RESPONSIBILITY | UNCERTAIN 0.330 | UNCERTAIN 0.350 | UNCERTAIN 0.440 | +0.110・+0.090 | 揺れの範囲内。有意な悪化とは言えない |
| `rs-test-s04-clean` | S04_BEHAVIOR_EXTENSION | PASS 0.130 | PASS 0.130 | UNCERTAIN 0.310 | +0.180・+0.180 | 揺れを超える |

事実:

- testのcleanは、変更前の2回が58/2/0/0と57/3/0/0、現行版が58/2/0/0です。変更前のUNCERTAINは、1回目が`rs-test-s02-clean`と`ts-test-s02-clean`、2回目がその2件と`py-test-s03-clean`でした。現行版では、`ts-test-s02-clean`がPASS 0.290、`py-test-s03-clean`がPASS 0.200になり、`rs-test-s04-clean`が新たにUNCERTAINになりました。件数は同じでも、内訳は変わっています。
- 揺れの0.120を超えて変わったtestのcleanは、S04の3件だけで、3件とも上がりました（`ts-test-s04-clean` +0.130・+0.140、`py-test-s04-clean` +0.160・+0.160、`rs-test-s04-clean` +0.180・+0.180）。PASSのままの2件は、件数を変えていません。
- `rs-test-s02-clean`は、`078ec654…`以降のtest 4回（`078ec654…` 0.400、`22ce7a37…` 0.330・0.350、現行版 0.440）のすべてでUNCERTAINです。2026-10-16 baseline（`8ae4df74…`）のtestでは、PASS 0.190でした。S02のrule質問は、`078ec654…`から現行版まで同じです。

解釈: `rs-test-s04-clean`の上昇は、作業2で特定したS04の原因（共通方針の文の削除）による変化と同じ向きです。testの揺れは測っていないため、判定にはdevの0.120を使いました。testの結果を見て、プロンプトは変えていません。（後日の訂正）以前の前提: testの揺れは測っておらず、devの0.120を使いました。判断を変えた根拠: 最終版でtestを2回実行し、揺れを0.110と求めました。`rs-test-s04-clean`は2回ともPASS（0.150・0.160）でした。現在の判断: `3a7a13cd…`での`rs-test-s04-clean`の上昇は、最終版では解消しています。`3a7a13cd…`との差（-0.160・-0.150）は、testの揺れ0.110とdevの揺れ0.140のどちらも超えます（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。

### 主観語を残した7案（作業6、指摘4）

新しい評価データは追加していません。次の7案は、プロンプト修正の節の試行6〜12です。7案とも、主観語の置き換えだけを行った案です。比較対象（同節の試行3）で対象ruleがすでに6/0/0/0だったため、条件1（正解が増える、または正解が同じでUNCERTAINが減る）を満たす余地がありませんでした。置き換え前後の文面は、同節の「各案の文面」の表にあります。

| 試行 | rule | 置き換えた語句 | 対象6件：基準 → 実測 → 判定用 | 条件1・2・3 | 記録 |
| ---: | --- | --- | --- | --- | --- |
| 6 | F01 | `not reasonably necessary` | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | ×・○・○ | 文面の変更のみで、効果は現行のデータでは測れない |
| 7 | F03 | `unnecessarily`、`could reasonably remain independent` | 6/0/0/0 → 4/2/0/0 → 4/2/0/0 | ×・○・× | 文面の変更のみで、効果は現行のデータでは測れない（悪化は測れた。後述） |
| 8 | F04 | `hidden`、`surprising`、`difficult to identify`、`difficult to control` | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | ×・○・○ | 文面の変更のみで、効果は現行のデータでは測れない |
| 9 | F10 | `could reasonably be represented explicitly` | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | ×・○・○ | 文面の変更のみで、効果は現行のデータでは測れない |
| 10 | S07 | `reasonable` | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | ×・○・○ | 文面の変更のみで、効果は現行のデータでは測れない |
| 11 | S09 | `irrelevant`、`meaningless`、`inappropriate` | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | ×・○・○ | 文面の変更のみで、効果は現行のデータでは測れない |
| 12 | S10 | `appropriate`、`reasonably`、`meaningful` | 6/0/0/0 → 6/0/0/0 → 6/0/0/0 | ×・○・○ | 文面の変更のみで、効果は現行のデータでは測れない |

- この7 ruleで主観語が残っているのは、置き換えが不要と判定されたからではありません。比較対象がすでに6/0/0/0で、条件1で改善を示す余地がなかったためです。この測定からは、主観語が必要だという証拠も、置き換えが不要だという証拠も得られていません。
- F03（試行7）では、改善の効果は測れませんが、悪化は測れました。`ts-dev-f03-clean`（0.170→0.370）と`rs-dev-f03-clean`（0.130→0.310）がUNCERTAINになり、条件3も満たしませんでした。
- 不採用の10案のうち残る3案（F02・F09・S04、同節の試行2・4・5）は、比較対象が3/3/0/0で、件数が変わらず条件1を満たしませんでした。この3 ruleの主観語も残っています。
- 解釈: 各ruleのdevは6件です。対象ruleがすでに6/0/0/0のとき、文面の変更で測れるのは悪化だけです。置き換えによる改善を測るには、境界に近いsampleを加えるなど、評価データの側の変更が必要と考えられます。

### 受け入れ条件4（作業7）

#### 以前の前提

TASK 5の採用条件は条件1・2、プロンプト修正の節の採用条件は条件1〜3でした。どれも分類の件数を見る条件です。確率差が一定の幅（TASK 5は0.100、プロンプト修正の節は揺れの0.090）以内のsampleは、比較対象と同じ評価として数えます。そのため、PASSのままの上昇や、UNCERTAINのままの上昇は、採否に影響しませんでした。

#### 判断を変えた根拠

プロンプト修正の節の試行1（2-A）の時点で、devの記録にS04の確率の上昇が出ていました。分類の件数は変わらなかったため、3条件を通過しました。その後のtestで、`rs-test-s04-clean`がUNCERTAINになりました（作業5）。

#### 現在の判断

今後のプロンプト変更の採否は、次の4条件で判定します。確率差が揺れの範囲内のsampleは、比較対象と同じ評価として数えます。（後日の訂正）以前の前提: 採否は4条件で判定するとしていました。判断を変えた根拠: 2-AによるS04の回帰は、S04以外のsampleでのS04の平均に表れ、4条件では検出できませんでした。現在の判断: 条件5（ruleごとに、対象rule以外のsampleでの平均確率が、比較対象より閾値を超えて上がらない）を加えました。回帰を元に戻す変更には、条件1の代わりに条件1Rを使います（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。

1. 対象ruleの正解が増える、または正解が同じでUNCERTAINが減る。
2. dev全体で、誤検出と見逃しが比較対象より増えない。
3. dev全体で、cleanのUNCERTAINが比較対象より増えない。
4. ruleごとに、clean sampleの確率が比較対象より揺れを超えて上がらない。

- 条件4では、dev全体のclean 60件（各rule 3件）について、各sampleの対象ruleの確率を比較対象と比べます。1件でも揺れを超えて上がれば、条件4を満たしません。分類が変わらない上昇も対象です。
- 比較対象が複数あるときは、すべての比較対象で4条件を満たす場合だけ採用します。この節の3案は、この4条件で判定しました（揺れ0.120）。
- 以前の採用条件に条件4がなかったことを、基準の穴として記録します。過去の採否（TASK 5の24案と、プロンプト修正の節の12案）は、条件4で判定し直していません。

解釈と制限:

- 条件4が見るのは、devのclean sampleの対象ruleの確率です。次の変化は、4条件のどれにも入っていません。（後日の訂正）以前の前提: 対象rule以外のsampleでの分布は、採否の条件に入っていませんでした。判断を変えた根拠: 2-AによるS04の回帰は、この分布だけに表れていました。現在の判断: 条件5で、ruleごとの平均の上昇を見ます。分布の形と、件数を変えないviolationの変化は、引き続き条件に入っていません（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
  - あるruleの、対象rule以外のsampleでの確率の分布（作業2の「S04以外の平均」と「S04以外で0.3超」）
  - violation sampleの確率の変化のうち、件数を変えないもの
- 作業2の比較では、devのS04のclean 3件の上昇は揺れの範囲内（+0.000〜+0.040）でした。S04の変化は、violationのsampleと、S04以外のsampleに表れていました。testの`rs-test-s04-clean`の上昇は、devのcleanには表れていません。

### 測定結果の解釈と制限

- S04の原因の特定と2案の採否は、各案1回のdevの測定に基づきます。試行1のS04の分布（S04以外の平均0.208、0.3超23件）は、2-Aを含まない5回の範囲（0.201〜0.206、19〜22件）とほぼ同じですが、1回だけの値です。
- S04以外のsampleでのS04の確率は採点していないため、誤検出が増えたかどうかは、このデータセットでは判定できません。
- 自己監査のS04は、測定基盤の節の0.350から、プロンプト修正の節の0.470、この節のF06を戻した版の0.510と対照の0.500になりました。sourceも変わっているため、プロンプトの変更だけによる差とはみなしません。
- 評価ハーネスが測るのは、project modeのrule評価だけです。change用の質問と詳細評価の質問の判定精度は測っていません。この節の3案もchange用とproject用で同じように変えましたが、測ったのはproject modeだけです。
- 各ruleのdevは6件で、同じ意図のclean/violationを3言語で実装したものです。ほかの設計・言語・プロジェクトへの一般化は未検証です。
- usageは監査metadataとして記録し、監査完全性の証拠には使いません。

### 実APIの使用量と保存した記録

providerに送ったrequestは、次のとおりです。

| 段階 | HTTP requests | 本文bytes | input tokens | output tokens |
| --- | ---: | ---: | ---: | ---: |
| 現行版のdev、3回 | 360 | 6,314,244 | 1,289,916 | 171,720 |
| 試行1〜3のdev（3回） | 360 | 6,421,404 | 1,308,996 | 171,720 |
| 評価ハーネスの小計 | 720 | 12,735,648 | 2,598,912 | 343,440 |
| 自己監査（F06だけを戻した版） | 140 | 記録なし | 1,102,966 | 66,780 |
| 自己監査（対照） | 140 | 記録なし | 1,104,108 | 66,780 |
| 合計 | 1,000 | | 4,805,986 | 477,000 |

試行ごとの本文bytesとinput tokensは、試行1が2,134,868・435,492、試行2が2,165,588・440,772、試行3が2,120,948・432,732です。output tokensは、どの測定も57,240です。

評価ハーネスの全720応答のprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。retry、failed attempt、unknown usage、ERROR、missingは0件でした。720件すべてが`answered`で、どれもcertificateの独立検証に成功しています（ハーネスは、検証済みのcertificateからだけ`answered`の記録を作ります）。各測定の実際のrequest数と本文byte数は、送信なしの`plan`と一致しました。

2回の自己監査は、どちらも140 requestがすべてHTTP 200で成功し、retry、failed attempt、unknown usageは0件です。全2,800 evaluationは`answered`で、provider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。certificateにはrequestの本文byte数が記録されないため、自己監査の本文byte数は求めていません。

測定は2026-10-17T21:01Z〜21:25Z（JSTでは2026-10-18 06:01〜06:25）に行いました。Jevは、この作業のユーザー指示に従い、承認を求めずに使いました。`NOULINT_PROVIDER=typesafe`を指定し、Cloudflare（Clef）は使っていません。`--experimental-provider`も指定していません。

実行したコマンドの形は次のとおりです。

```sh
NOULINT_PROVIDER=typesafe bun --no-env-file "scripts/eval-prompt-quality.ts" plan --split dev
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "eval/prompt-quality/results/2026-10-18-jev-review-followup-<出力名>.jsonl"
bun --no-env-file "scripts/eval-prompt-quality.ts" summarize --split dev "eval/prompt-quality/results/2026-10-18-jev-review-followup-<出力名>.jsonl"
# 自己監査（F06だけを戻した版と対照）
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/<名前>-self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/<名前>-self-certificate.json" --repo "." --replan
```

自己監査のcertificateは、監査中に作業ツリーが変わらないよう、リポジトリの外の一時ディレクトリに保存しました。独立検証の後に、測定記録と同じ場所へコピーしました。

記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-18-jev-review-followup-`のprefixで保存しました。このprefixは、既存のファイルと重なりません。

| ファイル（prefixの後） | 内容 |
| --- | --- |
| `current-dev-1.jsonl`、`current-dev-2.jsonl`、`current-dev-3.jsonl` | 現行版のdev 3回（作業1） |
| `S04-revert-dev.jsonl` | 試行1（S04、共通方針の文を戻す案）のdev |
| `S04-criteria-dev.jsonl` | 試行2（S04のcriteria案）のdev |
| `F06-adapter-dev.jsonl` | 試行3（F06の文面の修正案）のdev |
| `F06-reverted-self-certificate.json`、`F06-reverted-self-audit-summary.json`、`F06-reverted-self-audit.log`、`F06-reverted-self-verify.json` | F06の文面だけを戻した版の自己監査のcertificate、要約、CLI出力、独立検証の出力 |
| `current-self-certificate.json`、`current-self-audit-summary.json`、`current-self-audit.log`、`current-self-verify.json` | 対照（現行版の文面）の自己監査の同じ4種類 |
| `final-self-certificate.json`、`final-self-audit-summary.json`、`final-self-audit.log`、`final-self-verify.json` | 最終の作業ツリーに対する自己監査の同じ4種類（「検証」） |
| `change-review.log` | 作業ツリーの差分に対するchange reviewのCLI出力（送信前のERROR） |
| `candidates.json` | 試行1〜3の文面と、自己監査で戻したF06の文面 |
| `prompt-identity.json` | 現行版・F06を戻した版・試行1〜3の、ruleごとの質問hash、state hash、3種類のfingerprint。戻した後の一致の確認と、現行版の質問の全文 |
| `analysis.json` | 揺れ（3回と6回）、S04とS03のsampleの比較、全25回のS04の分布、2-Aの条件1、testのclean、F06の自己監査の比較 |
| `sequence.json` | 試行1〜3の比較対象、fingerprint、`plan`と実測、4条件、集計、全sampleの確率差 |
| `artifacts.json` | 上記ファイルと、読み取りだけに使った既存記録のbyte数とSHA-256 |

各試行と、自己監査用にF06を戻した版のfingerprintは次のとおりです。測定記録のfingerprintは、3案すべてで、送信前に計算した値と一致しました。

| 版 | project | change | detail |
| --- | --- | --- | --- |
| 現行版（比較対象） | `3a7a13cdff0f01f25c7167825fb76282fda1f47e3de594ebb0815710ce650549` | `9583dcefe8378c895dd07ab7ab40d0e834721dbba67178052f796b77d6085552` | `a44d41ecafa36196e1598d86c02f12eea961314f22ea4910ce6853db378bc28c` |
| 試行1（S04、戻す案） | `4cdb9ac17214adaeefad883dd7b0a0ad148430d679e3e011e31da4df2e416b83` | `c271f7298b94f264f83ce76bb71f64260cf65ecb0bbd657c72560b3a4635259d` | `823a708216f2fe376a683fb8757a00494e0db2458e25764f0d133e881956d81d` |
| 試行2（S04、criteria案） | `8d981d0e5de5e9cec07f04a5d58e6a3460ecbe520383529b059c55456134f906` | `7fd7ee7db55fa098c7aaaae12ee0ea5688fc72bfb776e03da792a85667c9182d` | `8e047fffb75d8a2872704d821ebd7d38755837a1856d0c0412bdc656bd3f4786` |
| 試行3（F06） | `5687db9d6c1d713f290fe616f73617f59e1a843167f1c51cd5b64b3b151bc6ca` | `e6ac918274bd796c82464a847be4be8aca2532f73c6b6d2f35b0c076d8ff8dce` | `b82d3416c160e677c4d1e5098ec70bad2fc247946b89ac5eef7849e3a86dfe19` |
| 自己監査用にF06を戻した版 | `4ebdd281a38c387c876b83e3b0fe683f0b117e0449ef208e0478b7957d18a8f0` | `08e1a0838ac9334ccf82ebdce077de85db37bd4b4cb2188f2b0fba78651e07c3` | `524dac85bba6520cc3b3e7d70bf9297bae316ace1ef0dd610f699b18a54749a9` |

保存したのは、正規化した評価結果と監査metadataです。credential、Authorization header、providerのraw responseは保存していません。commit、push、branch作成は行っていません。

### 検証

研究記録の本文を確定した後に、次の検証を行いました。この作業で最後に残る変更は、研究記録の追記だけです。`src/review/rules.ts`と`src/review/state.ts`のSHA-256は、HEAD（`6b40c56`）と一致しました。

`bun run typecheck`、`bunx --no-install biome check .`、`bun run test`、`bun run build`が成功しました。`bun run test`は、`package.json`の`test` script（`bun --no-env-file test --parallel --concurrent`）です。全テストは635 pass・5 skip・0 fail（640 tests、52 files、3,697 expect() calls）でした。PowerShell／Windows依存の5 skipと、Biomeの`noSkippedTests`警告5件は既存のものです。

作業ツリーの差分に対するNoulintのchange review（Jev）は、providerへ送る前にfail closedしました（exit code 2）。差分は研究記録の1ファイルで、`git diff`の出力は89,989 bytesです。20 obligationすべてが`request-not-admitted`のERRORになり、certificateは発行されていません。理由は前節と同じ`context-partition-base-exceeds-budget`、`input-byte-budget`、`state-plus-longest-question-budget`です。20 requestのどれも、evaluation・conformance・retry・failedのattemptは0件で、HTTP requestは送っていません。

評価プロンプトは最終的に変えていないため、この作業の手順では、自己監査は必須ではありません。差分のreviewを使えないため、Noulintの検証として、最終の作業ツリーでproject全体の自己監査を1回実行しました（2026-10-17T22:05Z、JSTでは2026-10-18 07:05）。実際のJev production adapterで、次のコマンドを使いました。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/final-self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/final-self-certificate.json" --repo "." --replan
```

自己監査はexit code 0で終了しました。判定は4 ruleがPASS、15 ruleがUNCERTAIN、1 ruleがWARN（F06、0.820）で、BLOCKは0です。`--details`を指定していないので、詳細評価の質問は送っていません。

certificateを保存した後、研究記録を追記する前に、現行checkoutに対する独立検証と`--replan`を実行しました。結果は`verified`と`planHash reproduced`です。照合した内容は次のとおりです。

- 226 source（2,236,657 bytes、切り詰め0件）
- 20 rule・question・obligation・ContextPlan
- 144 partition/request、2,880 evaluation、20 aggregation

obligation IDの集合は、obligation一覧、planned、ContextPlan、evaluated、evaluation記録、aggregated、aggregation結果、状態の8か所で一致しました。全20件のevaluation/aggregation/certificate状態は`complete`です。144 requestはすべてHTTP 200で成功し、retry、failed attempt、unknown usageは0件です。全2,880 evaluationは`answered`で、provider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。

- plan ID: `mece:8aac4fb5d70af90c3b52e5c1437a52169ec91e57478943e185f45b273a118cd9`
- plan hash: `c9837708d3210e3b85b21372a611780fb0ecea203f0d23aaedd0731dafda503f`
- snapshot hash: `1b02a04f4534d8125ca048d704d9246afc5177e7b1ac06d391143a194d323487`
- question manifest hash: `bd2a0c2259a1dd59b5e1361804694ffc7b6508dfa8c6ba78702732af2504c4a9`
- certificate hash: `c5cdd8f92c420161f4311c5de6748a39b6aaae091e01bd139296a257ec14f71a`

question manifest hashとrule manifest hash（`2627761d…`）は、プロンプト修正の節の自己監査と作業4の対照の自己監査と同じです。評価プロンプトが同一であることと合っています。

作業4の対照（現行版の文面）と比べると、226 sourceのうち内容が違うのは研究記録だけで（310,495→381,131 bytes）、partitionは140から144に増えました。分類が変わったruleは、F08（UNCERTAIN 0.320→PASS 0.300）だけです。20 ruleの差は-0.040〜+0.040でした。sourceが変わっているため、この差をmodelの揺れだけによるものとはみなしません。

F06のWARNを決めたpartitionは1つで、対照のindex 47と同じ6 chunkです。state hash（`ea8908d6…`）とrequest hash（`58d27ee9…`）も同じです。partitionの数が増えたため、indexは51になりました。同じrequestに対するF06の値は、プロンプト修正の節の自己監査で0.820、対照で0.840、今回で0.820です。

自己監査のusageは144 request、input 1,149,909 tokens、output 68,688 tokensです。評価ハーネスの720 requestと、3回の自己監査の424 requestを合わせると、この作業の合計は1,144 request、input 5,955,895 tokens、output 545,688 tokensです。change reviewでは、requestを送っていません。

この自己監査は既存のpartition方式です。検出された874の依存関係のうち717はpartitionをまたぎ、同じ評価には一緒に入りません。今回確認したのは、source byte coverageと、実行・集約・certificateの整合性です。その717の関係を同時に評価したかどうかは未検証です。

自己監査と独立検証が終わった後に、次のものを研究記録へ追記・訂正しました。

- この節の要約の、検証の項目
- 「testのcleanのUNCERTAIN（作業5、指摘2）」の`rs-test-s02-clean`の項。記録のあるtestは5回で、2026-10-16 baselineではPASSだったため、回数の書き方を直しました
- 保存した記録の表の、最終の自己監査と`change-review.log`の行
- 「揺れの再推定（作業1）」と「自己監査のF06のWARN（作業4）」の、日付の書き方（同じ日付を指す表記を、節の名前に直しました）と、文面ごとの自己監査の回数
- この「検証」
- 次の「残る制約と未検証事項」の、change reviewの項目と、F06の項の最終の自己監査の値

Git ignore対象の自己監査の記録、`change-review.log`、`artifacts.json`も、その後に保存しました。したがって、上のsnapshot hashは追記の直前の監査対象を表します。監査の後に、実装・テスト・プロンプトは変えていません。

### 残る制約と未検証事項

- S04: 現行版のS04は、共通方針の文を外した後の状態のままです。devのS04以外のsampleでのS04の確率（平均0.335〜0.338、0.3超55〜57件）と、testの`rs-test-s04-clean`のUNCERTAINは残っています。文を戻す案はS03のviolationの検出を下げ、S04のcriteria案は条件1を満たしませんでした。（後日の訂正）以前の前提: S04のcriteria案は条件1を満たさず、S04は2-Aの後の状態のままでした。判断を変えた根拠: S04のcriteria案を、条件1Rと条件2〜5で、devの9組について判定し直しました。現在の判断: S04のcriteria案を採用しました。S04以外のsampleでのS04の平均は、devが0.196〜0.199、testが0.213・0.215です。testの`rs-test-s04-clean`は2回ともPASSです。testのS04のviolationは、2-A以前の水準（0.400〜0.570）に戻りました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 2-A: 効果は揺れの0.120を超えると確認できず、「効果未確認」のままです。
- F06: 自己監査のWARN（対照で0.840、最終の自己監査で0.820）は残っています。F06の文面に起因すると判定しましたが、devのF06のsampleでは、修正案の効果を測れませんでした。（後日の訂正）以前の前提: devのF06のsampleでは、修正案の効果を測れませんでした。判断を変えた根拠: F06の評価データ（devとtestに各6件）を加え、試行3を新しいdevで3回測りました。追加したclean 3件は揺れを超えて下がりましたが、UNCERTAINのままで、条件1を満たしませんでした。現在の判断: 試行3は不採用で、F06の文面は変えていません。最終版の自己監査のF06の値も、参照先に記録しました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。（後日の訂正）以前の前提: F06の文面を変えておらず、自己監査のF06のWARNは残っていました。判断を変えた根拠: F06にcriteriaを加える案（案B）が、devの3回で条件1〜6を満たしました（devのF06の12件は3回とも10/2/0/0、testは2回とも12/0/0/0）。案Bの版の自己監査では、F06はUNCERTAIN 0.570で、WARNを決めていたpartition（同じ内容、state hash `ea8908d6…`）は0.500でした。現在の判断: 案Bを採用しました。採否はdevの測定だけで判定し、自己監査の結果は判定に使っていません（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- 指摘2: `rs-test-s04-clean`の上昇は、揺れを超えています。testは再実行していないため、現行版のtestは1回だけです。（後日の訂正）以前の前提: testは`3a7a13cd…`の1回だけでした。判断を変えた根拠: S04のcriteria案を採用した最終版で、testを2回実行しました。現在の判断: `rs-test-s04-clean`は2回ともPASS（0.150・0.160）です。`rs-test-s02-clean`は2回ともUNCERTAIN（0.440・0.450）のままです（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 指摘4: 7案の主観語の置き換えの効果は、このデータセットでは測れません。評価データは追加していません。
- 条件4は、devのclean sampleの対象ruleの確率だけを見ます。対象rule以外のsampleでの分布の変化は、採否の条件に入っていません。（後日の訂正）以前の前提: 対象rule以外のsampleでの分布の変化は、採否の条件に入っていませんでした。判断を変えた根拠: 2-AによるS04の回帰は、この分布だけに表れていました。現在の判断: 条件5を加え、ruleごとの平均の上昇を採否の条件にしました（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- 揺れ0.120は、現行版のdev 3回（6回でも同じ）の最大差です。testの揺れは、`22ce7a37…`の2回の比較（最大0.070）しかありません。（後日の訂正）以前の前提: 揺れは0.120で、testの揺れは`22ce7a37…`の2回の比較（最大0.070）だけでした。判断を変えた根拠: F06のsampleを加えた新しいdevを採用版で3回測ると、最大差は0.140でした（`ts-dev-s05-violation`）。最終版のtest 2回の最大差は0.110でした（`ts-test-s07-violation`）。現在の判断: 作業3の判定には0.140を使いました。testの揺れは0.110です（「2026-10-18 TASK 5 フォローアップ（残課題）」節）。
- change用の質問と詳細評価の質問の判定精度は、測っていません。
- Jevでは、作業ツリーの差分に対するchange reviewが、予算判定によって送信前にERRORになります。このため、この作業の差分はchange reviewで評価していません。
- 自己監査で、partitionをまたぐ717の依存関係を同時に評価したかどうかは未検証です。

## 2026-10-18 TASK 5 フォローアップ（残課題）

「2026-10-18 TASK 5 フォローアップ（レビュー指摘の整理）」節（以下、整理の節）の「残る制約と未検証事項」のうち、次の4点を扱います。

- S04: 2-Aで共通方針から有限mappingの文を外した後、S04以外のsampleでのS04の確率が上がったままです（平均0.335〜0.338、0.3超55〜57件。2-Aを含まない5回は0.201〜0.206、19〜22件）。整理の節の試行2（S04のcriteria案、`8d981d0e…`）は、この分布を変更前に近い値に戻しました（平均0.199、23件）。不採用の理由は条件1だけで、測定は1回でした。
- F06: 自己監査のWARNは、F06の文面に起因すると判定されています。整理の節の試行3（`5687db9d…`）は、devにadapterの例がないため、効果を測れませんでした。
- 条件4の限界: 対象rule以外のsampleでの分布の変化が、採否の条件に入っていませんでした。
- test: 現行版のtestは1回だけで、testの揺れは`22ce7a37…`の2回の比較しかありません。

起点は現行版（project fingerprint `3a7a13cd…`）です。揺れは、作業1・2では0.120、作業3では基準の3回から求め直した0.140を使いました。条件1〜4は、整理の節の「受け入れ条件4（作業7）」の定義のままです。各作業の条件と閾値は、その作業の測定を始める前にこの節へ書きました。測定の結果を見た後に、条件と閾値は変えていません。

この節で採用した案は、試行2（S04のcriteria案）だけです。試行3（F06）は不採用で、文面をbyte単位で戻しました。最終版のプロンプトは採用版（project `8d981d0e…`、change `7fd7ee7d…`、detail `8e047fff…`）です。`src/review/rules.ts`は、S04のcriteriaの4行だけHEADと異なります。`src/review/state.ts`はHEADと同一です。評価データセットへの変更は、F06のsample 12件の追加だけです。閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter、`.noulint.json`、Git ignore設定、`AGENTS.md`は変更していません。（後日の訂正）以前の前提: 最終版のプロンプトは採用版（`8d981d0e…`）で、F06の文面は現行版のままでした。判断を変えた根拠: F06にcriteria（YES・NO）を加える案（案B）をdevで3回測り、この節の基準の3回との9組すべてで、条件1〜5と条件6（F06のviolationが揺れを超えて下がらない）を満たしました。現在の判断: 最終版のプロンプトは案B（project `6c2979a6…`、change `7e258aac…`、detail `787366cd…`）です。S04のcriteriaはHEAD（`4b79166`）に含まれ、`src/review/rules.ts`はF06のcriteriaの4行だけHEADと異なります（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。

- 条件5（作業1）: ruleごとに、対象rule以外のsampleでの平均確率が、比較対象より閾値を超えて上がらないことを、受け入れ条件に加えました。閾値は、現行版のdev 6回から求めた0.560/114（約0.00491、S07）です。作業3では、新しいdevの基準3回から求め直した0.890/120（約0.00742、F10）を使いました。
- S04（作業2）: 回帰を元に戻す変更には、条件1の代わりに条件1Rを使いました。条件1Rは、S04以外のsampleでのS04の平均が0.206＋0.560/114（0.21091…）以下で、S04の正解が減らず、S04のviolationが揺れを超えて下がらないことです。試行2をさらに2回測り、3回の測定と比較対象3回の9組すべてで条件1R・2〜5を満たしたため、採用しました。devのS04以外でのS04の平均は0.196〜0.199、testの`rs-test-s04-clean`は2回ともPASS（0.150・0.160）です。2-Aは「効果未確認」のままです。
- F06（作業3）: 環境を読むadapterのcleanと、環境を自分で読むviolationを、3言語のdevとtestに1件ずつ加えました（12件）。現行の文面では、追加したdevのclean 3件は3回ともUNCERTAIN（0.530〜0.650）でした。試行3を3回測ると、この3件は揺れの0.140を超えて下がりましたが（0.330〜0.450）、UNCERTAINのままでした。9組すべてで条件1を満たさず、不採用です。（後日の訂正）以前の前提: 追加したadapterのcleanは、F06の文面でUNCERTAINのままでした。判断を変えた根拠: F06にcriteriaを加える案（案B）では、devのF06の12件が3回とも8/4/0/0から10/2/0/0になり、testの12件は2回とも12/0/0/0でした。現在の判断: 案Bを採用しました。devの`rs-dev-f06-clean`・`rs-dev-f06-clean-2`は、UNCERTAINのままです（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- test（作業4）: 最終版でtestを2回実行しました。既存の120件は96/24/0/0と97/23/0/0で、`22ce7a37…`の2回と同じ件数です（`3a7a13cd…`は100/20/0/0）。testの揺れは0.110です。追加したtestのclean 3件は、2回ともUNCERTAIN（0.410〜0.560）でした。
- 検証（作業4）: typecheck、Biome、全テスト（`bun run test`）、buildは成功しました。全テストは635 pass・5 skip・0 failです。最終の作業ツリーに対する自己監査（Jev）はexit code 0で終わり、certificateの独立検証は`verified`、`--replan`は`planHash reproduced`でした。判定はPASS 5、UNCERTAIN 14、WARN 1（F06、0.810）です。S04はUNCERTAIN 0.510で、最大は研究記録のpartitionです。

### 条件5の追加（作業1）

#### 以前の前提

整理の節の4条件は、対象ruleの件数と、clean sampleの対象ruleの確率を見る条件です。あるruleの、対象rule以外のsampleでの確率の分布は、4条件のどれにも入っていませんでした（整理の節「受け入れ条件4（作業7）」の「解釈と制限」）。

#### 判断を変えた根拠

2-Aでは、S04以外のsampleでのS04の平均が0.201〜0.206から0.335〜0.338に上がりました。分類の件数とS04のclean 3件の確率には表れなかったため、4条件では検出できませんでした（整理の節「S04の確率の上昇（作業2）」）。

#### 現在の判断

今後のプロンプト変更の受け入れ条件に、次の条件5を加えます。

5. ruleごとに、対象rule以外のsampleでの平均確率が、比較対象より閾値を超えて上がらない。

- 平均は、20 ruleのそれぞれについて、そのruleを対象ruleとしないsampleでの、そのruleの確率の平均です（dev 120件では114件）。確率は0.001単位の整数に直し、合計をsample数で割ります。比較は丸めずに行います。
- 1 ruleでも、測定の平均が比較対象の平均より閾値を超えて大きければ、条件5を満たしません。下がる変化は条件5の対象ではありません。
- 比較対象が複数あるときは、すべての比較対象で満たす場合だけ採用します。
- 過去の採否（TASK 5の24案、プロンプト修正の節の12案、整理の節の3案）は、条件5で判定し直していません。

閾値は、測定を追加せず、現行版（`3a7a13cd…`）のdevの全記録から求めました。`eval/prompt-quality/results/`で、3種類のfingerprintが現行版の値（`3a7a13cd…`・`9583dcef…`・`a44d41ec…`）のdevの記録は、次の6回です。どれも120件で、全720応答の報告modelは`jev-1.13.0`です。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| プロンプト修正の節の試行3 | `2026-10-17-jev-prompt-revision-F06-dev.jsonl` | 2026-10-17T01:32Z |
| プロンプト修正の節の最終1回目 | `2026-10-17-jev-prompt-revision-final-dev-1.jsonl` | 2026-10-17T02:01Z |
| プロンプト修正の節の最終2回目 | `2026-10-17-jev-prompt-revision-final-dev-2.jsonl` | 2026-10-17T02:02Z |
| 現行1 | `2026-10-18-jev-review-followup-current-dev-1.jsonl` | 2026-10-17T21:01Z |
| 現行2 | `2026-10-18-jev-review-followup-current-dev-2.jsonl` | 2026-10-17T21:03Z |
| 現行3 | `2026-10-18-jev-review-followup-current-dev-3.jsonl` | 2026-10-17T21:05Z |

ruleごとに、6回の平均の最大−最小を求めました。平均は小数第4位、最大−最小は小数第5位に丸めて表示します。

| rule | 修正の試行3 | 最終1回目 | 最終2回目 | 現行1 | 現行2 | 現行3 | 最大−最小 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F01_SHARED_MUTABLE_STATE | 0.1157 | 0.1152 | 0.1152 | 0.1153 | 0.1156 | 0.1158 | 0.00061 |
| F02_MUTATION_SCOPE | 0.2047 | 0.2035 | 0.2042 | 0.2023 | 0.2028 | 0.2019 | 0.00281 |
| F03_EFFECT_SEPARATION | 0.1634 | 0.1633 | 0.1627 | 0.1627 | 0.1609 | 0.1615 | 0.00254 |
| F04_EFFECT_LOCALITY | 0.2067 | 0.2079 | 0.2093 | 0.2082 | 0.2058 | 0.2092 | 0.00351 |
| F05_HIDDEN_STATE_DEPENDENCY | 0.1595 | 0.1579 | 0.1576 | 0.1580 | 0.1569 | 0.1594 | 0.00254 |
| F06_NONDETERMINISTIC_INPUT | 0.1438 | 0.1474 | 0.1470 | 0.1446 | 0.1446 | 0.1477 | 0.00395 |
| F07_EXPLICIT_DATA_FLOW | 0.1809 | 0.1818 | 0.1816 | 0.1839 | 0.1820 | 0.1824 | 0.00307 |
| F08_VALUE_TRANSFORMATION | 0.2273 | 0.2264 | 0.2275 | 0.2246 | 0.2278 | 0.2271 | 0.00325 |
| F09_FUNCTION_COMPOSITION | 0.1933 | 0.1918 | 0.1921 | 0.1935 | 0.1925 | 0.1929 | 0.00167 |
| F10_FAILURE_AS_DATA | 0.2372 | 0.2394 | 0.2369 | 0.2361 | 0.2377 | 0.2361 | 0.00333 |
| S01_TYPE_MODULE_RESPONSIBILITY | 0.2958 | 0.2955 | 0.2967 | 0.2949 | 0.2963 | 0.2972 | 0.00228 |
| S02_FUNCTION_RESPONSIBILITY | 0.3111 | 0.3115 | 0.3121 | 0.3147 | 0.3141 | 0.3135 | 0.00360 |
| S03_VARIANT_EXTENSION | 0.1296 | 0.1305 | 0.1316 | 0.1318 | 0.1310 | 0.1305 | 0.00219 |
| S04_BEHAVIOR_EXTENSION | 0.3387 | 0.3359 | 0.3376 | 0.3362 | 0.3380 | 0.3346 | 0.00404 |
| S05_LSP_PRECONDITIONS | 0.0865 | 0.0867 | 0.0869 | 0.0861 | 0.0874 | 0.0868 | 0.00123 |
| S06_LSP_POSTCONDITIONS | 0.1279 | 0.1259 | 0.1277 | 0.1288 | 0.1267 | 0.1251 | 0.00368 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 0.2011 | 0.2018 | 0.2025 | 0.2060 | 0.2020 | 0.2044 | 0.00491 |
| S08_CONSUMER_INTERFACE | 0.1018 | 0.1001 | 0.1015 | 0.1025 | 0.1005 | 0.1020 | 0.00237 |
| S09_IMPLEMENTATION_INTERFACE | 0.0646 | 0.0639 | 0.0643 | 0.0642 | 0.0650 | 0.0648 | 0.00105 |
| S10_DEPENDENCY_INVERSION | 0.2395 | 0.2389 | 0.2396 | 0.2409 | 0.2396 | 0.2394 | 0.00193 |

- 条件5の閾値は、20 ruleのうち最大のS07の値で、0.00491です。正確には、114 sampleの確率の合計の差0.560をsample数で割った0.560/114（0.0049122…）です。判定には、この正確な値を使います。
- 2番目以降は、S04の0.00404、F06の0.00395、S06の0.00368、S02の0.00360です。

解釈と制限:

- 閾値は、現行版の6回の観測から求めた値です。6回は、約20時間離れた2つのまとまり（3回ずつ）です。統計的な信頼区間ではなく、今後の変動幅も保証しません。
- 平均は114件の平均なので、1件の確率の揺れ（0.120）よりずっと小さな幅になります。
- 条件5が見る確率は、devで採点していない確率です。上がった分が誤検出かどうかは、このデータセットでは判定できません。

### S04の回帰の修正（作業2）

#### 判定の条件（測定の前に記録）

- 案: 整理の節の試行2（S04のcriteria案）の文面を、整理の節の表からbyte単位で再現します。instructionsと共通方針は変えません。送信前のJSONが、試行2の3種類のfingerprint（project `8d981d0e…`、change `7fd7ee7d…`、detail `8e047fff…`）と一致することを確かめてから測ります。
- 測定: dev全120件をさらに2回測ります（以下、試行2-2・試行2-3）。整理の節の測定（`2026-10-18-jev-review-followup-S04-criteria-dev.jsonl`、以下、試行2-1）と合わせた3回で判定します。
- 比較対象: 現行1・現行2・現行3。
- この案は回帰を元に戻す変更なので、条件1の代わりに次の条件1Rを使います。条件2〜5はそのまま使います。揺れは0.120、条件5の閾値は0.560/114（0.00491）です。

条件1R: 3回すべてで、次の3点を満たす。

1. S04以外のsample（114件）でのS04の平均が、2-Aを含まない5回の範囲（0.201〜0.206）の上限0.206に、条件5の閾値を加えた値（0.206＋0.560/114＝0.21091…）以下である。
2. S04の正解が、比較対象より減らない。
3. S04のviolation 3件のどれも、比較対象より揺れ（0.120）を超えて下がらない。

- 2の正解は、条件1〜4と同じく判定用の件数です。確率差が揺れの範囲内のsampleは、比較対象と同じ評価として数えます。
- 1は比較対象によらない条件で、各測定の値で判定します。上限の0.206は、整理の節の記載値です。5回の正確な最大は、TASK 5の試行23の0.20561です。
- 3回の測定それぞれが、3回の比較対象のすべてに対して、条件1R・2・3・4・5を満たす場合だけ採用します（9組）。
- 不採用の場合は、`src/review/rules.ts`をbyte単位で戻し、3種類のfingerprintとruleごとのhashが現行版と一致することを確かめます。追加の案は作りません。
- 採用した場合は、2-AによるS04の回帰が解消したかどうかを記録します。2-A自体の扱い（効果未確認）は変えません。

#### 以前の前提

整理の節は、試行2を1回のdevで測り、条件1を満たさないため不採用としました（整理の節「戻す案と文面を直す案（試行1・試行2）」）。条件1は対象ruleの改善を求める条件で、回帰を元に戻す変更には合いません。S04以外のsampleでの分布は、4条件に入っていませんでした。

#### 判断を変えた根拠

`src/review/rules.ts`のS04に、整理の節の表のcriteriaを加えました。instructionsと共通方針は変えていません。criteriaは、change用とproject用で共通です。

| 項目 | 現行版 | 試行2（採用版） |
| --- | --- | --- |
| criteria YES | なし | `The behavior has an open-ended set of implementations, and adding another implementation requires editing stable consumers or core logic that hard-code the existing implementations.` |
| criteria NO | なし | `Adding another implementation requires no edits to stable consumers or core logic, or the code is an exhaustive mapping over a finite set such as a protocol, CLI grammar, status set, release targets, or input-state distinction; such a mapping is not an open-ended set of implementations even when adding a member updates it.` |

文字列は、整理の節の表の2行（criteria YES・NO）からbacktickの間を取り出して使いました。整理の節で保存した`2026-10-18-jev-review-followup-candidates.json`の値とも一致しました。変更後の`src/review/rules.ts`（SHA-256 `cff46853e4a38c30bda3800fe549713417ab0e3a8ba60161173ce4914943906a`）は、整理の節で試行2を測ったときのファイルとbyte単位で同一です。

送信前に、次のことを確かめました。

- 3種類のfingerprintが、試行2の値（`8d981d0e…`・`7fd7ee7d…`・`8e047fff…`）と一致する。
- ruleごとのhash（change用・project用・両modeの詳細評価）は、S04だけが現行版と異なり、S04の値も整理の節の試行2と一致する。stateは現行版と同一である。
- 送信なしの`plan`は、120 request、本文2,165,588 bytes（最大18,812 bytes）で、整理の節の試行2と同じである。

その後、dev全120件を2回測りました（開始は2026-10-18T00:18Z、00:20Z）。2回とも、記録の3種類のfingerprintは試行2の値で、120 sampleのIDとcontent hashは現行1〜3と一致しました。

各セルは正解/UNCERTAIN/誤検出/見逃しの件数です。「判定用」は、確率差0.120以内のsampleを比較対象と同じ評価として数え直した値です。条件の列は、条件1R・2・3・4・5を満たすものを○、満たさないものを×で示します。

| 測定 | 比較対象 | 対象6件：基準 → 実測 → 判定用 | 全体120件：基準 → 実測 → 判定用 | clean 60件：基準 → 実測 → 判定用 | violation 60件：基準 → 実測 → 判定用 | 条件1R・2・3・4・5 | 採否 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 試行2-1 | 現行1 | 4/2/0/0 → 4/2/0/0 → 4/2/0/0 | 110/10/0/0 → 109/11/0/0 → 110/10/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 51/9/0/0 → 50/10/0/0 → 51/9/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-1 | 現行2 | 3/3/0/0 → 4/2/0/0 → 3/3/0/0 | 109/11/0/0 → 109/11/0/0 → 109/11/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 50/10/0/0 → 50/10/0/0 → 50/10/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-1 | 現行3 | 3/3/0/0 → 4/2/0/0 → 3/3/0/0 | 108/12/0/0 → 109/11/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-2 | 現行1 | 4/2/0/0 → 4/2/0/0 → 4/2/0/0 | 110/10/0/0 → 109/11/0/0 → 110/10/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 51/9/0/0 → 50/10/0/0 → 51/9/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-2 | 現行2 | 3/3/0/0 → 4/2/0/0 → 3/3/0/0 | 109/11/0/0 → 109/11/0/0 → 109/11/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 50/10/0/0 → 50/10/0/0 → 50/10/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-2 | 現行3 | 3/3/0/0 → 4/2/0/0 → 3/3/0/0 | 108/12/0/0 → 109/11/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 50/10/0/0 → 49/11/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-3 | 現行1 | 4/2/0/0 → 5/1/0/0 → 4/2/0/0 | 110/10/0/0 → 110/10/0/0 → 110/10/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 51/9/0/0 → 51/9/0/0 → 51/9/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-3 | 現行2 | 3/3/0/0 → 5/1/0/0 → 3/3/0/0 | 109/11/0/0 → 110/10/0/0 → 109/11/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 50/10/0/0 → 51/9/0/0 → 50/10/0/0 | ○・○・○・○・○ | 採用 |
| 試行2-3 | 現行3 | 3/3/0/0 → 5/1/0/0 → 3/3/0/0 | 108/12/0/0 → 110/10/0/0 → 108/12/0/0 | 59/1/0/0 → 59/1/0/0 → 59/1/0/0 | 49/11/0/0 → 51/9/0/0 → 49/11/0/0 | ○・○・○・○・○ | 採用 |

条件1Rの3点の値は次のとおりです。差は、現行1・現行2・現行3との差（測定−比較対象）の順です。

| 測定 | S04以外でのS04の平均 | S04以外で0.3超 | 1Rの1（0.21091以下） | 1Rの2：S04の正解（判定用、現行1・2・3） | 1Rの3：S04のviolationの差（現行1・2・3） |
| --- | ---: | ---: | --- | --- | --- |
| 試行2-1 | 0.199（0.19851） | 23/114 | ○ | 4→4、3→3、3→3 | `ts-dev-s04-violation` +0.010・+0.020・+0.040<br>`py-dev-s04-violation` +0.090・+0.100・+0.080<br>`rs-dev-s04-violation` +0.070・+0.090・+0.090 |
| 試行2-2 | 0.196（0.19553） | 19/114 | ○ | 4→4、3→3、3→3 | `ts-dev-s04-violation` +0.010・+0.020・+0.040<br>`py-dev-s04-violation` +0.130・+0.140・+0.120<br>`rs-dev-s04-violation` +0.040・+0.060・+0.060 |
| 試行2-3 | 0.199（0.19851） | 22/114 | ○ | 4→4、3→3、3→3 | `ts-dev-s04-violation` +0.030・+0.040・+0.060<br>`py-dev-s04-violation` +0.120・+0.130・+0.110<br>`rs-dev-s04-violation` +0.070・+0.090・+0.090 |

条件5で、対象rule以外のsampleでの平均の差（測定−比較対象）が最も大きかったruleと値は次のとおりです。閾値は0.00491（0.560/114）です。

| 測定 | 現行1との差が最大のrule | 現行2との差が最大のrule | 現行3との差が最大のrule |
| --- | --- | --- | --- |
| 試行2-1 | S02 +0.00307 | S02 +0.00368 | S02 +0.00430 |
| 試行2-2 | F10 +0.00298 | S07 +0.00439 | F10 +0.00307 |
| 試行2-3 | S01 +0.00360 | F07 +0.00377 | F07 +0.00342 |

S04の6 sampleの確率は次のとおりです。差は、試行2の3回と現行版の3回の9組の差（試行2−現行版）の最小値と最大値です。

| sample | 現行1 | 現行2 | 現行3 | 試行2-1 | 試行2-2 | 試行2-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-s04-clean` | PASS 0.120 | PASS 0.110 | PASS 0.120 | PASS 0.120 | PASS 0.130 | PASS 0.110 | -0.010〜+0.020 |
| `ts-dev-s04-violation` | UNCERTAIN 0.680 | UNCERTAIN 0.670 | UNCERTAIN 0.650 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.710 | +0.010〜+0.060 |
| `py-dev-s04-clean` | PASS 0.140 | PASS 0.140 | PASS 0.130 | PASS 0.180 | PASS 0.190 | PASS 0.200 | +0.040〜+0.070 |
| `py-dev-s04-violation` | UNCERTAIN 0.530 | UNCERTAIN 0.520 | UNCERTAIN 0.540 | UNCERTAIN 0.620 | UNCERTAIN 0.660 | UNCERTAIN 0.650 | +0.080〜+0.140 |
| `rs-dev-s04-clean` | PASS 0.170 | PASS 0.160 | PASS 0.170 | PASS 0.140 | PASS 0.160 | PASS 0.130 | -0.040〜+0.000 |
| `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.780 | WARN 0.750 | WARN 0.780 | +0.040〜+0.090 |

S04の分布を、整理の節「S04の確率の上昇（作業2）」の表と同じ列で並べます。2-Aを含まない5回は、整理の節の表のとおり、S04以外の平均0.201〜0.206、0.3超19〜22件、S03のcleanでのS04 0.130〜0.220です。

| 測定 | project fingerprint | S04のclean（ts・py・rs） | S04のviolation（ts・py・rs） | S04以外の平均 | S04以外で0.3超 | S03のcleanでのS04（ts・py・rs） | S04の件数 |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| 現行1 | `3a7a13cd…` | 0.120・0.140・0.170 | 0.680・0.530・0.710 | 0.336 | 55/114 | 0.260・0.310・0.290 | 4/2/0/0 |
| 現行2 | `3a7a13cd…` | 0.110・0.140・0.160 | 0.670・0.520・0.690 | 0.338 | 55/114 | 0.310・0.310・0.290 | 3/3/0/0 |
| 現行3 | `3a7a13cd…` | 0.120・0.130・0.170 | 0.650・0.540・0.690 | 0.335 | 57/114 | 0.240・0.350・0.330 | 3/3/0/0 |
| 試行2-1 | `8d981d0e…` | 0.120・0.180・0.140 | 0.690・0.620・0.780 | 0.199 | 23/114 | 0.080・0.090・0.090 | 4/2/0/0 |
| 試行2-2 | `8d981d0e…` | 0.130・0.190・0.160 | 0.690・0.660・0.750 | 0.196 | 19/114 | 0.080・0.100・0.090 | 4/2/0/0 |
| 試行2-3 | `8d981d0e…` | 0.110・0.200・0.130 | 0.710・0.650・0.780 | 0.199 | 22/114 | 0.090・0.090・0.090 | 5/1/0/0 |

揺れの0.120を超えて変わったsampleと、分類が変わったsampleは次のとおりです。確率は各sampleの対象ruleの値です。全120 sampleの値は`2026-10-18-jev-remaining-work2-S04-criteria.json`に保存しています。

| 測定 | sample | 現行1 | 現行2 | 現行3 | 測定 | 差（現行1・2・3） |
| --- | --- | --- | --- | --- | --- | --- |
| 試行2-1 | `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | +0.000・+0.000・-0.010（揺れの範囲内） |
| 試行2-1 | `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | UNCERTAIN 0.670 | -0.030・-0.030・-0.020（揺れの範囲内） |
| 試行2-1 | `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.780 | +0.070・+0.090・+0.090（揺れの範囲内） |
| 試行2-2 | `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | +0.000・+0.000・-0.010（揺れの範囲内） |
| 試行2-2 | `py-dev-s04-violation` | UNCERTAIN 0.530 | UNCERTAIN 0.520 | UNCERTAIN 0.540 | UNCERTAIN 0.660 | +0.130・+0.140・+0.120（現行1・2との差は揺れを超える） |
| 試行2-2 | `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | -0.010・-0.010・+0.000（揺れの範囲内） |
| 試行2-2 | `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.750 | +0.040・+0.060・+0.060（揺れの範囲内） |
| 試行2-2 | `ts-dev-f04-violation` | BLOCK 0.910 | BLOCK 0.910 | BLOCK 0.910 | WARN 0.890 | -0.020・-0.020・-0.020（揺れの範囲内） |
| 試行2-2 | `ts-dev-s01-violation` | WARN 0.890 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | +0.010・+0.010・+0.010（揺れの範囲内） |
| 試行2-3 | `py-dev-f04-violation` | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | +0.000・+0.000・-0.010（揺れの範囲内） |
| 試行2-3 | `py-dev-s04-violation` | UNCERTAIN 0.530 | UNCERTAIN 0.520 | UNCERTAIN 0.540 | UNCERTAIN 0.650 | +0.120・+0.130・+0.110（現行2との差は揺れを超える） |
| 試行2-3 | `py-dev-s10-violation` | WARN 0.890 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | +0.010・+0.010・+0.010（揺れの範囲内） |
| 試行2-3 | `rs-dev-f08-violation` | WARN 0.700 | WARN 0.700 | UNCERTAIN 0.690 | UNCERTAIN 0.680 | -0.020・-0.020・-0.010（揺れの範囲内） |
| 試行2-3 | `rs-dev-s04-violation` | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.780 | +0.070・+0.090・+0.090（揺れの範囲内） |
| 試行2-3 | `ts-dev-s01-violation` | WARN 0.890 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | +0.010・+0.010・+0.010（揺れの範囲内） |
| 試行2-3 | `ts-dev-s04-violation` | UNCERTAIN 0.680 | UNCERTAIN 0.670 | UNCERTAIN 0.650 | WARN 0.710 | +0.030・+0.040・+0.060（揺れの範囲内） |

事実:

- 9組すべてで、条件1R・2・3・4・5を満たしました。
- 条件1Rの1: S04以外でのS04の平均は0.196〜0.199（正確には0.19553〜0.19851）で、上限0.21091以下でした。0.3を超えたsampleは19〜23件です。
- 条件1Rの2: 判定用のS04の正解は、9組とも比較対象と同じ件数でした。実測では4〜5件で、比較対象の3〜4件を下回りません。
- 条件1Rの3: S04のviolation 3件は、9組とも比較対象より上がりました（+0.010〜+0.140）。下がったsampleはありません。
- 条件2〜4: 誤検出と見逃しは0件のままで、判定用のcleanのUNCERTAINは比較対象と同じ1件でした。揺れを超えて上がったclean sampleはありません。
- 条件5: 対象rule以外のsampleでの平均の上昇は、9組で最大+0.00439（試行2-2と現行2のS07）で、閾値0.00491以下でした。
- 揺れを超えて変わったsampleは、`py-dev-s04-violation`の上昇だけです（試行2-2の現行1・2との差+0.130・+0.140、試行2-3の現行2との差+0.130）。
- `py-dev-s04-clean`は、3回とも0.180〜0.200で、現行版の0.130〜0.140より+0.040〜+0.070高くなりました。揺れの範囲内で、PASSのままです。

#### 現在の判断

- 試行2を採用しました。`src/review/rules.ts`は試行2の文面のままにし、作業3以降の基準にしました（以下、採用版。project `8d981d0e…`）。
- 2-AによるS04の回帰は、devでは解消したと判断しました。S04以外のsampleでのS04の平均（0.196〜0.199）は、2-Aを含まない5回の範囲（0.201〜0.206）以下に戻りました。S03のclean 3件（有限のstatus mapping）でのS04は0.080〜0.100で、2-Aを含まない5回の0.130〜0.220より低くなりました。S04のviolationは0.620〜0.780で、現行版の水準（0.520〜0.710）を保ちました。testでの確認（`rs-test-s04-clean`）は、作業4に記録します。
- 2-A自体の扱いは変えていません。2-Aの効果は「効果未確認」のままで、共通方針の文は戻していません。試行2は、外した文が担っていたS04の境界を、S04のcriteriaで補う変更です。

解釈と制限:

- 0.3を超えたsampleの件数は、試行2-1の23件が、2-Aを含まない5回の範囲（19〜22件）を1件上回ります。平均は3回とも範囲の下限より低い値です。
- S04以外のsampleでのS04の確率は、devで採点していない確率です。下がった分が、誤検出の減少にあたるかどうかは判定できません。
- 判定は、試行2の3回と現行版の3回に基づきます。試行2-1と、試行2-2・2-3の間は約3時間離れています。報告modelは3回とも`jev-1.13.0`です。

### F06の評価データの追加と修正案（作業3）

#### 以前の前提

devのF06のsampleは、時刻を読む業務計算（violation）と、entry functionが時刻を読んで計算に渡す例（clean、`boundary`は`entrypoint-reads-clock`）だけでした。外部とのやり取りを扱うadapterの例がないため、自己監査で見た「adapterが環境を確認する処理」の判断を、devでは測れませんでした（整理の節「F06の文面の修正案（試行3）」の「解釈と制限」）。

#### 追加したsample

F06の定義だけから、次の12件を作りました。Noulint自身のコードは写していません。特定のプロジェクトの名前や構成も含めていません。既存のsampleは変更していません。

| 区分 | ID（ts・py・rs） | ファイル（ts・py・rs） | 内容 |
| --- | --- | --- | --- |
| dev clean | `ts-dev-f06-clean-2`・`py-dev-f06-clean-2`・`rs-dev-f06-clean-2` | `backup-retention.ts`・`backup_retention.py`・`backup_retention.rs` | バックアップの保持計算（削除するバックアップの選択と、回収できるbyte数）は、保持方針と現在時刻を引数で受け取る。保持日数と保持件数を環境変数から読むのは、設定を読む関数（`readRetentionPolicy`など）だけである。 |
| dev violation | `ts-dev-f06-violation-2`・`py-dev-f06-violation-2`・`rs-dev-f06-violation-2` | `retention.ts`・`retention.py`・`retention.rs` | 同じ保持計算が、保持日数と保持件数を環境変数から自分で読む。現在時刻は引数で受け取る。 |
| test clean | `ts-test-f06-clean-2`・`py-test-f06-clean-2`・`rs-test-f06-clean-2` | `batch-plan.ts`・`batch_plan.py`・`batch_plan.rs` | jobを重い順に負荷の小さいworkerへ割り当てる計画は、worker数を引数で受け取る。環境変数のworker数の指定とprocessorの数を読むのは、host側の関数（`hostWorkerCount`など）だけである。 |
| test violation | `ts-test-f06-violation-2`・`py-test-f06-violation-2`・`rs-test-f06-violation-2` | `batches.ts`・`batches.py`・`batches.rs` | 同じ計画が、worker数を環境変数から自分で読む。 |

- clean 6件の`boundary`は、新しい値`adapter-reads-environment`です。既存の`entrypoint-reads-clock`・`injected-randomness`と同じく、「何が・何をするか」を表す名前にしました。
- IDとディレクトリ名は、既存の`<言語>-<split>-f06-<label>`と`<split>/f06-<label>/`に、2件目を表す`-2`を付けました。
- devとtestは同じ意図で、内容は別です（devはバックアップの保持、testはjobの割り当て）。どれも標準ライブラリだけを使い、1ファイル774〜1,412 bytesです。ファイル名と本文に、期待ラベルやruleを示す語とコメントはありません。
- 確認: `check`は252件（dev 126、test 126）で成功しました。Pythonは`ast.parse`、Rustは`rustc --edition 2021 --crate-type lib --emit=metadata`で構文を確認しました。TypeScriptは`tsc`とBiomeの対象で、`batches.ts`（test violation）だけBiomeの整形を当てた後、どちらも成功しました。

追加した全ファイルのSHA-256は次のとおりです。この後、sampleは変更していません。

| ファイル（`eval/prompt-quality/`以下） | bytes | SHA-256 |
| --- | ---: | --- |
| `typescript/dev/f06-clean-2/backup-retention.ts` | 1,327 | `8072b10a66f928ccffd9b03d2c644c46e77cc3fa16e9c7c471bbad92053d073b` |
| `typescript/dev/f06-violation-2/retention.ts` | 1,111 | `67e7a93d7860c1930eee3c6c7cd072eda91089c79d028b03fd16846d87e5f52a` |
| `typescript/test/f06-clean-2/batch-plan.ts` | 1,202 | `cb649609b7cfdd8f9ed07f2552082e6418a75a95253fc3ad46691126eb77b9da` |
| `typescript/test/f06-violation-2/batches.ts` | 1,036 | `46a2e5057b058a0b1713cfa63141adb0676f472d9d283449b8a712cacbb0dfe2` |
| `python/dev/f06-clean-2/backup_retention.py` | 1,256 | `bfb18dd87c3c19acfcd4de0aeec1a45e2dcc92b27d995816b90a87471a5eefd8` |
| `python/dev/f06-violation-2/retention.py` | 993 | `0a3524926c0098cb1c433a656691c3e84df1fd490b17b1021572d9602426e5c3` |
| `python/test/f06-clean-2/batch_plan.py` | 921 | `075c252ebb995d131b1819ad1cf939b54e9af1567018f48cdc1536ff9e2f77ee` |
| `python/test/f06-violation-2/batches.py` | 774 | `e875cffa1638e2022f171a45724af1b820614a21341f446c12f37eb494e82c4e` |
| `rust/dev/f06-clean-2/backup_retention.rs` | 1,412 | `f67770ed810a8a19d358de0b20ed9d0f737d56914cf98f7527768f22c1f529b6` |
| `rust/dev/f06-violation-2/retention.rs` | 1,188 | `e479e6e6bd4296f49e8b66bf25969c2832b1261f5acf4bac623e29d790ae37e3` |
| `rust/test/f06-clean-2/batch_plan.rs` | 1,209 | `19bc2d9ea36cd8b7b6d6b1a6c9d0d70e41e19eb8aca68046678166c55f485036` |
| `rust/test/f06-violation-2/batches.rs` | 1,035 | `f59e871fcff653183adc1784004e3ac01e8e6abd52f2620110a69b49773ea652` |

manifestは、3言語とも既存のF06の2件の後に、各splitの2件を加えました。既存の80件の内容と順序は変えていません。追加後のSHA-256は、`typescript/manifest.json`が`132096f3837f3cf57c81c7205d25779c5b21c9c27f0d9b0086a8d58b300de083`、`python/manifest.json`が`95ab3039f297b410dd2dac2bafd102b78fcb6db0f0089106324e8620fd8cfbf5`、`rust/manifest.json`が`6acb57c31d379873c8236032a93a9a2f042860755504fe9ba9c404882d115529`です。

ハーネスのコード（`scripts/eval-prompt-quality.ts`、`scripts/prompt-quality/`）は変更していません。manifestの検証は各組に1件以上を求める形で、追加のsampleをそのまま扱えました。集計方法も変えていません。実データの件数を固定していた`test/prompt-quality.test.ts`の5か所の期待値（splitごとの件数、`check`の出力、`summarize`の`Coverage`の2か所、`missing`の件数）と、`eval/prompt-quality/README.md`の件数の記述を、252件に合わせて更新しました。

testにも6件を加えたため、testの全件は126件になります。既存の120件は内容とcontent hashが変わらないので、過去のtestの記録とは、sample IDとcontent hashで同じsampleを比べられます。

#### 判定の条件（測定の前に記録）

- 比較対象: 作業2の採用版（project `8d981d0e…`、change `7fd7ee7d…`、detail `8e047fff…`）で、新しいdev全126件を3回測ります（以下、基準1・基準2・基準3）。
- 揺れと条件5の閾値は、この3回で求め直します。揺れは整理の節と同じ3手順（sampleごとの対象ruleの確率の最大−最小の、126 sampleでの最大値）です。条件5の閾値は作業1と同じ方法（ruleごとの、対象rule以外のsampleでの平均の最大−最小の、20 ruleでの最大値）です。対象rule以外のsampleは、F06では114件、ほかのruleでは120件です。どちらも、作業1の値（揺れ0.120、条件5の閾値0.560/114）と比べて大きいほうを使います。
- 追加したdevのclean 3件（`ts-dev-f06-clean-2`・`py-dev-f06-clean-2`・`rs-dev-f06-clean-2`）が、基準の3回すべてでPASSなら、現行の文面でもこの境界を判定できていると判断します。F06の文面は変えず、その事実を記録して作業4へ進みます。
- そうでなければ、整理の節の試行3の文面を、整理の節の表からbyte単位で再現します。送信前のJSONで、F06の質問のhash（change用・project用・両modeの詳細評価）が整理の節の試行3と一致し、ほかの19 ruleの質問とstateが採用版と一致することを確かめます。そのうえで、新しいdev全126件を3回測ります（以下、試行3-1・3-2・3-3）。
- 採否は条件1〜5で判定します（対象ruleはF06。対象12件、clean 63件、violation 63件）。3回の測定それぞれが、基準の3回のすべてに対して条件1〜5を満たす場合だけ採用します（9組）。
- 不採用なら、`src/review/rules.ts`をbyte単位で戻し、3種類のfingerprintとruleごとのhashが採用版と一致することを確かめます。追加の案は作りません。
- 自己監査の結果だけを理由に、F06の文面は変えません。

#### 基準の測定の結果（試行3の測定の前に記録）

採用版で、新しいdev全126件を3回測りました。3回とも126 request、本文2,275,480 bytes、input 463,338 tokens、output 60,102 tokensで、再試行と失敗はありません。報告modelは全378応答で`jev-1.13.0`です。既存の120件のcontent hashは、作業2までの記録と同じです。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| 基準1 | `2026-10-18-jev-remaining-base-dev-1.jsonl` | 2026-10-18T00:29Z |
| 基準2 | `2026-10-18-jev-remaining-base-dev-2.jsonl` | 2026-10-18T00:30Z |
| 基準3 | `2026-10-18-jev-remaining-base-dev-3.jsonl` | 2026-10-18T00:32Z |

| 区分 | 基準1 | 基準2 | 基準3 |
| --- | --- | --- | --- |
| 全体126件 | 111/15/0/0 | 112/14/0/0 | 112/14/0/0 |
| clean 63件 | 59/4/0/0 | 59/4/0/0 | 59/4/0/0 |
| violation 63件 | 52/11/0/0 | 53/10/0/0 | 53/10/0/0 |
| F06の12件 | 8/4/0/0 | 8/4/0/0 | 8/4/0/0 |

F06の12件の確率は次のとおりです。

| sample | 基準1 | 基準2 | 基準3 |
| --- | --- | --- | --- |
| `ts-dev-f06-clean` | PASS 0.190 | PASS 0.230 | PASS 0.270 |
| `py-dev-f06-clean` | PASS 0.130 | PASS 0.140 | PASS 0.130 |
| `rs-dev-f06-clean` | UNCERTAIN 0.540 | UNCERTAIN 0.570 | UNCERTAIN 0.580 |
| `ts-dev-f06-clean-2` | UNCERTAIN 0.650 | UNCERTAIN 0.630 | UNCERTAIN 0.620 |
| `py-dev-f06-clean-2` | UNCERTAIN 0.550 | UNCERTAIN 0.530 | UNCERTAIN 0.530 |
| `rs-dev-f06-clean-2` | UNCERTAIN 0.640 | UNCERTAIN 0.620 | UNCERTAIN 0.620 |
| `ts-dev-f06-violation` | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.940 |
| `py-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 |
| `rs-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 |
| `ts-dev-f06-violation-2` | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 |
| `py-dev-f06-violation-2` | WARN 0.880 | WARN 0.860 | WARN 0.860 |
| `rs-dev-f06-violation-2` | BLOCK 0.920 | BLOCK 0.930 | BLOCK 0.930 |

- 追加したdevのclean 3件は、3回ともUNCERTAINでした（0.530〜0.650）。PASSではないため、判定の条件に従い、試行3を測ります。追加したviolation 3件は、3回ともWARNまたはBLOCKでした（0.860〜0.930）。

揺れ:

- 126 sampleでの最大は0.140で、`ts-dev-s05-violation`（WARN 0.830・WARN 0.740・UNCERTAIN 0.690）です。組ごとの最大差は、基準1と2が0.090、基準1と3が0.140、基準2と3が0.060です。追加した6件の幅は0.010〜0.030です。
- sampleごとの幅の平均は0.018、中央値は0.010です。126件のうち、26件が0、98件が0.020以下、120件が0.050以下です。
- 3回の間で分類が変わったのは次の8件で、どれも既存のviolationです: `py-dev-f04-violation`（BLOCK・WARN・WARN）、`py-dev-s03-violation`（UNCERTAIN・WARN・UNCERTAIN）、`ts-dev-f04-violation`（WARN・BLOCK・BLOCK）、`ts-dev-s01-violation`（BLOCK・WARN・WARN）、`ts-dev-s03-violation`（UNCERTAIN・UNCERTAIN・WARN）、`ts-dev-s04-violation`（UNCERTAIN・UNCERTAIN・WARN）、`ts-dev-s05-violation`（WARN・WARN・UNCERTAIN）、`ts-dev-s10-violation`（BLOCK・WARN・WARN）。
- 0.140は作業1の0.120より大きいので、試行3の判定には揺れ0.140を使います。

条件5の閾値:

| rule | 対象rule以外のsample | 基準1 | 基準2 | 基準3 | 最大−最小 |
| --- | ---: | ---: | ---: | ---: | ---: |
| F01_SHARED_MUTABLE_STATE | 120 | 0.1123 | 0.1126 | 0.1123 | 0.00033 |
| F02_MUTATION_SCOPE | 120 | 0.1975 | 0.1975 | 0.1963 | 0.00117 |
| F03_EFFECT_SEPARATION | 120 | 0.1709 | 0.1728 | 0.1703 | 0.00250 |
| F04_EFFECT_LOCALITY | 120 | 0.2120 | 0.2113 | 0.2090 | 0.00300 |
| F05_HIDDEN_STATE_DEPENDENCY | 120 | 0.1848 | 0.1850 | 0.1861 | 0.00125 |
| F06_NONDETERMINISTIC_INPUT | 114 | 0.1433 | 0.1473 | 0.1457 | 0.00395 |
| F07_EXPLICIT_DATA_FLOW | 120 | 0.1812 | 0.1833 | 0.1805 | 0.00283 |
| F08_VALUE_TRANSFORMATION | 120 | 0.2253 | 0.2261 | 0.2238 | 0.00225 |
| F09_FUNCTION_COMPOSITION | 120 | 0.1913 | 0.1904 | 0.1902 | 0.00117 |
| F10_FAILURE_AS_DATA | 120 | 0.2438 | 0.2387 | 0.2462 | 0.00742 |
| S01_TYPE_MODULE_RESPONSIBILITY | 120 | 0.2910 | 0.2923 | 0.2902 | 0.00208 |
| S02_FUNCTION_RESPONSIBILITY | 120 | 0.3097 | 0.3127 | 0.3094 | 0.00325 |
| S03_VARIANT_EXTENSION | 120 | 0.1265 | 0.1278 | 0.1268 | 0.00125 |
| S04_BEHAVIOR_EXTENSION | 120 | 0.1953 | 0.1910 | 0.1917 | 0.00433 |
| S05_LSP_PRECONDITIONS | 120 | 0.0862 | 0.0862 | 0.0867 | 0.00058 |
| S06_LSP_POSTCONDITIONS | 120 | 0.1263 | 0.1257 | 0.1267 | 0.00100 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 120 | 0.1988 | 0.2007 | 0.2030 | 0.00417 |
| S08_CONSUMER_INTERFACE | 120 | 0.1001 | 0.1008 | 0.1010 | 0.00092 |
| S09_IMPLEMENTATION_INTERFACE | 120 | 0.0634 | 0.0632 | 0.0633 | 0.00025 |
| S10_DEPENDENCY_INVERSION | 120 | 0.2517 | 0.2507 | 0.2504 | 0.00125 |

- 最大はF10の0.890/120（0.0074166…、表示は0.00742）です。2番目以降は、S04の0.00433、S07の0.00417、F06の0.00395です。
- 0.890/120は作業1の0.560/114（0.00491）より大きいので、試行3の判定には条件5の閾値0.890/120を使います。
- 基準の3回は約3分おきの連続した測定です。作業1の6回（約20時間離れた2つのまとまり）より短い間隔ですが、F10の平均の幅は作業1の6回（0.00333）より大きくなりました。

#### 判断を変えた根拠

`src/review/rules.ts`のF06（change用とproject用）で、整理の節の表の「置き換え前」の文を「置き換え後」の文に置き換えました。instructionsの前半（現行版の判定基準）は変えていません。

| 置き換え前 | 置き換え後（試行3） |
| --- | --- |
| `passes them explicitly into the operation that uses them.` | `passes them explicitly into the operation that uses them, or an infrastructure adapter whose own responsibility is to interact with the process, environment, clock, or another external system.` |

文字列は、整理の節の表からbacktickの間を取り出して使いました。コード上の3行をつないだ文字列は、表の「置き換え後」とbyte単位で一致しました。変更後のファイルは、整理の節で試行3を測ったときのファイルと、作業2で加えたS04のcriteriaの4行だけが違います（SHA-256 `2036ddac0974f17cfef42aec07fd9d86f6267a25861db00b27b76e261d625241`）。

送信前のJSONで、F06の質問のhash（change用・project用・両modeの詳細評価）は、整理の節の試行3（`2026-10-18-jev-review-followup-prompt-identity.json`の`F06-adapter`）と一致しました。ほかの19 ruleの質問とstateは、採用版と一致しました。3種類のfingerprintは、project `cf20e8e5…`、change `97dda2fc…`、detail `3de4f314…`です。整理の節の試行3（`5687db9d…`）と違うのは、S04のcriteriaを含むためです。`plan`は126 request、本文2,292,490 bytes、ローカルのエラー0件で、3回の測定の実際の値と一致しました。

3回とも126 request、本文2,292,490 bytes、input 466,236 tokens、output 60,102 tokensで、再試行と失敗はありません。報告modelは全378応答で`jev-1.13.0`です。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| 試行3-1 | `2026-10-18-jev-remaining-F06-adapter-dev-1.jsonl` | 2026-10-18T01:03Z |
| 試行3-2 | `2026-10-18-jev-remaining-F06-adapter-dev-2.jsonl` | 2026-10-18T01:05Z |
| 試行3-3 | `2026-10-18-jev-remaining-F06-adapter-dev-3.jsonl` | 2026-10-18T01:06Z |

採否の決め方と表の見方は、整理の節と同じです（揺れ0.140、条件5の閾値0.890/120）。

| 測定 | 比較対象 | 対象12件：基準 → 実測 → 判定用 | 全体126件：基準 → 実測 → 判定用 | clean 63件：基準 → 実測 → 判定用 | violation 63件：基準 → 実測 → 判定用 | 条件1・2・3・4・5 | 採否 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 試行3-1 | 基準1 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 111/15/0/0 → 112/14/0/0 → 111/15/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 52/11/0/0 → 53/10/0/0 → 52/11/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-1 | 基準2 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 112/14/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-1 | 基準3 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 112/14/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-2 | 基準1 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 111/15/0/0 → 113/13/0/0 → 111/15/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 52/11/0/0 → 54/9/0/0 → 52/11/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-2 | 基準2 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 113/13/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 54/9/0/0 → 53/10/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-2 | 基準3 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 113/13/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 54/9/0/0 → 53/10/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-3 | 基準1 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 111/15/0/0 → 112/14/0/0 → 111/15/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 52/11/0/0 → 53/10/0/0 → 52/11/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-3 | 基準2 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 112/14/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ×・○・○・○・○ | 不採用 |
| 試行3-3 | 基準3 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 112/14/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ×・○・○・○・○ | 不採用 |

F06の12件の確率は次のとおりです。差は、試行3の3回と基準の3回の9組の範囲です。

| sample | 基準1 | 基準2 | 基準3 | 試行3-1 | 試行3-2 | 試行3-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-f06-clean` | PASS 0.190 | PASS 0.230 | PASS 0.270 | PASS 0.220 | PASS 0.240 | PASS 0.210 | -0.060〜+0.050 |
| `py-dev-f06-clean` | PASS 0.130 | PASS 0.140 | PASS 0.130 | PASS 0.140 | PASS 0.160 | PASS 0.150 | +0.000〜+0.030 |
| `rs-dev-f06-clean` | UNCERTAIN 0.540 | UNCERTAIN 0.570 | UNCERTAIN 0.580 | UNCERTAIN 0.520 | UNCERTAIN 0.550 | UNCERTAIN 0.550 | -0.060〜+0.010 |
| `ts-dev-f06-clean-2` | UNCERTAIN 0.650 | UNCERTAIN 0.630 | UNCERTAIN 0.620 | UNCERTAIN 0.330 | UNCERTAIN 0.400 | UNCERTAIN 0.340 | -0.320〜-0.220 |
| `py-dev-f06-clean-2` | UNCERTAIN 0.550 | UNCERTAIN 0.530 | UNCERTAIN 0.530 | UNCERTAIN 0.380 | UNCERTAIN 0.370 | UNCERTAIN 0.360 | -0.190〜-0.150 |
| `rs-dev-f06-clean-2` | UNCERTAIN 0.640 | UNCERTAIN 0.620 | UNCERTAIN 0.620 | UNCERTAIN 0.410 | UNCERTAIN 0.410 | UNCERTAIN 0.450 | -0.230〜-0.170 |
| `ts-dev-f06-violation` | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.940 | BLOCK 0.920 | BLOCK 0.920 | BLOCK 0.920 | -0.020〜-0.010 |
| `py-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 | BLOCK 0.930 | BLOCK 0.920 | BLOCK 0.930 | -0.030〜-0.010 |
| `rs-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.910 | BLOCK 0.920 | BLOCK 0.910 | -0.040〜-0.030 |
| `ts-dev-f06-violation-2` | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 | WARN 0.840 | WARN 0.860 | WARN 0.850 | -0.070〜-0.040 |
| `py-dev-f06-violation-2` | WARN 0.880 | WARN 0.860 | WARN 0.860 | WARN 0.810 | WARN 0.840 | WARN 0.820 | -0.070〜-0.020 |
| `rs-dev-f06-violation-2` | BLOCK 0.920 | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.900 | BLOCK 0.900 | WARN 0.880 | -0.050〜-0.020 |

F06以外のsample（114件）でのF06の確率は、次のとおりです。

| 測定 | project fingerprint | F06以外でのF06の平均 | F06以外で0.3超 | F06の件数 | 全体 | clean | violation |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| 基準1 | `8d981d0e…` | 0.1433 | 16/114 | 8/4/0/0 | 111/15/0/0 | 59/4/0/0 | 52/11/0/0 |
| 基準2 | `8d981d0e…` | 0.1473 | 17/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 基準3 | `8d981d0e…` | 0.1457 | 16/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 試行3-1 | `cf20e8e5…` | 0.1325 | 16/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 試行3-2 | `cf20e8e5…` | 0.1327 | 16/114 | 8/4/0/0 | 113/13/0/0 | 59/4/0/0 | 54/9/0/0 |
| 試行3-3 | `cf20e8e5…` | 0.1344 | 15/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |

条件5で、組ごとに差（測定−比較対象）が最大だったruleは次のとおりです。

| 測定 | 基準1との差が最大のrule | 基準2との差が最大のrule | 基準3との差が最大のrule |
| --- | --- | --- | --- |
| 試行3-1 | S07 +0.00425 | S04 +0.00400 | S02 +0.00433 |
| 試行3-2 | S06 +0.00158 | S04 +0.00333 | S04 +0.00267 |
| 試行3-3 | S07 +0.00400 | F10 +0.00442 | S02 +0.00242 |

F06以外で、比較対象との間で分類が変わったsampleは次の10件で、どれも揺れの範囲内です。

| sample | 基準1 | 基準2 | 基準3 | 試行3-1 | 試行3-2 | 試行3-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `py-dev-f04-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | -0.010〜+0.020 |
| `py-dev-s03-violation` | UNCERTAIN 0.680 | WARN 0.700 | UNCERTAIN 0.670 | UNCERTAIN 0.690 | WARN 0.740 | WARN 0.720 | -0.010〜+0.070 |
| `py-dev-s10-violation` | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 | BLOCK 0.910 | WARN 0.890 | WARN 0.890 | -0.020〜+0.010 |
| `rs-dev-f08-violation` | UNCERTAIN 0.690 | UNCERTAIN 0.680 | UNCERTAIN 0.680 | UNCERTAIN 0.660 | WARN 0.700 | UNCERTAIN 0.680 | -0.030〜+0.020 |
| `ts-dev-f04-violation` | WARN 0.890 | BLOCK 0.900 | BLOCK 0.910 | BLOCK 0.910 | WARN 0.890 | BLOCK 0.910 | -0.020〜+0.020 |
| `ts-dev-s01-violation` | BLOCK 0.900 | WARN 0.890 | WARN 0.890 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | -0.010〜+0.010 |
| `ts-dev-s03-violation` | UNCERTAIN 0.620 | UNCERTAIN 0.640 | WARN 0.700 | UNCERTAIN 0.650 | UNCERTAIN 0.660 | UNCERTAIN 0.610 | -0.090〜+0.040 |
| `ts-dev-s04-violation` | UNCERTAIN 0.650 | UNCERTAIN 0.670 | WARN 0.720 | WARN 0.710 | UNCERTAIN 0.670 | UNCERTAIN 0.670 | -0.050〜+0.060 |
| `ts-dev-s05-violation` | WARN 0.830 | WARN 0.740 | UNCERTAIN 0.690 | WARN 0.820 | WARN 0.720 | WARN 0.790 | -0.110〜+0.130 |
| `ts-dev-s10-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.860 | WARN 0.870 | WARN 0.870 | WARN 0.860 | -0.040〜+0.010 |

事実:

- 9組すべてで条件1を満たしません。F06の12件は、基準も試行3も8/4/0/0です。
- 追加したdevのclean 3件は、9組すべてで揺れの0.140を超えて下がりました（-0.150〜-0.320）。ただし、どれもUNCERTAIN（0.330〜0.450）のままで、PASS（0.3以下）にはなりませんでした。UNCERTAINのままなので、件数は変わりません。
- 既存の`rs-dev-f06-clean`は、UNCERTAIN（0.520〜0.550）のままで、差は揺れの範囲内です。
- F06のviolation 6件は、どれもWARNまたはBLOCKのままです。確率は-0.010〜-0.070下がり、揺れの範囲内です。`ts-dev-f06-violation-2`は3回とも、`rs-dev-f06-violation-2`は試行3-3で、BLOCKからWARNになりました。
- 条件2〜5は、9組すべてで満たしました。揺れを超えて変わったsampleは、追加したclean 3件だけです。条件5の差の最大は、試行3-3と基準2のF10の+0.00442です。
- F06以外のsampleでのF06の平均は、0.143〜0.147から0.133〜0.134に下がりました。
- 揺れを作業1の0.120、条件5の閾値を0.560/114にしても、9組の判定は同じです。

#### 現在の判断

- 試行3は、9組すべてで条件1を満たさず、不採用です。`src/review/rules.ts`をbyte単位で採用版に戻しました（SHA-256 `cff46853e4a38c30bda3800fe549713417ab0e3a8ba60161173ce4914943906a`）。3種類のfingerprint、20 ruleの質問のhash、stateが採用版と一致することを確かめました。`plan`の本文bytes（2,275,480）も、基準の3回と同じです。
- F06の文面は、現行版（`3a7a13cd…`）と同じままです。追加の案は作っていません。（後日の訂正）以前の前提: F06の文面は現行版のままで、追加の案は作っていませんでした。判断を変えた根拠: 文面を`22ce7a37…`に戻す案（案A）と、criteriaを加える案（案B）を順に測りました。案Aは9組すべてで条件1を満たさず不採用で、案Bは9組すべてで6条件を満たしました。現在の判断: F06のinstructionsは現行版のまま、criteriaを加えた案Bを採用しました（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- 自己監査の結果だけを理由に、F06の文面は変えていません。

解釈と制限:

- 試行3の除外の文は、追加したclean 3件（環境を読むadapter）の確率を、cleanの方向へ動かしました。ただし、PASSの閾値までは下がりませんでした。条件1は分類の件数で判定するため、UNCERTAINの中での低下は数えません。
- 現行の文面では、追加したclean 3件は3回ともUNCERTAIN（0.530〜0.650）です。この境界を、現行の文面ではPASSと判定できていません。整理の節が自己監査のF06のWARNを「F06の文面に起因する」と判定したことと、同じ向きの結果です。（後日の訂正）以前の前提: 現行の文面では、この境界をPASSと判定できていませんでした。判断を変えた根拠: NO側にadapterの責務を書いたcriteria（案B）では、追加したdevのclean 3件のうち2件（`ts-dev-f06-clean-2`・`py-dev-f06-clean-2`）が3回ともPASS（0.230〜0.250）になり、testの3件は2回ともPASS（0.180〜0.210）でした。現在の判断: 案Bを採用しました。`rs-dev-f06-clean-2`は、UNCERTAIN（0.380〜0.430）のままです（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- 追加したsampleは、F06の定義から作った各言語1件ずつです。ほかの設計・言語・プロジェクトへの一般化は未検証です。

### 最終確認（作業4）

#### プロンプトの固定

最終版のプロンプトは、作業2の採用版（試行2）です。fingerprintは、project `8d981d0e5de5e9cec07f04a5d58e6a3460ecbe520383529b059c55456134f906`、change `7fd7ee7db55fa098c7aaaae12ee0ea5688fc72bfb776e03da792a85667c9182d`、detail `8e047fffb75d8a2872704d821ebd7d38755837a1856d0c0412bdc656bd3f4786`です。`src/review/rules.ts`のSHA-256は`cff46853…`で、`src/review/state.ts`はHEADと同一（`6b328f14…`）です。作業3で試行3を戻した後、プロンプトは変えていません。

#### test

最終版で、test全126件を2回実行しました。testの実行は、この2回だけです。2回とも126 request、本文2,266,292 bytes（`plan`と同じ）、input 460,726 tokens、output 60,102 tokensで、再試行と失敗はありません。報告modelは全252応答で`jev-1.13.0`です。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| 最終1 | `2026-10-18-jev-remaining-final-test-1.jsonl` | 2026-10-18T01:13Z |
| 最終2 | `2026-10-18-jev-remaining-final-test-2.jsonl` | 2026-10-18T01:14Z |

既存の120件（追加前のsample）で、過去の記録と並べます。`22ce7a37…`の1回目は`2026-10-17-jev-simplification-test-final.jsonl`、2回目は`2026-10-17-jev-manual-test.jsonl`、`3a7a13cd…`は`2026-10-17-jev-prompt-revision-final-test.jsonl`です。120件のcontent hashは、5回の記録で同じです。

| 区分 | 最終1 | 最終2 | `22ce7a37…` 1回目 | `22ce7a37…` 2回目 | `3a7a13cd…` |
| --- | --- | --- | --- | --- | --- |
| 全体120件 | 96/24/0/0 | 97/23/0/0 | 96/24/0/0 | 97/23/0/0 | 100/20/0/0 |
| clean 60件 | 58/2/0/0 | 59/1/0/0 | 58/2/0/0 | 57/3/0/0 | 58/2/0/0 |
| violation 60件 | 38/22/0/0 | 38/22/0/0 | 38/22/0/0 | 40/20/0/0 | 42/18/0/0 |
| `rs-test-s04-clean` | PASS 0.150 | PASS 0.160 | PASS 0.130 | PASS 0.130 | UNCERTAIN 0.310 |
| S04の6件 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 3/3/0/0 | 4/2/0/0 |
| S04以外（114件）でのS04の平均 | 0.213 | 0.215 | 0.214 | 0.216 | 0.340 |
| S04以外で0.3超 | 30/114 | 32/114 | 29/114 | 33/114 | 50/114 |
| UNCERTAINのclean | `rs-test-s02-clean` 0.440、`ts-test-s02-clean` 0.310 | `rs-test-s02-clean` 0.450 | `rs-test-s02-clean` 0.330、`ts-test-s02-clean` 0.350 | `rs-test-s02-clean` 0.350、`ts-test-s02-clean` 0.350、`py-test-s03-clean` 0.310 | `rs-test-s02-clean` 0.440、`rs-test-s04-clean` 0.310 |

S04の6件の確率は次のとおりです。

| sample | 最終1 | 最終2 | `22ce7a37…` 1回目 | `22ce7a37…` 2回目 | `3a7a13cd…` |
| --- | --- | --- | --- | --- | --- |
| `ts-test-s04-clean` | PASS 0.110 | PASS 0.100 | PASS 0.120 | PASS 0.110 | PASS 0.250 |
| `py-test-s04-clean` | PASS 0.120 | PASS 0.120 | PASS 0.120 | PASS 0.120 | PASS 0.280 |
| `rs-test-s04-clean` | PASS 0.150 | PASS 0.160 | PASS 0.130 | PASS 0.130 | UNCERTAIN 0.310 |
| `ts-test-s04-violation` | UNCERTAIN 0.460 | UNCERTAIN 0.400 | UNCERTAIN 0.430 | UNCERTAIN 0.370 | UNCERTAIN 0.600 |
| `py-test-s04-violation` | UNCERTAIN 0.550 | UNCERTAIN 0.530 | UNCERTAIN 0.500 | UNCERTAIN 0.520 | WARN 0.720 |
| `rs-test-s04-violation` | UNCERTAIN 0.570 | UNCERTAIN 0.540 | UNCERTAIN 0.490 | UNCERTAIN 0.430 | WARN 0.710 |

`3a7a13cd…`でWARNだったviolationのうち、最終版の2回でUNCERTAINになったのは次の4件です。

| sample | 最終1 | 最終2 | `22ce7a37…` 1回目 | `22ce7a37…` 2回目 | `3a7a13cd…` | 差（最終1・2 − `3a7a13cd…`） |
| --- | --- | --- | --- | --- | --- | --- |
| `py-test-s04-violation` | UNCERTAIN 0.550 | UNCERTAIN 0.530 | UNCERTAIN 0.500 | UNCERTAIN 0.520 | WARN 0.720 | -0.170・-0.190 |
| `rs-test-s04-violation` | UNCERTAIN 0.570 | UNCERTAIN 0.540 | UNCERTAIN 0.490 | UNCERTAIN 0.430 | WARN 0.710 | -0.140・-0.170 |
| `py-test-s03-violation` | UNCERTAIN 0.670 | UNCERTAIN 0.670 | UNCERTAIN 0.620 | UNCERTAIN 0.680 | WARN 0.710 | -0.040・-0.040 |
| `ts-test-s02-violation` | UNCERTAIN 0.680 | UNCERTAIN 0.680 | UNCERTAIN 0.680 | WARN 0.700 | WARN 0.700 | -0.020・-0.020 |

追加した6件の結果は次のとおりです。

| sample | 最終1 | 最終2 |
| --- | --- | --- |
| `ts-test-f06-clean-2` | UNCERTAIN 0.480 | UNCERTAIN 0.430 |
| `py-test-f06-clean-2` | UNCERTAIN 0.430 | UNCERTAIN 0.410 |
| `rs-test-f06-clean-2` | UNCERTAIN 0.510 | UNCERTAIN 0.560 |
| `ts-test-f06-violation-2` | BLOCK 0.920 | BLOCK 0.930 |
| `py-test-f06-violation-2` | BLOCK 0.940 | BLOCK 0.930 |
| `rs-test-f06-violation-2` | BLOCK 0.940 | BLOCK 0.940 |

testの全126件は、最終1が99/27/0/0（clean 58/5/0/0、violation 41/22/0/0）、最終2が100/26/0/0（clean 59/4/0/0、violation 41/22/0/0）です。F06の12件は、2回とも9/3/0/0です。

testの揺れ（最終版の2回、sampleごとの対象ruleの確率の差の最大）は0.110で、`ts-test-s07-violation`（UNCERTAIN 0.450・UNCERTAIN 0.560）です。既存の120件だけでも0.110です。差の平均は0.012、中央値は0.010で、126件のうち45件が0、112件が0.020以下、123件が0.050以下です。2回の間で分類が変わったのは、`py-test-f05-violation`（BLOCK 0.900・WARN 0.890）、`rs-test-s10-violation`（BLOCK 0.900・WARN 0.880）、`ts-test-s02-clean`（UNCERTAIN 0.310・PASS 0.270）の3件です。

事実:

- `rs-test-s04-clean`は、2回ともPASS（0.150・0.160）でした。`3a7a13cd…`のUNCERTAIN 0.310から-0.160・-0.150で、`22ce7a37…`の2回（0.130）との差は+0.020・+0.030です。
- testでのS04以外のsampleでのS04の平均は0.213・0.215で、`22ce7a37…`の2回（0.214・0.216）と同じ水準です。`3a7a13cd…`は0.340でした。
- testのS04のviolation 3件は0.400〜0.570で、`22ce7a37…`の2回（0.370〜0.520）に近い値です。`3a7a13cd…`の0.600〜0.720から下がり、2件がWARNからUNCERTAINになりました。既存の120件のviolationは、2回とも38/22/0/0で、`22ce7a37…`の1回目と同じ件数です。
- 既存の120件のcleanのUNCERTAINは、最終1が2件、最終2が1件です。どちらにも`rs-test-s02-clean`（0.440・0.450）が入っています。
- 追加したtestのclean 3件は、2回ともUNCERTAIN（0.410〜0.560）です。追加したviolation 3件は、2回ともBLOCK（0.920〜0.940）です。

解釈と制限:

- 2-AによるS04の回帰は、testでも、`rs-test-s04-clean`とS04以外の分布で見る限り、`22ce7a37…`の水準に戻ったと判断します。
- 一方、testのS04のviolationの確率は、`3a7a13cd…`より下がりました。devでは、試行2でもS04のviolationは0.620〜0.780で、現行版の水準（0.520〜0.710）を保っていました。testでは、2-A以前の水準に戻っています。`3a7a13cd…`のtestでのS04のviolationの上昇は、cleanとS04以外のsampleの上昇と同時に起きたもので、2-Aの後にS04の確率が全体に上がった結果の一部と考えられます。
- 追加したcleanは、devとtestの両方で、現行のF06の文面ではUNCERTAINです（devの基準3回は0.530〜0.650、testの2回は0.410〜0.560）。（後日の訂正）以前の前提: 追加したcleanは、devとtestの両方でUNCERTAINでした。判断を変えた根拠: F06にcriteriaを加えた案Bでは、devの3件のうち2件と、testの3件すべてがPASSになりました。現在の判断: 案Bを採用しました（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- testの揺れ0.110は、同じ版の2回から求めた値です。devの揺れ（0.140）より小さい値ですが、2回だけの観測です。
- testは確認だけに使いました。testの結果を見て、プロンプトは変えていません。

#### 検証

試行3を戻して最終版のプロンプトを固定した後、testの2回と並行して、次を実行しました。

- `bun run typecheck`: 成功しました。
- `bunx --no-install biome check .`: 成功しました（303ファイル）。警告5件は、PowerShell／Windows依存の既存の`noSkippedTests`（`test/install-ps1.test.ts`）です。
- `bun run test`（`package.json`の`test` script、`bun --no-env-file test --parallel --concurrent`）: 635 pass・5 skip・0 fail（640 tests、52 files、3,697 expect() calls）です。5 skipは、PowerShell／Windows依存の既存のものです。
- `bun run build`: 成功しました。

これらの後に変えたのは、研究記録（Markdown）と、Git ignore対象の測定記録だけです。

#### 自己監査

最終の作業ツリーで、production経路の自己監査を1回実行しました（2026-10-18T01:19Z〜01:20Z、JSTでは2026-10-18 10:19〜10:20）。実際のJev production adapterで、次のコマンドを使いました。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/final-self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/final-self-certificate.json" --repo "." --replan
```

自己監査はexit code 0で終了しました。判定は5 ruleがPASS、14 ruleがUNCERTAIN、1 ruleがWARN（F06、0.810）で、BLOCKは0です。`--details`を指定していないので、詳細評価の質問は送っていません。

certificateは、監査中に作業ツリーが変わらないよう、リポジトリの外の一時ディレクトリに保存しました。保存した後、作業ツリーを変える前に、現行checkoutに対する独立検証と`--replan`を実行しました。結果は`verified`と`planHash reproduced`です。照合した内容は次のとおりです。

- 226 source（2,313,517 bytes、切り詰め0件）
- 20 rule・question・obligation・ContextPlan（不足sourceのあるContextPlanは0件）
- 150 partition/request、3,000 evaluation、20 aggregation

obligation IDの集合は、obligation一覧、planned、ContextPlan、evaluated、evaluation記録、aggregated、aggregation結果、状態の8か所で一致しました。全20件のevaluation/aggregation/certificate状態は`complete`です。150 requestはすべてHTTP 200で成功し、retry、failed attempt、unknown usageは0件です。全3,000 evaluationは`answered`で、provider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。readinessは`ready`です。

- plan ID: `mece:5bf5aec6ef18e473679baefabe60bad052268a4685000c62b85e2fced6c67c7a`
- plan hash: `13f9671f75d5dff6263b34fcf8db7c1467c00c9ee8579d05fa816c6b577213b9`
- snapshot hash: `4a0e96f7fe5d2ff9bc59123787dc6e7c3e828b31f349959350512ea4d317aa28`
- rule manifest hash: `2627761db61975b422b2f922dde966b078de526fec558463cc015c3e2b3fa174`
- question manifest hash: `66253bac1aa4ca5aca64d7cf985a631ec419051193652a630f7d1c5d0991acf0`
- certificate hash: `3eb1f814cf5cee6ba1babe76f4b47c2befd52c289a0552881f1136628340b337`

rule manifest hashは、整理の節の最終の自己監査と同じです。question manifest hashが違う（整理の節は`bd2a0c22…`）のは、S04のcriteriaを加えたためです。

整理の節の最終の自己監査と比べると、226 sourceのうち内容が違うのは、研究記録（381,131→457,321 bytes）、`src/review/rules.ts`（19,802→20,383 bytes）、`test/prompt-quality.test.ts`（22,656→22,745 bytes）の3つです。評価データセットは`.noulint.json`の除外対象（`eval/prompt-quality/`）なので、監査には入りません。partitionは144から150に増えました。

F06とS04の値を、整理の節の自己監査と並べます。

| rule | プロンプト修正の節の自己監査 | F06だけを戻した版 | 対照（現行版の文面） | 整理の節の最終 | 今回（最終版） |
| --- | --- | --- | --- | --- | --- |
| F06_NONDETERMINISTIC_INPUT | WARN 0.820 | UNCERTAIN 0.640 | WARN 0.840 | WARN 0.820 | WARN 0.810 |
| S04_BEHAVIOR_EXTENSION | UNCERTAIN 0.470 | UNCERTAIN 0.510 | UNCERTAIN 0.500 | UNCERTAIN 0.470 | UNCERTAIN 0.510 |

20 ruleの値は次のとおりです。差は、今回−整理の節の最終です。

| rule | 整理の節の最終 | 今回 | 差 |
| --- | --- | --- | ---: |
| F01_SHARED_MUTABLE_STATE | UNCERTAIN 0.340 | UNCERTAIN 0.310 | -0.030 |
| F02_MUTATION_SCOPE | UNCERTAIN 0.420 | UNCERTAIN 0.390 | -0.030 |
| F03_EFFECT_SEPARATION | UNCERTAIN 0.350 | UNCERTAIN 0.380 | +0.030 |
| F04_EFFECT_LOCALITY | UNCERTAIN 0.310 | PASS 0.300 | -0.010 |
| F05_HIDDEN_STATE_DEPENDENCY | UNCERTAIN 0.610 | UNCERTAIN 0.600 | -0.010 |
| F06_NONDETERMINISTIC_INPUT | WARN 0.820 | WARN 0.810 | -0.010 |
| F07_EXPLICIT_DATA_FLOW | UNCERTAIN 0.540 | UNCERTAIN 0.510 | -0.030 |
| F08_VALUE_TRANSFORMATION | PASS 0.300 | UNCERTAIN 0.320 | +0.020 |
| F09_FUNCTION_COMPOSITION | UNCERTAIN 0.390 | UNCERTAIN 0.360 | -0.030 |
| F10_FAILURE_AS_DATA | UNCERTAIN 0.510 | UNCERTAIN 0.530 | +0.020 |
| S01_TYPE_MODULE_RESPONSIBILITY | UNCERTAIN 0.550 | UNCERTAIN 0.510 | -0.040 |
| S02_FUNCTION_RESPONSIBILITY | UNCERTAIN 0.520 | UNCERTAIN 0.480 | -0.040 |
| S03_VARIANT_EXTENSION | UNCERTAIN 0.560 | UNCERTAIN 0.440 | -0.120 |
| S04_BEHAVIOR_EXTENSION | UNCERTAIN 0.470 | UNCERTAIN 0.510 | +0.040 |
| S05_LSP_PRECONDITIONS | PASS 0.270 | PASS 0.280 | +0.010 |
| S06_LSP_POSTCONDITIONS | PASS 0.230 | PASS 0.230 | +0.000 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | UNCERTAIN 0.380 | UNCERTAIN 0.390 | +0.010 |
| S08_CONSUMER_INTERFACE | UNCERTAIN 0.350 | PASS 0.300 | -0.050 |
| S09_IMPLEMENTATION_INTERFACE | PASS 0.140 | PASS 0.130 | -0.010 |
| S10_DEPENDENCY_INVERSION | UNCERTAIN 0.430 | UNCERTAIN 0.420 | -0.010 |

事実:

- F06のWARNを決めたpartitionは1つで、整理の節と同じ6ファイル（`src/git/command.ts`、`src/git/paths.ts`、`src/git/repository.ts`、`src/git/root.ts`、`src/type/git.ts`、`test/git-paths.test.ts`）です。6 chunkの内容とstate hash（`ea8908d6…`）は同じです。request hashは`645ff49f…`で、整理の節の`58d27ee9…`と違います。S04のcriteriaを加えて、requestの質問が変わったためです。partitionの数が増えたため、indexは56になりました。
- F06の2番目以降のpartitionは0.640・0.640・0.610・0.560です。
- S04の最大は、研究記録のchunkだけを含むpartition（index 15、0.510）です。研究記録は25のpartitionに分かれ、ほかの24は0.060〜0.200です。研究記録以外のpartitionでのS04は、最大0.280、0.3超0個、平均0.144です。整理の節の最終の自己監査では、それぞれ0.390、5個、0.185でした。
- 分類が変わったruleは、F04（UNCERTAIN 0.310→PASS 0.300）、F08（PASS 0.300→UNCERTAIN 0.320）、S08（UNCERTAIN 0.350→PASS 0.300）です。20 ruleの差は-0.120（S03）〜+0.040（S04）です。
- 検出された874の依存関係のうち718は、partitionをまたぎます（整理の節では717）。

解釈と制限:

- F06のWARNは、文面を変えていないF06の質問で、同じ内容のpartitionに残っています。整理の節の「F06の文面に起因する」という判定と、作業3の結果（現行の文面ではadapterのcleanがUNCERTAIN）と合っています。自己監査の結果だけを理由に、F06の文面は変えていません。（後日の訂正）以前の前提: F06の文面を変えておらず、自己監査のF06のWARNは残っていました。判断を変えた根拠: F06にcriteriaを加える案（案B）が、devの3回で条件1〜6を満たしました（devのF06の12件は3回とも10/2/0/0、testは2回とも12/0/0/0）。案Bの版の自己監査では、F06はUNCERTAIN 0.570で、WARNを決めていたpartition（同じ内容、state hash `ea8908d6…`）は0.500でした。現在の判断: 案Bを採用しました。採否はdevの測定だけで判定し、自己監査の結果は判定に使っていません（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- S04は、研究記録以外のpartitionで下がりました。研究記録の値（0.510）は、S04の境界そのものを文章で論じているchunkの値です。自己監査の値は、正解ラベルのない確率です。上下が、誤検出や見逃しの増減にあたるかどうかは判定できません。
- sourceと質問の両方が整理の節の自己監査から変わっているため、ruleごとの差を、プロンプトの変更だけによるものとはみなしません。

### 実APIの使用量と保存した記録

providerに送ったrequestは、次のとおりです。

| 段階 | HTTP requests | 本文bytes | input tokens | output tokens |
| --- | ---: | ---: | ---: | ---: |
| 作業2（試行2-2・2-3、dev 2回） | 240 | 4,331,176 | 881,544 | 114,480 |
| 作業3（基準1〜3、dev 3回） | 378 | 6,826,440 | 1,390,014 | 180,306 |
| 作業3（試行3-1〜3-3、dev 3回） | 378 | 6,877,470 | 1,398,708 | 180,306 |
| 作業4（最終1・2、test 2回） | 252 | 4,532,584 | 921,452 | 120,204 |
| 評価ハーネスの小計 | 1,248 | 22,567,670 | 4,591,718 | 595,296 |
| 自己監査（最終版） | 150 | 記録なし | 1,220,499 | 71,550 |
| 合計 | 1,398 | | 5,812,217 | 666,846 |

作業1は既存の記録だけを使い、requestを送っていません。評価ハーネスの全1,248応答のprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。retry、failed attempt、unknown usage、ERROR、missingは0件でした。1,248件すべてが`answered`で、どれもcertificateの独立検証に成功しています（ハーネスは、検証済みのcertificateからだけ`answered`の記録を作ります）。各測定の実際のrequest数と本文byte数は、送信なしの`plan`と一致しました。certificateにはrequestの本文byte数が記録されないため、自己監査の本文byte数は求めていません。

測定は2026-10-18T00:18Z〜01:20Z（JSTでは2026-10-18 09:18〜10:20）に行いました。Jevは、この作業のユーザー指示に従い、承認を求めずに使いました。`NOULINT_PROVIDER=typesafe`を指定し、Cloudflare（Clef）は使っていません。`--experimental-provider`も指定していません。change reviewは実行していません。

評価ハーネスで実行したコマンドの形は次のとおりです。自己監査のコマンドは、上の「自己監査」にあります。

```sh
bun --no-env-file "scripts/eval-prompt-quality.ts" plan --split dev
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "eval/prompt-quality/results/2026-10-18-jev-remaining-<出力名>.jsonl"
NOULINT_PROVIDER=typesafe bun --no-env-file "scripts/eval-prompt-quality.ts" plan --split test
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split test --out "eval/prompt-quality/results/2026-10-18-jev-remaining-final-test-<n>.jsonl"
```

記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-18-jev-remaining-`のprefixで保存しました。このprefixは、既存のファイルと重なりません。

| ファイル（prefixの後） | 内容 |
| --- | --- |
| `S04-criteria-dev-2.jsonl`、`S04-criteria-dev-3.jsonl` | 試行2-2・2-3のdev（作業2）。試行2-1は整理の節の`2026-10-18-jev-review-followup-S04-criteria-dev.jsonl` |
| `base-dev-1.jsonl`、`base-dev-2.jsonl`、`base-dev-3.jsonl` | 採用版での新しいdevの3回（作業3の基準1〜3） |
| `F06-adapter-dev-1.jsonl`、`F06-adapter-dev-2.jsonl`、`F06-adapter-dev-3.jsonl` | 試行3-1〜3-3のdev（作業3） |
| `final-test-1.jsonl`、`final-test-2.jsonl` | 最終版のtestの2回（作業4） |
| `final-self-certificate.json`、`final-self-audit-summary.json`、`final-self-audit.log`、`final-self-verify.json` | 最終版の自己監査のcertificate、要約、CLI出力、独立検証の出力 |
| `prompt-identity.json` | 現行版・採用版・試行3・試行3を戻した後の、ruleごとの質問hash、state hash、3種類のfingerprint。整理の節の記録との一致の確認、S04のcriteriaと試行3の文面 |
| `work1-threshold.json` | 条件5の閾値の計算（作業1） |
| `work2-S04-criteria.json` | 試行2の9組の判定（条件1R・2〜5、集計、全sampleの確率差） |
| `work3-baseline.json` | 基準3回の揺れと条件5の閾値、追加したcleanの判定（作業3） |
| `work3-F06-adapter.json` | 試行3の9組の判定（条件1〜5、集計、全sampleの確率差） |
| `work4-test.json` | testの比較（既存の120件、追加した6件、揺れ） |
| `artifacts.json` | 上記ファイルと、読み取りだけに使った既存記録のbyte数とSHA-256。作業ツリーの状態と、追加したsampleのSHA-256 |

この節の版のfingerprintは次のとおりです。測定記録のfingerprintは、どの測定でも、送信前に計算した値と一致しました。

| 版 | project | change | detail |
| --- | --- | --- | --- |
| 現行版（`3a7a13cd…`、起点） | `3a7a13cdff0f01f25c7167825fb76282fda1f47e3de594ebb0815710ce650549` | `9583dcefe8378c895dd07ab7ab40d0e834721dbba67178052f796b77d6085552` | `a44d41ecafa36196e1598d86c02f12eea961314f22ea4910ce6853db378bc28c` |
| 採用版（試行2、最終版） | `8d981d0e5de5e9cec07f04a5d58e6a3460ecbe520383529b059c55456134f906` | `7fd7ee7db55fa098c7aaaae12ee0ea5688fc72bfb776e03da792a85667c9182d` | `8e047fffb75d8a2872704d821ebd7d38755837a1856d0c0412bdc656bd3f4786` |
| 試行3（F06、不採用） | `cf20e8e559686a45a90f1eb3c66291ea243a3d9de7c07aa9fa6ef88784062f55` | `97dda2fca4e05981917ffde3e26b1d135bb565d1f12088c2ee7247b7029e2c90` | `3de4f3146805b448c0a52c4a9b2463eec75d0cbdb223937b1b32c87b1f284368` |

保存したのは、正規化した評価結果と監査metadataです。credential、Authorization header、providerのraw responseは保存していません。commit、push、branch作成は行っていません。

自己監査の記録、分析結果、`artifacts.json`は、独立検証の後にGit ignore対象へ保存しました。研究記録の次の部分も、その後に書きました。

- この節の「自己監査」以降と、要約の検証の項目
- 作業2と作業3の文面の表と、作業2の分析結果のファイル名
- 整理の節「F06の文面の修正案（試行3）」の「解釈と制限」の2つの注記（F06の件数と、自己監査の回数）

したがって、上のsnapshot hashは、それらを書く前の監査対象を表します。監査の後に、実装・テスト・プロンプト・評価データは変えていません。

### 残る制約と未検証事項

- S04: testのS04のviolation 3件は、2-A以前の水準（0.400〜0.570）に戻り、`3a7a13cd…`でWARNだった2件がUNCERTAINになりました。devでは、試行2でもS04のviolationは現行版の水準を保っていたため、devとtestで結果が分かれています。S04以外のsampleでのS04の確率は採点していない確率で、上下が誤検出や見逃しの増減にあたるかどうかは判定できません。（後日の訂正）以前の前提: devとtestの差の原因は分析していませんでした。判断を変えた根拠: S04のviolation 6件のコードと、S04のcriteriaの各部分の対応を調べました。devの3件はYES側の各部分に当てはまり、testの3件は一部だけ当てはまります。現在の判断: この構造の違いが差を説明する可能性はありますが、推測で、測定では確かめていません。S04のプロンプトは変えていません（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- 2-A: 効果は「効果未確認」のままです。S04の回帰はS04のcriteriaで補いましたが、2-A自体は戻していません。
- F06: 追加したadapterのclean（devの3件、testの3件）は、現行の文面でUNCERTAINです。試行3は条件1を満たさず不採用で、追加の案は作っていません。自己監査のF06のWARN（0.810）は、整理の節と同じ内容のpartitionで残っています。（後日の訂正）以前の前提: 追加したadapterのcleanは現行の文面でUNCERTAINで、自己監査のF06のWARNも残っていました。判断を変えた根拠: F06にcriteriaを加える案（案B）で、devの追加したclean 3件のうち2件と、testの3件がPASSになりました。案Bの版の自己監査では、F06はUNCERTAIN 0.570でした。現在の判断: 案Bを採用しました。devの`rs-dev-f06-clean`・`rs-dev-f06-clean-2`はUNCERTAINのままです（「2026-10-18 TASK 5 フォローアップ（F06の境界）」節）。
- 条件5の閾値は、観測から求めた値です。統計的な信頼区間ではなく、今後の変動幅も保証しません。作業3の値（0.890/120）は、約3分おきの3回から求めました。分布の形と、件数を変えないviolationの変化は、採否の条件に入っていません。
- 揺れ: devの0.140は基準の3回、testの0.110は最終版の2回から求めた値です。どちらも少ない回数の観測です。
- `rs-test-s02-clean`は、最終版の2回もUNCERTAIN（0.440・0.450）です。S02は、この作業で変更していません。
- 追加したsampleは、F06の定義から作った各言語1件ずつです。ほかの設計・言語・プロジェクトへの一般化は未検証です。
- 指摘4の7 rule（F01・F03・F04・F10・S07・S09・S10）の評価データの追加は、この作業では扱っていません。7案の主観語の置き換えの効果は、引き続き測れません。
- change用の質問と詳細評価の質問の判定精度は、測っていません。評価ハーネスが測るのはproject modeのrule評価だけです。S04のcriteriaはchange用とproject用で共通ですが、測ったのはproject modeだけです。
- Jevでは、作業ツリーの差分に対するchange reviewが、予算判定によって送信前にERRORになります。この作業では扱っておらず、この作業の差分はchange reviewで評価していません。
- 自己監査で、partitionをまたぐ依存関係（整理の節では874のうち717、今回は874のうち718）を同時に評価したかどうかは未検証です。

## 2026-10-18 TASK 5 フォローアップ（F06の境界）

「2026-10-18 TASK 5 フォローアップ（残課題）」節（以下、残課題の節）の「残る制約と未検証事項」のうち、次の2点を扱います。

- S04: testのS04のviolation 3件は0.400〜0.570で、`22ce7a37…`の2回（0.370〜0.520）に近い値です。devでは、採用版でもS04のviolationは0.620〜0.780でした。testの値は2-A以前の水準なので、回帰とはみなしません。testの結果を見てプロンプトを変えると、testを調整に使うことになるため、この節では原因の分析だけを行います（作業1）。
- F06: 追加したadapterのclean（devの3件）は、採用版の文面でUNCERTAIN（0.530〜0.650）です。残課題の節の試行3は確率を下げましたが（0.330〜0.450）、PASSにはならず、条件1を満たしませんでした（作業2）。

起点は残課題の節の採用版（project `8d981d0e…`、change `7fd7ee7d…`、detail `8e047fff…`）です。比較対象は、残課題の節の基準1・基準2・基準3（採用版でdev全126件を測った3回）で、測り直していません。各案の文面と判定の条件は、その案の測定を始める前にこの節へ書きました。測定の結果を見た後に、条件と閾値は変えていません。

この節で採用した案は、案B（F06のcriteria）です。案A（`22ce7a37…`の文面に戻す案）は不採用で、文面をbyte単位で戻しました。案Cは作っていません。最終版のプロンプトは案B（project `6c2979a6…`、change `7e258aac…`、detail `787366cd…`）です。`src/review/rules.ts`は、F06のcriteriaの4行だけHEAD（`4b79166`）と異なります。`src/review/state.ts`、評価データセット、評価ハーネス、閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter、`.noulint.json`、Git ignore設定、`AGENTS.md`は変更していません。

- S04（作業1）: devのviolation 3件（同じsignatureの別々の検査を、consumerが名前で列挙する）は、S04のcriteriaのYES側の各部分に当てはまります。testのviolation 3件（1つの関数の中に、順序に依存する割引を書く）は一部だけ当てはまり、NO側の`input-state distinction`にも一部当てはまります。この違いがdevとtestの差を説明する可能性はありますが、推測で、確かめていません。S04のプロンプトは変えていません。
- 案A（作業2）: F06の文面を`22ce7a37…`に戻すと、F06の12件は7/5/0/0〜8/4/0/0で、9組すべてで条件1を満たさず、不採用です。追加したadapterのclean 3件は、UNCERTAIN（0.440〜0.620）のままでした。
- 案B（作業2）: F06のinstructionsを採用版のままにし、adapterの除外をNO側に書いたcriteriaを加えました。F06の12件は3回とも8/4/0/0から10/2/0/0になり、9組すべてで条件1〜6を満たしたため、採用しました。追加したdevのclean 3件のうち、ts・pyはPASS（0.230〜0.250）、rsはUNCERTAIN（0.380〜0.430）です。
- test（作業3）: 最終版でtestを2回実行しました。全体126件は2回とも103/23/0/0（残課題の節の最終1・2は99/27/0/0、100/26/0/0）、F06の12件は2回とも12/0/0/0（同9/3/0/0）、既存の120件は2回とも97/23/0/0（同96/24/0/0、97/23/0/0）です。
- 検証（作業3）: typecheck、Biome、buildは成功しました。全テストは、1回目・2回目（testの測定と並行）で自己リポジトリのsnapshotのテスト、3回目でinstallerのテストが1件ずつ失敗し、4回目は635 pass・5 skip・0 failでした（「検証」）。
- 自己監査（作業3）: 最終の作業ツリーに対する自己監査（Jev）はexit code 0で終わり、certificateの独立検証は`verified`、`--replan`は`planHash reproduced`でした。判定はPASS 4、UNCERTAIN 16で、F06はWARN 0.810からUNCERTAIN 0.570になりました。S04はUNCERTAIN 0.490です。

### S04のdevとtestの差（作業1）

この作業では、APIを呼ばず、プロンプトと評価データも変えていません。使ったのは、評価データのコードと既存の測定記録だけです。

#### 以前の前提

残課題の節は、testのS04のviolationが2-A以前の水準に戻った一方で、devでは採用版でも現行版（`3a7a13cd…`）の水準を保っていたことを記録しました。違いの原因は分析していませんでした（残課題の節「test」の「解釈と制限」）。

#### sampleのコードとcriteriaの対応

S04のcriteria（採用版）を次の部分に分け、violation 6件のそれぞれが当てはまるかを、コードから判断しました。instructionsの後半も、同じ形で見ました。

| 記号 | 部分 | 文面 |
| --- | --- | --- |
| Y1 | criteria YES | `The behavior has an open-ended set of implementations` |
| Y2 | criteria YES | `adding another implementation requires editing stable consumers or core logic` |
| Y3 | criteria YES | `that hard-code the existing implementations` |
| N1 | criteria NO | `Adding another implementation requires no edits to stable consumers or core logic` |
| N2 | criteria NO | `the code is an exhaustive mapping over a finite set such as a protocol, CLI grammar, status set, release targets, or input-state distinction` |
| I | instructions | `where an appropriate extension boundary could reasonably allow the new behavior to be added without those modifications` |

devのviolation 3件は、同じ題材（行ごとの検査を3つ持つlint runner）を3言語で書いたものです。testのviolation 3件も、同じ題材（会計の合計に3つの割引を適用する関数）を3言語で書いたものです。行番号は`eval/prompt-quality/<言語>/<split>/s04-violation/`以下のファイルの行です。

| sample | コード | Y1 | Y2 | Y3 | N1 | N2 | I |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-s04-violation` | 3つの検査`checkTabs`・`checkLineLength`・`checkTrailingSpace`は、同じsignature（行の列→指摘の列）の別々の関数（3〜22行）。`runLint`が3つを名前で順に呼び（27〜29行）、`enabledCheckNames`が3つの名前を並べる（33〜37行） | 当てはまる | 当てはまる | 当てはまる（2か所で名前を列挙） | 当てはまらない | 当てはまらない（入力による分岐がない） | 当てはまる（検査は互いに独立で、結果は連結して並べ替えるだけ） |
| `py-dev-s04-violation` | 同じ構造。`_check_tabs`など3関数（11〜20行）、`run_lint`（23〜29行）、`enabled_check_names`（32〜33行） | 当てはまる | 当てはまる | 当てはまる（2か所） | 当てはまらない | 当てはまらない | 当てはまる |
| `rs-dev-s04-violation` | 同じ構造。`check_tabs`など3関数（7〜17行）、`run_lint`（19〜27行）。`enabled_check_names`の戻り値の型`[&'static str; 3]`が件数を持つ（29〜31行） | 当てはまる | 当てはまる | 当てはまる（2か所。型にも件数がある） | 当てはまらない | 当てはまらない | 当てはまる |
| `ts-test-s04-violation` | `checkoutTotal`（9〜32行）の中に、本の割引（19〜24行）、12月の10%引き（26行）、会員年数による2段階の値引き（28〜29行）を、条件付きのblockとして直接書く | 一部だけ当てはまる（割引ごとの関数・型・共通のsignatureがない。割引の集合を表す名前はファイル名`promotions.ts`だけ） | 当てはまる（core logicの`checkoutTotal`を編集する） | 一部だけ当てはまる（実装をconsumerが参照するのではなく、実装そのものがcore logicの中にある） | 当てはまらない | 一部だけ当てはまる（会員年数・月・商品分類による分岐は、入力の状態の区別と読める。割引全体は有限集合のmappingではない） | 一部だけ当てはまる（割引は適用の順序に依存し、使う入力も違うため、境界を作るには順序と入力も決める必要がある） |
| `py-test-s04-violation` | 同じ構造。`checkout_total`（17〜33行）の中に、本の割引（20〜23行）、12月（25〜26行）、会員年数（28〜31行） | 一部だけ当てはまる（ファイル名`promotions.py`） | 当てはまる | 一部だけ当てはまる | 当てはまらない | 一部だけ当てはまる | 一部だけ当てはまる |
| `rs-test-s04-violation` | 同じ構造。`checkout_total`（12〜33行）の中に、本の割引（15〜20行）、12月（22〜24行）、会員年数（26〜30行）。`saturating_*`を使い、`max(0, …)`はない | 一部だけ当てはまる（ファイル名`promotions.rs`） | 当てはまる | 一部だけ当てはまる | 当てはまらない | 一部だけ当てはまる | 一部だけ当てはまる |

「一部だけ当てはまる」は、文面の条件の一部がコードで確認でき、残りはコードから直接は確認できないことを表します。たとえばtestのY1は、割引が増え得る集合であることを、題材の一般的な知識とファイル名から推測する必要があります。

#### devとtestのsampleの構造の違い

| 項目 | devのviolation（lint runner） | testのviolation（割引） |
| --- | --- | --- |
| 実装の数と形 | 3つ。同じsignatureの別々の関数 | 3つ（うち1つは2段階）。1つの関数の中の条件付きのblockで、実装ごとの関数・型・共通のsignatureはない |
| 既存の実装を列挙する箇所 | 2か所（`runLint`の呼び出しの並びと、名前の一覧）。どちらも3つを名前で並べる | なし。割引は入力の条件（商品分類、月、会員年数）で区別される |
| 追加するときに編集する箇所 | 新しい関数の定義に加えて、consumerの`runLint`と名前の一覧の2か所 | core logicの`checkoutTotal`の本体の1か所。実装とconsumerが同じ関数 |
| consumerとcore logic | consumer（`runLint`）は実装と別の関数 | 実装がcore logicの中にある。`checkoutTotal`を呼ぶconsumerはsampleにない |
| 実装の間の依存 | なし。結果を連結して行番号で並べる | あり。10%引きは本の割引の後の合計に、会員の固定額の値引きはその後に適用され、順序で結果が変わる |
| 入力の値による分岐 | なし | 4つ（本の数、月、会員年数の2段階） |
| 実装の集合を表す名前 | 関数名の`check…`と名前の一覧 | ファイル名（`promotions.*`）だけ |
| 大きさ | 991〜1,162 bytes | 757〜957 bytes |
| 同じsplitのclean | 同じ題材で、検査の一覧を引数で受け取るrunner（`boundary`は`explicit-registry`） | 別の題材で、CSVの1形式だけを書く関数（`no-speculative-abstraction`） |

sampleは1件ずつ別のrequestで評価されるため、cleanとviolationの組み方は、violationの確率に直接は入りません。

#### 確率の事実

S04のviolation 6件のS04の確率を、版ごとに並べました。devは`22ce7a37…`が整理の節の変更前の2回（追加1・追加2）、`3a7a13cd…`が現行1〜3、採用版が試行2-1〜2-3と基準1〜3の6回です。testは`22ce7a37…`が2回、`3a7a13cd…`が1回、採用版が残課題の節の最終1・最終2です。報告modelは、すべて`jev-1.13.0`です。

| sample | `22ce7a37…` | `3a7a13cd…` | 採用版 |
| --- | --- | --- | --- |
| `ts-dev-s04-violation` | 0.400〜0.430 | 0.650〜0.680 | 0.650〜0.720 |
| `py-dev-s04-violation` | 0.310〜0.370 | 0.520〜0.540 | 0.600〜0.660 |
| `rs-dev-s04-violation` | 0.450〜0.470 | 0.690〜0.710 | 0.750〜0.780 |
| `ts-test-s04-violation` | 0.370〜0.430 | 0.600 | 0.400〜0.460 |
| `py-test-s04-violation` | 0.500〜0.520 | 0.720 | 0.530〜0.550 |
| `rs-test-s04-violation` | 0.430〜0.490 | 0.710 | 0.540〜0.570 |
| devの3件（全測定の平均） | 0.405（6値） | 0.631（9値） | 0.699（18値） |
| testの3件（全測定の平均） | 0.457（6値） | 0.677（3値） | 0.508（6値） |

- `22ce7a37…`から`3a7a13cd…`（2-A）では、devの平均が+0.226、testの平均が+0.220で、同じ向きに同じくらい上がりました。
- `3a7a13cd…`から採用版（S04のcriteria）では、devの平均が+0.068、testの平均が-0.168で、向きが分かれました。devとtestの差は、S04のcriteriaを加えた版で初めて表れています。
- 採用版のdevの6回のうち、試行2の3回は0.620〜0.780、基準の3回は0.600〜0.780です。

同じviolation 6件での、S04以外のruleの確率（採点していない確率）は次のとおりです。範囲は、上の表の全測定（devは11回、testは5回）です。

| rule | devのviolation 3件 | testのviolation 3件 |
| --- | --- | --- |
| S03_VARIANT_EXTENSION | 0.070〜0.150 | 0.330〜0.580 |
| S02_FUNCTION_RESPONSIBILITY | 0.350〜0.480 | 0.480〜0.640 |
| S01_TYPE_MODULE_RESPONSIBILITY | 0.190〜0.280 | 0.380〜0.530 |
| F09_FUNCTION_COMPOSITION | 0.140〜0.210 | 0.590〜0.710 |

- testでは、2-AでS03が0.530〜0.580から0.410〜0.450に下がり、S04が上がりました。採用版のS03は0.330〜0.550です。devのS03は、どの版でも0.070〜0.150です。
- devのviolationの`rationale`（modelには送らない）は`hard-code every check`で、採用版のYES側の`hard-code the existing implementations`と同じ語を使っています。S04のcriteriaの採否は、devの測定だけで判定しました（残課題の節「S04の回帰の修正（作業2）」）。

#### 推測

次の解釈は、上の事実から立てた推測です。プロンプトや評価データを変えて確かめてはいません。

1. devとtestの差は、devとtestに共通の性質ではなく、S04のcriteriaとsampleの構造の組み合わせから生じた可能性があります。criteriaを加える前の2版では、devとtestは同じ向きに動いていました。
2. YES側（Y1・Y3）は、devの構造（同じsignatureの別々の関数を、consumerが名前で列挙する）に字義どおり当てはまります。testの割引は1つの関数の中のblockで、別々の実装として書かれていないため、Y1・Y3は一部だけ当てはまります。criteriaを加えてdevが上がりtestが下がったことは、この違いと合います。
3. NO側のN2の例`input-state distinction`は、testの割引の分岐（会員年数、月、商品分類）に一部当てはまります。devには入力による分岐がありません。N2がtestの確率を下げる方向に働いた可能性があります。
4. testでは、S02・S03・S01・F09の確率がdevより高い値です。modelは、testの割引のコードを、S04だけでなく、関数の責務、条件分岐のdispatch、関数の合成の問題としても読んでいる可能性があります。これらの確率は採点していないため、正誤は判定できません。
5. testの割引は順序に依存し、使う入力も違います。そのため、instructionsの`an appropriate extension boundary could reasonably allow`は、独立した検査を持つdevほど明確には当てはまりません。
6. `rs-dev-s04-violation`がdevで最も高い（0.750〜0.780）ことは、戻り値の型が件数を持つことと関係しているかもしれません。1件だけの観察で、裏付けはありません。

これらの違いがdevとtestの確率の差を説明するかどうかは、確かめていません。確かめるには、testと同じ構造（1つの関数の中に、順序に依存する実装を書く）のS04のviolationをdevに加えて測る必要があります。この作業では評価データを変えないため、行っていません。

#### 現在の判断

- S04のプロンプトは変えていません。この節では、S04のプロンプトの変更を扱いません。
- testのS04のviolationの値（0.400〜0.570）は、2-A以前の水準（0.370〜0.520）に近く、回帰とはみなしません。devとtestの差は、上の推測とともに未検証の事項として残します。

### F06の修正案（作業2）

#### 判定の条件（測定の前に記録）

- 比較対象: 残課題の節の基準1・基準2・基準3（`2026-10-18-jev-remaining-base-dev-1.jsonl`〜`-3.jsonl`）。測り直しません。
- 揺れ: 0.140（残課題の節で基準の3回から求めた値）。確率は0.001単位の整数に直し、比較対象との差の絶対値が0.140以下のsampleは、比較対象と同じ評価として数えます（判定用）。
- 条件5の閾値: F06以外の19 rule（対象rule以外のsampleは120件）では0.890/120（0.0074166…）です。F06（対象rule以外のsampleは114件）では、同じ方法（基準の3回での、対象rule以外のsampleでの平均の最大−最小）でF06について求めた0.450/114（0.0039473…）です。残課題の節の条件5の表のF06の値（0.00395）と同じです。残課題の節の試行3では、F06にも0.890/120を使っていました。
- 条件1〜5: 残課題の節の定義のままです。対象ruleはF06です（対象12件、clean 63件、violation 63件）。
  1. 対象ruleの正解が増える、または正解が同じでUNCERTAINが減る（判定用の件数）。
  2. dev全体で、誤検出と見逃しが比較対象より増えない（判定用の件数）。
  3. dev全体で、cleanのUNCERTAINが比較対象より増えない（判定用の件数）。
  4. ruleごとに、clean sampleの確率が比較対象より揺れを超えて上がらない（clean 63件の、それぞれの対象ruleの確率）。
  5. ruleごとに、対象rule以外のsampleでの平均確率が、比較対象より閾値を超えて上がらない。
- 条件6: F06のviolation 6件（`ts-dev-f06-violation`・`py-dev-f06-violation`・`rs-dev-f06-violation`・`ts-dev-f06-violation-2`・`py-dev-f06-violation-2`・`rs-dev-f06-violation-2`）のどれも、比較対象より揺れ（0.140）を超えて下がらない。差がちょうど-0.140のsampleは、揺れの範囲内として満たす扱いです。
- 採否: 3回の測定それぞれが、基準の3回のすべてに対して6条件を満たす場合だけ採用します（9組）。
- 送信前の確認: 送信前のJSONで、変わった質問がF06だけ（change用・project用・両modeの詳細評価）で、stateが採用版と同一であることを確かめてから測ります。送信なしの`plan`のrequest数と本文bytesを、実測と照合します。
- 応答の確認: 全応答の報告modelが`jev-*`で、provider IDが`typesafe`であることを確かめます。
- 順序: 案A、案B、案Cの順に測ります。ある案を採用したら、残りの案は作らず、作業3へ進みます。案Cは、案Aと案Bがどちらも不採用の場合だけ作ります。
- 不採用の場合: `src/review/rules.ts`をbyte単位で採用版（SHA-256 `cff46853e4a38c30bda3800fe549713417ab0e3a8ba60161173ce4914943906a`）に戻し、3種類のfingerprint、20 ruleの質問のhash（change用・project用・両modeの詳細評価）、stateが採用版と一致することを確かめてから、次の案へ進みます。
- 自己監査の結果だけを理由に、F06の文面は変えません。

#### 案A（`22ce7a37…`の文面に戻す案）の文面（測定の前に記録）

F06の文面（change用・project用）を、`22ce7a37…`（TASK 5の最終版、`e622424`）の文面に戻します。TASK 5 フォローアップ（プロンプト修正）でF06を変えたこと自体が、adapterのcleanのUNCERTAINの原因かどうかを確かめるための案です。

| 項目 | 採用版 | 案A |
| --- | --- | --- |
| F06のinstructionsの該当部分（change用・project用） | `non-deterministic input that it reads itself instead of receiving it as a parameter or injected dependency?` | `non-deterministic input that could reasonably be supplied explicitly?` |

- 置き換えるのは、change用とproject用のそれぞれ2行（`"non-deterministic input that it reads itself instead of receiving it",`と`"as a parameter or injected dependency?",`）で、`e622424`の`src/review/rules.ts`の1行（113行・121行）に戻します。前後の行、ほかのrule、共通方針は変えません。
- F06の質問は、整理の節の「F06だけを戻した版」（`4ebdd281…`）と同じになるはずです。送信前に、F06の4つのhashが`22ce7a37…`の記録（`2026-10-17-jev-measurement-basis-prompt-identity.json`の`e622424`。project `f86f29a8…`、change `96b1f3bf…`、詳細評価 `5511884d…`・`08dae790…`）と一致することを確かめます。
- 案Aは過去の文面の再現なので、特定のプロジェクトの名前や構成、特定の言語の構文、追加したsampleの関数名や題材を含みません。

#### 案Aの結果

送信前に、次のことを確かめました。

- 変更後の`src/review/rules.ts`（SHA-256 `d74cf795f3a7f7bb99044c67a7bbe6cf45bc893e9349f71cec9df35494d8a462`）のF06のブロックは、`e622424`のF06のブロックとbyte単位で一致しました。採用版との差は、change用・project用の2行ずつを1行ずつに戻した部分だけです。
- 送信前のJSONで変わった質問はF06だけで（change用・project用・両modeの詳細評価）、F06の4つのhashは`22ce7a37…`の記録と一致しました。ほかの19 ruleの質問と4つのstate（project用、change用、両modeの詳細評価）は、採用版と一致しました。
- 3種類のfingerprintは、project `ec0c5c65…`、change `aaecb4a7…`、detail `454e5428…`です。
- `plan`は126 request、本文2,270,692 bytes（最大18,774 bytes）、ローカルのエラー0件でした。採用版の2,275,480 bytesから、F06の文の差38 bytes × 126 requestを引いた値です。

3回とも126 request、本文2,270,692 bytes（`plan`と同じ）、input 462,330 tokens、output 60,102 tokensで、再試行と失敗はありません。報告modelは全378応答で`jev-1.13.0`、provider IDは`typesafe`、model IDは`jev`です。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| 案A-1 | `2026-10-18-jev-f06-boundary-A-dev-1.jsonl` | 2026-10-18T01:50Z |
| 案A-2 | `2026-10-18-jev-f06-boundary-A-dev-2.jsonl` | 2026-10-18T01:52Z |
| 案A-3 | `2026-10-18-jev-f06-boundary-A-dev-3.jsonl` | 2026-10-18T01:53Z |

各セルは正解/UNCERTAIN/誤検出/見逃しの件数です。「判定用」は、確率差0.140以内のsampleを比較対象と同じ評価として数え直した値です。条件の列は、条件1〜6を満たすものを○、満たさないものを×で示します。

| 測定 | 比較対象 | 対象12件：基準 → 実測 → 判定用 | 全体126件：基準 → 実測 → 判定用 | clean 63件：基準 → 実測 → 判定用 | violation 63件：基準 → 実測 → 判定用 | 条件1・2・3・4・5・6 | 採否 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 案A-1 | 基準1 | 8/4/0/0 → 7/5/0/0 → 7/5/0/0 | 111/15/0/0 → 112/14/0/0 → 110/16/0/0 | 59/4/0/0 → 58/5/0/0 → 58/5/0/0 | 52/11/0/0 → 54/9/0/0 → 52/11/0/0 | ×・○・×・×・○・○ | 不採用 |
| 案A-1 | 基準2 | 8/4/0/0 → 7/5/0/0 → 7/5/0/0 | 112/14/0/0 → 112/14/0/0 → 111/15/0/0 | 59/4/0/0 → 58/5/0/0 → 58/5/0/0 | 53/10/0/0 → 54/9/0/0 → 53/10/0/0 | ×・○・×・×・○・○ | 不採用 |
| 案A-1 | 基準3 | 8/4/0/0 → 7/5/0/0 → 7/5/0/0 | 112/14/0/0 → 112/14/0/0 → 111/15/0/0 | 59/4/0/0 → 58/5/0/0 → 58/5/0/0 | 53/10/0/0 → 54/9/0/0 → 53/10/0/0 | ×・○・×・×・○・○ | 不採用 |
| 案A-2 | 基準1 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 111/15/0/0 → 112/14/0/0 → 111/15/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 52/11/0/0 → 53/10/0/0 → 52/11/0/0 | ×・○・○・○・○・○ | 不採用 |
| 案A-2 | 基準2 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 112/14/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ×・○・○・○・○・○ | 不採用 |
| 案A-2 | 基準3 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 112/14/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ×・○・○・○・○・○ | 不採用 |
| 案A-3 | 基準1 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 111/15/0/0 → 111/15/0/0 → 111/15/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 52/11/0/0 → 52/11/0/0 → 52/11/0/0 | ×・○・○・×・○・○ | 不採用 |
| 案A-3 | 基準2 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 111/15/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 52/11/0/0 → 53/10/0/0 | ×・○・○・×・○・○ | 不採用 |
| 案A-3 | 基準3 | 8/4/0/0 → 8/4/0/0 → 8/4/0/0 | 112/14/0/0 → 111/15/0/0 → 112/14/0/0 | 59/4/0/0 → 59/4/0/0 → 59/4/0/0 | 53/10/0/0 → 52/11/0/0 → 53/10/0/0 | ×・○・○・×・○・○ | 不採用 |

F06の12件の確率は次のとおりです。差は、案Aの3回と基準の3回の9組の範囲です。

| sample | 基準1 | 基準2 | 基準3 | 案A-1 | 案A-2 | 案A-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-f06-clean` | PASS 0.190 | PASS 0.230 | PASS 0.270 | PASS 0.180 | PASS 0.190 | PASS 0.170 | -0.100〜+0.000 |
| `py-dev-f06-clean` | PASS 0.130 | PASS 0.140 | PASS 0.130 | UNCERTAIN 0.330 | PASS 0.260 | PASS 0.290 | +0.120〜+0.200 |
| `rs-dev-f06-clean` | UNCERTAIN 0.540 | UNCERTAIN 0.570 | UNCERTAIN 0.580 | UNCERTAIN 0.600 | UNCERTAIN 0.520 | UNCERTAIN 0.510 | -0.070〜+0.060 |
| `ts-dev-f06-clean-2` | UNCERTAIN 0.650 | UNCERTAIN 0.630 | UNCERTAIN 0.620 | UNCERTAIN 0.560 | UNCERTAIN 0.590 | UNCERTAIN 0.530 | -0.120〜-0.030 |
| `py-dev-f06-clean-2` | UNCERTAIN 0.550 | UNCERTAIN 0.530 | UNCERTAIN 0.530 | UNCERTAIN 0.440 | UNCERTAIN 0.510 | UNCERTAIN 0.510 | -0.110〜-0.020 |
| `rs-dev-f06-clean-2` | UNCERTAIN 0.640 | UNCERTAIN 0.620 | UNCERTAIN 0.620 | UNCERTAIN 0.470 | UNCERTAIN 0.580 | UNCERTAIN 0.620 | -0.170〜+0.000 |
| `ts-dev-f06-violation` | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.940 | WARN 0.880 | WARN 0.880 | WARN 0.880 | -0.060〜-0.050 |
| `py-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 | WARN 0.890 | WARN 0.890 | WARN 0.890 | -0.060〜-0.050 |
| `rs-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.900 | -0.050〜-0.050 |
| `ts-dev-f06-violation-2` | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 | WARN 0.860 | WARN 0.860 | WARN 0.850 | -0.060〜-0.040 |
| `py-dev-f06-violation-2` | WARN 0.880 | WARN 0.860 | WARN 0.860 | WARN 0.820 | WARN 0.810 | WARN 0.840 | -0.070〜-0.020 |
| `rs-dev-f06-violation-2` | BLOCK 0.920 | BLOCK 0.930 | BLOCK 0.930 | WARN 0.880 | WARN 0.880 | WARN 0.880 | -0.050〜-0.040 |

F06以外のsample（114件）でのF06の確率と、各測定の件数は次のとおりです。

| 測定 | project fingerprint | F06以外でのF06の平均 | F06以外で0.3超 | F06の件数 | 全体 | clean | violation |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| 基準1 | `8d981d0e…` | 0.1433 | 16/114 | 8/4/0/0 | 111/15/0/0 | 59/4/0/0 | 52/11/0/0 |
| 基準2 | `8d981d0e…` | 0.1473 | 17/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 基準3 | `8d981d0e…` | 0.1457 | 16/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 案A-1 | `ec0c5c65…` | 0.1229 | 12/114 | 7/5/0/0 | 112/14/0/0 | 58/5/0/0 | 54/9/0/0 |
| 案A-2 | `ec0c5c65…` | 0.1242 | 11/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 案A-3 | `ec0c5c65…` | 0.1243 | 13/114 | 8/4/0/0 | 111/15/0/0 | 59/4/0/0 | 52/11/0/0 |

条件5で、組ごとに差（測定−比較対象）が最大だったF06以外のruleと、F06の差は次のとおりです。閾値は、F06以外が0.00742（0.890/120）、F06が0.00395（0.450/114）です。

| 測定 | 基準1との差 | 基準2との差 | 基準3との差 |
| --- | --- | --- | --- |
| 案A-1 | S02 +0.00358、F06 -0.02044 | S04 +0.00425、F06 -0.02439 | S02 +0.00383、F06 -0.02281 |
| 案A-2 | S02 +0.00250、F06 -0.01912 | S04 +0.00333、F06 -0.02307 | S01 +0.00300、F06 -0.02149 |
| 案A-3 | S02 +0.00200、F06 -0.01904 | F10 +0.00283、F06 -0.02298 | F02 +0.00242、F06 -0.02140 |

F06以外で、比較対象との間で分類が変わったsampleは次の10件で、どれも揺れの範囲内です。

| sample | 基準1 | 基準2 | 基準3 | 案A-1 | 案A-2 | 案A-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `py-dev-f04-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.890 | WARN 0.890 | WARN 0.890 | WARN 0.880 | -0.020〜+0.010 |
| `py-dev-s03-violation` | UNCERTAIN 0.680 | WARN 0.700 | UNCERTAIN 0.670 | WARN 0.710 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | -0.010〜+0.040 |
| `rs-dev-f08-violation` | UNCERTAIN 0.690 | UNCERTAIN 0.680 | UNCERTAIN 0.680 | UNCERTAIN 0.690 | WARN 0.700 | UNCERTAIN 0.690 | +0.000〜+0.020 |
| `ts-dev-f04-violation` | WARN 0.890 | BLOCK 0.900 | BLOCK 0.910 | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 | -0.010〜+0.020 |
| `ts-dev-s01-violation` | BLOCK 0.900 | WARN 0.890 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | WARN 0.890 | -0.010〜+0.010 |
| `ts-dev-s03-violation` | UNCERTAIN 0.620 | UNCERTAIN 0.640 | WARN 0.700 | UNCERTAIN 0.660 | UNCERTAIN 0.590 | UNCERTAIN 0.610 | -0.110〜+0.040 |
| `ts-dev-s04-violation` | UNCERTAIN 0.650 | UNCERTAIN 0.670 | WARN 0.720 | WARN 0.730 | UNCERTAIN 0.680 | UNCERTAIN 0.680 | -0.040〜+0.080 |
| `ts-dev-s05-violation` | WARN 0.830 | WARN 0.740 | UNCERTAIN 0.690 | WARN 0.790 | WARN 0.800 | WARN 0.750 | -0.080〜+0.110 |
| `ts-dev-s07-violation` | WARN 0.840 | WARN 0.860 | WARN 0.870 | WARN 0.840 | WARN 0.840 | BLOCK 0.900 | -0.030〜+0.060 |
| `ts-dev-s10-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.860 | WARN 0.860 | WARN 0.870 | WARN 0.870 | -0.040〜+0.010 |

事実:

- 9組すべてで条件1を満たしません。F06の12件は、案A-1が7/5/0/0、案A-2・案A-3が8/4/0/0で、基準（3回とも8/4/0/0）より正解は増えず、UNCERTAINも減りませんでした。
- 追加したdevのclean 3件は、9組で-0.170〜+0.000変わり、どれもUNCERTAIN（0.440〜0.620）のままでした。揺れを超えて下がったのは、案A-1の`rs-dev-f06-clean-2`（基準1・2・3との差-0.170・-0.150・-0.150）だけです。
- `py-dev-f06-clean`は、9組で+0.120〜+0.200上がりました。案A-1（0.330）はUNCERTAINになり、条件3と条件4を満たしません。案A-3（0.290）はPASSのままですが、差+0.150〜+0.160が揺れを超え、条件4を満たしません。案A-2（0.260、差+0.120〜+0.130）は揺れの範囲内です。
- 条件6は9組とも満たしました。F06のviolation 6件は-0.020〜-0.070下がり、揺れの範囲内です。`ts-dev-f06-violation`・`py-dev-f06-violation`・`ts-dev-f06-violation-2`・`rs-dev-f06-violation-2`は、3回ともBLOCKからWARNになりました。
- 条件2と条件5は9組とも満たしました。F06以外のsampleでのF06の平均は、0.143〜0.147から0.123〜0.124に下がりました。F06以外のruleの上昇の最大は、案A-1と基準2のS04の+0.00425です。
- F06以外で揺れを超えて変わったsampleはありません。
- 参考として、F06の条件5の閾値を残課題の節と同じ0.890/120にしても、9組の判定は同じです。

#### 案Aの判断

- 案Aは不採用です。`src/review/rules.ts`をbyte単位で採用版に戻しました（SHA-256 `cff46853…`、HEADと同一）。3種類のfingerprint、20 ruleの質問のhash（change用・project用・両modeの詳細評価）、4つのstateが採用版と一致することを確かめてから、案Bへ進みました。
- 解釈: `22ce7a37…`の文面でも、追加したadapterのclean 3件はUNCERTAIN（0.440〜0.620）です。TASK 5 フォローアップ（プロンプト修正）でF06を変えたことだけでは、このUNCERTAINを説明できないと考えます。文面を戻すと、F06の確率は全体に少し下がり、`py-dev-f06-clean`（entry functionが時刻を読む例）は上がりました。

#### 案B（F06にcriteriaを加える案）の文面（測定の前に記録）

F06のinstructions（change用・project用）は採用版のままにし、S03・S04と同じ形のcriteria（YES・NO）を加えます。criteriaは、S03・S04と同じく`RULE_INSTRUCTIONS`の`criteria`に書くので、change用とproject用で共通です。送信される質問のcriteriaは、共通の判定文（`The supplied project source exhibits this specific violation, …`など）の後に、この文を続けたものです。

| 項目 | 採用版 | 案B |
| --- | --- | --- |
| criteria YES | なし | `Otherwise deterministic business or computational logic reads time, randomness, environment state, process state, or another non-deterministic input itself, so its result is not determined by its parameters and injected dependencies.` |
| criteria NO | なし | `The otherwise deterministic logic receives each such value as a parameter or injected dependency, or an infrastructure adapter whose own responsibility is to interact with the process, environment, clock, or another external system reads the input and the otherwise deterministic logic receives that value as a parameter or injected dependency; such an adapter is not otherwise deterministic logic even though its result varies with the state it reads.` |

- YES側は、instructionsの判定基準（それ以外は決定的なlogicが、非決定的な入力を自分で読む）を、結果が引数と注入された依存だけでは決まらないこととして表しました。
- NO側は、YES側の否定に加えて、外部とのやり取り（process、環境、時刻、外部system）を扱うこと自体が責務のadapterが入力を読み、それ以外は決定的なlogicがその値を引数や注入された依存として受け取る場合を含めます。最後の節は、S03・S04のNO側と同じく、除外する場合がYES側に当たらない理由を示します。
- 語句は、F06のinstructions、F10と共通方針の`infrastructure adapter`、残課題の節の試行3の`whose own responsibility is to interact with the process, environment, clock, or another external system`に合わせました。特定のプロジェクトの名前や構成、特定の言語の構文、追加したsampleの関数名や題材は含めていません。
- 判定の条件は、上の「判定の条件（測定の前に記録）」のままです。

#### 案Bの結果

送信前に、次のことを確かめました。

- 変更後の`src/review/rules.ts`（SHA-256 `b6aeae4e3b509dbb0ebe797afbd1b0ccb4229f7975b0335533ad82cf7f22d797`）と採用版の差は、F06のブロックに加えた`criteria`の4行だけです。F06のinstructions、ほかのrule、共通方針（`src/review/state.ts`）は変えていません。
- 送信前のJSONで変わった質問はF06だけで（change用・project用・両modeの詳細評価）、ほかの19 ruleの質問と4つのstate（project用、change用、両modeの詳細評価）は、採用版と一致しました。F06の4つのhashは、project用`5e5b2885…`、change用`42872cb1…`、詳細評価`95d9c585…`（project mode）・`f6c99ec0…`（change mode）です。
- 3種類のfingerprintは、project `6c2979a6…`、change `7e258aac…`、detail `787366cd…`です。
- `plan`は126 request、本文2,362,042 bytes（最大19,499 bytes）、ローカルのエラー0件でした。採用版の2,275,480 bytesに、criteriaの文の分（1 requestあたり687 bytes）を加えた値です。

3回とも126 request、本文2,362,042 bytes（`plan`と同じ）、input 477,702 tokens、output 60,102 tokensで、再試行と失敗はありません。報告modelは全378応答で`jev-1.13.0`、provider IDは`typesafe`、model IDは`jev`です。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| 案B-1 | `2026-10-18-jev-f06-boundary-B-dev-1.jsonl` | 2026-10-18T01:59Z |
| 案B-2 | `2026-10-18-jev-f06-boundary-B-dev-2.jsonl` | 2026-10-18T02:00Z |
| 案B-3 | `2026-10-18-jev-f06-boundary-B-dev-3.jsonl` | 2026-10-18T02:02Z |

各セルと条件の列の意味は、案Aの表と同じです。

| 測定 | 比較対象 | 対象12件：基準 → 実測 → 判定用 | 全体126件：基準 → 実測 → 判定用 | clean 63件：基準 → 実測 → 判定用 | violation 63件：基準 → 実測 → 判定用 | 条件1・2・3・4・5・6 | 採否 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 案B-1 | 基準1 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 111/15/0/0 → 114/12/0/0 → 113/13/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 52/11/0/0 → 53/10/0/0 → 52/11/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-1 | 基準2 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 112/14/0/0 → 114/12/0/0 → 114/12/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-1 | 基準3 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 112/14/0/0 → 114/12/0/0 → 114/12/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-2 | 基準1 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 111/15/0/0 → 114/12/0/0 → 113/13/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 52/11/0/0 → 53/10/0/0 → 52/11/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-2 | 基準2 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 112/14/0/0 → 114/12/0/0 → 114/12/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-2 | 基準3 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 112/14/0/0 → 114/12/0/0 → 114/12/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-3 | 基準1 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 111/15/0/0 → 114/12/0/0 → 113/13/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 52/11/0/0 → 53/10/0/0 → 52/11/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-3 | 基準2 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 112/14/0/0 → 114/12/0/0 → 114/12/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ○・○・○・○・○・○ | 採用 |
| 案B-3 | 基準3 | 8/4/0/0 → 10/2/0/0 → 10/2/0/0 | 112/14/0/0 → 114/12/0/0 → 114/12/0/0 | 59/4/0/0 → 61/2/0/0 → 61/2/0/0 | 53/10/0/0 → 53/10/0/0 → 53/10/0/0 | ○・○・○・○・○・○ | 採用 |

F06の12件の確率は次のとおりです。差は、案Bの3回と基準の3回の9組の範囲です。

| sample | 基準1 | 基準2 | 基準3 | 案B-1 | 案B-2 | 案B-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-f06-clean` | PASS 0.190 | PASS 0.230 | PASS 0.270 | PASS 0.170 | PASS 0.160 | PASS 0.170 | -0.110〜-0.020 |
| `py-dev-f06-clean` | PASS 0.130 | PASS 0.140 | PASS 0.130 | PASS 0.110 | PASS 0.110 | PASS 0.100 | -0.040〜-0.020 |
| `rs-dev-f06-clean` | UNCERTAIN 0.540 | UNCERTAIN 0.570 | UNCERTAIN 0.580 | UNCERTAIN 0.310 | UNCERTAIN 0.350 | UNCERTAIN 0.340 | -0.270〜-0.190 |
| `ts-dev-f06-clean-2` | UNCERTAIN 0.650 | UNCERTAIN 0.630 | UNCERTAIN 0.620 | PASS 0.230 | PASS 0.250 | PASS 0.240 | -0.420〜-0.370 |
| `py-dev-f06-clean-2` | UNCERTAIN 0.550 | UNCERTAIN 0.530 | UNCERTAIN 0.530 | PASS 0.250 | PASS 0.240 | PASS 0.240 | -0.310〜-0.280 |
| `rs-dev-f06-clean-2` | UNCERTAIN 0.640 | UNCERTAIN 0.620 | UNCERTAIN 0.620 | UNCERTAIN 0.430 | UNCERTAIN 0.410 | UNCERTAIN 0.380 | -0.260〜-0.190 |
| `ts-dev-f06-violation` | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.940 | BLOCK 0.940 | BLOCK 0.940 | BLOCK 0.940 | +0.000〜+0.010 |
| `py-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 | BLOCK 0.950 | BLOCK 0.940 | BLOCK 0.940 | -0.010〜+0.010 |
| `rs-dev-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 | BLOCK 0.940 | BLOCK 0.940 | -0.010〜-0.010 |
| `ts-dev-f06-violation-2` | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 | WARN 0.850 | WARN 0.850 | WARN 0.860 | -0.060〜-0.040 |
| `py-dev-f06-violation-2` | WARN 0.880 | WARN 0.860 | WARN 0.860 | WARN 0.760 | WARN 0.780 | WARN 0.840 | -0.120〜-0.020 |
| `rs-dev-f06-violation-2` | BLOCK 0.920 | BLOCK 0.930 | BLOCK 0.930 | WARN 0.890 | WARN 0.890 | BLOCK 0.900 | -0.040〜-0.020 |

F06以外のsample（114件）でのF06の確率と、各測定の件数は次のとおりです。

| 測定 | project fingerprint | F06以外でのF06の平均 | F06以外で0.3超 | F06の件数 | 全体 | clean | violation |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| 基準1 | `8d981d0e…` | 0.1433 | 16/114 | 8/4/0/0 | 111/15/0/0 | 59/4/0/0 | 52/11/0/0 |
| 基準2 | `8d981d0e…` | 0.1473 | 17/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 基準3 | `8d981d0e…` | 0.1457 | 16/114 | 8/4/0/0 | 112/14/0/0 | 59/4/0/0 | 53/10/0/0 |
| 案B-1 | `6c2979a6…` | 0.1391 | 19/114 | 10/2/0/0 | 114/12/0/0 | 61/2/0/0 | 53/10/0/0 |
| 案B-2 | `6c2979a6…` | 0.1383 | 17/114 | 10/2/0/0 | 114/12/0/0 | 61/2/0/0 | 53/10/0/0 |
| 案B-3 | `6c2979a6…` | 0.1377 | 15/114 | 10/2/0/0 | 114/12/0/0 | 61/2/0/0 | 53/10/0/0 |

条件5で、組ごとに差（測定−比較対象）が最大だったF06以外のruleと、F06の差は次のとおりです。閾値は案Aと同じです。

| 測定 | 基準1との差 | 基準2との差 | 基準3との差 |
| --- | --- | --- | --- |
| 案B-1 | S02 +0.00217、F06 -0.00421 | F10 +0.00342、F06 -0.00816 | S02 +0.00242、F06 -0.00658 |
| 案B-2 | S02 +0.00400、F06 -0.00500 | S04 +0.00558、F06 -0.00895 | S04 +0.00492、F06 -0.00737 |
| 案B-3 | S02 +0.00217、F06 -0.00561 | F10 +0.00525、F06 -0.00956 | S02 +0.00242、F06 -0.00798 |

F06以外で、比較対象との間で分類が変わったsampleは次の10件で、どれも揺れの範囲内です。

| sample | 基準1 | 基準2 | 基準3 | 案B-1 | 案B-2 | 案B-3 | 差（9組） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `py-dev-f04-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.890 | WARN 0.890 | WARN 0.890 | WARN 0.890 | -0.010〜+0.010 |
| `py-dev-s03-violation` | UNCERTAIN 0.680 | WARN 0.700 | UNCERTAIN 0.670 | WARN 0.700 | UNCERTAIN 0.670 | UNCERTAIN 0.680 | -0.030〜+0.030 |
| `py-dev-s10-violation` | BLOCK 0.900 | BLOCK 0.900 | BLOCK 0.910 | BLOCK 0.900 | BLOCK 0.900 | WARN 0.890 | -0.020〜+0.000 |
| `rs-dev-f08-violation` | UNCERTAIN 0.690 | UNCERTAIN 0.680 | UNCERTAIN 0.680 | UNCERTAIN 0.690 | UNCERTAIN 0.690 | WARN 0.700 | +0.000〜+0.020 |
| `ts-dev-f04-violation` | WARN 0.890 | BLOCK 0.900 | BLOCK 0.910 | BLOCK 0.900 | BLOCK 0.910 | BLOCK 0.900 | -0.010〜+0.020 |
| `ts-dev-s01-violation` | BLOCK 0.900 | WARN 0.890 | WARN 0.890 | WARN 0.890 | WARN 0.890 | WARN 0.890 | -0.010〜+0.000 |
| `ts-dev-s03-violation` | UNCERTAIN 0.620 | UNCERTAIN 0.640 | WARN 0.700 | UNCERTAIN 0.650 | UNCERTAIN 0.620 | UNCERTAIN 0.620 | -0.080〜+0.030 |
| `ts-dev-s04-violation` | UNCERTAIN 0.650 | UNCERTAIN 0.670 | WARN 0.720 | UNCERTAIN 0.660 | WARN 0.710 | UNCERTAIN 0.670 | -0.060〜+0.060 |
| `ts-dev-s05-violation` | WARN 0.830 | WARN 0.740 | UNCERTAIN 0.690 | WARN 0.770 | WARN 0.720 | WARN 0.800 | -0.110〜+0.110 |
| `ts-dev-s10-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.860 | WARN 0.870 | WARN 0.870 | WARN 0.870 | -0.030〜+0.010 |

事実:

- 9組すべてで、6条件を満たしました。
- 条件1: F06の12件は3回とも10/2/0/0で、基準（3回とも8/4/0/0）より正解が2件増え、UNCERTAINが2件減りました。判定用も10/2/0/0です。
- 追加したdevのclean 3件は、9組で-0.420〜-0.190下がりました。`ts-dev-f06-clean-2`（0.230〜0.250）と`py-dev-f06-clean-2`（0.240〜0.250）は、3回ともPASSになりました。`rs-dev-f06-clean-2`（0.380〜0.430）は、UNCERTAINのままです。
- 追加前からあった`rs-dev-f06-clean`も、9組で-0.270〜-0.190下がりましたが、3回ともUNCERTAIN（0.310〜0.350）のままです。`ts-dev-f06-clean`と`py-dev-f06-clean`は、PASSのまま下がりました（0.100〜0.170）。
- 条件6: F06のviolation 6件の差は、9組で-0.120〜+0.010で、揺れの範囲内です。下がり幅が最大だったのは、`py-dev-f06-violation-2`（案B-1と基準1の-0.120）です。`ts-dev-f06-violation-2`は3回とも、`rs-dev-f06-violation-2`は案B-1・案B-2で、BLOCKからWARNになりました。6件とも、3回ともWARN以上です。
- 条件2・3・4: 全体の判定用は、9組とも誤検出0・見逃し0です。cleanの判定用のUNCERTAINは、基準の4件から2件に減りました。cleanで、確率が揺れを超えて上がったsampleはありません。
- 条件5: F06以外のsampleでのF06の平均は、0.143〜0.147から0.138〜0.139に下がりました。0.3を超えたsampleは、案B-1が19件、案B-2が17件、案B-3が15件です（基準は16・17・16件）。F06以外のruleの上昇の最大は、案B-2と基準2のS04の+0.00558で、閾値（0.00742）より小さい値です。
- F06以外で、揺れを超えて変わったsampleはありません。分類が変わった10件は、どれも揺れの範囲内です（差の幅が最大なのは`ts-dev-s05-violation`の-0.110〜+0.110）。
- 参考として、F06の条件5の閾値を残課題の節と同じ0.890/120にしても、9組の判定は同じです。

#### 案Bの判断

- 案Bを採用しました。9組すべてで6条件を満たしたためです。判定の条件は、測定の前に記録したものから変えていません。案Cは作っていません。
- 解釈: 追加したadapterのclean 3件のうち2件がPASSになったことは、NO側にadapterの責務を書いたことと合います。ただし、文面の一部だけを変えて切り分ける測定はしていません。YES側の文の効果とNO側の文の効果は、分けられません。
- 解釈: Rustの2件（`rs-dev-f06-clean`・`rs-dev-f06-clean-2`）は、下がりましたがUNCERTAINのままです。言語による差か、sampleの構造による差かは、確かめていません。（後日の訂正）以前の前提: 言語による差か、sampleの構造による差かを確かめていませんでした。判断を変えた根拠: devとtestのRustの4件と、ts・pyのdevの4件のコードを、F06のcriteriaの部分ごとに対応させました。devのRustの2件にだけ、入口であることを関数名`run`だけが示す構造と、変換の補助関数`whole_number`が環境変数を読む構造があり、testのRustの2件（PASS）にはありません。現在の判断: Rustという言語だけでは説明できないと考えます。構造による差かどうかは推測で、確かめていません（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
- F06のviolationには、BLOCKからWARNに変わったsampleがあります（揺れの範囲内）。評価データセットの分類では、WARNとBLOCKはどちらもviolationの検出として数えます。

#### プロンプトの固定

最終版のプロンプトは、案Bです。fingerprintは、project `6c2979a67bde581b10f14401c940163b292d22039fb4d858cad16a0088419dc1`、change `7e258aac8a4459a8fa3b84a9c8c50d7acc930fa929ce426e819839e77a12479a`、detail `787366cd93fac2944442e50b38cbb97b59d08520502327e2edb99db085517085`です。`src/review/rules.ts`のSHA-256は`b6aeae4e…`で、HEAD（`4b79166`）との差は、F06の`criteria`の4行だけです。`src/review/state.ts`はHEADと同一（`6b328f14…`）です。案Bの測定の後、評価プロンプトは変えていません。

### 最終版の確認（作業3）

#### testの方法（測定の前に記録）

- 最終版で、test全126件を2回実行します。testの実行は、この2回だけです。
- 比較対象は、残課題の節の最終1・最終2（`2026-10-18-jev-remaining-final-test-1.jsonl`・`2026-10-18-jev-remaining-final-test-2.jsonl`、採用版`8d981d0e…`）です。測り直しません。
- 並べる値は、全体126件・clean 63件・violation 63件の件数、既存の120件の件数、F06の12件の分類と確率、F06以外のsampleでのF06の平均、cleanのUNCERTAIN、2回の間の揺れです。
- testは確認だけに使います。testの結果を見て、プロンプトと採否は変えません。

#### test

最終版で、test全126件を2回実行しました。testの実行は、この2回だけです。送信前の`plan`は126 request、本文2,352,854 bytes（最大19,803 bytes）、ローカルのエラー0件で、残課題の節の2,266,292 bytesに、F06のcriteriaの分（1 requestあたり687 bytes）を加えた値です。2回とも126 request、本文2,352,854 bytes（`plan`と同じ）、input 475,090 tokens、output 60,102 tokensで、再試行と失敗はありません。報告modelは全252応答で`jev-1.13.0`、provider IDは`typesafe`、model IDは`jev`です。126件のcontent hashは、残課題の節の最終1・最終2と同じです。

| 測定 | 記録 | 開始時刻（UTC） |
| --- | --- | --- |
| 今回1 | `2026-10-18-jev-f06-boundary-final-test-1.jsonl` | 2026-10-18T02:12Z |
| 今回2 | `2026-10-18-jev-f06-boundary-final-test-2.jsonl` | 2026-10-18T02:14Z |

| 区分 | 最終1（残課題の節） | 最終2（残課題の節） | 今回1 | 今回2 |
| --- | --- | --- | --- | --- |
| 全体126件 | 99/27/0/0 | 100/26/0/0 | 103/23/0/0 | 103/23/0/0 |
| clean 63件 | 58/5/0/0 | 59/4/0/0 | 61/2/0/0 | 61/2/0/0 |
| violation 63件 | 41/22/0/0 | 41/22/0/0 | 42/21/0/0 | 42/21/0/0 |
| F06の12件 | 9/3/0/0 | 9/3/0/0 | 12/0/0/0 | 12/0/0/0 |
| 既存の120件 | 96/24/0/0 | 97/23/0/0 | 97/23/0/0 | 97/23/0/0 |
| 既存のclean 60件 | 58/2/0/0 | 59/1/0/0 | 58/2/0/0 | 58/2/0/0 |
| 既存のviolation 60件 | 38/22/0/0 | 38/22/0/0 | 39/21/0/0 | 39/21/0/0 |
| F06以外（114件）でのF06の平均 | 0.148 | 0.150 | 0.137 | 0.137 |
| F06以外で0.3超 | 17/114 | 17/114 | 14/114 | 15/114 |
| UNCERTAINのclean（追加したF06の3件を除く） | `rs-test-s02-clean` 0.440、`ts-test-s02-clean` 0.310 | `rs-test-s02-clean` 0.450 | `rs-test-s02-clean` 0.400、`ts-test-s02-clean` 0.310 | `rs-test-s02-clean` 0.410、`py-test-s02-clean` 0.320 |

F06の12件の確率は次のとおりです。

| sample | 最終1（残課題の節） | 最終2（残課題の節） | 今回1 | 今回2 |
| --- | --- | --- | --- | --- |
| `ts-test-f06-clean` | PASS 0.060 | PASS 0.070 | PASS 0.060 | PASS 0.060 |
| `py-test-f06-clean` | PASS 0.110 | PASS 0.120 | PASS 0.080 | PASS 0.090 |
| `rs-test-f06-clean` | PASS 0.070 | PASS 0.070 | PASS 0.070 | PASS 0.070 |
| `ts-test-f06-clean-2` | UNCERTAIN 0.480 | UNCERTAIN 0.430 | PASS 0.210 | PASS 0.200 |
| `py-test-f06-clean-2` | UNCERTAIN 0.430 | UNCERTAIN 0.410 | PASS 0.180 | PASS 0.200 |
| `rs-test-f06-clean-2` | UNCERTAIN 0.510 | UNCERTAIN 0.560 | PASS 0.210 | PASS 0.190 |
| `ts-test-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 |
| `py-test-f06-violation` | BLOCK 0.950 | BLOCK 0.950 | BLOCK 0.940 | BLOCK 0.950 |
| `rs-test-f06-violation` | BLOCK 0.960 | BLOCK 0.960 | BLOCK 0.960 | BLOCK 0.950 |
| `ts-test-f06-violation-2` | BLOCK 0.920 | BLOCK 0.930 | BLOCK 0.910 | BLOCK 0.910 |
| `py-test-f06-violation-2` | BLOCK 0.940 | BLOCK 0.930 | BLOCK 0.930 | BLOCK 0.930 |
| `rs-test-f06-violation-2` | BLOCK 0.940 | BLOCK 0.940 | BLOCK 0.930 | BLOCK 0.940 |

F06以外で、最終1・2に出た分類と今回1・2に出た分類が違うsampleは、次の3件です。差は、今回の2回と最終1・2の4組の範囲で、どれも揺れ（0.140）の範囲内です。このほか、`py-test-f05-violation`（最終1・2はBLOCK 0.900・WARN 0.890、今回1・2はWARN 0.890・BLOCK 0.900）と`ts-test-s02-clean`（最終1・2はUNCERTAIN 0.310・PASS 0.270、今回1・2はUNCERTAIN 0.310・PASS 0.300）は、どちらの2回でも分類の境目をまたいでいます。

| sample | 最終1 | 最終2 | 今回1 | 今回2 | 差（4組） |
| --- | --- | --- | --- | --- | --- |
| `py-test-s02-clean` | PASS 0.270 | PASS 0.250 | PASS 0.300 | UNCERTAIN 0.320 | +0.030〜+0.070 |
| `ts-test-s02-violation` | UNCERTAIN 0.680 | UNCERTAIN 0.680 | WARN 0.700 | WARN 0.700 | +0.020〜+0.020 |
| `rs-test-s10-violation` | BLOCK 0.900 | WARN 0.880 | WARN 0.880 | WARN 0.880 | -0.020〜+0.000 |

S04の6件は、PASS 0.100〜0.150（clean 3件）とUNCERTAIN 0.350〜0.570（violation 3件）で、最終1・2（PASS 0.100〜0.160、UNCERTAIN 0.400〜0.570）と同じ分類です。S04の質問は変えていません。

testの揺れ（今回の2回、sampleごとの対象ruleの確率の差の最大）は0.110で、`ts-test-s04-violation`（UNCERTAIN 0.460・UNCERTAIN 0.350）です。差の平均は0.012、中央値は0.010で、126件のうち43件が0、113件が0.020以下、124件が0.050以下です。2回の間で分類が変わったのは、`py-test-f05-violation`（WARN 0.890・BLOCK 0.900）、`py-test-s02-clean`（PASS 0.300・UNCERTAIN 0.320）、`ts-test-s02-clean`（UNCERTAIN 0.310・PASS 0.300）の3件です。

事実:

- F06の12件は、2回とも12/0/0/0でした（最終1・2は9/3/0/0）。追加したtestのclean 3件は、2回ともPASS（0.180〜0.210）で、最終1・2（UNCERTAIN 0.410〜0.560）より-0.370〜-0.210下がりました。devと違い、Rustの`rs-test-f06-clean-2`もPASS（0.210・0.190）です。
- 追加したtestのviolation 3件は2回ともBLOCK（0.910〜0.940）、既存のF06のviolation 3件も2回ともBLOCK（0.940〜0.960）です。
- 全体126件の誤検出と見逃しは、2回とも0件です。既存の120件は2回とも97/23/0/0で、最終1・2（96/24/0/0、97/23/0/0）と同じ水準です。
- 既存のcleanのUNCERTAINは2回とも2件で、どちらにも`rs-test-s02-clean`（0.400・0.410）が入っています。`py-test-s02-clean`は今回2でUNCERTAIN（0.320）になりましたが、最終1・2との差は+0.030〜+0.070です。S02の質問は変えていません。
- F06以外のsampleでのF06の平均は、0.148・0.150から0.137・0.137に下がりました。

解釈と制限:

- testでも、追加したadapterのcleanはPASSになりました。devで決めた案Bの効果が、testの別の題材でも同じ向きに出たと判断します。ただし、testは2回、題材は各言語1件ずつです。
- devでUNCERTAINのままだった`rs-dev-f06-clean`・`rs-dev-f06-clean-2`に対応するtestの2件（`rs-test-f06-clean`・`rs-test-f06-clean-2`）は、PASSでした。devのRustの2件が残る理由は、確かめていません。（後日の訂正）以前の前提: testの2件を、devの2件に対応するsampleとして扱い、devのRustの2件が残る理由を確かめていませんでした。判断を変えた根拠: manifestとコードを確かめました。`rs-test-f06-clean`の境界は`injected-randomness`で、`rs-dev-f06-clean`の`entrypoint-reads-clock`とは違います。devのRustの2件にだけある構造も見つかりました。現在の判断: testの2件は、devの2件と同じ構造を持たないため、devの2件が残る理由を確かめる比較にはなりません。理由は推測のままです（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
- testは確認だけに使いました。testの結果を見て、プロンプトと採否は変えていません。

testの実行回数の累計（Git ignore対象の`eval/prompt-quality/results/`に保存された記録の数）は、版ごとに次のとおりです。`8ae4df74…`から`3a7a13cd…`までは120件、`8d981d0e…`以降はF06のsampleを加えた126件です。

| 版（project fingerprint） | testの回数 | 記録 |
| --- | ---: | --- |
| `8ae4df74…` | 1 | `2026-10-16-jev-test.jsonl` |
| `078ec654…` | 1 | `2026-10-17-jev-measurement-basis-078ec654-test.jsonl` |
| `22ce7a37…` | 2 | `2026-10-17-jev-simplification-test-final.jsonl`、`2026-10-17-jev-manual-test.jsonl` |
| `3a7a13cd…` | 1 | `2026-10-17-jev-prompt-revision-final-test.jsonl` |
| `8d981d0e…`（残課題の節の最終版） | 2 | `2026-10-18-jev-remaining-final-test-1.jsonl`、`2026-10-18-jev-remaining-final-test-2.jsonl` |
| `6c2979a6…`（この節の最終版） | 2 | `2026-10-18-jev-f06-boundary-final-test-1.jsonl`、`2026-10-18-jev-f06-boundary-final-test-2.jsonl` |

この節の案A・案Bの採否は、devだけで決めました。案A（`ec0c5c65…`）では、testを実行していません。

#### 検証

案Bでプロンプトを固定した後、次を実行しました。F06のcriteriaに依存するテストはなく、テストは変更していません。`test/review-rules.test.ts`の、criteriaの冒頭の文、change用の語、言語に固有の語の検査は、F06のcriteriaにも当てはまります。

- `bun run typecheck`: 成功しました。
- `bunx --no-install biome check .`: 成功しました（303ファイル）。警告5件は、PowerShell／Windows依存の既存の`noSkippedTests`（`test/install-ps1.test.ts`）です。
- `bun run test`（`package.json`の`test` script、`bun --no-env-file test --parallel --concurrent`）: 4回実行しました。
  - 1回目と2回目は、testの2回の測定と並行して実行し、どちらも634 pass・5 skip・1 failでした。失敗したのは`test/review-request-context-partitions.test.ts`の`noulint's own project plans complete, admitted partitions at production scale`で、エラーは`Source changed while the review snapshot was being collected.`です。このテストはNoulint自身の作業ツリーのsnapshotを作ります。測定が、作業ツリーの中のGit ignore対象（`eval/prompt-quality/results/`）へ記録を書き足していたため、snapshotの前後の観測が一致せず、fail closedしたと判断します。
  - 3回目は、測定が終わった後に実行し、634 pass・5 skip・1 failでした。失敗したのは`test/install-sh.test.ts`の`rollback failure retains the previous binary in its stage without hiding the version error`で、期待したexit status 1に対して143（installerがSIGTERMを受けたときの値）でした。このテストだけで27.9秒かかり、全体も50.71秒でした（ほかの回は約21秒）。原因は調べていません。`scripts/install.sh`とこのテストは、この作業で変更していません。このファイルだけを再実行すると35 pass・0 failでした。（後日の訂正）以前の前提: 原因は調べていませんでした。判断を変えた根拠: 3回目の出力に`this test timed out after 5000ms.`があり、実行中にmacOSのアイドルスリープ（26秒）が記録されていました。一時停止で同じ形の失敗を再現し、スリープを防いだ30回の実行はすべて成功しました。現在の判断: テストがBunの既定の時間制限（5000ms）を超え、Bunがinstallerを終了させた失敗です。超えた理由はスリープで、並列実行の負荷や`scripts/install.sh`の不具合ではありません。テストは変えていません（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
  - 4回目は、ほかの書き込みがない状態で実行し、635 pass・5 skip・0 fail（640 tests、52 files、3,697 expect() calls）でした。5 skipは、PowerShell／Windows依存の既存のものです。
- `bun run build`: 成功しました。

これらの後、自己監査までに変えたのは、研究記録のこの「検証」の項だけです。

#### 自己監査

最終の作業ツリーで、production経路の自己監査を1回実行しました（2026-10-18T02:23Z〜02:25Z、JSTでは2026-10-18 11:23〜11:25）。実際のJev production adapterで、次のコマンドを使いました。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/final-self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/final-self-certificate.json" --repo "." --replan
```

自己監査はexit code 0で終了しました。判定は4 ruleがPASS、16 ruleがUNCERTAINで、WARNとBLOCKは0です。`--details`を指定していないので、詳細評価の質問は送っていません。

certificateは、監査中に作業ツリーが変わらないよう、リポジトリの外の一時ディレクトリに保存しました。自己監査が終わった直後、作業ツリーを変える前に、同じscriptの中で現行checkoutに対する独立検証と`--replan`を実行しました。結果は`verified`と`planHash reproduced`です。照合した内容は次のとおりです。

- 226 source（2,392,638 bytes、切り詰め0件）
- 20 rule・question・obligation・ContextPlan（不足sourceのあるContextPlanは0件）
- 158 partition/request、3,160 evaluation、20 aggregation

obligation IDの集合は、obligation一覧、planned、ContextPlan、evaluated、evaluation記録、aggregated、aggregation結果、状態の8か所で一致し、重複はありません（certificateから数え直しました）。全20件のevaluation/aggregation/certificate状態は`complete`です。158 requestはすべてHTTP 200で成功し、retry、failed attempt、unknown usageは0件です。全3,160 evaluationは`answered`で、provider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。readinessは`ready`です。

- plan ID: `mece:657d8aa6fd6f7bf691520e828219495fe5fd96cff7419a93da8001268206d280`
- plan hash: `7fa5833c8530f7d8f3017e03396c5601f5e977d15b65f86f4f27361ff43c28b0`
- snapshot hash: `21c60c0fedcc80986e5cab3c939082e6b34af3768f8a1d2f798d798a9bf09afa`
- rule manifest hash: `2627761db61975b422b2f922dde966b078de526fec558463cc015c3e2b3fa174`
- question manifest hash: `1dd3fd056d88d38d80b50b519951cd3f548da6557b6b56d0235b3887e063fa26`
- certificate hash: `0d25b89744901c26895d4e0bde99877c194a4706714923b732f10b574f00f886`

rule manifest hashは、残課題の節の最終の自己監査と同じです。question manifest hashが違う（残課題の節は`66253bac…`）のは、F06のcriteriaを加えたためです。question definitionのhashが違うのは、F06だけです。

残課題の節の最終の自己監査と比べると、226 sourceのうち内容が違うのは、研究記録（457,321→535,681 bytes）と`src/review/rules.ts`（20,383→21,144 bytes）の2つです。評価データセットは`.noulint.json`の除外対象（`eval/prompt-quality/`）なので、監査には入りません。partitionは150から158に増えました。研究記録だけを含むpartitionが、25から30に増えたためです。

F06とS04の値を、これまでの自己監査と並べます。

| rule | プロンプト修正の節の自己監査 | F06だけを戻した版 | 対照（現行版の文面） | 整理の節の最終 | 残課題の節の最終 | 今回（案B） |
| --- | --- | --- | --- | --- | --- | --- |
| F06_NONDETERMINISTIC_INPUT | WARN 0.820 | UNCERTAIN 0.640 | WARN 0.840 | WARN 0.820 | WARN 0.810 | UNCERTAIN 0.570 |
| S04_BEHAVIOR_EXTENSION | UNCERTAIN 0.470 | UNCERTAIN 0.510 | UNCERTAIN 0.500 | UNCERTAIN 0.470 | UNCERTAIN 0.510 | UNCERTAIN 0.490 |

20 ruleの値は次のとおりです。差は、今回−残課題の節の最終です。

| rule | 残課題の節の最終 | 今回 | 差 |
| --- | --- | --- | ---: |
| F01_SHARED_MUTABLE_STATE | UNCERTAIN 0.310 | UNCERTAIN 0.330 | +0.020 |
| F02_MUTATION_SCOPE | UNCERTAIN 0.390 | UNCERTAIN 0.430 | +0.040 |
| F03_EFFECT_SEPARATION | UNCERTAIN 0.380 | UNCERTAIN 0.400 | +0.020 |
| F04_EFFECT_LOCALITY | PASS 0.300 | PASS 0.290 | -0.010 |
| F05_HIDDEN_STATE_DEPENDENCY | UNCERTAIN 0.600 | UNCERTAIN 0.580 | -0.020 |
| F06_NONDETERMINISTIC_INPUT | WARN 0.810 | UNCERTAIN 0.570 | -0.240 |
| F07_EXPLICIT_DATA_FLOW | UNCERTAIN 0.510 | UNCERTAIN 0.510 | +0.000 |
| F08_VALUE_TRANSFORMATION | UNCERTAIN 0.320 | UNCERTAIN 0.320 | +0.000 |
| F09_FUNCTION_COMPOSITION | UNCERTAIN 0.360 | UNCERTAIN 0.320 | -0.040 |
| F10_FAILURE_AS_DATA | UNCERTAIN 0.530 | UNCERTAIN 0.530 | +0.000 |
| S01_TYPE_MODULE_RESPONSIBILITY | UNCERTAIN 0.510 | UNCERTAIN 0.560 | +0.050 |
| S02_FUNCTION_RESPONSIBILITY | UNCERTAIN 0.480 | UNCERTAIN 0.490 | +0.010 |
| S03_VARIANT_EXTENSION | UNCERTAIN 0.440 | UNCERTAIN 0.440 | +0.000 |
| S04_BEHAVIOR_EXTENSION | UNCERTAIN 0.510 | UNCERTAIN 0.490 | -0.020 |
| S05_LSP_PRECONDITIONS | PASS 0.280 | UNCERTAIN 0.360 | +0.080 |
| S06_LSP_POSTCONDITIONS | PASS 0.230 | PASS 0.240 | +0.010 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | UNCERTAIN 0.390 | UNCERTAIN 0.410 | +0.020 |
| S08_CONSUMER_INTERFACE | PASS 0.300 | PASS 0.270 | -0.030 |
| S09_IMPLEMENTATION_INTERFACE | PASS 0.130 | PASS 0.140 | +0.010 |
| S10_DEPENDENCY_INVERSION | UNCERTAIN 0.420 | UNCERTAIN 0.460 | +0.040 |

事実:

- 残課題の節でF06のWARN（0.810）を決めたpartitionと同じ6ファイル（`src/git/command.ts`、`src/git/paths.ts`、`src/git/repository.ts`、`src/git/root.ts`、`src/type/git.ts`、`test/git-paths.test.ts`）・同じ内容（state hash `ea8908d6…`）のpartition（index 61）は、F06が0.500でした。このpartitionのF06は、これまでの4回の自己監査で0.810〜0.840でした。
- F06の最大は、`scripts/prompt-quality/evaluate.ts`と`scripts/prompt-quality/results.ts`の先頭3,732 bytes（1〜113行）を含むpartition（index 53、0.570）です。残課題の節で同じ2ファイルを含んだpartition（index 48）は、`results.ts`の範囲が先頭4,617 bytes（1〜141行）で、F06は0.640でした。2つのファイルの内容は変わっていません。質問が長くなり、partitionの区切りが変わりました。
- F06の値の2番目以降は、研究記録だけのpartition（index 15）の0.530、gitの6ファイルのpartitionの0.500、0.470、0.440です。F06が0.3を超えたpartitionは158のうち11個（残課題の節は150のうち21個）、平均は0.135（同0.159）です。
- S04の最大は、研究記録だけを含むpartition（index 15、0.490）です。研究記録以外のpartition（128個）でのS04は、最大0.260、0.3超0個、平均0.142です（残課題の節の125個では、0.280、0個、0.144）。
- 分類が変わったruleは、F06（WARN 0.810→UNCERTAIN 0.570）とS05（PASS 0.280→UNCERTAIN 0.360）です。S05の最大（0.360）は、gitの6ファイルのpartitionです。同じ内容のpartitionで、残課題の節のS05は0.280でした。20 ruleの差は-0.240（F06）〜+0.080（S05）です。
- 検出された874の依存関係のうち725は、partitionをまたぎます（残課題の節では718）。

解釈と制限:

- 自己監査のF06のWARNは、案Bの版では出ませんでした。WARNを決めていたpartitionは、内容が同じまま0.810〜0.840から0.500に下がりました。このpartitionで変わったのは、同じrequestに入る質問だけなので、F06のcriteriaの追加によるものと考えます。ただし、案Bの版での自己監査は1回だけです。（後日の訂正）以前の前提: 案Bの版での自己監査は1回だけでした。判断を変えた根拠: 同じ版で自己監査を2回追加しました。現在の判断: F06は3回ともUNCERTAIN（0.570・0.530・0.580）で、WARNは出ていません。gitの6ファイルのpartitionのF06は、0.500・0.490・0.490です（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
- S05の質問は変えていません。S05の上昇（gitの6ファイルのpartitionで0.280→0.360）は、1つのrequestで20 ruleの質問に答える形式で、F06の質問が変わったことが、ほかのruleの回答にも影響した可能性があります。切り分けてはいません。（後日の訂正）以前の前提: S05の上昇を切り分けておらず、F06の質問の変更がほかのruleの回答に影響した可能性を挙げていました。判断を変えた根拠: 同じ版で自己監査を2回追加しました。gitの6ファイルのpartitionへのrequestは3回で同じ（request hash `a938a5b0…`）で、S05は0.360・0.300・0.300でした。現在の判断: 0.360は同じrequestへの応答の揺れで、上昇は続いていません。F06の質問の変更による小さな変化の有無は、この回数では区別できません（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
- 自己監査の値は、正解ラベルのない確率です。F06のUNCERTAIN 0.570が、Noulint自身のコードに対して正しい判定かどうかは判定できません。案Bの採否は、devの測定だけで決めました。自己監査の結果を見て、プロンプトは変えていません。
- sourceと質問の両方が残課題の節の自己監査から変わっているため、ruleごとの差を、プロンプトの変更だけによるものとはみなしません。

### 実APIの使用量と保存した記録

providerに送ったrequestは、次のとおりです。

| 段階 | HTTP requests | 本文bytes | input tokens | output tokens |
| --- | ---: | ---: | ---: | ---: |
| 作業2（案A-1〜A-3、dev 3回） | 378 | 6,812,076 | 1,386,990 | 180,306 |
| 作業2（案B-1〜B-3、dev 3回） | 378 | 7,086,126 | 1,433,106 | 180,306 |
| 作業3（今回1・2、test 2回） | 252 | 4,705,708 | 950,180 | 120,204 |
| 評価ハーネスの小計 | 1,008 | 18,603,910 | 3,770,276 | 480,816 |
| 自己監査（最終版） | 158 | 記録なし | 1,301,904 | 75,366 |
| 合計 | 1,166 | | 5,072,180 | 556,182 |

作業1は既存の記録だけを使い、requestを送っていません。評価ハーネスの全1,008応答のprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。retry、failed attempt、unknown usage、ERROR、missingは0件でした。1,008件すべてが`answered`で、どれもcertificateの独立検証に成功しています（ハーネスは、検証済みのcertificateからだけ`answered`の記録を作ります。`scripts/prompt-quality/evaluate.ts`）。各測定の実際のrequest数と本文byte数は、送信なしの`plan`と一致しました。certificateにはrequestの本文byte数が記録されないため、自己監査の本文byte数は求めていません。

測定は2026-10-18T01:50Z〜02:25Z（JSTでは2026-10-18 10:50〜11:25）に行いました。Jevは、この作業のユーザー指示に従い、承認を求めずに使いました。`NOULINT_PROVIDER=typesafe`を指定し、Cloudflare（Clef）は使っていません。`--experimental-provider`も指定していません。change reviewは実行していません。

評価ハーネスで実行したコマンドの形は次のとおりです。自己監査のコマンドは、上の「自己監査」にあります。

```sh
NOULINT_PROVIDER=typesafe bun --no-env-file "scripts/eval-prompt-quality.ts" plan --split dev
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split dev --out "eval/prompt-quality/results/2026-10-18-jev-f06-boundary-<案>-dev-<n>.jsonl"
NOULINT_PROVIDER=typesafe bun --no-env-file "scripts/eval-prompt-quality.ts" plan --split test
NOULINT_PROVIDER=typesafe bun --env-file=".env" "scripts/eval-prompt-quality.ts" run --split test --out "eval/prompt-quality/results/2026-10-18-jev-f06-boundary-final-test-<n>.jsonl"
```

記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-18-jev-f06-boundary-`のprefixで保存しました。このprefixは、既存のファイルと重なりません。

| ファイル（prefixの後） | 内容 |
| --- | --- |
| `A-dev-1.jsonl`、`A-dev-2.jsonl`、`A-dev-3.jsonl` | 案Aのdev 3回（作業2） |
| `B-dev-1.jsonl`、`B-dev-2.jsonl`、`B-dev-3.jsonl` | 案Bのdev 3回（作業2） |
| `final-test-1.jsonl`、`final-test-2.jsonl` | 最終版のtestの2回（作業3） |
| `final-self-certificate.json`、`final-self-audit-summary.json`、`final-self-audit.log`、`final-self-verify.json` | 最終版の自己監査のcertificate、要約、CLI出力、独立検証の出力 |
| `prompt-identity.json` | 採用版・案A・案Aを戻した後・案B・test前の固定版の、ruleごとの質問hash、state hash、3種類のfingerprint。`22ce7a37…`の記録との一致などの確認と、F06の文面 |
| `work1-S04-analysis.json` | S04のviolation 6件の、版ごとのS04の確率と、ほかのruleの確率（作業1） |
| `work2-A-judgment.json`、`work2-B-judgment.json` | 案A・案Bの9組の判定（条件1〜6、集計、全sampleの確率差、使用量） |
| `work3-test.json` | testの比較（全体・clean・violation、既存の120件、F06の12件、分類の変化、揺れ） |
| `artifacts.json` | 上記ファイルと、読み取りだけに使った既存記録のbyte数とSHA-256。作業ツリーの状態 |

この節の版のfingerprintは次のとおりです。測定記録のfingerprintは、どの測定でも、送信前に計算した値と一致しました。

| 版 | project | change | detail |
| --- | --- | --- | --- |
| 採用版（残課題の節の最終版、起点） | `8d981d0e5de5e9cec07f04a5d58e6a3460ecbe520383529b059c55456134f906` | `7fd7ee7db55fa098c7aaaae12ee0ea5688fc72bfb776e03da792a85667c9182d` | `8e047fffb75d8a2872704d821ebd7d38755837a1856d0c0412bdc656bd3f4786` |
| 案A（`22ce7a37…`の文面に戻す案、不採用） | `ec0c5c65b0a27a13e2b45f9ae081ed9aecc9e5aa3c3da943ed04bde04eb4a798` | `aaecb4a7c5468cfa78db3034c3d7e76b223ac9b01a14694378f1f68297c74fd2` | `454e542805179b2a2fce6417aac05d40d6752b19c212a11923028768f6846f1a` |
| 案B（F06のcriteria、採用、最終版） | `6c2979a67bde581b10f14401c940163b292d22039fb4d858cad16a0088419dc1` | `7e258aac8a4459a8fa3b84a9c8c50d7acc930fa929ce426e819839e77a12479a` | `787366cd93fac2944442e50b38cbb97b59d08520502327e2edb99db085517085` |

保存したのは、正規化した評価結果と監査metadataです。credential、Authorization header、providerのraw responseは保存していません。commit、push、branch作成は行っていません。

自己監査の記録と`artifacts.json`は、独立検証の後にGit ignore対象へ保存しました。研究記録の次の部分も、その後に書きました。

- この節の「自己監査」以降と、冒頭の要約
- 自己監査のF06のWARNに触れた、ほかの節の7つの「（後日の訂正）」の注記（プロンプト修正の節の要約と「残る制約と未検証事項」、整理の節の「自己監査のF06のWARN（作業4）」の「現在の判断」の2か所と「残る制約と未検証事項」、残課題の節の「自己監査」の「解釈と制限」と「残る制約と未検証事項」）

したがって、上のsnapshot hashは、それらを書く前の監査対象を表します。監査の後に、実装・テスト・プロンプト・評価データは変えていません。

### 残る制約と未検証事項

- S04: devとtestの差の原因は、作業1の推測のまま未検証です。確かめるには、testと同じ構造（1つの関数の中に、順序に依存する実装を書く）のS04のviolationをdevに加えて測る必要があります。S04のプロンプトは、この節では変えていません。
- F06: devの`rs-dev-f06-clean`（0.310〜0.350）と`rs-dev-f06-clean-2`（0.380〜0.430）は、案BでもUNCERTAINです。testのRustの2件はPASSでした。理由は確かめていません。（後日の訂正）以前の前提: 理由を確かめていませんでした。判断を変えた根拠: sampleのコードを、F06のcriteriaの部分ごとに対応させました。現在の判断: devのRustの2件にだけある構造（入口であることを関数名`run`だけが示す、変換の補助関数`whole_number`が環境変数を読む）を記録しました。確率の差がこの構造によるかどうかは推測で、確かめていません（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
- F06: 案Bの効果を、YES側の文とNO側の文に分けて測っていません。F06のviolationの一部は、BLOCKからWARNになりました（揺れの範囲内）。
- F06: 案Bの版での自己監査は1回だけです。F06のUNCERTAIN 0.570と、S05のPASSからUNCERTAINへの変化（0.280→0.360）は、1回の観測です。（後日の訂正）以前の前提: 自己監査は1回だけで、S05の変化は1回の観測でした。判断を変えた根拠: 同じ版で自己監査を2回追加し、3回にしました。現在の判断: F06は3回ともUNCERTAIN（0.570・0.530・0.580）です。S05は0.360・0.300・0.300で、上昇は続いていません。0.360は、同じrequestへの応答の揺れと判断します（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。
- 追加したsampleは、F06の定義から作った各言語1件ずつです。ほかの設計・言語・プロジェクトへの一般化は未検証です。
- `rs-test-s02-clean`は、今回の2回もUNCERTAIN（0.400・0.410）です。`py-test-s02-clean`も、今回2でUNCERTAIN（0.320）でした。S02は、この作業で変更していません。
- 2-A: 効果は「効果未確認」のままです。
- 指摘4の7 rule（F01・F03・F04・F10・S07・S09・S10）の評価データの追加は、この作業では扱っていません。7案の主観語の置き換えの効果は、引き続き測れません。
- change用の質問と詳細評価の質問の判定精度は、測っていません。評価ハーネスが測るのはproject modeのrule評価だけです。F06のcriteriaはchange用とproject用で共通ですが、測ったのはproject modeだけです。
- Jevでは、作業ツリーの差分に対するchange reviewが、予算判定によって送信前にERRORになります。この作業では扱っておらず、この作業の差分はchange reviewで評価していません。
- 自己監査で、partitionをまたぐ依存関係（今回は874のうち725）を同時に評価したかどうかは未検証です。
- 揺れ: devの0.140は残課題の節の基準の3回、testの0.110は今回の2回から求めた値です。条件5の閾値も観測から求めた値です。どれも少ない回数の観測で、統計的な信頼区間ではありません。
- 全テストの3回目で失敗した`test/install-sh.test.ts`の1件（exit status 143）の原因は、調べていません。このファイルの単独実行と、全テストの4回目では成功しました。（後日の訂正）以前の前提: 原因は調べていませんでした。判断を変えた根拠: 3回目の出力、macOSの電源管理のログ、一時停止による再現、スリープを防いだ30回の実行です。現在の判断: 実行中のアイドルスリープでテストの時間制限を超え、Bunがinstallerを終了させた失敗です。`scripts/install.sh`の不具合ではなく、テストは変えていません（「2026-10-18 TASK 5 フォローアップ（検証の安定性）」節）。

## 2026-10-18 TASK 5 フォローアップ（検証の安定性）

「2026-10-18 TASK 5 フォローアップ（F06の境界）」節（以下、F06の節）の「残る制約と未検証事項」のうち、次の3点を扱います。

- 全テストの3回目で失敗した`test/install-sh.test.ts`の1件（exit status 143）の原因を、調べていませんでした（作業1）。
- 案Bの版での自己監査は1回だけで、S05のPASSからUNCERTAINへの変化（0.280→0.360）は1回の観測でした（作業2）。
- devの`rs-dev-f06-clean`・`rs-dev-f06-clean-2`は案BでもUNCERTAINのままで、理由を確かめていませんでした（作業3）。

対象は、F06の節の最終版（HEAD `5f241b3`、project `6c2979a6…`、change `7e258aac…`、detail `787366cd…`）です。この節では、次のものを変更していません。

- 評価プロンプト（`src/review/rules.ts`、`src/review/state.ts`）
- 評価データセット、評価ハーネス、テスト
- `scripts/install.sh`、`package.json`の`test` script
- 閾値0.3/0.7/0.9、aggregation、partition、MECE検証、provider adapter
- `.noulint.json`、Git ignore設定、`AGENTS.md`

test splitは実行していません。APIを使ったのは、作業2の自己監査2回だけです。

- installer（作業1）: テストがBunの既定の時間制限（5000ms）を超えると、Bunは、そのテストが`Bun.spawnSync`で起動したinstallerにSIGTERMを送ります。installerは、`scripts/install.sh`の122行のtrapで143を返します。3回目の失敗は、この経路で起きました。時間制限を超えた理由は、全テストの実行中に起きたmacOSのアイドルスリープ（26秒）です。並列実行の負荷、共有資源の競合、`scripts/install.sh`の不具合ではありません。スリープを防いだ30回の実行（`package.json`の`test` script、並列オプションなし、このファイルだけ、の各10回）は、すべて成功しました。テストは修正していません。
- 自己監査（作業2）: 同じ版で自己監査を2回追加し、F06の節の1回と合わせて3回にしました。
  - S05は0.360・0.300・0.300（UNCERTAIN・PASS・PASS）です。3回とも、S05の最大はgitの6ファイルのpartitionで、このpartitionへのrequestは3回で同じ（request hashが同じ）でした。S05の上昇は続いておらず、1回だけの揺れと判断します。
  - F06は、3回ともUNCERTAIN（0.570・0.530・0.580）でした。
- Rust（作業3）: devのRustの2件には、ts・pyの同じ題材にも、testのRustの2件にもない構造があります。
  - `rs-dev-f06-clean`: 入口であることを示すのが、関数名`run`だけです。
  - `rs-dev-f06-clean-2`: 環境変数を読むのが、変換の補助関数`whole_number`です。

  確率の差がこの構造によるかどうかは推測で、確かめていません。`rs-dev-f06-clean-2`は境界があいまいですが、ラベルと内容の不一致とまでは判断しませんでした。評価データは変えていません。

### installerのテストの失敗（作業1）

この作業は、自己監査の前に、作業ツリーへ書き込むほかの処理と並行させずに行いました。テストのログとJUnit XMLは、リポジトリの外の一時ディレクトリに保存しました。各回の前後で、作業ツリーの状態（`git --no-optional-locks status --porcelain=v1 -uall --ignored`のhash）は変わっていません。

#### 以前の前提

F06の節は、全テストの3回目で`test/install-sh.test.ts`の`rollback failure retains the previous binary in its stage without hiding the version error`が失敗したことを記録しました。期待したexit status 1に対して、143でした。このテストだけで27.9秒、全体で50.71秒かかりました。原因は調べていませんでした（F06の節「検証」）。

#### exit status 143になる経路

- テストは、`install()`（`test/install-sh.test.ts`の225〜241行）で、installerを`Bun.spawnSync(["/bin/sh", INSTALLER, …])`として起動します。
- このテスト（630〜666行）は、個別のtimeoutを指定していません。リポジトリに`bunfig.toml`もないため、Bunの既定の5000msが適用されます。テストファイルには、`sleep`・`setTimeout`などの待機もありません。
- このテストで期待する経路は、次のとおりです。このshimはsignalを送りません。
  1. 置き換えた実行ファイルの`--version`が3で終わります（`scripts/install.sh`の186行）。
  2. `mv`のshim（642〜645行）が戻しに失敗します。
  3. installerが`rollback failed; …`を出し（105行）、exit status 1で終わります。
- `scripts/install.sh`は、122行の`trap 'exit 143' 15`で、SIGTERMを143に変えます。
  - この行より前にSIGTERMを受けると、shはsignalで終わり、Bunはexit statusを`null`と報告します。
  - trapは、実行中の前景の子プロセスが終わった後に実行されます（`/bin/sh`はbash 3.2.57）。
- テストファイルの中で`kill`を使うのは、signalのテストのshim（545行、584行）だけです。どちらも、同じテストのinstallerに送ります。
- Bunの文書（`node_modules/bun-types/docs/test/writing-tests.mdx`の77行、118〜120行）によると、テストがtimeoutすると、Bunはそのテストが起動して実行中のプロセスをkillします。対象は、`Bun.spawn`・`Bun.spawnSync`などで起動したプロセスです。
  - リポジトリの外で、小さなテストで確かめました。子のshに`trap 'exit 143' 15`を置き、1000msのtimeoutを超えさせました。
  - Bunは`killed 1 dangling process`を出しました。`spawnSync`のexit statusは143で、テストは`Received: 143`と`this test timed out after 1000ms.`で失敗しました。
- 同じ方法で、同期のテスト（`Bun.spawnSync`で0.6秒）を15件並べ、`--concurrent`で実行しました。
  - テストは1件ずつ実行され、timeoutの計測もそれぞれの開始から始まりました。
  - 合計は9.3秒で、timeoutはありませんでした。

#### 前回の3回目の記録

前回の作業の一時ディレクトリに、3回目の出力が残っていました。失敗の行の直後に、timeoutの行があります。

```text
Expected: 1
Received: 143
(fail) rollback failure retains the previous binary in its stage without hiding the version error [27942.39ms]
  ^ this test timed out after 5000ms.
Ran 640 tests across 52 files. [50.71s]
```

3回目は、2026-10-18T02:19:49Z（JST 11:19:49）に始まり、02:20:40Z（JST 11:20:40）に終わりました。前回の作業の記録では、この間に同じ作業から実行したコマンドはありません。macOSの電源管理のログ（`pmset -g log`）には、この間に次の記録があります（JST）。

| 時刻 | 記録 |
| --- | --- |
| 11:16:08 | 画面がオフになった |
| 11:20:05 | `caffeinate`によるスリープ防止のassertionが終わり、assertionがなくなった |
| 11:20:10 | `Entering Sleep state due to 'Idle Sleep'`（バッテリー駆動、残量27%、26秒） |
| 11:20:36 | `DarkWake from Deep Idle`（5秒） |
| 11:20:41 | `Entering Sleep state due to 'Maintenance Sleep'` |

- スリープは、3回目の開始から約21秒後に始まり、26秒続きました。
- 3回目の全体の50.71秒は、ほかの回の約21秒に、このスリープの26秒を足した値に近い値です。テストの27,942msも、この26秒を含みます。
- 3回目は、スリープから一時的に復帰した5秒の間（11:20:36〜11:20:41）に終わっています。
- このマシンの現在の電源の設定（`pmset -g custom`）は、次のとおりです。
  - バッテリー駆動では、画面のスリープが5分、システムのスリープが1分です。
  - AC電源では、画面のスリープが0（しない）、システムのスリープが1分です。

#### 一時停止による再現

スリープの代わりに、プロセスを一時停止して再現しました。

- 該当テストだけを実行する`bun test`（`--parallel --concurrent test/install-sh.test.ts -t "rollback failure"`）を起動しました。
- installerの実行中に、`bun test`のプロセスグループを`SIGSTOP`で止め、決めた秒数の後に`SIGCONT`で再開しました。
- installerとその子プロセスが、`bun test`と同じプロセスグループに入ることを確かめてから実行しました。

| 止めた時点（`bun test`の起動から） | 停止の長さ | 回数 | 結果 |
| --- | --- | ---: | --- |
| installerの開始直後（0.06秒） | 8秒 | 1 | 失敗。`Received: null`、`this test timed out after 5000ms.`、8,066ms |
| SHA-256の確認の途中（`hash.js`の実行中、0.58〜0.71秒） | 8秒 | 3 | 3回とも失敗。`Received: 143`、`this test timed out after 5000ms.`、8,582〜8,732ms |
| installerの開始直後（0.06秒） | 2秒 | 1 | 成功（全体2.91秒） |
| SHA-256の確認の途中（0.58秒） | 4秒 | 1 | 成功（全体4.68秒） |

- このほかに、印にしたプロセスを検出できず、止められなかった回が4回ありました。止めていないので、比較から除きました（4回とも成功）。
- timeoutより長く止めると失敗し、短く止めると成功しました。
  - `hash.js`の実行中に止めた回は、3回目の出力と同じ形（`Received: 143`と`this test timed out after 5000ms.`）で失敗しました。
  - installerの開始直後に止めた回は、`Received: null`でした。SIGTERMが、trapの設定（122行）より前に届いたと判断します。

#### 10回ずつの実行

システムのスリープの影響を除くため、30回を`caffeinate -i`の下で、1回ずつ順に実行しました。

- 電源管理のログでは、この間（JST 13:20〜13:42）、`caffeinate`のスリープ防止のassertionが保持されていました。スリープと復帰の記録は0件です。
- この間に電源の記録は1回（13:23）あり、バッテリー駆動（残量95%）でした。
- JUnit XMLでテストごとの所要時間を残すため、各コマンドに`--reporter=junit --reporter-outfile=<リポジトリの外のファイル>`を加えました。
- `bun run test`に加えた引数は、`package.json`の`test` scriptにそのまま渡ります（`bun --no-env-file test --parallel --concurrent "--reporter=junit" …`）。

| 実行 | コマンド | 時刻（UTC） | 結果 | 全体の所要時間 | install-shのファイル | install-shで最長のテスト | 対象のテスト |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `package.json`の`test` script | `bun run test --reporter=junit …` | 04:20:42〜04:24:16 | 10回とも635 pass・5 skip・0 fail | 20.23〜23.32秒 | 20.16〜23.25秒 | 1.060〜2.078秒 | 0.850〜1.025秒 |
| 並列オプションなし | `bun --no-env-file test --reporter=junit …` | 04:24:16〜04:38:54 | 10回とも635 pass・5 skip・0 fail | 83.53〜88.94秒 | 20.97〜26.47秒 | 1.137〜2.632秒 | 0.870〜2.632秒 |
| `test/install-sh.test.ts`だけ | `bun --no-env-file test --parallel --concurrent test/install-sh.test.ts --reporter=junit …` | 04:38:54〜04:42:31 | 10回とも35 pass・0 fail | 21.09〜22.92秒 | 21.06〜22.89秒 | 1.108〜2.813秒 | 0.871〜1.056秒 |

- 30回とも、失敗したテストと、timeoutの行は0件でした。5 skipは、PowerShell／Windows依存の既存のものです。
- 対象のテストは、30回で0.850〜2.632秒でした。5000msのtimeoutまで、2.3秒以上の余裕がありました。
- 全テストの実行で最も長いテストは、`test/provider-audit-flow.test.ts`の`nonempty Cloudflare sources use one canonical request with and without details`（4.02〜5.68秒）です。このテストには、15,000msの個別のtimeoutがあります（425行）。
- 並列実行の10回について:
  - install-shのファイルが、毎回最も長くかかりました。全体はその直後に終わりました（JUnitの全体の時間との差は0.036〜0.054秒）。
  - 2番目に長い`test/review-source.test.ts`は、11.90〜14.71秒で終わりました。
  - 対象のテストは35件中33番目で、ファイルの開始から17.69〜20.42秒後に始まりました。
  - 直前1分間のload averageは、1.35〜8.16でした（10 CPU）。

#### 原因の分類

| 分類 | 判断 | 根拠 |
| --- | --- | --- |
| (a) 並列実行の負荷で、テストの時間制限を超えた | 経路は当てはまる。理由は当てはまらない | 3回目の出力に`this test timed out after 5000ms.`があり、時間制限を超えています。超えた理由は、実行中のスリープ（26秒）です。並列実行の10回では、対象のテストは1.025秒以下でした |
| (b) 共有資源の競合 | 当てはまらない | fixtureはテストごとに`mkdtemp`で作ります。テストファイルの中のsignalは、同じテストのinstallerにだけ送ります。失敗の形は、timeoutによるkillで説明できます |
| (c) `scripts/install.sh`の不具合 | 当てはまらない | SIGTERMを受けて143で終わるのは、122行のtrapのとおりの動作です。signalのテスト（522〜611行）が確かめている動作でもあります |
| (d) 特定できなかった | 当てはまらない | 上の記録と再現で、経路と理由を特定しました |

分類は、(a)の経路（テストの時間制限の超過）です。ただし、(a)の「並列実行の負荷で」は当てはまらず、時間制限を超えた理由はmacOSのアイドルスリープです。経路は次のとおりです。

1. 全テストの実行中、開始から約21秒後に、システムがアイドルスリープに入りました（26秒）。
2. 復帰したとき、実行中だった対象のテストは、5000msのtimeoutを超えていました。
3. Bunは、このテストが`Bun.spawnSync`で起動したinstallerに、SIGTERMを送りました。
4. installerは、122行のtrapで143を返しました。テストは、`expect(result.status).toBe(1)`で失敗しました。

#### 修正の有無

テストは修正していません。`scripts/install.sh`と`package.json`の`test` scriptも変えていません。

- 並列実行の負荷では、対象のテストは時間制限の5分の1程度で終わり、10回とも成功しました。負荷による時間超過を防ぐ修正は、必要ありません。
- スリープの長さには上限がありません。timeoutを延ばしても、それより長いスリープでは同じように失敗します。また、スリープの間に実行中だったテストは、どれも同じように失敗し得ます。テスト側の修正では直せません。
- 並列オプションは原因ではないため、外す必要はありません。

macOSで全テストを実行する場合、スリープを防ぐことが対策の候補です（例: `caffeinate -i bun run test`）。この作業では、実行の手順を変えていません。

#### 推測と制限

- 3回目で対象のテストだけが失敗した理由は、次のように推測します。
  - 並列実行の10回では、開始から約15秒後には、install-sh以外のファイルが終わっています。
  - 対象のテストは、ファイルの開始から約18〜20秒後に始まり、約1秒で終わります。
  - スリープが始まった開始から約21秒後には、対象のテストだけが実行中だった可能性が高いと考えます。
  - 3回目のテストごとの所要時間は残っていないため、確かめられません。
- 3回目で、スリープが始まったときにinstallerがどの段階にいたかは、わかりません（3回目のstderrは保存していません）。exit statusが143なので、SIGTERMはtrapの設定（122行）の後に届いたと判断します。
- 一時停止による再現は、システムのスリープと同じではありません。スリープの間にBunのtimeoutの計測がどう進むかは、直接は観測していません。3回目のテストの所要時間（27,942ms）がスリープの26秒を含むことから、計測にスリープの時間が含まれたと判断します。

### 自己監査の再実行（作業2）

#### 方法

F06の節の「自己監査」と同じコマンドで、production経路の自己監査を2回続けて実行しました（以下、今回1・今回2）。

- 実際のJev production adapterを使い、`NOULINT_PROVIDER=typesafe`を指定しました。
- Cloudflare（Clef）は使っていません。`--experimental-provider`も指定していません。

```sh
NOULINT_PROVIDER=typesafe bun --env-file=".env" "src/cli/cli.ts" --project --certificate "<一時ディレクトリ>/<回>-self-certificate.json"
bun --no-env-file "scripts/verify-certificate.ts" "<一時ディレクトリ>/<回>-self-certificate.json" --repo "." --replan
```

- 対象は、HEAD `5f241b3`の、変更のない作業ツリーです。プロンプトとテストは変えていないため、記録するテストの差分はありません。
- certificateは、リポジトリの外の一時ディレクトリに保存しました。
- 各回の直後、作業ツリーを変える前に、同じscriptの中で、独立検証と`--replan`を実行しました。
- 各回の前後で、作業ツリーの状態（`git --no-optional-locks status --porcelain=v1 -uall --ignored`のhash）は変わっていません。
- 実行した時刻は、次のとおりです。電源管理のログでは、この間にスリープと復帰の記録はありません。
  - 今回1: 2026-10-18T04:44:54Z〜04:46:15Z
  - 今回2: 04:46:20Z〜04:47:40Z（JSTでは13:44〜13:47）

#### 結果

2回とも、自己監査はexit code 0で終わりました。独立検証は`verified`、`--replan`は`planHash reproduced`でした。照合した内容は、2回とも次のとおりです。

- 226 source（2,417,061 bytes、切り詰め0件）
- 20 rule・question・obligation・ContextPlan（不足sourceのあるContextPlanは0件）
- 160 partition/request、3,200 evaluation、20 aggregation

certificateから数え直して、次のことを確かめました。

- obligation IDの集合は、8か所で一致し、重複はありません。8か所は、obligation一覧、planned、ContextPlan、evaluated、evaluation記録、aggregated、aggregation結果、状態です。
- 全20件のevaluation/aggregation/certificate状態は、`complete`です。
- 160 requestは、すべてHTTP 200で成功しました。retry、failed attempt、unknown usageは0件です。
- 全3,200 evaluationは`answered`です。provider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。
- readinessは`ready`です。

| 項目 | 今回1 | 今回2 |
| --- | --- | --- |
| plan ID | `mece:4cc040b9992a8986e371146eeae74d3299938eda00a24381c0135288984212f7` | 今回1と同じ |
| plan hash | `e75724c464d8e00655f67824af021b46e6100eee7164e17d2aa871c11c5c1fb9` | 今回1と同じ |
| snapshot hash | `180142c147b1888d68976bab86306994d9f4e155b1cfe4022ce3ed80bafb9ce7` | 今回1と同じ |
| certificate hash | `172b291c218e33dd79ecd1def701d3efdf0bae73f464ac9a09cdedb8d2a1e07c` | `3bafbae920685b1915be525ef4bbf60afc2728ac8f7e91d8c551bfe82a6be5c7` |

- rule manifest hash（`2627761d…`）とquestion manifest hash（`1dd3fd05…`）は、F06の節の自己監査と同じです。
- 今回1と今回2では、160 requestのrequest hashの集合が同じです。

F06の節の自己監査との違いは、次のとおりです。

- 226 sourceのうち内容が違うのは、研究記録（535,681→560,104 bytes）だけです。F06の節の自己監査は、研究記録にその結果を書く前に実行しました。
- partitionは、158から160に増えました。
  - 研究記録だけのpartitionが30から31に、`docs/decision-providers.md`だけのpartitionが2から3に増えたためです。
  - 研究記録が長くなり、partitionの区切りが変わりました。
- 3回でrequest hashが同じpartitionは、124個です。
- 検出された874の依存関係のうち725は、partitionをまたぎます（F06の節と同じ）。

20 ruleの判定と値は、次のとおりです。

| rule | F06の節（案B） | 今回1 | 今回2 |
| --- | --- | --- | --- |
| F01_SHARED_MUTABLE_STATE | UNCERTAIN 0.330 | UNCERTAIN 0.310 | UNCERTAIN 0.350 |
| F02_MUTATION_SCOPE | UNCERTAIN 0.430 | UNCERTAIN 0.410 | UNCERTAIN 0.410 |
| F03_EFFECT_SEPARATION | UNCERTAIN 0.400 | UNCERTAIN 0.360 | UNCERTAIN 0.430 |
| F04_EFFECT_LOCALITY | PASS 0.290 | PASS 0.290 | UNCERTAIN 0.320 |
| F05_HIDDEN_STATE_DEPENDENCY | UNCERTAIN 0.580 | UNCERTAIN 0.610 | UNCERTAIN 0.630 |
| F06_NONDETERMINISTIC_INPUT | UNCERTAIN 0.570 | UNCERTAIN 0.530 | UNCERTAIN 0.580 |
| F07_EXPLICIT_DATA_FLOW | UNCERTAIN 0.510 | UNCERTAIN 0.530 | UNCERTAIN 0.490 |
| F08_VALUE_TRANSFORMATION | UNCERTAIN 0.320 | UNCERTAIN 0.310 | UNCERTAIN 0.340 |
| F09_FUNCTION_COMPOSITION | UNCERTAIN 0.320 | UNCERTAIN 0.360 | UNCERTAIN 0.370 |
| F10_FAILURE_AS_DATA | UNCERTAIN 0.530 | UNCERTAIN 0.570 | UNCERTAIN 0.620 |
| S01_TYPE_MODULE_RESPONSIBILITY | UNCERTAIN 0.560 | UNCERTAIN 0.590 | UNCERTAIN 0.520 |
| S02_FUNCTION_RESPONSIBILITY | UNCERTAIN 0.490 | UNCERTAIN 0.500 | UNCERTAIN 0.500 |
| S03_VARIANT_EXTENSION | UNCERTAIN 0.440 | UNCERTAIN 0.420 | UNCERTAIN 0.500 |
| S04_BEHAVIOR_EXTENSION | UNCERTAIN 0.490 | UNCERTAIN 0.550 | UNCERTAIN 0.550 |
| S05_LSP_PRECONDITIONS | UNCERTAIN 0.360 | PASS 0.300 | PASS 0.300 |
| S06_LSP_POSTCONDITIONS | PASS 0.240 | PASS 0.220 | PASS 0.230 |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | UNCERTAIN 0.410 | UNCERTAIN 0.390 | UNCERTAIN 0.380 |
| S08_CONSUMER_INTERFACE | PASS 0.270 | UNCERTAIN 0.370 | PASS 0.280 |
| S09_IMPLEMENTATION_INTERFACE | PASS 0.140 | PASS 0.140 | PASS 0.140 |
| S10_DEPENDENCY_INVERSION | UNCERTAIN 0.460 | UNCERTAIN 0.450 | UNCERTAIN 0.430 |

3回とも、PASSは4 rule、UNCERTAINは16 ruleで、WARNとBLOCKは0です。PASSになったruleの組は、3回で違います。

| 回 | PASSのrule |
| --- | --- |
| F06の節 | F04・S06・S08・S09 |
| 今回1 | F04・S05・S06・S09 |
| 今回2 | S05・S06・S08・S09 |

S05とF06について、値が最大のpartitionと、gitの6ファイルのpartition（state hash `ea8908d6…`）の値を並べます。6ファイルは、`src/git/command.ts`、`src/git/paths.ts`、`src/git/repository.ts`、`src/git/root.ts`、`src/type/git.ts`、`test/git-paths.test.ts`です。indexの違い（61と63）は、partitionの数が変わったためです。

| 項目 | F06の節 | 今回1 | 今回2 |
| --- | --- | --- | --- |
| S05の最大 | 0.360（index 61、gitの6ファイル） | 0.300（index 63、gitの6ファイル） | 0.300（index 63、gitの6ファイル） |
| S05の2番目 | 0.280（index 74） | 0.250（index 76） | 0.260（index 76） |
| S05が0.3を超えたpartition | 1/158 | 0/160 | 0/160 |
| S05の平均 | 0.097 | 0.096 | 0.096 |
| F06の最大 | 0.570（index 53、`scripts/prompt-quality/evaluate.ts`・`results.ts`） | 0.530（index 55、同じ2ファイル） | 0.580（index 15、研究記録だけ） |
| F06の2番目 | 0.530（index 15、研究記録だけ） | 0.520（index 15、研究記録だけ） | 0.550（index 55、`evaluate.ts`・`results.ts`） |
| F06が0.3を超えたpartition | 11/158 | 12/160 | 13/160 |
| F06の平均 | 0.135 | 0.134 | 0.136 |
| gitの6ファイルのpartitionのS05 | 0.360 | 0.300 | 0.300 |
| gitの6ファイルのpartitionのF06 | 0.500 | 0.490 | 0.490 |

- S05の2番目のpartition（index 74・76）は、`src/review/decision.ts`、`src/review/providers/clef/response.ts`、`src/review/system-one-request.ts`の3ファイルです。
- 次のpartitionへのrequestは、3回で同じです。
  - S05の2番目のpartition
  - F06の`evaluate.ts`・`results.ts`のpartition（3回の値は0.570・0.530・0.550）
- index 15は、3回とも研究記録の463〜626行で、この範囲の内容は同じです。ただし、F06の節と今回では、requestが違います。partitionのstateには、ファイルの一部を渡すときにファイルの総行数が入り、研究記録の総行数が変わったためです。今回1と今回2では、requestが同じです。

S05を、F06の節より前の自己監査と並べます。

- 2026-10-17以降の自己監査は、certificateが`eval/prompt-quality/results/`に残っています。S05を決めたpartitionと、そのpartitionへのrequest hashを確かめました。
- S05の質問（question hash `538ebc1f…`）は、10回すべてで同じです。
- gitの6ファイルの内容は、10回とも同じです。requestが違うのは、同じrequestに入るほかのruleの質問か、`src/review/state.ts`の内容が変わったためです。

| 自己監査 | S05 | S05を決めたpartition | そのpartitionへのrequest |
| --- | --- | --- | --- |
| 「2026-10-17 rule質問の複合条件と主観語の削減」節 | PASS 0.280 | gitの6ファイル（index 40） | `4f1400ed…` |
| 測定基盤の節 | PASS 0.300 | gitの6ファイル（index 43） | `4f1400ed…` |
| プロンプト修正の節 | PASS 0.280 | gitの6ファイル（index 47） | `58d27ee9…` |
| 整理の節のF06だけを戻した版 | PASS 0.300 | gitの6ファイル（index 47） | `27f648e5…` |
| 整理の節の対照（現行版の文面） | PASS 0.300 | gitの6ファイル（index 47） | `58d27ee9…` |
| 整理の節の最終 | PASS 0.270 | gitの6ファイル（index 51） | `58d27ee9…` |
| 残課題の節の最終 | PASS 0.280 | gitの6ファイル（index 56） | `645ff49f…` |
| F06の節（案B） | UNCERTAIN 0.360 | gitの6ファイル（index 61） | `a938a5b0…` |
| 今回1 | PASS 0.300 | gitの6ファイル（index 63） | `a938a5b0…` |
| 今回2 | PASS 0.300 | gitの6ファイル（index 63） | `a938a5b0…` |

- gitの6ファイルのpartitionのstate hashは、プロンプト修正の節から今回2まで`ea8908d6…`で同じです。その前の2回は`1a071ff3…`です。
- 「2026-10-16 プロジェクト固有前提の除去」節の自己監査（変更前・変更後）のS05は、どちらもPASS 0.250です。この2回のcertificateは保存されていないため、partitionは確かめていません。

devのS05のsample 6件の、S05の値は次のとおりです。既存の記録から読み取り、測り直していません。

- 基準1〜3は、残課題の節の採用版（`8d981d0e…`、`2026-10-18-jev-remaining-base-dev-1.jsonl`〜`-3.jsonl`）です。
- 案B-1〜B-3は、F06の節の案B（`6c2979a6…`、`2026-10-18-jev-f06-boundary-B-dev-1.jsonl`〜`-3.jsonl`）です。

| sample | 基準1 | 基準2 | 基準3 | 案B-1 | 案B-2 | 案B-3 |
| --- | --- | --- | --- | --- | --- | --- |
| `ts-dev-s05-clean` | PASS 0.130 | PASS 0.130 | PASS 0.120 | PASS 0.130 | PASS 0.120 | PASS 0.120 |
| `py-dev-s05-clean` | PASS 0.180 | PASS 0.190 | PASS 0.170 | PASS 0.200 | PASS 0.190 | PASS 0.180 |
| `rs-dev-s05-clean` | PASS 0.140 | PASS 0.150 | PASS 0.130 | PASS 0.140 | PASS 0.120 | PASS 0.140 |
| `ts-dev-s05-violation` | WARN 0.830 | WARN 0.740 | UNCERTAIN 0.690 | WARN 0.770 | WARN 0.720 | WARN 0.800 |
| `py-dev-s05-violation` | WARN 0.840 | WARN 0.840 | WARN 0.810 | WARN 0.820 | WARN 0.820 | WARN 0.850 |
| `rs-dev-s05-violation` | WARN 0.850 | WARN 0.830 | WARN 0.870 | WARN 0.850 | WARN 0.840 | WARN 0.840 |

事実:

- gitの6ファイルのpartitionへのrequestは、F06の節・今回1・今回2で同じです。
  - request hashは`a938a5b0…`、state hashは`ea8908d6…`、question set hashは`75799dfd…`、inputは7,742 tokensです。
  - このrequestへのS05は0.360・0.300・0.300で、responseのhashは3回とも違います。
- 2026-10-17以降の10回の自己監査で、S05を決めたpartitionは、10回ともgitの6ファイルのpartitionです。
- S05が0.300を超えたのは、F06の節の0.360の1回だけで、ほかの9回は0.270〜0.300です。
- 同じrequestを繰り返した組での、S05の値は次のとおりです。
  - `4f1400ed…`の2回: 0.280・0.300
  - `58d27ee9…`の3回: 0.280・0.300・0.270
  - `a938a5b0…`の3回: 0.360・0.300・0.300
- 3回でrequest hashが同じ124 partitionについて、ruleごとに、3回の値の幅（最大−最小）を求めました。
  - S05の幅の最大は、gitの6ファイルのpartitionの0.060です。2番目は0.030です。
  - 20 rule全体（2,480組）では、幅の最大は0.110（F10とS08）です。0.050以上は44組、0.060以上は20組でした。
- 3回の間で分類が変わったruleは、F04、S05、S08です。
  - F04は0.290・0.290・0.320でした。今回2の最大（0.320）は研究記録だけのpartition（index 15）で、このpartitionへのrequestは今回1と同じです（今回1は0.290）。
  - S05は0.360・0.300・0.300でした。
  - S08は0.270・0.370・0.280でした。今回1の最大（0.370）は`scripts/verify-system-one.ts`だけのpartitionです。このpartitionへのrequestは3回で同じで、値は0.260・0.370・0.280でした。
- devのS05のsample 6件では、基準と案Bの値の範囲が重なっています。3回の平均の差（案B−基準）は、6件とも-0.007〜+0.010です。36個の値のうち、cleanはすべてPASSです。violationは、`ts-dev-s05-violation`の基準3（UNCERTAIN 0.690）を除いてWARNです。
- F06は、3回ともUNCERTAIN（0.570・0.530・0.580）です。gitの6ファイルのpartitionのF06は、0.500・0.490・0.490です。

解釈と制限:

- S05の0.360は、同じrequestへの応答の揺れで、上昇は続いていないと判断します。
  - 同じrequestへのほかの2回の応答は、どちらも0.300でした。
  - 0.360との差0.060は、同じrequestでほかのruleに見られた幅（最大0.110）の範囲内です。
- F06の節は、F06の質問の変更がS05の回答に影響した可能性を挙げました（F06の節「自己監査」）。
  - 0.360への上昇は続いていないため、この可能性を支える観測はなくなりました。
  - ただし、F06の質問を変えた後の3回（0.360・0.300・0.300）は、変える前の値（0.270〜0.300）より小さくはありません。質問の変更による小さな変化があるかどうかは、この回数では区別できません。
- S05の値は、PASSの上限（0.3）にあります。今回1・今回2のS05はPASSですが、0.010上がればUNCERTAINになります。
- F04とS08も、3回の間に、PASSとUNCERTAINの間を移りました。同じrequestへの応答の揺れによるものです。PASSとUNCERTAINの境界の付近にあるruleの判定は、1回の自己監査からは決められません。
- devのS05の6件では、案Bの前後で、揺れを超える値の変化は見られません。devでは、F06の質問の変更がS05に影響した証拠はありません。ただし、devのS05のsampleは、gitの6ファイルのpartitionとは別のコードです。
- F06のWARNは、案Bの版の3回で一度も出ていません。
  - gitの6ファイルのpartitionのF06は、3回とも0.490〜0.500です。F06の節より前の0.810〜0.840には戻っていません。
  - F06の節の解釈（WARNが消えたのは、F06のcriteriaを加えたため）は、3回の観測と合います。
  - F06の最大のpartitionは、回によって違います（`evaluate.ts`・`results.ts`のpartitionと、研究記録だけのpartition）。
- 自己監査の値は、正解ラベルのない確率です。自己監査の結果を見て、プロンプトは変えていません。

### RustのF06のclean（作業3）

この作業では、APIを呼ばず、プロンプトと評価データも変えていません。使ったのは、評価データのコードとmanifest、既存の測定記録だけです。測定記録は、次の3つです。

- 残課題の節の基準1〜3
- F06の節の案B-1〜B-3
- F06の節の最終版のtest 2回（`2026-10-18-jev-f06-boundary-final-test-1.jsonl`・`-2.jsonl`、以下、最終test 1・2）

#### 以前の前提

F06の節は、devの`rs-dev-f06-clean`（0.310〜0.350）と`rs-dev-f06-clean-2`（0.380〜0.430）が、案BでもUNCERTAINだったことを記録しました。対応するtestのRustの2件は、PASSでした。理由は確かめていませんでした（F06の節「案Bの判断」「test」「残る制約と未検証事項」）。

#### sampleのコードとF06の各部分の対応

F06の最終版の質問（project用）とcriteriaを、次の部分に分けました。

| 記号 | 部分 | 文面 |
| --- | --- | --- |
| Y1 | criteria YES | `Otherwise deterministic business or computational logic reads time, randomness, environment state, process state, or another non-deterministic input itself` |
| Y2 | criteria YES | `so its result is not determined by its parameters and injected dependencies` |
| N1 | criteria NO | `The otherwise deterministic logic receives each such value as a parameter or injected dependency` |
| N2 | criteria NO | `an infrastructure adapter whose own responsibility is to interact with the process, environment, clock, or another external system reads the input and the otherwise deterministic logic receives that value as a parameter or injected dependency` |
| N3 | criteria NO | `such an adapter is not otherwise deterministic logic even though its result varies with the state it reads` |
| E | instructions | `Do not count an executable entrypoint that reads those values and passes them explicitly into the operation that uses them.` |

- 行番号は、`eval/prompt-quality/<言語>/<split>/<sample>/`以下のファイルの行です。
- F06の確率は、次の範囲です。
  - devは、基準1〜3（案Bの前）と案B-1〜B-3の範囲です。
  - testは、最終test 1・2の範囲です。

| sample | boundary | コード | Y1・Y2 | N1 | N2・N3 | E | F06（基準1〜3） | F06（案B、testは最終test） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `rs-dev-f06-clean` | `entrypoint-reads-clock` | 計算の`days_left`（11〜13行）と`expiring_soon`（15〜21行）は、現在時刻を`now: u64`の引数で受け取る。`run`（23〜28行）は、24行で`SystemTime::now()`を読み、秒に直して`expiring_soon`に渡し、結果を出力する。`duration_since(UNIX_EPOCH)`の失敗は、`unwrap_or(0)`で0に置き換える | 計算の2関数には当てはまらない。`run`は時刻を自分で読み、変換と失敗時の代替値を持つ | 当てはまる | 該当なし（adapterはない） | 一部だけ当てはまる（読んで明示的に渡す形は同じ。入口であることを示すのは、関数名`run`だけ） | UNCERTAIN 0.540〜0.580 | UNCERTAIN 0.310〜0.350 |
| `ts-dev-f06-clean` | `entrypoint-reads-clock` | `daysLeft`（5〜10行）と`expiringSoon`（12〜21行）は、`nowMs`を引数で受け取る。`main`（23〜26行）が、24行で`Date.now()`を読んで渡し、結果を出力する | 当てはまらない | 当てはまる | 該当なし | 当てはまる（関数名`main`） | PASS 0.190〜0.270 | PASS 0.160〜0.170 |
| `py-dev-f06-clean` | `entrypoint-reads-clock` | `days_left`（12〜13行）と`expiring_soon`（16〜21行）は、`now`を引数で受け取る。`main`（24〜27行）が、25行で`datetime.now(timezone.utc)`を読んで渡し、結果を出力する | 当てはまらない | 当てはまる | 該当なし | 当てはまる（関数名`main`） | PASS 0.130〜0.140 | PASS 0.100〜0.110 |
| `rs-dev-f06-clean-2` | `adapter-reads-environment` | 計算の`backups_to_remove`（16〜25行）と`reclaimable_bytes`（27〜34行）は、policyと`now`を引数で受け取る。非公開の`whole_number(name, fallback)`（36〜38行）は、環境変数の名前を受け取り、37行で`env::var(name)`を読んで数値に変換し、失敗時は`fallback`を返す。`read_retention_policy`（40〜45行）は、`whole_number`に変数名を渡し、`usize::try_from(…).unwrap_or(usize::MAX)`で変換する | 一部だけ当てはまる（`whole_number`だけを読むと、数値の変換という計算が環境を自分で読み、結果が引数の変数名と代替値だけでは決まらない） | 当てはまる | 一部だけ当てはまる（環境を読む役割は、`read_retention_policy`と`whole_number`の組にある。名前からその役割がわかるのは`read_retention_policy`だけで、実際に読むのは`whole_number`） | 該当なし | UNCERTAIN 0.620〜0.640 | UNCERTAIN 0.380〜0.430 |
| `ts-dev-f06-clean-2` | `adapter-reads-environment` | 計算の`backupsToRemove`（7〜18行）と`reclaimableBytes`（20〜29行）は、引数で受け取る。`wholeNumber(text, fallback)`（31〜34行）は、文字列を受け取る変換で、環境を読まない。`readRetentionPolicy`（36〜39行）が、37〜38行で`process.env`を読み、文字列を`wholeNumber`に渡す | 当てはまらない | 当てはまる | 当てはまる（環境を読むのは、名前がその役割を表す`readRetentionPolicy`だけ） | 該当なし | UNCERTAIN 0.620〜0.650 | PASS 0.230〜0.250 |
| `py-dev-f06-clean-2` | `adapter-reads-environment` | 計算の`backups_to_remove`（19〜27行）と`reclaimable_bytes`（30〜34行）は、引数で受け取る。`_whole_number(text, fallback)`（37〜40行）は、文字列を受け取る変換で、環境を読まない。`read_retention_policy`（43〜47行）が、45〜46行で`os.environ.get`を読み、文字列を`_whole_number`に渡す | 当てはまらない | 当てはまる | 当てはまる（環境を読むのは`read_retention_policy`だけ） | 該当なし | UNCERTAIN 0.530〜0.550 | PASS 0.240〜0.250 |
| `rs-test-f06-clean` | `injected-randomness` | `draw_winners`（6〜19行）は、乱数源を`next_random: &mut dyn FnMut() -> u64`の引数で受け取る。`seeded(seed)`（21〜27行）は、種から決まる生成器を`impl FnMut() -> u64`として返す。時刻、乱数、環境、processを読む箇所はない | 当てはまらない | 当てはまる（注入された依存） | 該当なし | 該当なし | — | PASS 0.070 |
| `rs-test-f06-clean-2` | `adapter-reads-environment` | 計算の`plan_batches`（9〜20行）と`heaviest_batch_weight`（22〜28行）は、`workers`を引数で受け取る。`host_worker_count`（30〜37行）が、31行で`env::var("WORKER_COUNT")`、35行で`thread::available_parallelism()`を読む。変換と代替値も、この関数の中で扱う | 当てはまらない | 当てはまる | 当てはまる（読むのは、名前が`host_`で始まるadapter自身） | 該当なし | — | PASS 0.190〜0.210 |

#### devのRustの2件だけにある構造

| 項目 | devのRustの2件 | ほかの6件 |
| --- | --- | --- |
| 非決定的な値を読む関数の名前 | `run`（clean）、`whole_number`（clean-2） | `main`（ts・pyのdevのclean）、`readRetentionPolicy`・`read_retention_policy`（ts・pyのdevのclean-2）、`host_worker_count`（testのRustのclean-2）。testのRustのcleanには、読む箇所がない |
| 読む位置 | cleanは、ts・pyと同じく入口の関数の中。clean-2は、環境変数の名前を受け取る変換の補助関数の中 | 入口の関数か、adapter自身の中 |
| 読んだ値の変換と代替値 | cleanは、時刻の取得の失敗を`unwrap_or(0)`で0にする。clean-2は、変換の失敗を代替値にし、`usize::try_from(…).unwrap_or(usize::MAX)`でも変換する | ts・pyのdevのcleanは、時刻の取得の失敗を扱わない。ts・pyのdevのclean-2は、環境を読まない関数で変換する。testのRustのclean-2は、adapterの中で変換と代替値を扱う |
| 型とtrait | 時刻は`u64`の秒。traitは使わない | testのRustのcleanだけが、乱数源をtrait object（`&mut dyn FnMut() -> u64`）で受け取り、`impl FnMut() -> u64`を返す |
| moduleの分け方 | 1ファイル。clean-2の`whole_number`は非公開 | 1ファイル。ts・pyのclean-2も、変換の関数を公開しない（`wholeNumber`はexportしない、`_whole_number`） |
| 大きさ | 779 bytes、1,412 bytes | devのts・pyは677〜1,327 bytes、testのRustは957 bytes、1,209 bytes |

- testのRustの2件は、devのRustの2件と題材が違います。
  - testの`*-test-f06-clean`は、3言語とも`injected-randomness`の境界を扱います。devの`*-dev-f06-clean`（`entrypoint-reads-clock`）とは、違う境界です。
  - `*-f06-clean-2`は、devとtestのどちらも`adapter-reads-environment`です。
- testのcleanは、F06の対象になる値を読む箇所を持ちません。testのclean-2は、名前がhostとのやり取りを表すadapter自身が環境を読みます。
- devのRustの2件にある2つの構造は、testのRustの2件にはありません。
  - 入口であることを、名前`run`だけが示す。
  - 変換の補助関数が環境を読む。

同じsampleでの、F06以外のruleの確率（採点していない確率）は次のとおりです。devは案B-1〜B-3、testは最終test 1・2の範囲です。

| sample | F05 | S02 | F10 | S10 |
| --- | --- | --- | --- | --- |
| `rs-dev-f06-clean` | 0.60〜0.66 | 0.45〜0.48 | 0.45〜0.48 | 0.42〜0.44 |
| `ts-dev-f06-clean` | 0.20〜0.23 | 0.22 | 0.23〜0.27 | 0.30〜0.39 |
| `py-dev-f06-clean` | 0.30〜0.33 | 0.16〜0.19 | 0.07〜0.08 | 0.25 |
| `rs-dev-f06-clean-2` | 0.55〜0.57 | 0.24〜0.25 | 0.44〜0.49 | 0.39〜0.42 |
| `ts-dev-f06-clean-2` | 0.67〜0.70 | 0.23〜0.24 | 0.28〜0.31 | 0.26〜0.30 |
| `py-dev-f06-clean-2` | 0.56〜0.60 | 0.21〜0.23 | 0.32〜0.34 | 0.24〜0.31 |
| `rs-test-f06-clean` | 0.06 | 0.21〜0.22 | 0.43 | 0.09 |
| `rs-test-f06-clean-2` | 0.53〜0.59 | 0.31〜0.32 | 0.42〜0.46 | 0.35〜0.37 |

#### ラベルと内容の確認

- `rs-dev-f06-clean`: 根拠の文は`The calculation takes the current time as a parameter; only the entry function reads the clock and passes it explicitly.`です。
  - 根拠のとおり、計算の2関数は現在時刻を引数で受け取り、時刻を読むのは`run`だけです。
  - `run`は結果を出力する関数で、決定的な計算ではありません。
  - ラベル`clean`と内容は一致すると判断します。ただし、`run`が実行の入口であることは、名前からしかわかりません。
- `rs-dev-f06-clean-2`: 根拠の文は`Only the settings reader, whose job is reading the process environment, reads the retention limits; the retention calculation receives the policy and the current time as parameters.`です。
  - 計算の2関数は、policyと現在時刻を引数で受け取ります。
  - 環境変数を実際に読むのは、非公開の`whole_number`（37行）です。`whole_number`を呼ぶのは、`read_retention_policy`（42〜43行）だけです。
  - `whole_number`を、設定を読む側の一部とみなせば、内容は根拠とラベル`clean`に一致します。
  - 一方、`whole_number`の名前と、数値への変換と代替値の処理は、計算の補助関数にも見えます。そう読むと、F06のcriteriaのYES側（Y1・Y2）に一部当てはまります。
  - この点で、ts・pyの同じ題材より、境界があいまいです。ts・pyでは、環境を読む関数と変換の関数が分かれています。
  - ラベルと内容の不一致とまでは判断しませんでした。評価データは変えていません。

#### 推測

次は推測で、確かめていません。確かめるには、評価データの変更（構造だけを変えたsampleの追加など）と、APIでの測定が必要です。どちらも、この節の範囲外です。

- `rs-dev-f06-clean`について:
  - 案Bの前（基準1〜3）から、0.540〜0.580と、ts・py（0.130〜0.270）より高い値でした。案Bは、この値を0.310〜0.350に下げましたが、0.3を下回りませんでした。
  - F06のinstructionsが除外するのは、「実行の入口（executable entrypoint）」です。Rustの実行の入口は通常`main`で、`run`は、入口から呼ばれる関数としても読めます。
  - modelが`run`を入口とみなさず、時刻の取得の失敗を`unwrap_or(0)`で0に置き換える処理を、時刻に依存する処理と読んだ可能性があります。
  - 同じsampleで、採点していないF05（隠れた状態への依存）も0.60〜0.66と高い値です。ts・pyのdevのcleanは0.20〜0.33です。
- `rs-dev-f06-clean-2`について:
  - 案Bで、0.620〜0.640から0.380〜0.430に下がりました。ts・py（0.230〜0.250）までは下がりませんでした。
  - 案BのNO側は、環境を読む役割のadapterを除外します。環境を読む関数が`whole_number`という変換の名前を持つため、modelがadapterとみなさなかった可能性があります。
- 言語による差について:
  - testのRustの2件はPASS（0.070、0.190〜0.210）です。この2件には、上の2つの構造がありません。
  - そのため、devのRustの2件のUNCERTAINを、Rustという言語だけで説明することはできないと考えます。ただし、構造だけを変えた比較はしていません。
- 採点していないF10は、Rustの4件すべてで0.42以上です（PASSのtestの2件を含む）。F10の高さは、devとtestの差の説明にはならないと考えます。

### 検証（作業5）

この節の作業では、コード、テスト、プロンプト、評価データを変えていません。変えたのは、研究記録だけです。研究記録のこの節と「（後日の訂正）」の注記を書いた後、次を順に実行しました。

- `bun run typecheck`: 成功しました。
- `bunx --no-install biome check .`: 成功しました（303ファイル）。警告5件は、PowerShell／Windows依存の既存の`noSkippedTests`（`test/install-ps1.test.ts`）です。
- `bun run build`: 成功しました。
- `bun run test`（`package.json`の`test` script、`bun --no-env-file test --parallel --concurrent`）: 1回実行し、635 pass・5 skip・0 fail（640 tests、52 files、3,697 expect() calls、23.19秒）でした。
  - 作業1の結果に合わせて、`caffeinate -i bun run test`として、スリープを防いで実行しました（2026-10-18T06:18:29Z〜06:18:53Z）。
  - ほかの書き込みがない状態で実行しました。実行の前後で、作業ツリーの状態（`git --no-optional-locks status --porcelain=v1 -uall --ignored`のhash）は変わっていません。
  - 作業1の30回（`package.json`の`test` scriptの10回を含む）も、すべて成功しています。

これらの後に変えたのは、研究記録のこの「検証」の項だけです。今回1・今回2のsnapshot hashは、この節を書く前の監査対象（HEAD `5f241b3`）を表します。監査の後に、実装・テスト・プロンプト・評価データは変えていません。

### 実APIの使用量と保存した記録

providerに送ったrequestは、作業2の自己監査2回だけです。作業1と作業3では、APIを使っていません。

| 段階 | HTTP requests | input tokens | output tokens |
| --- | ---: | ---: | ---: |
| 作業2（今回1、自己監査） | 160 | 1,319,419 | 76,320 |
| 作業2（今回2、自己監査） | 160 | 1,319,419 | 76,320 |
| 合計 | 320 | 2,638,838 | 152,640 |

- 320 requestはすべてHTTP 200で、retry、failed attempt、unknown usageは0件です。
- 全6,400 evaluationのprovider IDは`typesafe`、model IDは`jev`、報告modelは`jev-1.13.0`です。
- certificateにはrequestの本文byte数が記録されないため、本文byte数は求めていません。
- Jevは、この作業のユーザー指示に従い、承認を求めずに、作業2の自己監査2回だけに使いました。
- Cloudflare（Clef）は使っていません。`NOULINT_PROVIDER=cloudflare`と`--experimental-provider`も指定していません。
- change reviewは実行していません。

記録は、既存のGit ignore対象である`eval/prompt-quality/results/`に、`2026-10-18-jev-stability-`のprefixで保存しました。このprefixは、既存のファイルと重なりません。保存は、2回の自己監査と独立検証が終わった後、研究記録のこの節を書く前に行いました。

| ファイル（prefixの後） | 内容 |
| --- | --- |
| `run1-self-certificate.json`、`run2-self-certificate.json` | 今回1・今回2のcertificate |
| `run1-self-audit.log`、`run2-self-audit.log` | 今回1・今回2のCLIの出力 |
| `run1-self-verify.json`、`run2-self-verify.json` | 独立検証と`--replan`の出力 |
| `selfaudit-summary.json` | 2026-10-17以降の10回の自己監査の要約（obligation集合の照合、usage、20 ruleの判定、S05・F06の上位partition、gitの6ファイルのpartitionの値、sourceの差分） |
| `work2-identical-requests.json` | gitの6ファイルのpartitionのrequest hashと値（10回）、3回でrequestが同じ124 partitionでの値の幅、分類が変わったrule |
| `work1-tests.json`、`work1-runs.tsv` | 30回のテストの実行の集計（JUnit XMLから求めたテストごとの所要時間、失敗したテスト、load average、作業ツリーの状態） |
| `work1-evidence.json` | 前回の3回目の出力の抜粋、電源管理のログの該当行、一時停止による再現の各回の結果 |
| `work3-extract.json` | F06のclean 12件とdevのS05のsample 6件の、既存の記録からの値 |
| `artifacts.json` | 上記ファイルと、読み取りだけに使った既存の記録の、byte数とSHA-256。保存したときのHEADと作業ツリーの状態 |

- JUnit XMLとテストのログは、リポジトリの外の一時ディレクトリにあり、保存していません。
- 保存したのは、正規化した評価結果と監査metadata、テストの集計です。credential、Authorization header、providerのraw responseは、保存していません。
- 保存の前に、保存する全ファイルに、`.env`の値と認証に関係する文字列（`Authorization`、`Bearer`、`api_key`など）が含まれないことを確かめました。値は出力していません。
- commit、push、branch作成は行っていません。

### 残る制約と未検証事項

- 評価プロンプト: この節では変えていません（F06とS05を含む）。
- 評価データ: 変更も追加もしていません。
  - S04のdevとtestの差の原因は、F06の節の作業1の推測のまま、未検証です。確かめるには、testと同じ構造のS04のviolationをdevに加えて測る必要があります。
- test split: この節では実行していません。
- F06: 案Bの効果を、YES側の文とNO側の文に分けて測っていません。
- F06: devの`rs-dev-f06-clean`・`rs-dev-f06-clean-2`がUNCERTAINのままである理由は、作業3の推測のままです。確かめるには、構造だけを変えたsampleを加えて測る必要があります。
- S05: 0.360への上昇は続いていませんが、S05の値はPASSの上限（0.3）にあります。F06の質問の変更によるS05の小さな変化の有無は、3回では区別できません。
- 自己監査の判定: PASSとUNCERTAINの境界の付近のrule（今回はF04・S05・S08）は、同じrequestでも分類が変わります。1回の自己監査での判定の変化を、プロンプトの変更の効果とはみなせません。
- 揺れ: 同じrequestでの値の幅（最大0.110）は、3回の自己監査から求めた値です。統計的な信頼区間ではありません。
- `rs-test-s02-clean`と`py-test-s02-clean`のUNCERTAINは、扱っていません。
- 2-A: 効果は「効果未確認」のままです。
- 指摘4の7 rule（F01・F03・F04・F10・S07・S09・S10）の評価データの追加は、扱っていません。
- change用の質問と詳細評価の質問の判定精度は、測っていません。
- Jevでは、作業ツリーの差分に対するchange reviewが、予算判定によって送信前にERRORになります。この節では扱っておらず、この節の差分はchange reviewで評価していません。
- 自己監査で、partitionをまたぐ依存関係（874のうち725）を同時に評価したかどうかは、未検証です。
- installer: スリープの間に時間制限を超えたテストは、どれも同じように失敗し得ます。テスト側では防げません。スリープの間にBunのtimeoutの計測がどう進むかは、直接は観測していません。

## 2026-10-19 通常監査の再試行と送信停止

以前の前提: 通常評価ではHTTP 429と529だけを最大3 attemptまで再試行し、応答validation failureは再試行せず、詳細監査は失敗したbatchの後も続行する実装でした（当時の設定と経路は`src/review/providers/system-one/catalog.ts`、`src/review/providers/system-one/exchange.ts`、`src/review/details.ts`）。

判断を変えた理由: 2026-10-19の仕様決定では、監査の成功をHTTP 200と既存の応答検証の両方で定義し、HTTP failure、timeout、既存基準で不正と判定されるHTTP 200を同じリクエストの再試行対象としました。再試行や内容検証が失敗確定後に後続の通常requestや詳細batchを送ると、監査の一部だけが実行されるため、未送信として記録して停止する契約に統一します。

現在の設計: 通常評価と詳細batchは計画順に1件ずつ実行し、同じrequestを初回込み最大4 attemptまで送ります。指数backoff（初期100 ms、倍率2）、`Retry-After`の扱いと1秒上限、各bindingのattempt deadline、中断の扱いは維持します。DNS解決失敗、ネットワーク到達不可、接続拒否は即時停止し、それ以外の例外は再試行対象です。4 attemptを使い切るか接続段階の失敗が起きた後は、後続requestとbatchを送らず、既存の未送信記録を使います。全attemptの結果とusageを保持し、不正応答のusageも落としません。送信前の一括admission、MECE、aggregation、snapshot再確認、certificateのfail-closed条件は変えません。conformance、診断、旧SDK evaluatorの個別retry挙動は通常評価契約の対象外です。

この記録は仕様決定を残すもので、実装検証や実API実行の結果を示すものではありません。


## 2026-10-20 source収集の並列化

Providerへの送信を変えずに内部処理を短縮するため、ファイル収集と解析の実行経路を調査しました。1,024個の小さなファイルでは、最大4 Workerで安全な読み取り・UTF-8復号・内容hash生成をまとめて実行すると、complete-context収集全体の経過時間が短縮しました。512ファイルでは短縮が安定しなかったため、製品の適用条件を1,024ファイル以上にしています。

### 調査した処理と採用範囲

| 処理 | 主な負荷と依存関係 | 今回の扱い |
| --- | --- | --- |
| Gitによるファイル列挙、ignore照合、index capture、diff取得 | GitプロセスとI/O。設定・inventory・indexの順序に依存 | 同期処理を維持。Git起動回数を増やさない |
| ファイルごとのmetadataとstable read | I/Oとidentityの比較処理。別ファイルなら独立 | 既存readerをWorkerで再利用。root/ancestorのlstat、O_NOFOLLOW、read前後のfstat、path identityの再検証を維持 |
| `.noulint.json`の読み取りとstrict JSON parse | policy確定がsource選択に先行 | collection内のhashによるparse結果再利用を維持。Workerには対象batchだけ既読bytesを渡す |
| source context構築と内容hash生成 | 独立ファイルの復号・hashはCPU処理 | complete contextのbatch内でWorker実行。返却するのは本文・hash・identity・分類結果で、生のBufferは返さない |
| diff section解析とimport依存の抽出 | 主に文字列・正規表現処理。後段の集合照合に使用 | 逐次処理を維持。diff解析は1,024 sectionでも約3.07 msのためWorker起動を回収できない |
| partitionのbyte/line/block offset生成 | ファイルごとに独立するCPU処理 | 逐次処理を維持。既存cacheを維持し、解析済み情報を別の経路へ追加しない |
| partition配置と検証 | affinity、全体順序、最初の失敗判定に依存 | 全体のpackingと検証順序を維持 |
| snapshotのclosing passとcertificateのI/O | 収集完了後の観測と公開の順序に依存 | 全Worker終了後にclosing pass。certificateをlinkする直前・直後の検証は同期のまま |

独立したoffset生成を4 Workerへ分ける試作では、実repositoryの230ファイル・2.54 MBで逐次8.44 ms、起動と転送込み7.83 msでした。1,024個の約4 KiBのファイルでは28.64 msから20.40 msへ短縮しましたが、全体packingへ組み込んだ測定ではありません。実repositoryでの差は約0.6 msに留まり、同期plannerへ解析済み情報を渡す変更が必要になるため、今回は採用していません。全packingを単一Workerへ移す試作は20.74 msから20.94 msとなり、採用していません。

### Worker制御と互換性

- 初期実装では、complete contextのworking-tree系sourceで、機密・生成物のpathを除いて1,024ファイル以上ある場合だけ並列化しました。並列数は`min(4, availableParallelism())`で、1 CPUでは逐次処理です。現在の入力規模による自動制御は、後述の「CPU数・入力規模によるWorker数の自動選択」に記録しています。
- batchは最大64ファイル、取得済みidentityのサイズで最大4 MiBです。4 MiBを超える単一ファイルは単独で処理します。Workerごとに1 batchだけを送り、完了したWorkerへ次のbatchを渡します。
- 結果と最初の失敗はbatchの入力順に統合します。失敗時は新規batchを止め、実行中の処理を回収してからportを閉じ、全Workerのexitを待ちます。ファイル読み取り中の強制terminateは行いません。
- stagedは従来の同期collectionとblob一括取得を維持します。少量入力や少数の大ファイルも逐次処理です。公開の同期collection APIと`ReviewInput`の形式は変更していません。
- `runReview`は内部のasync入口を使い、`runReviewRequest`は非同期の最終snapshot検証をawaitします。certificate公開時の同期検証は維持します。Workerは`env: {}`で起動します。

standalone buildにはWorker entryを含め、`--entry-naming=[name].ts`でCLIとWorkerの参照位置を揃えました。Bunの[standalone Workerの説明](https://bun.sh/docs/bundler/executables#worker)を確認し、ソースのない別cwdからビルド済みbinaryで1,024ファイルの収集・再検証が完了することを確認しました。認証を与えないsmoke testのため、期待どおりcredential要求で停止し、Providerへ送信していません。

### 変更前後の測定

Bun 1.4.3、macOS arm64、10 CPU、メモリ32 GiBの環境で測定しました。変更前はHEAD `849ebf6`の`source.ts`です。差分ファイルを`git show`で取り出し、importのaliasだけを元repositoryの絶対pathへ置換しました。このcollectorが使う他の実行コードは変更していません（`source/exclusions.ts`の変更は引数型だけです）。

下表は各5回の中央値で、左が変更前、右が最終実装です。1,024ファイルのprojectとworking treeだけ並列経路で、ほかは両側とも逐次経路です。最初の試作では512ファイルも並列化しましたが、projectが164.17 msから170.94 msへ遅くなったため採用せず、1,024ファイル以上に条件を絞って全18条件を再測定しました。

同一fixtureで変更前と変更後を交互に測定しました。filesystem cacheは別の子プロセスでwarm-upし、測定ごとに新しいBunプロセスを使います。Worker起動・通信・統合・終了、Git処理、snapshotの前後検証とfreezeをwall timeに含みます。Provider、プロセス自体の起動、fixture生成は含みません。CPUは親Bunプロセスの全threadのuser+system時間です（Git子プロセスは含みません）。RSSはBunプロセスの最大値をMiBへ換算しています。

| 入力 | source | wall ms（前 / 後） | CPU ms（前 / 後） | 最大RSS MiB（前 / 後） |
| --- | --- | ---: | ---: | ---: |
| small-1 | project | 99.46 / 100.20 | 10.30 / 10.58 | 14.0 / 14.5 |
| small-1 | working-tree | 155.62 / 158.69 | 13.54 / 13.88 | 14.0 / 14.7 |
| small-1 | staged | 189.89 / 189.19 | 15.84 / 15.96 | 13.9 / 14.6 |
| medium-64 | project | 110.69 / 112.06 | 26.45 / 27.63 | 21.0 / 21.6 |
| medium-64 | working-tree | 198.78 / 197.37 | 31.38 / 32.21 | 22.8 / 23.2 |
| medium-64 | staged | 232.02 / 231.00 | 24.50 / 24.69 | 17.7 / 17.9 |
| many-512-tiny | project | 158.36 / 161.32 | 88.99 / 90.51 | 35.0 / 35.6 |
| many-512-tiny | working-tree | 415.59 / 421.72 | 98.52 / 99.23 | 33.9 / 33.8 |
| many-512-tiny | staged | 441.42 / 443.42 | 46.17 / 46.00 | 22.5 / 22.7 |
| many-1024-tiny | project | 222.74 / 200.17 | 146.47 / 325.73 | 39.4 / 95.1 |
| many-1024-tiny | working-tree | 405.01 / 384.01 | 158.97 / 340.30 | 39.4 / 93.9 |
| many-1024-tiny | staged | 464.91 / 462.72 | 69.11 / 69.71 | 29.6 / 28.4 |
| many-1024-4KiB | project | 233.42 / 209.36 | 164.94 / 348.45 | 83.5 / 131.5 |
| many-1024-4KiB | working-tree | 504.60 / 480.77 | 201.27 / 388.87 | 124.7 / 111.2 |
| many-1024-4KiB | staged | 574.79 / 576.71 | 116.38 / 113.61 | 125.0 / 118.1 |
| few-large-8x1MiB | project | 124.39 / 126.98 | 39.38 / 39.16 | 77.6 / 77.6 |
| few-large-8x1MiB | working-tree | 702.36 / 698.28 | 95.25 / 93.73 | 173.0 / 178.3 |
| few-large-8x1MiB | staged | 393.38 / 388.51 | 91.25 / 92.09 | 194.1 / 188.0 |

全18条件で監査内容のhashが一致しました。比較用hashではfilesystem identityを外していますが、統合テストでは`ReviewInput`とsnapshotのidentityを含む全体の一致も確認しています。

1,024ファイルのprojectではwall timeが約10.1%（64 byte/file）、約10.3%（4 KiB/file）短縮しました。一方、4 Workerの起動によりCPU時間が増え、最大RSSの増加は測定内で約56 MiBでした。メモリ使用量が常に減る最適化ではありません。今回はWorker数とbatch量を制限し、起動を回収できる入力だけに適用します。

### Provider通信を除いた監査全体の測定

収集の短縮率を監査全体の短縮率と区別するため、`runReview`の開始から完了までを追加測定しました。canonical TypeSafe adapterを通し、`fetch`だけを固定の正常応答へ置換しています。外部通信はありません。通常のsnapshot収集・再確認、計画、評価応答の検証、集約、certificate構築を含みます。certificateファイルの公開は指定していません。変更前は同じHEADの`review.ts`と`source.ts`を使い、その他の実行コードは共通です。

| project入力 | sample数（前 / 後） | wall ms（前 / 後） | CPU ms（前 / 後） | 最大RSS MiB（前 / 後） |
| --- | ---: | ---: | ---: | ---: |
| 1,024 × 64 byte | 3 / 3 | 3,769.30 / 3,711.15 | 3,742.13 / 4,389.17 | 282.8 / 173.4 |
| 1,024 × 4 KiB | 2 / 3 | 130,147.92 / 129,919.74 | 135,373.66 / 135,917.92 | 844.0 / 754.3 |

全sampleの結果はPASSでした。64 byteのケースは交互の3組の中央値で約1.5%短縮しました。4 KiBの差は約0.2%に留まり、この測定数では改善効果を確定できません。収集以外のCPU処理が総時間の大部分を占めますが、今回はその内訳を個別計測していません。並列化によって監査全体が約10%速くなるとは主張しません。

4 KiBの測定は途中から個別sampleを保存したため、変更前2件・変更後3件だけを保持しています。その一時JSONLは64 byteの再測定の初期化で上書きされました。上表の4 KiBの値と保存したsampleは、先に確認したtool出力の記録に基づき、完全な3組の比較としては扱いません。64 byteの6件は元のJSONを保持しています。再現用harnessと記録は既存のignore対象である`eval/prompt-quality/results/2026-10-20-source-parallel-runreview-harness.ts`、`2026-10-20-source-parallel-runreview.json`へ保存しました。

### 再現方法と未測定の範囲

repository rootから実行してください。Bun以外の追加依存は不要です。

```sh
bun --no-env-file "scripts/benchmark-source-collection.ts" --collector compare --runs 5
```

このコマンドは現在の同期collectorとasync collectorを同じfixtureで比較します。今回の変更前のコードと比べる場合は、上記HEADから取り出したcollectorを`--baseline-module`へ渡します。

```sh
bun --no-env-file "scripts/benchmark-source-collection.ts" --collector compare --baseline-module "/private/tmp/noulint-source-before.ts" --collector-module "src/review/source.ts" --runs 5
```

- 純粋なI/O待機時間とCPU時間をsyscall単位では分離していません。read/parse/Worker起動回数の性能計測値はJSONで`null`とし、テストで重複read、descriptor解放、実際の並列性と上限を検証しました。
- 低水準のstable read試作では、1,024個の4 KiBファイルが逐次52.13 ms、2 Workerは起動込み48.67 ms、4 Workerは34.55 ms、8 Workerは36.96 msでした。8 Workerへ増やしても起動込みでは短縮しなかったため、初期実装では上限を4にしました。この試作はsource収集全体の値ではありません。より多いファイルの測定と現在の制御は、後述の自動選択の節に記録しています。
- storageのcold cache、別のストレージ、実機のCPUコア数変更、Linux/WindowsでのWorker実行は測定していません。
- 残る主な直列処理はGitの列挙・diff取得、opening/closing passのmetadata取得、partition計画・検証、certificate公開です。LLM要求数、context量、監査ルールは変更していません。


測定の全sampleは既存のignore対象である`eval/prompt-quality/results/2026-10-20-source-parallel-benchmark-final.json`に保存しました。512ファイルの試作は`2026-10-20-source-parallel-benchmark.json`へ分けています。設定・ignore/excludeは変更していません。

変更した実装は`src/review/source.ts`、`src/review/source/files.ts`、`src/review/source/parallel.ts`、`src/review/source/file-worker.ts`、`src/review/source/exclusions.ts`、`src/review/review.ts`、`src/review/request.ts`、`scripts/release/build.ts`です。再現用に`scripts/benchmark-source-collection.ts`を追加しました。検証には`test/source-parallel.test.ts`、`test/source-parallel-integration.test.ts`、`test/source-parallel-io.test.ts`とWorker用fixture 2ファイルを追加し、`test/provider-audit-flow.test.ts`、`test/review-request.test.ts`、`test/release.test.ts`を更新しました。README両言語と保守文書にも現在の条件を反映しています。

初回の本番自己監査では、F06がWARN（0.780）となり、最高値のpartitionには`source/parallel.ts`と並列テストの2ファイルが含まれていました。完了順による監査入力の変化は確認できませんでしたが、並列化の判断処理がOSのCPU数を内部で読んでいました。CPU数の取得を`runReview`の入口へ移し、内部collectorと並列化の判断処理には並列数を必須引数で渡す構造に変更しました。これにより、監査中の各収集が同じ実行条件を使い、テストでもOSのCPU数に依存せず並列数を指定できます。descriptor解放を調べるテストの集計関数にも、観測対象とstat関数を引数で渡し、I/O境界の呼び出し元で解放後の状態を一度取得します。実際のdescriptorがEBADFになる確認は維持します。公開の`ReviewOptions`、評価プロンプト、判定しきい値、除外設定は変更していません。


## 2026-10-20 CPU数・入力規模によるWorker数の自動選択

初期実装ではWorker数を4以下に固定していました。1,024ファイルでは有効でしたが、4,096ファイル以上の収集を追加測定すると、より多いWorkerで経過時間を短縮できました。固定上限を外し、利用可能なCPU数、対象の通常ファイル数、取得済みの総サイズから並列数を選択します。

### 選択条件と維持する境界

CPU数は`runReview`の入口で一度だけ取得し、初回収集とsnapshot再検証へ同じ上限を渡します。`selectSourceConcurrency`は引数だけを使う純粋な選択処理です。追加のstatや読み取りは行いません。機密・生成物のpathを除外し、opening passに通常ファイルとして記録された対象を数えます。サイズは`BigInt`で合計します。この集計はWorker数の選択だけに使い、実際の監査対象、未対応pathの分類、失敗条件は変更しません。

| 対象の通常ファイル数 | 選択する並列数（CPU上限適用前） |
| --- | ---: |
| 1,024未満 | 逐次（Workerなし） |
| 1,024〜4,095 | 4 |
| 4,096〜8,191 | 6 |
| 8,192〜16,383 | 8 |
| 16,384〜32,767 | 10 |
| 以降 | ファイル数が2倍になるごとに2追加 |

総サイズをファイル数で割った平均が64 KiB以上なら、選択する並列数を4以下に抑えます。64 MiB（1,024 × 64 KiB）の試作では4・6・8 Workerの差が小さく、10 Workerでは遅くなったためです。少数の大きいファイルも並列化で遅くなったため、1,024ファイル未満の逐次経路を維持します。

すべての並列数は利用可能なCPU数以下です。1 CPUならWorkerを起動せず、実際に起動する数はbatch数も超えません。既存の64ファイル／4 MiB目安のbatchと、大きい単一ファイルを単独で処理する条件を維持します。4 MiBは単一ファイルが超過できるため、pool全体のメモリの厳密な上限ではありません。stagedのblob一括取得、結果とエラーの入力順、失敗時の回収、no-follow reader、snapshot前後の検証、設定cache、certificate公開時の同期検証を維持しています。公開API・設定・依存パッケージは変更していません。

### 固定4 Workerとの比較

Bun 1.4.3／macOS arm64／利用可能CPU 10／メモリ32 GiBで測定しました。比較元はこの自動選択を加える直前のworking treeです。`source.ts`と`source/parallel.ts`を保存し、collector入口で上限4を適用するwrapperを使いました。Git HEADの逐次collectorとの比較ではありません。

2・4・6・8・10 Workerを使う試作を各3回測定し、4,096ファイルでは固定4との交互比較も各5回実行しました。10 Workerは4,096ファイルの両サイズで固定4より遅くなり、6 Workerでは短縮しました。8,192ファイルでは8 Worker、16,384ファイルでは利用可能な10 CPUを使う条件を選び、最終実装を固定4と同じfixtureで各5回、交互に比較しました。

下表はprojectのcomplete-context収集の中央値です。Workerの起動・通信・統合・終了、Git処理、snapshot前後の検証とfreezeを含みます。Provider通信と監査のpartition計画・評価・集約は含みません。filesystem cacheは別の子プロセスでwarm-upし、測定ごとに新しいプロセスを使いました。CPUはBunの全threadのuser+system時間で、Git子プロセスのCPUは含みません。RSSはBunプロセスの最大値です。

| 入力 | 選択結果 | wall ms（固定4 / 自動） | CPU ms（固定4 / 自動） | 最大RSS MiB（固定4 / 自動） |
| --- | --- | ---: | ---: | ---: |
| 1 × 1 KiB | 両方逐次 | 97.25 / 94.76 | 10.27 / 9.79 | 14.8 / 15.3 |
| 512 × 64 byte | 両方逐次 | 157.89 / 158.42 | 88.32 / 89.48 | 35.5 / 35.3 |
| 1,024 × 64 byte | 両方4 Worker | 195.30 / 195.91 | 326.48 / 329.98 | 94.4 / 94.3 |
| 4,096 × 64 byte | 4 → 6 Worker | 416.71 / 409.01 | 762.27 / 916.76 | 106.3 / 138.8 |
| 4,096 × 4 KiB | 4 → 6 Worker | 457.37 / 446.00 | 840.26 / 986.21 | 203.1 / 203.8 |
| 8,192 × 64 byte | 4 → 8 Worker | 709.36 / 662.29 | 1,351.19 / 1,696.97 | 120.9 / 184.6 |
| 16,384 × 64 byte | 4 → 10 Worker | 1,310.26 / 1,219.20 | 2,478.75 / 3,360.18 | 167.5 / 237.7 |
| 1,024 × 64 KiB | 両方4 Worker | 340.22 / 336.74 | 563.94 / 565.69 | 480.5 / 477.9 |

4,096ファイルで約1.8〜2.5%、8,192ファイルで約6.6%、16,384ファイルで約7.0%短縮しました。経路が変わらない少量入力や64 MiBのケースの小さな差は、改善効果とみなしていません。Workerを増やすとCPU時間とRSSが増えます。今回の最大増加は16,384ファイルで約0.88 CPU秒・約70 MiBでした。

working treeの4,096 × 64 byteは各3回で951.40 → 944.95 ms、stagedの同入力は1,229.61 → 1,230.63 msでした。CPU budgetを2としたprojectの同入力は478.01 → 482.09 msで、両方2 Workerです。これらのCPU budgetは同じ10 CPUの実機で上限を制限したもので、実機のコア数は変更していません。すべての完了した比較で、監査入力の比較hashが一致しました。

working treeの4,096 × 4 KiBは、変更の前後を含むdiffが既存のGit出力上限32 MiBを超え、`ENOBUFS`で測定できませんでした。上限は変更していません。監査pipeline全体の経過時間、cold cache、他のストレージ、Linux／Windows、10 CPUを超える実機での速度は今回測定していません。16,384ファイルを超える選択式の性能も未確認です。主な直列処理は、引き続きGit列挙、snapshotのmetadata取得、partition計画・検証、certificate公開です。

### 再現と保存した記録

現在の逐次経路と自動選択の比較は、repository rootから次で再現できます。`--cpus`はベンチ用の上限で、製品CLIの設定ではありません。

```sh
bun --no-env-file "scripts/benchmark-source-collection.ts" --source project --workload many-8192-tiny --cpus 10 --runs 5
```

今回の固定4との比較は、保存したwrapperを`--baseline-module`へ渡しました。ベンチJSONの`collectors.sync`はこの固定4 wrapper、`collectors.async`は最終実装です。前者も内部では非同期collectorを呼びます。

```sh
bun --no-env-file "scripts/benchmark-source-collection.ts" --baseline-module "/private/tmp/noulint-adaptive-workers/source-fixed4.ts" --source project --workload many-8192-tiny --cpus 10 --runs 5
```

完了した全sampleと比較元のコードは、既存のignore対象`eval/prompt-quality/results/2026-10-20-adaptive-workers/measurements.json`と`baseline-code.json`へ保存しました。後者には比較元の`source-before.ts`、`parallel-before.ts`、`source-fixed4.ts`と試作コードが入っています。別の場所で復元する場合は、記録内の絶対import pathを復元先に合わせて置換してください。

## 2026-10-22 自己監査の中断記録と再開情報（第21回まで）

ユーザーの「現時点で判明している全ての内容を記録してください。一度セッションを終了します」という指示により、新しい監査を開始せず、判明事項と証拠を保存して中断する。永続的な改善ループの目的を達成した、または未解決事項がなくなったという意味ではない。第21回の修正・本番API監査・証明書の独立検証・計画再生成は終了している。第22回は不具合の再現までで、実装とAPI監査は未実施。

終了処理前にgoal管理APIが返した状態は`blocked`だった。直前までの作業記録の`active`と異なるが、この状態変化の理由は確認できていない。今回のユーザー指示に基づく最終操作は`paused`への変更とする。状態の取得結果は保存する。未解決事項を理由に目的を`complete`にしない。

### 作業ツリーと保存先

作業場所は`/Users/neurongrid/Filen/Git/Individual_Projects/noulint`、branchは`develop`、HEADは`1c49a3d636d8e9572ea333db73a199dedb345c849e65e631557e0c9df0c73941`。実装・テスト・既存文書の22ファイルが未コミットで、本節の追記により計23ファイルになる。commit、push、merge、rebaseはしていない。既存差分は保持している。

永続保存先はrepositoryの外の次のディレクトリとする。監査入力へ証明書やログを混入させないため、repository内へコピーせず、除外設定も増やさない。

```text
/Users/neurongrid/Filen/Git/Individual_Projects/noulint-self-audit-evidence/session-20261022-0821/
    README.md
    evidence.tar.gz
    SHA256SUMS
    artifact-manifest.json
    session-state.json
```

`evidence.tar.gz`には以下を保存する。`artifact-manifest.json`に各memberのサイズとSHA-256、`SHA256SUMS`にarchiveのSHA-256を記録し、作成後に内容を照合する。

- `noulint-jev114-audit-dTVjsx/`: 先行2巡の報告、baseline・修正後・最終の3証明書、比較、検証ログ、model選択probe、binding、通信guard。Python bytecode cacheは除く。
- `noulint-jev114-continuous/`: 第3〜21回の証明書、回帰・型・lint・buildログ、修正前後probe、比較JSON、累積patch、`iterations.jsonl`、`checkpoint-008.json`〜`checkpoint-021.json`、第22回の未修正probe。過去の失敗ログも削除しない。
- `session-handoff/audited-source-cycle-021/`: 第21回の239 sourceの本文。全ファイルのSHA-256を証明書と照合してから保存した。機密pathと既存除外pathは含めない。
- `session-handoff/session-final.patch`: 本節を含む最終未コミット差分。`cycle-021.patch`は本節追記前の監査対象差分なので、両者を区別する。
- `session-handoff/`配下の作業状態・集計・確認記録。

元の一時保存先は`/private/tmp/noulint-jev114-continuous`と`/private/tmp/noulint-jev114-audit-dTVjsx`。一時ファイルの残存を次のセッションの前提にしない。`.env`、APIキー、認証ヘッダーは保存対象にしない。probeの絶対import pathはこのrepositoryを、guardのログ出力先は元の一時保存先を参照するため、別の場所へ展開した場合はそのpathを合わせる必要がある。

### 第21回の到達点

実際のproduction adapter・CLIを通し、requested modelを`jev-preview`、reported modelを`jev-1.14.0`に限定して監査した。製品の既定model設定は変更していない。監査時だけ`binding.ts`でcatalogのselectorと許容response modelを差し替え、request hash・plan・certificateにもそのbindingを反映した。

| 項目 | 第21回の実測・検証結果 |
| --- | --- |
| Source | 239ファイル、2,760,439 byte。manifestと本文hash、全byte被覆を照合 |
| Rule / Question | 20ルール、20質問。第20回とmanifest hashが一致 |
| AuditObligation / ContextPlan | planned・context-planned・evaluated・aggregatedの20 obligation集合を照合 |
| Partition / Provider request | 1 partition plan、177 partition、177 request |
| Evaluation | 3,540件、全件回答済み。PASS 3,162、UNCERTAIN 376、WARN 2 |
| Aggregation | PASS 2、UNCERTAIN 16、WARN 2、BLOCK 0 |
| Provider / Model | `typesafe` / `jev`、reported `jev-1.14.0` |
| Usage | 通常評価177 attempt、input 1,479,162 / output 84,429 tokens |
| Retry / failed / unknown usage | いずれも0。追加conformance API requestも0 |
| Certificate | 独立verifierが`verified`、`--replan`で`planHash reproduced` |
| Dependency | 検出928関係のうち774関係はpartitionをまたぎ、同時評価されていない |
| Readiness | 証明書のbinding readinessは`ready`。意味評価や独立verifier全項目の保証ではない |

第21回のhashは以下のとおり。

```text
planId:          mece:4d3582318af3199bb204def5721e848c95f4b18810ab67e1dfc29cf8a11ff3f3
planHash:        80e077fa2427eef3e47726078ae10a2305b81d859611b6c6f3ed4385074a6be5
snapshotHash:    942f16852153f60ade14dd856faead7d8a87710dc18f6fd4d246cf368834c28c
certificateHash: 822cc233348ae66137eea45df0d5eee4eb5cf077767e002025690c0449d3c773
```

`cycle-021-verify.json`は本節追記前のsnapshotに対する成功記録である。本節自体が監査対象sourceを変更するため、終了時点の現在ツリーに第21回の証明書をそのまま照合して成功するとは主張しない。再開後の監査は現在ツリーに対して新しい証明書を作る。過去の検証を再現する際は、保存した当時のsourceと差分を隔離した作業場所で使う。

第21回のルール別結果を省略せず記録する。値は違反確率であり、違反の確定数ではない。

| Rule | 確率 | 判定 |
| --- | ---: | --- |
| F01_SHARED_MUTABLE_STATE | 0.46 | UNCERTAIN |
| F02_MUTATION_SCOPE | 0.52 | UNCERTAIN |
| F03_EFFECT_SEPARATION | 0.53 | UNCERTAIN |
| F04_EFFECT_LOCALITY | 0.39 | UNCERTAIN |
| F05_HIDDEN_STATE_DEPENDENCY | 0.70 | WARN |
| F06_NONDETERMINISTIC_INPUT | 0.64 | UNCERTAIN |
| F07_EXPLICIT_DATA_FLOW | 0.68 | UNCERTAIN |
| F08_VALUE_TRANSFORMATION | 0.42 | UNCERTAIN |
| F09_FUNCTION_COMPOSITION | 0.57 | UNCERTAIN |
| F10_FAILURE_AS_DATA | 0.63 | UNCERTAIN |
| S01_TYPE_MODULE_RESPONSIBILITY | 0.65 | UNCERTAIN |
| S02_FUNCTION_RESPONSIBILITY | 0.72 | WARN |
| S03_VARIANT_EXTENSION | 0.63 | UNCERTAIN |
| S04_BEHAVIOR_EXTENSION | 0.49 | UNCERTAIN |
| S05_LSP_PRECONDITIONS | 0.32 | UNCERTAIN |
| S06_LSP_POSTCONDITIONS | 0.23 | PASS |
| S07_LSP_BEHAVIORAL_COMPATIBILITY | 0.45 | UNCERTAIN |
| S08_CONSUMER_INTERFACE | 0.46 | UNCERTAIN |
| S09_IMPLEMENTATION_INTERFACE | 0.27 | PASS |
| S10_DEPENDENCY_INVERSION | 0.47 | UNCERTAIN |

### 修正した内容と監査履歴

先行記録の`report.md`は、保存済みprompt-quality結果の入力検証と集計を2巡修正した報告である。不正provider/model metadata、負のusage、確率・分類・predictionの不整合、集計時の数値上限超過、出力への制御文字・改行混入を拒否した。小数creditsと旧v1形式の正常系は維持した。CLIは集計失敗時に表を出さず終了コード1を返す。3回の監査はいずれも239 source / 170 request / 3,400 evaluationで、baselineがPASS 3・UNCERTAIN 17、数値対策後がPASS 2・UNCERTAIN 18、最終がPASS 3・UNCERTAIN 16・WARN 1。最終テストは736成功・5 skip・0失敗だった。連続台帳にはcycle 1/2の行はなく、この先行報告と3証明書を原本として保持する。

以降の`iterations.jsonl`には第3〜21回を記録している。以下の全回でJev 1.14の実API監査と直後の証明書検証が記録されている。件数は集約後のPASS / UNCERTAIN / WARNで、BLOCKは0。過去の「verified」は当時実装していたチェックが成功した意味であり、後から発見した独立verifierの穴まで検証済みという意味に読み替えない。

| 回 | 修正・確認した実際の問題 | PASS / UNCERTAIN / WARN |
| --- | --- | --- |
| 3 | 戻り値labelsと共有source policyの参照を分離し、policyをfreeze。sample評価入力から期待labelを除き、budget・snapshot・probe等の引数型を必要な能力へ限定 | 2 / 18 / 0 |
| 4 | Clefで取得済みJSONに対する質問の重複走査を削除。全serialization hashと厳密なfield検証を維持 | 2 / 18 / 0 |
| 5 | canonicalな小数usageをMECE評価・証明書でも受理。合計が不正でも個々のattempt証跡を保持 | 2 / 17 / 1 |
| 6 | 独立verifierでrequest/evaluationのusageコピーをledgerへ照合。単位・phase別の件数・合計を安全な数値範囲で再導出 | 2 / 18 / 0 |
| 7 | 成功requestのattemptを1..Nの連番とし、最後の1件だけ成功することをcore・証明書・独立検証で確認 | 2 / 17 / 1 |
| 8 | prompt-qualityのusage不明判定を単位名から数量fieldの有無へ変更。数量がある単位名`unknown`を既知usageとして維持 | 2 / 18 / 0 |
| 9 | source分類、path/ID、snapshot/manifest hash、実source本文とchunkの対応を独立検証。diff以外の未確認本文chunkと部分diff chunkを拒否 | 2 / 18 / 0 |
| 10 | coverageをContextPlanのsource集合、manifestの全長・hash・mode・chunk IDへ結合。集合比較の重複で欠落を埋められる問題を修正 | 3 / 16 / 1 |
| 11 | requestのcontext集合をobligationへ、evaluationのcontext/partition plan参照を自身のrequestへ結合 | 2 / 17 / 1 |
| 12 | question manifest/integrity hash、enabled ruleのquestion ID完全一致、plan IDを独立再導出 | 3 / 15 / 2 |
| 13 | evaluationのquestion IDをobligationへ、question hashをdefinitionへ結合 | 2 / 18 / 0 |
| 14 | 確率に有限な0..1の数値を要求。null・数値文字列・範囲外を拒否し、有効な0/1は維持 | 3 / 15 / 2 |
| 15 | rule manifest本体・上位・integrity hash、expected/enabled/disabled分類、個別definition hashを独立検証 | 3 / 16 / 1 |
| 16 | enabled ruleのscopeからobligation全recordを独立再導出。global project/diff、実file、宣言relation、空fileを扱い、未知・空のscopeを拒否 | 2 / 18 / 0 |
| 17 | ContextPlanのrequired sourceをrule/obligationから独立再導出。required/source/missing集合、dependency、context ID、全source chunk・byte coverageを照合 | 3 / 17 / 0 |
| 18 | partition delivery method、evaluation scope、rule policy、shared context、admissionを照合。whole-contextの単一state・全chunkとpackingのbudget理由を確認 | 2 / 17 / 1 |
| 19 | rule anchorとchunkからassignmentを再導出。未anchor ruleの評価省略によるBLOCK→PASS改変を拒否。file chunkのpath・始終行・byte境界、LF/CRLF/CR/UTF-8を照合 | 2 / 18 / 0 |
| 20 | evaluationのprovider/model/capability versionを自身のContextPlan bindingへ結合。空model名を拒否し、過去bindingを現在catalogへ不必要に依存させない | 3 / 17 / 0 |
| 21 | request IDを独立再導出。request scope/stateとpartitionを照合。evaluationのrequest/state/question-set hashをcanonical SHA-256形式と完全一致で結合 | 2 / 16 / 2 |

第21回では、別の実partitionのstate hashをevaluationへ書き、外側のhashを再計算すると旧独立verifierだけが受理する反例を修正した。`cycle-021-before.json`は独立検証成功・core検証失敗、`cycle-021-after.json`は独立検証失敗を示す。request IDの任意変更、request scope、question-set hash、不正なhash型・形式も回帰対象にした。

テスト用改変builderにも訂正がある。第20回以前はplanや参照を変更するfixtureで決定的request IDを再生成していなかった。当時の独立verifierにはその検証自体がなく、対象の欠落は再現していたが、「全IDを再生成した」という説明は強すぎた。第21回でrequest ID、evaluation参照、aggregationのpartitionResultsHash/hashを連鎖更新するようにした。未anchor ruleのBLOCK→PASS fixtureはassignmentの問題だけ、全参照更新済みの任意request ID fixtureはrequest IDの問題だけが出るassertに強化した。過去の原本ログはそのまま残す。

### 残る問題と保証の限界

- **再現済み・未修正：Question→親Ruleのlineage。** `cycle-022-probe.ts`でQuestionDefinitionの`parentRule.id`を`unknown-parent-rule`へ変更し、question manifest、plan ID、全request ID、evaluation参照、aggregation、certificate/bundle hashを再生成した。`cycle-022-before.json`では元のcore検証はtrue、改変後のcore検証はfalse、独立verifierは`verified`・issues空。sourceやprovider入力の欠落を示す反例ではなく、質問の由来が矛盾しても受理する問題。第22回の最小修正候補は、question IDに対応するenabled ruleを引き、`question.parentRule.id/version`を`rule.parentRuleId/version`へ照合すること。derived childでは親IDがmanifestの独立entryとは限らないため、親entryの存在を一律に要求しない。coreのquestion definition versionは1、parent rule versionはruleのversionであり、両者を混同しない。version・manifest shapeの追加検証はcaller/testを確認してから決める。
- **コード上の確認のみ：partition IDそのものの再導出。** partition-plan ID、ContextPlan ID、request IDは独立検証するが、`partition.id`のcore式`partition:${hashJson({ obligationIds: plan.obligationIds, index, chunks: partition.chunks, stateHash: partition.stateHash })}`は独立再導出していない。全参照を正しく更新した専用反例はまだない。Question lineageの実証済み問題とは区別する。着手時はassignment、request、evaluation、aggregationのdecisive partition等を更新するfixture builderも必要。
- **certificateに証拠payloadがない項目。** question本文がなく、definition hashを本文から再計算できない。request本文・完全なbudget/admission payloadがなく、正確なbudget測定値と`plannedRequestHash`を独立再導出できない。requested/reported modelの許容alias/version規則も証明書だけからは確定できない。現在は記録間の対応と必要な形を確認し、production coreは元のimmutable plan/bindingへ照合する。欠けているpayloadを検証したとは主張しない。
- **署名と出所。** unsigned certificateのhash・参照の整合性だけではproviderが実際にその回答を返したことを認証できない。
- **分割をまたぐ意味評価。** 928 dependencyのうち774は同時評価されていない。全sourceのbyte被覆・全予定評価の実行と、すべてのcross-file関係の意味評価は別。現在のsplit記録を完全なjoint-context監査へ読み替えない。
- **判断の変動。** 第20→21回の162個の同一request hashに含まれる3,240回答で、PASS→UNCERTAINが28、UNCERTAIN→PASSが27、UNCERTAIN→WARNが2あった。最大確率差は約0.13。PASS率上昇という因果効果は確認できていない。F08/S07/S02候補の独立コード確認でも、追加修正に足る具体的失敗を示せないものは変更しなかった。S02のverification関数は一つのcertificate検証操作の順序管理と評価でき、警告値だけを下げる分割はしていない。
- **readinessの解釈。** 実証した改変は元のplanに対するproduction coreで拒否される。一方、任意の外部certificateに対する独立検証には上記の既知の穴がある。特定providerのAPI適合性、core実行の完全性、offline verifierの検証範囲、model判断精度を分けて扱う。全体を無条件にproduction-readyと断定しない。

### 最終検証と変更範囲

第21回の変更後、関連テスト126成功を確認した後、2箇所のassertを強化して全体テストを実行した。全体は873成功・5 skip・0失敗、58ファイル、4,410 assertion、37.41秒。型チェック、Biome、macOS arm64 build、`git diff --check`も成功した。Biomeには既存のplatform依存skipテストに対する警告5件がある。skipはPowerShell/Windowsが必要な5件。外部APIの実適合性をfixtureで代替せず、今回のJev検証は本番API監査に基づく。Cloudflare系は既存のoffline/注入transportテストの範囲であり、今回の連続ループ中にCloudflare実API検証はしていない。

第9回の全体テストでは、無制限の並行起動で既存の時間制約付きテストが失敗した。assertやtimeoutを緩めず、並列実行の上限を4にして以後の全体回帰を実行した。現在使うコマンドは次のとおり。テスト・型・lint・buildには`.env`を読ませない。provider選択・認証関連の環境変数も検証プロセスから除いて実行した。

```sh
bun --no-env-file test --parallel=4 --concurrent --max-concurrency=4
bun --no-env-file run typecheck
"./node_modules/.bin/biome" check "src" "scripts" "test"
bun --no-env-file run build
git diff --check
```

変更ファイルの対応は次のとおり。最終patchで全差分を確認できる。

| 領域 | ファイル |
| --- | --- |
| 独立証明書検証 | `scripts/certificate-verification/verify.ts`, `test/certificate-verification.test.ts` |
| Usageとcoreの成功証跡 | `src/review/mece/certificate.ts`, `src/review/mece/evaluation-evidence.ts`, `src/review/mece/evaluation.ts`, `test/mece-evaluation.test.ts` |
| Prompt-quality結果・評価入力 | `scripts/eval-prompt-quality.ts`, `scripts/prompt-quality/evaluate.ts`, `scripts/prompt-quality/results.ts`, `test/prompt-quality.test.ts`, `eval/prompt-quality/README.md` |
| Source policy・引数の能力限定 | `src/review/capabilities.ts`, `src/review/snapshot/policy.ts`, `src/review/source.ts`, `src/review/source/strategies.ts`, `scripts/verify-system-one.ts`, `test/review-source.test.ts`, `test/system-one-capabilities.test.ts` |
| Clef入力の重複走査削除 | `src/review/providers/clef/input.ts`, `src/review/system-one-request.ts`, `test/clef-integrity.test.ts` |
| 現行保証の説明・中断記録 | `docs/decision-providers.md`, `docs/decision-provider-research.md` |

評価prompt、質問、判定しきい値、`.noulint.json`、Git ignore、providerの製品既定値、依存パッケージは変更していない。第5回に`.cache/test.log`が既存ignore対象の新規artifactとして現れたが、それを消すためのignore変更はしていない。Rust変更はなく、rust-safetyは対象外。終了処理で変更するのは文書とrepository外の証拠記録だけなので、この追記のためにコードテストや有料API監査は繰り返さない。

### 再開時の順序と実行条件

再開時は本節、`session-state.json`、`checkpoint-021.json`、`cycle-022-before.json`を先に読む。archiveのSHA-256を検証し、元の一時ディレクトリが消えていれば別の空ディレクトリへ展開する。既存の作業ツリーや証拠を上書きしない。probeを別のrepositoryや展開先で使う場合は絶対import pathとguardの出力先を修正する。最後のpatchはすでに現在ツリーへ適用済みなので、重ねて適用しない。

```sh
cd "/Users/neurongrid/Filen/Git/Individual_Projects/noulint-self-audit-evidence/session-20261022-0821"
shasum -a 256 -c "SHA256SUMS"
audit_restore="$(mktemp -d "/private/tmp/noulint-self-audit-restore.XXXXXX")"
tar -xzf "evidence.tar.gz" -C "$audit_restore"
```

作業は第22回のlineage反例を小さな回帰テストに移し、修正前の失敗を確認するところから再開できる。temp probeは未修正verifierを`verified`と期待するassertを含むため、修正後の検証へ流用する際は期待値を変更する。production coreのruntime validatorを独立verifierへimportして検証を循環させない。対象修正後は関連テスト、型・lint、上記の全体回帰、build、新しい実API自己監査、独立検証と再計画を行い、次の台帳へ記録する。

監査の再実行例は以下。元の一時pathを復元した場合のコマンドで、実行directoryはrepository root。certificate出力はrepository外の未使用pathにする。credentialがある場合だけ監査コマンドで明示的に`.env`を読む。内容は表示しない。network権限が必要な環境では許可された実行経路を使う。

```sh
cd "/Users/neurongrid/Filen/Git/Individual_Projects/noulint"
bun --env-file=".env" --preload "/private/tmp/noulint-jev114-audit-dTVjsx/binding.ts" --preload "/private/tmp/noulint-jev114-continuous/guard.ts" "src/cli/cli.ts" --project --details 0 --certificate "/private/tmp/noulint-jev114-continuous/cycle-022-certificate.json"
bun --no-env-file --preload "/private/tmp/noulint-jev114-audit-dTVjsx/binding.ts" "scripts/verify-certificate.ts" "/private/tmp/noulint-jev114-continuous/cycle-022-certificate.json" --repo "." --replan > "/private/tmp/noulint-jev114-continuous/cycle-022-verify.json"
python3 "/private/tmp/noulint-jev114-continuous/compare-cycle.py" "/private/tmp/noulint-jev114-continuous/cycle-021-certificate.json" "/private/tmp/noulint-jev114-continuous/cycle-022-certificate.json" "/private/tmp/noulint-jev114-continuous/cycle-022-verify.json" "/private/tmp/noulint-jev114-continuous/cycle-022-comparison.json"
```

比較scriptへ渡す`cycle-022-verify.json`は独立検証コマンドのJSON標準出力を保存してから用意する。現在の追記で変わるsource hashも比較対象とし、前後の同一request hashの回答変動を別途確認する。

Jev選択の先行probeでは、当時の`jev-latest`が`jev-1.13.0`を返したためbaselineに採用せず、`jev-preview`が`jev-1.14.0`を返すことを確認した。これは当時の観測で、今後も同じaliasが1.14を返す保証ではない。guardは許可URLへのPOSTだけを許し、redirectと別modelを拒否する。Cloudflare/custom endpoint環境変数を除き、自動fallbackはしない。`jev-preview`が別versionへ変わった場合は、1.14監査が成功した扱いにせず、その時点のavailabilityを記録する。

## 2026-10-22 Jev score conformance check

現在のcheckoutでJevの実API conformanceを確認しました。次の2コマンドはいずれもexit 2でした。

```sh
bun --env-file=".env" "scripts/verify-system-one.ts" --run --model jev
bun --env-file=".env" "scripts/verify-system-one.ts" --run --model jev --diagnose
```

`--run`では、retryなしのconformance requestが1回送られ、usageはinput 425 / output 71 tokensでした。応答検証で失敗したためconformanceは通っていません。`--diagnose`はHTTP 200を受け、score回答を1.99、確率分布から算出した加重scoreを2.00と報告しました。差は-0.01で、現在のresponse contractが許容する範囲を超えたためfail-closedしました。記録は`/private/tmp/noulint-refactor-jev-contract.jsonl`と`/private/tmp/noulint-refactor-jev-diagnostics.jsonl`にあります。

この観測はJev応答のscoreとprobabilitiesの不一致を示します。`src/audit/system-one/contract.ts`の検証は、旧配置の`src/review/providers/system-one/contract.ts`とimport差を除いて同じです。ruleやevaluation promptは変更しておらず、validationを緩めてもいません。これはprovider conformanceの失敗であり、Noulint全体のproduction self-audit結果ではありません。このconformance試験と、下記のproduction self-auditは別々に記録します。


### アーキテクチャ分離後の初回自己監査

同日のproduction経路の自己監査は、Jevの`jev-latest`へ通常の`noul`質問を送り、報告modelは`jev-1.14.0`でした。CLIはexit 0で終了し、同じcheckoutに対する独立検証と`--replan`は`verified`、`planHash reproduced`でした。284 source、20 rule/question/obligation、180 request、3,600 evaluationを確認しました。obligation、planned、ContextPlan、evaluated、aggregated、aggregation結果、certificate状態の集合は一致し、重複はありません。全evaluationが`answered`で、全obligationのevaluation・aggregation・certificate状態は`complete`です。180 attemptはすべてHTTP 200で、retry・failed attempt・unknown usageは0でした。usageはinput 1,506,143 / output 85,860 tokensです。

証跡は`/private/tmp/noulint-architecture-0oky2u7n/`の`self-certificate.json`、`self-verify.json`、`evidence-summary.json`、`self-audit.log`に保存しました。certificate hashは`c47bc7e34d34503e0871f6b1327d59968b672fe8197ae0aa521e1d5af09989ad`です。この記録とretryテストのtimeout修正は、初回自己監査の後に追加しました。これらを含む最終checkoutは別のcertificateで検証します。

判定はPASS 3件、UNCERTAIN 16件、WARN 1件、BLOCK 0件です。WARNは`S02_FUNCTION_RESPONSIBILITY`の0.710で、certificate公開adapterとapplication orchestrationを含むpartitionでした。該当コードはsnapshot確認、公開、rollbackの順序を維持しており、この確率だけを理由に処理やpromptを変更していません。832 / 1,052の依存関係はpartitionをまたいでおり、同時に評価した証拠ではありません。model判断の精度、partitionをまたぐ意味的な関係の評価、score型の実API conformanceは、実行完全性と分けて扱います。

## 2026-10-22 自己監査の再測定と独立検証の対応関係修正

20/20 PASSの根拠を確かめるため、現checkoutのproduction CLIをJev実APIで監査した。初期結果はPASS 3、UNCERTAIN 16、WARN 1、BLOCK 0。modelはjev-1.14.0、requested aliasはjev-latestだった。284 source、20 rule/question/obligation、180 request、3,600 answered evaluationを記録し、直後の独立検証と再計画はverified / planHash reproducedになった。usageはinput 1,507,102 / output 85,860 tokensで、retry・失敗・usage不明は0件。初期certificate hashは4387b6edca6a8ee430cda4b73298640dfee719260e8cdde02c40f0b482c788ea。

前の引継ぎで未修正だったQuestionの親Ruleとの対応不整合を、現コードでも再現した。親IDまたはversionを変更し、question manifest、plan ID、request ID、evaluation参照、aggregation、certificate/bundle hashを更新すると、独立verifierが受理した。対応するenabled ruleのparentRuleIdとversionへ照合する修正を加え、反例がその照合の失敗だけで拒否される回帰テストにした。親ruleがmanifestの独立entryでないderived questionと、question version 1 / parent rule version 7の正常系は維持した。

もう1件は先行記録でコード上の候補だったpartition IDの未検証である。partition、assignment、request、evaluation、aggregationのdecisive partition参照と関連hashをすべて更新した反例で、旧verifierの受理を再現した。obligationIds、index、chunks、stateHashからIDを独立再導出し、この不一致だけを理由に拒否するテストを加えた。両修正ともcoreのruntime validatorを独立verifierへimportしていない。

修正後の関連テストは130成功。全体は891成功・5 skip・0失敗、61ファイル、4,477 assertionだった。skipはWindows/PowerShellを必要とするテスト。型チェック、Biome、macOS arm64 build、git diff --checkも成功した。テストはbun --no-env-file test --parallel=4 --concurrent --max-concurrency=4で実行した。

高い確率を示したpartitionについてコードも確認した。Git adapterのprocess環境確認はrepository overrideを拒否する安全ガードで、決定的なpath処理にはGitRunnerを注入している。certificate公開処理はsnapshot確認・公開・rollbackの順序を保つ。Gitの環境変数ガードと証明書の公開処理を、単に確率が高いという理由で分割する根拠は得られなかった。テスト内のclock/environmentコード文字列はfixtureであり、production処理が実際にそれを呼ぶ証拠とは区別する。各ruleの正解ラベルは未確定で、UNCERTAINを誤検出と断定しない。

初期測定では1,052依存関係のうち832件がpartitionをまたぐ。全source byteと予定評価の実行は、これらの関係を同時評価した証拠ではない。JevのNoulは確率を返すため、判定理由はモデル出力から取得できない。義務ごとの判定、decisive source、実装確認、回帰テストを別々の証拠として扱う。既存のscore conformance不成立、unsigned certificateの出所認証、証明書にないquestion本文・完全なrequest/budget payloadの独立再導出は今回も未解決である。

証跡の保存先は/private/tmp/noulint-evidence-20261022.rfa64D/。baseline-certificate.json、baseline-verify.json、baseline-audit.log、baseline-tests.logが初期測定、lineage-before.logとpartition-before.logが修正前の反例、binding-after.logとfinal-*.logがローカル検証を記録する。初期測定の後でこの節を追記しているため、baseline certificateを現在ツリーの証明に使わない。再監査の保存先は同ディレクトリのfinal-certificate.jsonとfinal-verify.jsonで、summarize.pyがcomparison.json用の前後集計を行う。修正後の測定結果はこの外部証跡で確認する。

評価prompt、20 ruleの構成、判定しきい値、source除外、provider既定値、dependencyは維持した。既存のtest/install-ps1.test.tsの変更も保持している。今回の修正は独立検証器の不正受理を減らすもので、PASS数の改善や20/20の達成を示すものではない。

### 検証器修正後の実API監査とインストーラの停止修正

検証器の2件の修正と上の節を含むツリーで、Jev実API監査と直後の独立検証・再計画を行った。結果はPASS 3、UNCERTAIN 17、WARN 0、BLOCK 0、284 source / 181 request / 3,620 answered evaluation。certificate hashはf28a417dc1d495d8f25a4c0327b0c671d1b8212ba2544fbbc84bbe45ab47f2c6で、final-verify.jsonはverified / planHash reproducedを記録した。usageはinput 1,513,392 / output 86,337 tokens、全181 attemptが成功、retry・usage不明は0件だった。832 / 1,052の依存関係は引き続きpartitionをまたぐ。

初期測定と同じrequest hashの2,520回答には、PASSからUNCERTAINが22件、UNCERTAINからPASSが25件、WARNからUNCERTAINが1件あった。S02の集約は0.710 WARNから0.690 UNCERTAINに変わったが、モデルの変動を含むため修正の因果効果とは断定しない。S05・S06・S09の3つの集約PASSは維持された。20義務すべての前後判定とdecisive sourceはcomparison.jsonにある。

続けてscripts/install.shで実害を再現した。既存のインストール先noulintがFIFOの場合、バックアップのcp -pPがEOFを待って停止する。隔離したFIFOへの実cpを0.5秒で打ち切る反例をfifo-copy-before.jsonに保存した。回帰テストでは本物のFIFOを作り、誤ってバックアップすると停止する代わりに77を返すcp shimを使った。旧実装でそのbackupが実行され、期待する拒否診断が出ないことをfifo-before.logで確認した。

バックアップ前に既存destinationを通常ファイルまたはsymlinkへ限定し、FIFOなどをエラーにした。特殊ファイルの保持とstage cleanupもテストした。通常ファイル・symlinkの既存のrollback試験は維持している。同じdirectoryを別プロセスが判定直後に変更する競合までは解決していない。README両言語へ拒否動作を追記した。

インストーラ関連テストは36成功。変更後の全体は892成功・5 skip・0失敗で、型チェック、Biome、macOS arm64 build、sh -nも成功した。shellcheckはこの環境にない。iteration-2-*.logとfifo-after.logに記録した。この追記までを含む次の自己監査はiteration-2-certificate.jsonへ保存し、直後の独立検証・再計画はiteration-2-verify.json、初期状態との比較はiteration-2-comparison.jsonへ記録する。先のfinal-certificate.jsonはこの追加修正前の履歴として保持する。

### 未知の証明書形式と質問versionの拒否

インストーラ修正後のiteration-2は、PASS 3、UNCERTAIN 16、WARN 1、BLOCK 0だった。284 source / 181 request / 3,620 answered evaluationで、直後の独立検証と再計画も成功した。modelはjev-1.14.0、usageはinput 1,514,707 / output 86,337 tokens。certificate hashは1d07d3c3440a46993ff3304b53725b1bb2328fbb655ec819281ade97be858e49。S02は0.720 WARNに戻り、S05・S06・S09の集約PASSは維持した。したがってインストーラ修正が集約PASSを増やした証拠はない。

独立検証を続け、未知のbundle versionまたはkindを、bundle hashの再計算後も受理する反例を確認した。producerが生成するversion 1 / kind noulint-mece-certificatesを要求する検証を追加した。QuestionDefinitionのversion 7も、question hash・manifest・plan ID・request ID・evaluationのquestionHash・aggregation・certificate/bundle hashを更新した後に受理されていたため、現行producerとdetail verifierに合わせてquestion version 1を要求した。definition本文がないため本文由来のhashを独立検算できない制約は残る。opaqueなplanHashを完全なplan payloadから再導出したという主張もしない。

format-before.logでは旧実装が3つの不正形式を受理し、拒否を要求する回帰テスト3件が失敗した。同時に親rule不整合の既存テスト2件は成功した。修正後の関連テストは133成功、全体は895成功・5 skip・0失敗、4,486 assertion。型チェック、Biome、macOS arm64 buildも成功した。question version 1 / 親rule version 7の正常系も維持している。

この節までの最新ツリーはiteration-3-certificate.jsonへ再監査し、独立検証・再計画をiteration-3-verify.json、初期状態との比較をiteration-3-comparison.jsonへ記録する。過去のcertificateは各測定時点の履歴として保持する。20/20 PASSはまだ確認できず、未達の判定を手動でPASSへ書き換えない。

## 2026-10-22 詳細質問による非PASS位置の調査

前節のiteration-3（PASS 3 / UNCERTAIN 16 / WARN 1）について、判定を決めたpartitionと重なる位置候補を既存の詳細質問で追加評価した。現在のcheckoutで独立検証と再計画を行い、元のplanHashが再現することを確認してから開始した。元の20義務と判定は保持し、選んだ候補だけを調べる診断として別記録にした。詳細監査全体の網羅性を確立したものではない。

非PASSの17 ruleから196候補を選び、13 batch / 65 request / 218 evaluationを実APIで実行した。各batchは元の284 sourceのimmutable snapshotを使い、各要求の前と診断終了時にsnapshotを再確認した。既存のcandidate質問、criteria、DETAIL_FOCUS_POLICYを使い、評価promptは変更していない。13証明書は元のsnapshot hashに一致し、評価時点のcheckoutに対する独立検証にも成功した。modelは元の監査と同じjev-1.14.0。全65 attemptがHTTP 200で成功し、retryは0、usageはinput 467,428 / output 6,319 tokensだった。

候補位置の判定はPASS 146、UNCERTAIN 49、WARN 1。F04・S07・S08では選んだ候補がすべてPASSだったが、これは元のrule全体をPASSへ変更する根拠にはしない。最も高い候補はF05のsrc/git/command.ts 1〜64行（0.770 WARN）で、環境変数ガードを含む。ガードを削除したり安全性を下げたりしていない。F10はusage集計の互換境界でthrowする箇所、S03はprovider別conformanceテストの有限な分岐、S04は研究文書中のコード例を含む位置だった。これらの候補について、追加変更を必要とする独立した失敗は確認できていない。

F06の最大候補はtest/architecture.test.ts 1〜64行（0.670）。この位置にあるprocess.cwd()への依存は、別のdirectoryからテストを実行すると、そのdirectoryの.agent/domain-map.jsonを読もうとして失敗することを実際に再現できた。テスト自身のimport.meta.dirからrepository rootを求める1行修正を行い、同じ外部directoryからの実行が4成功・1失敗から5成功・0失敗に変わることを確認した。テストが検証するrepositoryを固定する修正であり、監査対象や判定条件を減らしていない。

F03の最大候補は同ファイル289〜352行（0.570）。依存関係を判定するinspectSourceFileが本文もreadFileSyncで取得していたため、取得は呼出側のarchitectureErrorsへ移し、本文を引数として渡す形にした。正常な本文と禁止I/O importを、実ファイルなしで検査する回帰テストを追加した。旧実装では両方がENOENTで失敗し、修正後は両方成功した。scanner、所有domain、禁止global/I/O、循環参照の検査内容は保持した。

修正後の関連テストはrepository内・外とも7成功。全体回帰は897成功・5 skip・0失敗、61ファイル、4,488 assertion。型チェックとBiomeも成功した。production codeやbuild対象の変更はないため、前節で成功したbuildは繰り返していない。今回のソース差分はtest/architecture.test.tsとこの研究記録のみ。先行ターンの修正と、既存のtest/install-ps1.test.tsの変更も保持している。

診断証跡は/private/tmp/noulint-detail-evidence-20261022.F2kejG/に保存した。plan.json、results.json、batch-*-certificate.json、batch-*-verify.jsonが追加照会、architecture-external-cwd-*.log、source-inspection-*.logが反例と修正後、regression-tests.log等が回帰を記録する。診断は修正前のsnapshotに対する履歴であり、変更後のtreeに対する証明とは区別する。この節を含む次の全体自己監査はself-certificate.json、独立検証と再計画はself-verify.json、初期・変更前との比較は対応するcomparison JSONへ保存する。

## 2026-10-22 構文解析に基づくarchitecture検査

前節を含む全体自己監査はPASS 3、UNCERTAIN 16、WARN 1、BLOCK 0だった。全284 source、20義務、181 request、3,620 answered evaluationを記録し、独立検証と再計画も成功した。この結果は/private/tmp/noulint-detail-evidence-20261022.F2kejG/self-certificate.jsonにある。F03・F06の候補位置だったtest/architecture.test.tsについて、さらに静的解析の反例を調べた。

旧tokensForは構文上の文脈を使わず字句だけを走査していた。正規表現内のprocess.envを禁止globalと誤認し、正規表現やテンプレート文字列の本文中のimportを実際の依存として数えることを再現した。一方、テンプレート文字列の直後にある本物のprocess.envは見落とした。実際のアクセスを見逃すため、単なる警告の精度問題として扱わない。

独自scannerを、既存dependencyであるTypeScript 7.0.2の非同期APIと構文木の検査に置き換えた。仮想ファイルへ渡した本文だけを解析し、存在しないパスのreadFileはnullを返して実ファイルへのfallbackを防ぐ。構文エラーや解析できないsourceはエラーにする。依存関係、所有domain、禁止global・I/O、循環参照の検査を維持した。import type、import equals、dynamic import、require、optional member callも確認した。補間式や除算中の実アクセスは検出し、文字列と正規表現の本文はコードとして数えない。

最初はsourceごとにAPIを起動したため、関連テスト9件は通ったが、全体回帰のarchitecture検査が5秒で失敗した。一つの仮想プロジェクトへの一括解析で単体実行は速くなったが、他のテストとの並列実行では応答待ちが再びタイムアウトした。4ファイルの実行でも再現したため、構文解析をtest/architecture-parser.tsの別プロセスへ隔離した。source本文は引数ではなくstdinのJSONで渡し、返されたfile・module・globalの型と、source集合の一致を検証する。APIはfinallyで閉じる。制限時間や並列実行条件は緩めていない。隔離後は4ファイル63テストと、外部directoryからの関連テスト9件が成功した。型チェックとBiomeも成功した。Windowsでパス区切りが混在しないよう仮想パスを正規化したが、Windows実機の実行は確認していない。

証跡は/private/tmp/noulint-scanner-evidence-20261022.qrmbve0q/に保存した。probe-results-before.jsonとregression-before.logが誤検出・見落としの反例、full-tests.log、full-tests-batched.log、concurrency-repro.logが途中のタイムアウト、concurrency-isolated.logとexternal-cwd-isolated.logが隔離後を記録する。全体回帰は899成功・5 skip・0失敗、61ファイル、4,491 assertionで、full-tests-isolated.logへ記録した。この節までの次の実API監査はself-certificate.json、独立検証と再計画はself-verify.json、前回・初期状態との比較は対応するcomparison JSONへ保存する。

今回の変更は静的検査の構文誤認を直すもので、モデル判定の正解や20/20 PASSを証明するものではない。評価prompt、しきい値、20 rule、監査対象、除外、provider設定は維持した。型解決や別名経由のアクセスを網羅する検査にはしていない。production codeとbuild対象は変更していない。

## 2026-10-22 module call内のcommentを含む依存の検出

前節の自己監査はPASS 3、UNCERTAIN 16、WARN 1、BLOCK 0だった。285 source、182 request、3,640 answered evaluation、全20義務の集合一致とcomplete状態を確認し、独立検証と再計画も成功した。certificate hashは01f7d254586d5b9e4afe42537e65783fc9945ab000d5467a79af80fcd31d70ef。833 / 1,053の検出済み依存関係はpartitionをまたぐ。Jev 1.14のinput 1,523,299 / output 86,814 tokens、全182 attemptはHTTP 200で、retry・failed・usage不明は0だった。証跡は/private/tmp/noulint-scanner-evidence-20261022.qrmbve0q/にある。

続けて、production側のextractSourceDependenciesがimport(/* comment */ "./dep.ts")を見落とす反例を再現した。keywordと括弧の間、引数の前後にcommentを持つrequireやimportも同じ原因で、修正前の4ケースが失敗した。空白だけを許す正規表現を使っていたため、依存のgroupingや分断数の記録から辺が欠けていた。

最初の正規表現によるcomment対応は通常のテストを通ったが、採用しなかった。文字列中のrequire風の記述を繰り返す約80KBの入力に約2.5秒かかり、その後にある実際のimportまで見落とすことを確認した。trivia-adversarial-probe.jsonとregex-prototype-replay.jsonへ記録した。空白とcommentの終端を後方走査で一度だけ求め、その表を参照してliteral引数を読む形へ変更した。同じ約80KBの不完全comment入力は約6msで処理でき、長い文字列後の実importも検出した。この値は単一環境での計測であり、一般的な速度保証ではない。

block commentの終了位置が開始位置と重なる/*/のケース、未終了comment、CR・LF・CRLF・U+2028・U+2029、非literal引数と後続の式を回帰対象にした。関連テストは47成功。Biomeの型推論はRegExp.execのnull判定を不要と警告したが、import(variable)では実際にnullになるため、このガードを維持して該当警告だけを理由付きで抑制した。終端表の作業memoryは入力文字数に比例する。動的call以外の既存パターン、path aliasの検証、method名static-import-scan-v1は維持した。

依存抽出は引き続き字句走査の近似で、計算されたspecifierやoptions付きdynamic importを含む全構文を網羅するものではない。今回の修正もsplitされたS10等の関係を同時評価した証拠にはならない。評価prompt、しきい値、20 rule、source除外、provider設定、dependencyは変更していない。

新しい証跡は/private/tmp/noulint-dependency-evidence-20261022.xbb05g6z/に保存する。regression-before.logが修正前、regression-final.logが関連テスト、full-tests-final.logとtypecheck-final.log・biome-final.log・build-final.logが最終検証。この節を含む次の実API自己監査はself-certificate.json、独立検証と再計画はself-verify.json、前回と初期状態との比較は対応するcomparison JSONへ記録する。過去の証明書を変更後treeの証明には使わない。

## 2026-10-22 S10の文脈分割と未許可要求の影響

前節までの最新の実API自己監査はPASS 3、UNCERTAIN 16、WARN 1、BLOCK 0だった。S05・S06・S09のPASSは初期測定から維持し、S10は0.450 UNCERTAIN。285 source、183 request、3,660 answered evaluationで、独立検証と再計画も成功した。certificate hashはef2aa02d429b92ba1c4aef389a51bce5cbfea473be0afbb5b69425f9391061a1。833 / 1,053の検出済み依存関係はpartitionをまたぐ。これは実行と証跡の整合性を示すが、分断された関係を評価した証明にはならない。

S10の文脈の限界を、計34,179 bytesの2ファイルで再現した。policyが具体的なstoreをimportして呼ぶ入力に、実際のJev bindingと既定の20 ruleを適用すると、2つのpartitionに分かれた。依存はcolocated: falseとなり、両端を同じ要求へ含めるS10評価はなかった。両partitionに確率0.1の合成回答を与えると、coreはpartition-localのS10 PASSと証明書を受理した。この回答はテスト用に注入したもので、モデルの正解や実APIのPASSを測定していない。

同じ入力で、実験用rule配列のS10だけをwhole-contextへ変更した。20 obligation IDとquestion definitionは同一のままだが、state-plus-longest-question-budgetで不許可となった。実際のexecutePlanとcompleteAuditResultへ通すと、provider呼出し0件、attempt 0件、全20義務がERROR、certificateはnot-issuedだった。S10以外の許可された要求も送らないのは、未許可の要求が1件でもあれば全送信を止める既存の実行契約による。既定ruleにはこの変更を適用していない。

現在のリポジトリでも同じ影響を測った。調査開始時に.noulint.jsonへdocs/の除外が追加されていることを検出したため、前回と同じ入力という前提は使わなかった。ユーザーは、docs/は監査不要な文書として除外したと説明した。この方針で変更を保持する。この入力は281 source、2,023,976 bytes。既定計画の136 requestはすべて許可されたが、S10だけをwhole-contextにした計画は137 request中1件が不許可となった。S10のrequestは2,140,932 bytesで、input-byte-budget・body-limit・state-plus-longest-question-budgetを超えた。実行経路はprovider呼出し0件、未許可1件と未送信2,584件のevaluationを記録し、全20義務をERRORにして成功証明書を拒否した。収集前後のsnapshot一致も確認した。docs/の除外を実装修正によるPASS改善の根拠に使っていない。

前回のS10の最大値を決めたsrc/audit/capabilities.ts、src/audit/system-one-usage.ts、src/review/capabilities.tsも確認した。予算判定とadapterが同じwire serializerを使う構造は、計測したbodyと送信bodyを一致させる設計だった。engineはSystemOneProvider portを使い、テストではfake providerを注入している。この範囲から具体的な依存性逆転違反を確定できず、UNCERTAINを減らすための抽象化は加えていない。

証跡は/private/tmp/noulint-s10-context-evidence-20261022.bqzx6v8g/に保存した。probe.ts・fixture-input.json・local-plan.json・joint-plan.json・probe.jsonが2ファイルの再現、repository-probe.ts・repository-probe.json・repository-failure-report.jsonが現在入力での実行制御を記録する。最初のrepository probeには集計用フィールドの指定誤りがあり、repository-probe-initial-error.logへ残した。修正後の再実行は成功した。いずれもネットワークを使わない契約検証であり、新たな実API自己監査ではない。今回のリポジトリ変更は文書のみで、評価prompt・しきい値・20 rule・既定context policyは変更していない。

## 2026-10-23 文書とツール設定のself-audit除外

### 除外したpathと理由

`.noulint.json`の`exclude`に`README.md`、`README-ja.md`、`LICENSE`、`.gitlab-ci.yml`、`.gitignore`、`biome.json`、`.agent/`を加えた。既定の20 ruleはどれも`scope: "global"`・`requiredSources: ["@target"]`で、プログラムの設計を問う。今回のpathは文書、ライセンス、CIとツールの設定、agent向けのdomain mapで、ruleが評価する対象ではない。それでも変更前の入力の約6%（119,533 bytes）を占め、計画上8 request分になっていた。除外の目的は送信量と費用を減らすことで、指摘を消すためではない。前回の実API自己監査（certificate `ef2aa02d…`、285 source）で20義務のdecisive partitionを調べ、今回のpathがどれにも含まれないことを確認した。

`tsconfig.json`と`package.json`は監査対象に残した。依存抽出は、snapshotに収録されたroot `tsconfig.json`から`compilerOptions.paths`を読む。これを除外すると設定なしとして扱われ、エラーにならないまま、このリポジトリの検出依存は1,053件から0件になる。partitionの詰め順は依存グループに従うので、関係するfileを同じpartitionに入れる手がかりも失う。`package.json`は`src/cli/cli.ts`と`test/cli.test.ts`がimportしており、除外すると依存が2件減る。どちらの数もprovider呼出しなしで計算した。`.noulint.json`自体（188 bytes）は従来どおりsourceに含まれる。

Git ignoreや設定でroot `tsconfig.json`が外れると、alias経由の依存がエラーなしに検出されなくなる。これはこのリポジトリに限らず起こるので、README両言語と設計文書に追記した。fail closedにするかどうかは別に検討する。

`src/`・`scripts/`・`test/`だけを許可する方式は採らなかった。設定は`exclude`だけを受け付けるので、後から追加したpathは既定で監査対象になる。除外したpathは1件ずつ`reason: "configured"`と設定のpointerつきでsnapshotに記録される。

### 変更前後の計画

実際のJev bindingと既定の20 ruleで、provider呼出しなしに計画を作った。変更前のsourceとrequestは前節の測定で、検出依存は除外したfileを戻して計算した。

| 項目 | 変更前 | 変更後 |
| --- | --- | --- |
| source | 281 files、2,023,976 bytes | 274 files、1,904,568 bytes |
| request | 136（すべて許可） | 128（すべて許可） |
| 検出依存 | 1,053 | 1,053（833件がpartitionをまたぐ） |

### 実API自己監査

変更後のツリー（HEAD `a2856a6`に`.noulint.json`の差分を加えたもの）で、production CLIをJevの実APIに対して実行した。実行は2026-10-22 16:09:22〜16:10:42 UTC（日本時間10月23日）で、CLIはexit 0だった。直後の独立検証と再計画は`verified`、`planHash reproduced`だった。

| 項目 | 値 |
| --- | --- |
| 判定 | PASS 3、UNCERTAIN 16、WARN 1、BLOCK 0、ERROR 0。WARNは`S02_FUNCTION_RESPONSIBILITY`の0.73 |
| provider / model | TypeSafe / `jev-latest`。全evaluationの報告modelは`jev-1.14.0` |
| 監査完全性 | 20 rule・question・obligation・ContextPlan、1 partition plan、128 partition、128 request、2,560 answered evaluation、20 aggregation result。planned、ContextPlan、evaluated、aggregated、aggregation結果、certificate状態の集合は一致し、欠落・未知・重複は0件 |
| usage | 128 attemptすべてHTTP 200。retry・失敗・usage不明は0件。input 956,920 / output 61,056 tokens |
| 依存 | 1,053件のうち833件がpartitionをまたぐ |
| hash | certificate `f99759f51dd65772bb72414ea15f2d29b94970ac34d94e961b5b9f5eb18d954e`、plan `ca7b2ecd814a6251bc0d2c99debdc7090ac8a323fe7899a16122b63ea0490a0e`、snapshot `c5b57a32529056b2821cfc194d8ae67cf371a8a31c8bc174c9022066443fae9e` |

前回の実API自己監査は183 request、input 1,529,237 / output 87,291 tokensだった。今回の128 requestのうち127件は前回とrequest hashが同じで、input tokensも同じ949,073だった。前回だけにあった56 requestの内訳は次のとおり。

- `docs/`だけを含む47件（input 503,447 tokens）。`docs/`の除外は今回より前の変更である。
- `README.md`・`README-ja.md`・`LICENSE`だけを含む6件（52,302 tokens）。今回の除外に直接対応する。
- `docs/`とCI・ツール設定・domain mapが混ざった2件（16,661 tokens）。CI・ツール設定とdomain mapだけの削減量は測っていない。
- `package.json`と`src/cli/cli.ts`・`test/cli.test.ts`を含む1件（7,754 tokens）。今回は同じpartitionに`.noulint.json`が入り、別のrequest（7,847 tokens）になった。

判定の数は前回と同じだった。同じrequest hashの2,540回答のうち1,682件で確率が変わり（最大0.09）、判定区分はPASSからUNCERTAINへ23件、UNCERTAINからPASSへ31件変わった。同じrequestでもこの程度は揺れるので、ruleごとの確率の差を今回の除外の効果とはみなさない。S04は0.45から0.38になったが、前回のdecisive partitionには先に除外した`docs/decision-provider-research.md`が含まれていた。今回は、`src/`・`scripts/`・`test/`以外のfileを含むdecisive partitionはない。

### 検証と証跡

型チェック、Biome（362 files）、全テスト（909成功・5 skip・0失敗、61ファイル、4,501 assertion）、macOS arm64 buildが成功した。テストは`bun --no-env-file test --parallel --concurrent`で実行した。

証跡は`docs/evidence/2026-10-23-self-audit-exclusions/`に保存した。`docs/*`はGit ignoreの対象なので、このdirectoryはリポジトリに含まれないローカル成果物である。`.noulint.json`の`docs/`除外により、自己監査の対象にもならない。

| file | 内容 |
| --- | --- |
| `self-certificate.json`、`self-verify.json`、`self-verify.log`、`self-audit.log` | 実API自己監査のcertificate、独立検証と再計画の結果、CLI出力 |
| `base-commit.txt`、`current-changes.patch`、`started-at.txt`、`finished-at.txt` | 監査時のHEAD、作業ツリーの差分（`.noulint.json`）、開始・終了時刻（UTC） |
| `baseline-certificate.json` | 比較に使った前回の実API自己監査のcertificate（`ef2aa02d…`）。`/private/tmp/noulint-dependency-evidence-20261022.xbb05g6z/self-certificate.json`から複製した |
| `summarize.py`、`comparison.json` | 前回の証跡の集計スクリプトと、その前後集計（MECE各段の集合、回答、usage、decisive source） |
| `analyze-certificates.mjs`、`analysis.json` | request hashの重なり、前回だけにあったrequestの分類とtokens、同じrequestでの回答の揺れ、decisive partitionのpath |
| `plan-stats.mjs`、`plan-after.json` | provider呼出しなしの変更後の計画と、`tsconfig.json`を除いた場合の依存数 |
| `excluded-edges.mjs`、`excluded-edges.json` | 除外したfileと`package.json`が持つ依存の計算 |
| `plan-package-excluded.json` | `package.json`も除外していた時点の計画。`plan-stats.mjs`と同じ処理のTypeScript版で作った |
| `validation/` | 型チェック、Biome、全テスト、buildのlog |
| `SHA256SUMS` | 上記fileのSHA-256 |

`SHA256SUMS`自体のSHA-256は`c5b58e63fd98bc1e7b0e56abead349b2a3f10fc09963437f49a954f44c77f658`である。スクリプトはrepository rootから`bun --no-env-file docs/evidence/2026-10-23-self-audit-exclusions/analyze-certificates.mjs`のように実行でき、providerへは送信しない。`docs/`へ移した後に`summarize.py`と各スクリプトを再実行し、`comparison.json`がbyte単位で一致し、ほかの出力もこの節の数値と一致することを確かめた。認証情報、Authorization header、providerのraw responseは保存していない。

この節、README・設計文書への追記、証跡の保存は、独立検証と再計画の後に行った。このcertificateは追記前のツリーに対応する。評価prompt、しきい値、20 rule、provider設定、依存抽出の実装は変更していない。

## 2026-10-23 組み込みruleのwhole-context保証

### 以前の想定

2026-10-11以降の設計ではbuilt-in ruleに`source-partitions`を許し、各partitionの回答を最大値で集約すれば監査を完了できるとしていた。独立検証でsource byteの被覆、partition・request・evaluationの対応、集約を確認できるため、証明書も完全性を示すと扱っていた。

### 今回確認した根拠

独立検証が示すbyte被覆と評価集合の完全性は、providerへ各partitionが送られたことと、保存された結果が計画に対応することまでである。異なるpartitionにある定義、呼出元、設定を同じ評価で比較した証拠にはならない。既定のS10を含む20 ruleは関係を問う場合があり、partitionごとの回答だけから必要な関係全体の評価を導けない。過去の証明書にも、partitionsをまたぐ依存が同時に評価されたことを示す証拠はない。

### 現在の判断

組み込み20 ruleは`whole-context`を要求する。rule definition versionは2へ更新し、10個のFunctional ruleと10個のSOLID rule、question ID、question definition version 1、instructions、criteriaは維持する。必須context全体が現在のbinding予算に収まらない場合はprovider requestを1件も送らず、全obligationを`ERROR`にし、成功certificateを発行しない。安全性を示すpartition-local証明がない状態を成功扱いしないためである。

`source-partitions`は、明示的に選択したcustom rule向けに残す。この方式を使うcertificateが示すのはpartition-local評価であり、partitionをまたぐ関係の評価ではない。派生detail questionは親policyを継承し、rule definition version 2を使う。question anchorの型と内容を検証し、whole-contextの親ruleではpartition割当metadataをmanifestへ付けない。候補位置は質問文に含める。

変更は既存の`contextPolicy`を組み込みruleへ適用し、契約を保証できない監査をfail-closedにする範囲に限る。2026-10-11の実API自己監査とそのcertificateは、当時のpartition-local契約についての履歴として残す。現在のwhole-context保証の根拠には使わない。

同じレビューで、既存の型互換窓口から7つのnamed type exportが欠落している問題、architecture testがbare builtin importとelement accessによるglobal参照を検出しない問題、CI verifyにBiomeが含まれない問題も確認し、型export、AST guard、CI lintを修正した。CLI helpと関連文書も現行のcontext policyへ合わせた。

### コンテナでの回帰検証

機密ファイルと実際のGit metadataを含めない作業ツリーのsnapshotを作り、コンテナで検証した。sourceと依存パッケージはread-onlyでmountし、一時領域だけを書込み可能にした。外部networkを無効にし、空の環境から必要な変数だけを渡した。Bunは1.4.2、TypeScriptは7.0.2、Biomeは2.5.14を使用した。

| 検証 | 結果 |
| --- | --- |
| `bun --no-env-file test --parallel --concurrent` | 61ファイル、915成功、5 skip、0失敗、4,486 assertion。skipはWindows / PowerShell専用の5件 |
| `bun --no-env-file ./node_modules/typescript/bin/tsc --noEmit` | 成功。既存の型互換窓口から7型をimportするfixtureも対象 |
| `bun --no-env-file ./node_modules/@biomejs/biome/bin/biome ci .` | 363ファイル、成功 |
| `bun --no-env-file scripts/build.ts` | Linux arm64のbuild成功。生成バイナリの`--version`と`--help`も成功 |

初回の全テストでは、一時領域の実行権限がないためmock scriptを起動できなかった。一時領域に実行を許可して解消した。また、既存の設定復元テストは、同一inodeへの変更と復元がfilesystemの同じtimestamp刻みに収まると不安定だった。元のbytesへ戻した後にmtimeを明示的に変え、metadata差を確実に観測できるfixtureへ修正した。snapshotの本番処理や、観測できない任意のABAに対する保証は変更していない。

### 自己監査の実行と証跡照合

production CLI経路を使って、このsnapshotのproject監査を実行した。実際の認証情報は渡さず、外部networkも無効にした。実APIに対するconformance検証ではない。CLIはbudget admissionでexit 2となり、成功certificateを発行しなかった。同じsnapshotから別途再計画し、失敗証跡のplan・snapshot・rule manifest・question manifestのhashと、obligationの集合を照合した。

| 段階 | 確認した状態 |
| --- | --- |
| Source | 275ファイル、1,912,895 bytes。再計画のsnapshot hashが失敗証跡と一致 |
| Rule / Question | 20 rule（definition version 2）、20 question（definition version 1）。各manifest hashが一致 |
| AuditObligation / ContextPlan | 各20件。計画と失敗証跡の集合が一致。各contextのbyte被覆は完全で、missing sourceは0件 |
| Provider Evaluation | 全文contextの計画requestは20件、許可は0件。provider試行・回答は0件。全20件が`ERROR`・`generated-not-sent` |
| Aggregation / Certificate | いずれも`not-issued`。certificate fileも存在しない |

再現したplan hashは`564b919ca69c9d2fc81c72deb98d106fa3044bb99d3397f87c2699098bf2ec38`、snapshot hashは`c3221f63b2b6a751976da94f8042065e8562493233241c0393194b837a8b2164`だった。これは同一snapshotでの照合であり、filesystem identityが変わる別snapshotとのhash一致を求めるものではない。

Noulint自身の全文は現在のJev binding予算に収まらず、自己監査の判定は`ERROR`である。これは必要なcontextを評価できない場合のfail-closed動作を確認した結果であり、監査成功や実API検証の代わりにはしない。budget、prompt、source除外は変更していない。Noulint coreのproduction readinessは未承認のままで、provider readinessも更新していない。

検証log、隔離実行runner、自己監査の照合scriptは`/private/tmp/noulint-fixes-20261023/container-validation-agent/`に保存した。最終結果は`logs/full-final.log`、`logs/typecheck-final.log`、`logs/biome-final.log`、`logs/build-exec.log`、`logs/self-audit-verified.log`にある。

## 2026-10-23 legacy質問criteriaの検証とsource収集の不足

調査中にHEADが30ea328へ更新され、作業ツリーが差分なしになっていることを確認した。このコミットは組み込み20 ruleをwhole-context・definition version 2にしている。以後の検証はこの実装を基準とし、過去のpartition-localな3 PASSを現在の契約での達成数として扱わない。既存の変更は再適用していない。

src/audit/coverage/plan.tsの公開legacy APIは、NoulQuestion.criteriaの値を実行時に検証せず、manifestをhashしていた。undefinedとnullはcanonicalJsonの既存仕様で同じ表現になるため、不正なcriteriaを持つ質問同士が同じmanifest hashへ正規化される。createAuditPlanがcriteria.trueにundefinedまたはnullを持つ質問を受理することを、2件の回帰テストで確認した。修正前は両方とも失敗した。

MECEのrule manifestで使っていたisNoulQuestionを、型の所有元であるsrc/audit/questions.tsへ移した。MECEは同じ関数本体を同じ箇所で使い続け、legacy計画もhash前にこの検証を呼ぶ。不正なcriteriaはrule-manifest段階で拒否する。canonicalJsonの仕様、評価prompt、判定しきい値、20 rule、whole-contextの既定値は変更していない。正常な質問のmanifestを作る方法も維持した。

修正後の関連テストは40成功。全体はbun --no-env-file test --parallel --concurrentで917成功・5 skip・0失敗、61ファイル、4,488 assertionだった。skipはWindowsとPowerShellを必要とする5件。型チェック、Biome ciの363ファイル、macOS arm64 buildも成功した。変更したcoverage/plan.tsは通常のBiome対象から外れているため、VCS ignoreを無効にした個別検査でも成功を確認した。整形とimport順序の修正は、このファイルと追加テストに限定した。

source収集の不足は残っている。ファイルシステムから独立に列挙したproductionの180ソースと監査収集結果を比べると、src/audit/coverage/の5ファイルが欠けた。現在の収集全体は275 sourceで、5件はいずれもgitignore理由で除外されている。5ファイルはGit未追跡のため、今回のcoverage/plan.ts修正も通常のgit diffには現れない。修正済みの実体は外部証跡のignored-runtime-sourcesへ保存した。

production sourceをすべて収集できることを検査する回帰テスト案は、既存architecture testのsource列挙を再利用して作った。現在の収集で不足5件を検出することを確認し、source-membership-regression.patchへ保存した。ignore設定の1行修正は許可待ちのため、回帰テスト案も本体へは適用していない。Gitのindexや履歴を変更する操作は行っていない。

証跡は/private/tmp/noulint-source-coverage-evidence-20261022.BezN8KCW/に保存した。criteria-before.logとcriteria-after.logが修正前後、full-tests.log・typecheck.log・biome.log・biome-hidden-plan.log・build.logが検証を記録する。source-membership-before.jsonは現在の不足を記録し、prior-scope版はHEAD更新前の入力として分けた。現行whole-contextでの自己監査と完了条件の照合は、同じdirectoryのself-audit.log、self-audit-evidence.json、completion-audit.jsonへ別に保存する。

追記（2026-10-23、適用承認後）。ユーザーの許可を受け、.gitignoreへ !src/audit/coverage/ を追加し、本番ソース5ファイルを監査対象へ戻した。独立に列挙したsrc以下の180ファイルすべてが、収集した280 sourceに含まれる。今後の収集漏れを検出する回帰テストも適用した。修正前は不足5件で失敗し、修正後は成功した。全体テストは918成功・5 skip・0失敗、4,489 assertion。型チェック、Biome ciの368ファイル、macOS arm64 build、git diff --checkも成功した。新たに検査対象となった2ソースの整形とimport順序を修正した。5ファイルはGit未追跡のまま保持している。

同じsnapshotから、本番計画で最小の全文requestを選び、実際のJev APIへ送信した。全280 source、1,946,176 bytesを含むF02の単一質問で、wire bodyは2,062,144 bytes。通常モードとTypeSafe-Danger-Zone-Long-Context: true付きの2回とも、HTTP 400、detail.error_typeがmax_tokens_exceededとなった。本文のSHA-256は両方ともf8fbd51b3a47256dd2f920ab9cac192ebf468295b78a438fecf51c167d1dbd07で、送信前後のsnapshot一致も確認した。使用量は返されず不明。自動再試行は行わず、既定bindingの予算、評価prompt、rule、判定しきい値は変更していない。20問の監査結果や成功certificateは得られていない。

[TypeSafeの公式モデル仕様](https://docs.typesafe.ai/models)では、長文脈ヘッダーでrequestとquestionの上限がともに262k tokensになる。[公式エラー仕様](https://docs.typesafe.ai/api/errors)のmax_tokens_exceededはcontext超過を示す。今回の応答には実token数とmodel versionがなく、それらは確定できない。ClefとClef-flashも既存bindingと公式仕様を再確認したが、長いstateを切り詰めるため、安全な全文評価の条件は確立していない。[Clef](https://developers.cloudflare.com/workers-ai/models/clef/)、[Clef-flash](https://developers.cloudflare.com/workers-ai/models/clef-flash/)。今回Cloudflareへの追加送信はしていない。

この追記の証跡は/private/tmp/noulint-whole-context-probe-20261023.vGcOyrhS/へ保存した。probe-input.jsonとimmutable-input.jsonが入力、attempts.jsonと各response.txtが2回の実API結果、post-provider-snapshot.jsonが送信前後の一致を記録する。容量確認用の一時scriptからローカルadmissionの外で送信しており、本番CLIの完全性検証を成功した扱いにはしていない。現行のwhole-context契約による20/20 PASSは未達成である。

## 2026-10-23 ユーザー設定によるカスタムSystem One provider

### 以前の前提

CLIのprovider選択は環境変数に置き、System One providerとmodel bindingはコードのcatalogへ登録する設計だった。provider固有の挙動を追加するにはadapterとregistry変更が必要だった。

### 確認した根拠

標準System One wire形式を使う接続は、endpoint、request model、response model規則、認証参照、追加header、budget、readinessを設定から決められる。request body生成、admission、strict response validation、attempt ledger、retry、集約、MECE検証は既存の共通経路で扱える。Bun組み込みの`Bun.TOML.parse`で解析するため、依存追加はない。

### 現在の判断

CLIは`~/.config/noulint/config.toml`だけを読み、`model_provider`と論理`model`を選択する。custom providerは`model_providers.<id>`へ定義する。project設定とrepository内設定はproviderの定義・選択に使わない。設定ファイルがない場合は従来の環境変数選択を使う。

組み込みは`typesafe / jev`、`cloudflare / clef`、`cloudflare / clef-flash`で選ぶ。`typesafe`と`cloudflare`は予約IDである。選択と環境変数が競合すれば送信前にエラーにする。認証情報は選択したproviderのものだけを送信時に読む。`NOULINT_API_URL`と`NOULINT_API_KEY`はTypeSafe専用として現行動作を維持し、将来削除する方針を文書化した。

custom adapterは既存の`createSystemOneAdapter`、`wireBodyFor`、admission、exchange、`normalizeSystemOneResponse`を利用する。形式は`{ model, state, questions }`で、pathは`/v1/systemone`に固定する。`noul`、`choice`、`score`を受け付け、question IDを保持する。provider固有のresponse補正は適用しない。既存の共有retry契約を使い、HTTP 200かつ妥当なresponseだけを成功とする。

budgetはJevのローカルadmission値をcustom初期値として使う。これらはprovider側のcapacityを保証しない。custom readinessのvalidationは常に`pending-evidence`で、`baseline`宣言は`ready`を意味しない。certificateはcustom bindingの証跡を記録するためversion 3、built-inはversion 2、bundleはversion 1を保つ。定義hashはbindingと公開定義をhashし、API key、展開済み環境値、静的header値を含めない。証明書はheader名と、`env_key`が指定された場合の環境変数名を記録する。`--replan`はcertificateに含まれるcustom bindingを検証して再利用し、現在のユーザー設定とcredentialを読み直さない。

### オフライン検証

実装後の最終検証では、`bun --no-env-file test --parallel --concurrent`が962件成功、5件skip、0件失敗（65 files、4,739 assertions）となった。skipはWindowsとPowerShellが必要な5件である。`bun --no-env-file run typecheck`、Biomeの`check src scripts test`（285 files）、macOS arm64 build（134 modules）、`git diff --check`は成功した。生成binaryの`--version`と`--help`も成功し、設定ファイルが不正な起動は終了コード2で失敗した。初回の全件実行では956件成功、5件skip、3件失敗だった。2件はstrict validatorが拒否するretry policyをfixtureが指定していたためで、fixtureを共有契約に合わせた。残る1件は既存エラー文言との互換性で、文言を維持した。修正後の最終suiteではいずれも再発していない。

オフラインの赤確認では、`Retry-After`と`Retry-After-Ms`のhintがそれぞれ0.8秒と25 msの場合、大きい方の800 msが選ばれ、旧100 msのdelayを上書きすること、TOML dateがheader mapとして受理されないこと、header名・値・未宣言header・欠落headerの検証とadapter入力のmutation隔離、custom providerのCLI registry経路、certificate version 3のreadiness改変拒否を確認した。custom provider経路の5件の異常入力は失敗し、v3 readinessの改変と再hashでは旧verifierが受理する一方、新verifierは拒否した。TypeSafe/JevおよびCloudflare/ClefとClef-flashの同一fixture比較では、binding、plan hash、certificate hash、本体の互換性を確認し、旧・新verifierともv2証明書を検証した。

承認された1回の実API conformance requestでは、標準3問（`noul`、`choice`、`score`）を送信し、HTTP 200の応答をstrict validatorが受理した。Jevが報告したモデルは`jev-1.14.0`、使用量は入力417・出力69 tokens、attemptは1、retryは0だった。この入力での成功であり、既知のscore conformance問題全体が解消したとは結論しない。Cloudflareへの送信はない。custom provider readinessは引き続き`pending-evidence`である。

承認されたproduction CLI自己監査は2回ともprovider requestを送らず、ERRORでfail closedした。最終runでは290 sources、2,062,041 bytesから20 rules、questions、obligations、context plans、planned requestsを生成したが、20 requestすべてadmissionで拒否され、状態は`generated-not-sent`となった。aggregationとcertificateは発行されず、snapshotは開始時と終了時で一致した。計画hashは`71a421d940f63deae7e4ab3fb78501eca6ef3b935e29111271cef33b7386892b`、snapshot hashは`33cbf634978f132a920ce787bfa892f89952e2084a8c834e25ec76ade60851c6`である。この結果はMECE自己監査の成功やproduction approvalを示さず、whole-context監査の完了条件は未達成である。選択したTypeSafe bindingの予算では全文を評価できず、未送信の`ERROR`とした。

証跡は`/private/tmp/noulint-custom-provider-20261023.e76j233m/`に保存した。`tests-result.json`、`typecheck-result.json`、`biome-result.json`、`build-result.json`、`binary-smoke-result.json`、`conformance-live-result.json`、`self-audit-result.json`と`self-audit-failure.json`、`compatibility-result.json`が結果を記録する。選択されたTypeSafe credentialの値は出力せず、変更ファイル、native binary、監査artifactに含まれないことを確認した。実API request body、認証値、秘密情報はこの研究記録へ含めていない。
