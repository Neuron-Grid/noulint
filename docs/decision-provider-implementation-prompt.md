# 新しい実装スレッドへ渡すプロンプト

同じNoulintチェックアウトを開いた新規スレッドへ、下の本文をコピーしてください。相対パスはプロジェクトルート基準です。最新方針では、Cloudflareの入力完全性保証を利用条件にせず、TypeSafe/JevとClef/Clef-flashを利用できます。切り詰めの可能性とPASSの限界を警告し、応答は厳密に検証します。2026-10-08、基準HEAD`405fe62`からの変更と実際の検証結果は計画末尾を参照してください。過去の送信前停止は履歴であり、現在の利用条件ではありません。

```text
このNoulintプロジェクトで、TypeSafe AI/JevとCloudflare Clef/Clef-flashの明示的な選択・利用を維持し、現在の実装と検証結果を確認してから必要な作業を進めてください。

まず、以下の保存済み文書を順に読んでください。前の会話を知っている前提で進めないでください。
1. docs/decision-providers.md
2. docs/decision-provider-research.md
3. docs/decision-provider-implementation-plan.md

これらは2026-10-07、HEAD 599928eを基準にした設計・調査からの履歴です。最新の再調査は2026-10-08、HEAD 405fe62（開始時クリーン）です。古い未コミット状態や構文エラーの記録を現在の状態とみなさないでください。P1の共通境界・TypeSafe・厳密な応答検証、NOULINT_PROVIDERと公開providerオプション、内部createClefProbeは実装済みです。最新のユーザー指示は、Cloudflareの契約としての入力完全性保証を利用条件にしないことです。通常経路はcreateClefEvaluatorでREST送信し、createClefProbeは診断専用として残します。runReviewRequestは非空のCloudflareレビュー前に完全性の警告を1回出します。現在の作業ツリー、実際の呼び出し元・テスト、公式資料を再確認してください。文書更新はユーザー承認済みです。

ユーザーはCLOUDFLARE_ACCOUNT_IDとCLOUDFLARE_API_TOKENを.envに用意しました。値は表示・保存しないでください。GET /accounts/{account_id}/subscriptionsはHTTP 403・code 10000でWorkersプランを確認できませんでした。その後、ユーザーが「無課金条件を確認できていません」に対し「問題ない、実行して」と明示的に許可したため、短い無害なテキスト・Noul2問でFlashとClefを各1回、合計2 POSTしました。両方HTTP 200、success true、errors/messages空、要求ID完全一致・Noul・model・usage検証成功です。各usageはinput_tokens 237、output_tokens 0でした。再試行・並列送信・リポジトリコード送信はしていません。許可された初回2 POSTは実行済みなので、追加送信は範囲と予算を確認してからにしてください。Workersプランや請求額は未確認のままで、この許可を入力完全性の制限解除への承認と解釈しないでください。

その後の追加依頼で少量試験が許可され、Flash/Clefのモデルschemaを各1 GET、無害な構造化state・2問を各1 POSTしました。いずれもHTTP 200、各POSTのusageは244入力・0出力tokensで、再試行とリポジトリコード送信はありません。サービスschemaにもstate切り詰めが残り、完全性を保証する契約は未確認です。この方針変更前の再調査ではproduction変更をしていませんでした。当時のローカルCLI --project確認はHTTPを拒否する境界を差し込み、ERROR・終了コード2・HTTP試行0・判定0でした。実モデル自己監査ではありません。これらを方針変更後の検証結果と混同しないでください。最新結果は実装計画末尾に記録しています。Jev監査を理由なく繰り返す必要はありません。追加送信の権限をこの履歴だけから推測せず、現在の依頼で確認してください。

推奨構成は、state/questionsを受けて検証済みReviewResultを返す共通境界と、サービス別アダプターです。TypeSafeは既存SDKを維持し、ClefはRESTで呼びます。URL、認証、modelの制約、封筒、SDK固有エラーはアダプターに閉じ込めてください。本体のNoul質問型もSDK非依存にします。不要なSDK・Workersデプロイ・汎用プラグイン基盤・新規依存は追加しないでください。

特に次を守ってください。
- Clefの長いstateは自動切り詰めと文書化されていますが、完全性保証の取得は利用の前提ではありません。PASSは返却判断への集計であり、全文評価を保証しないと警告・文書で明示してください。アダプターは収集済みstateを追加で切り詰めず送信し、通常bodyは13 MiB、内部probeは16 KiBを超えると送信前ERRORです。これらはtoken数・完全性・無課金の保証ではありません。既存の差分補足contextの上限は維持します。Clefの独自token分割は追加せず、413はERRORとして扱います。
- ClefのURLは@cf/cloudflare/clef、body.modelはclefです。Flashも対応を揃えます。詳細質問の内部IDにある「:」は、Clef内で安全なwire IDへ対応付け、応答時に復元してください。
- 通常・詳細の回答を要求IDと完全一致で検証し、type=noul、有限な0..1の確率、model、usageを確認してください。wireのtype検証はアダプター境界で行い、詳細処理はtypeを含まない内部ReviewResultを受け取るよう、既存の検証を移してください。欠落を補わずERRORにします。Noulにconfidenceを捏造しないこと。
- TypeSafe既定、カスタムURL、HTTPS、リダイレクト拒否、秘密非表示、dotenv等のautoload無効化、help/version、送信対象なしで認証・HTTP不要、既存の分割・詳細・終了コードを維持してください。公開APIの旧オプションもTypeSafeとして維持します。
- 実API・外部へのコード送信は、現在の依頼で認証と許可を確認し、必要な回数に限定してください。通常のdotenv autoloadは無効のままにし、診断時だけ必要な値をメモリへ明示的に読み込みます。キーを表示・保存せず、実API未検証を動作検証済みと報告しないこと。少量送信を無課金の証拠にしないこと。障害時の他サービスへの自動転送は禁止です。

最新の採用方針に従ってP0〜P4の進捗・判断・検証結果を追記してください。完全性保証を必須とした初期P0の停止条件を、現在の利用条件へ戻さないでください。通常応答の完全一致検証に伴う既存の部分回答fixture更新を忘れないでください。HTTP境界だけを差し替えた契約テストと、CLI・公開API・分割・詳細の回帰テストを追加してください。

README.md、README-ja.mdと保守担当者向け文書も実装と一緒に更新してください。現在の設計記録を、実装済み機能の説明と混同しないこと。関連テスト、bun --no-env-file run typecheck、bun --no-env-file test、bun --no-env-file run buildを実行し、ホスト向けバイナリのhelp/versionを確認してください。未実行や失敗を成功扱いしないでください。

src/config/api-config.ts:1のapikexportは、P1時点ではエディタbufferだけでしたが、P3の編集前にはディスクにもあり、設定拡張に合わせて構文を修正しました。由来は断定していません。既存の.gitignore・README・docs変更を戻していません。現在の差分を再確認し、ユーザーの変更を無断で戻さないでください。

画像入力、Choice/Score追加、自動フェイルオーバー、判定閾値変更、無関係な修正、コミット、新規ブランチ、公開・デプロイは依頼範囲外です。

最後に、変更内容、互換性、対応範囲、実行した検証と結果、残る未確認事項を報告してください。Clefが利用できることと、入力完全性やモデル品質を保証できることは分けて報告してください。
```

このプロンプトだけで前の会話への依存をなくし、実装担当者が保存済みの根拠・工程・完了条件から着手できます。
