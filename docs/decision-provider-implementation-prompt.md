# 新しい実装スレッドへ渡すプロンプト

同じNoulintチェックアウトを開いた新規スレッドへ、下の本文を渡してください。現行要件は、Cloudflareの正式保証ではなくNoulint自身の実行時完全性検証です。旧「正式保証待ち」と中間の「警告だけで続行」はどちらも撤回済みです。実装は作業ツリーに存在します。最終ローカル検証とTypeSafe自己監査は完了しました。次の担当は実装を作り直さず、未コミット差分を確認して残るHosted受入検証と全体入力上限の問題に取り組んでください。更新日: 2026-10-10。

```text
このNoulintプロジェクトで、TypeSafe/JevとCloudflare Clef/Clef-flashの明示選択を維持してください。production実装は作業ツリーにあります。最初にコード・テスト・未コミット差分を確認し、欠けている検証だけを完了してください。現行境界を再設計したり、quota結果からClefを本番検証済みと扱ったりしないでください。

最初に読む文書:
1. docs/decision-providers.md の Runtime audit integrity
2. docs/decision-provider-research.md の Current decision: runtime integrity
3. docs/decision-provider-implementation-plan.md の末尾の現行実装・検証記録
4. README.md / README-ja.md の設定・完全性・費用・プライバシー説明

現行要件:
- Cloudflare Hosted RESTは信頼境界の外側です。正式なreject-on-overflow、切り詰め通知、正確なtoken予算の契約取得を実装の必須条件に戻さないでください。
- その代わりSource / Question-Rule / Evaluation / Aggregationの4層をNoulintで検証します。いずれかが不完全・不明なら通常PASS/WARN/BLOCKを返さずERRORです。警告だけで続行しません。
- AuditObligation = Scope * Ruleを基本単位にします。planned = evaluated = aggregatedとrequest証跡の義務集合を、missing/duplicate/unknownを含めて検証します。HTTPやchunk数だけを数えて完了としません。
- source snapshotは収集済み入力のclone/deep-freeze、path、UTF-8 byte length、content hash、core rangeを持ちます。coreの和集合は対象全体、共通部分は空です。contextの重複は所有権ではありません。最初のHTTP前とcertificate公開前に完全なReviewInputを再収集して照合し、contentまたはmembership mismatchはERRORです。Clef projectは全ファイル一括評価を必須とし、上限超過時は追加のfile-group partition要求を送らずERRORにします。単独ファイルを黙って切りません。diff本体がcore、ソースファイルはcontextです。
- 既存の質問、criteria、閾値、TypeSafe SDK経路を勝手に変更しません。rule manifestはversion/applicability/question/criteria/hashを固定します。質問batchと詳細候補も事前計画し、全IDを集約まで追跡します。

Clef adapterの現行検証:
- state objectは決定的JSON文字列へ変換します。同じmodel・質問集合で、空baseline、actual、十分大きいsuffix probe、段階的paddingを測ります。digits/spaces paddingは指数的に増やし、成長域の後は最大4096-byte刻みで伸ばします。dynamic ceilingを使い、256000を固定しません。
- 少なくとも3つの異なる増加状態、2回以上のusage増加、3点plateauを必須にします。baseline < actual < actual+probe < observed ceiling、probe増分32 tokens以上、probe-only増分との差3 tokens以内、同一inputのinput usage反復安定性を検証します。output usageは別に扱います。
- cacheはevaluator内のmodel/question-set単位です。毎評価でbaselineとactualを前後測定し、cache hitでは4096-byte刻みを2回追加してceilingを再確認します。padding doublingで代用しません。未知・不安定・不整合ならrun内evaluatorを無効にします。
- 採用するのはprobeなしactualの回答だけです。probeに対するモデル回答を入力到達の証明に使いません。公称65,536、公開helperの16,384、文字/token比、小chunk、公開tokenizerとの同一性を受入条件にしません。
- actualまたはactual＋suffixのusageが観測ceilingに到達した場合はInputLimitErrorです。actual HTTP 413/code 5021もcontext上限です。他の413はRequestBodyLimitErrorです。detail question batchはactualの入力上限で分割できますが、全文contextは維持します。project filesの分割で完全性不足を回避してはいけません。probe-onlyの飽和・増分不整合、校正中の413、校正不能を分割で黙認しません。
- actualを含む合計はcold校正で最大29要求、cache hitでも12要求です。cacheはevaluator内だけでCLI実行間には持ち越しません。各body13 MiB・各要求120秒、校正最大19段階です。run全体の費用上限ではありません。表示usageはactual応答分、evaluationとintegrity/conformanceのrequests・known/unknown usageは別集計です。HTTP rejection、retry、status `0` transport failureを含むrequest countを保持し、usage不明はunknownにします。カウンターを請求額とみなしません。失敗HTTPの自動再試行はありません。

応答と証跡:
- 要求IDと回答IDの完全一致、wire ID復元、短いmodel名の完全一致、schema/type、有限な[0,1]、正のinput usageと非負のoutput usageを厳密検証します。重複JSON keyはescape後の同一性も検査します。欠落、余分なchoice/score/schema、NaN/Infinityを補完せず拒否します。
- clientは要求fingerprintをprovider evidenceと照合します。snapshot/rule/plan hash、obligation状態、serialized state/question hash、usage、集約結果とhashを内部certificateで追跡します。秘密やsource本文を証跡ログへ保存しません。正常出力と成功certificateは通常・詳細すべてが揃ってから出します。
- createClefProbeは16 KiB上限の単発診断専用で、完全性を検証しません。通常監査をこの経路へ迂回させないでください。

根拠と限界:
公開HF実装はClef ed3eed331870db2eff4b0db01237128ede8a00ce、Flash fde727a287004204b7518dcc983fe64379776712を参照しています。encode_recordはsystem/質問/criteriaを予約してstate末尾を切り、systemoneのusageはlen(encoded.input_ids)です。Hostedで同じ契約は未確認です。現行方式は「usageが有効入力を安定した上限まで数える」という実測で検査する動作仮説で、任意の隠れた前処理や虚偽の計数の暗号学的証明ではありません。モデル精度とも分離してください。

過去の履歴:
2026-10-07の初期設計と405fe62での停止記録は旧要件下の履歴です。その後の警告のみの中間実装も現行仕様ではありません。2026-10-08の短文・構造化state実API試験は237/244 input tokens、0 output tokensでしたが、REST診断であり現行conformanceの成功ではありません。2026-10-09のHosted校正は必要なplateau前にdaily quotaで止まりました。過去の小入力fixtureを通常accept/cache recheck/saturation rejectionの証拠に転用しないでください。過去の実行許可から新しい外部送信の承認を推測しないでください。

現在の実APIと検証状況:
- 公式model pagesで確認したendpointは`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef`と`/client/v4/accounts/{account}/ai/run/@cf/cloudflare/clef-flash`です。詳しいusage列、413/5021、Flashの256000 saturation candidate、429 quota、81-request summaryは`docs/decision-provider-research.md`の2026-10-09節を参照してください。
- 3-point plateauを確立できていません。normal accept、cache recheck、saturation rejectionはHostedで未検証です。Clefを本番検証済みと報告せず、quota errorへ自動再試行しないでください。UTC 00:05、06時台、19時台（最終確認は2026-10-10 JST）にも両modelはquota errorでした。最終追試の`--cache`も最初の429で停止し、cache検証には到達していません。実アカウントplanとinvoiceは未確認です。
- TypeSafe production `--project --details 3` self-auditは最終コードでPASS（終了コード0）です。36 HTTP requests、27 known usage responses（587891 input、12331 output tokens）、9 unknown HTTP 400 responses。18 partitions completed、blocked 0、incomplete 0。非PASS判定23件から詳細3件を評価しました。request/reportのUNCERTAINを精査しましたが、追加修正を要する設計欠陥は確認できませんでした。unknown usageのCLI処理bugは修正済みで、最終CLI集計は独立したHTTP計測と一致しました。初回の履歴と2回分の合計はresearch recordを参照してください。
- Clefのcertificate付きrepository self-auditは未完了です。両モデルとも最初の全体要求がHTTP 413で拒否され、追加partitionを送らずERROR（終了コード2）になりました。quota回復だけでは全体入力上限とファイル間関係の問題は解消しません。
- 最終offline regressionは336 passed、5 skipped、0 failed（24 files、5730 assertions）。Typecheck、Linux ARM64 build、host binary help/version、Biome 2.5.14 lintは成功。Biomeは0 errors、9 warnings、79 informational findingsで、control-regex lint issueは修正済みです。新規2ファイルのformat checkとgit diff --checkも成功。repository全体のformat/import checkがcleanという意味ではありません。
- 手動再現には`bun --env-file=".env" "scripts/verify-clef-hosted.ts" clef`を使い、Flashではmodelを`clef-flash`にします。既定はnormal校正1回です。任意の`--cache`は同じevaluatorで中サイズ入力を追加評価し、`--overflow`はnormal成功後にsynthetic overflowの拒否を検証します。追加要求は課金対象になり得ます。通常テストはこのスクリプトを呼びません。

維持する制約:
- TypeSafe既定、HTTPS、redirect拒否、秘密非表示、dotenv autoload無効、help/version、対象なしでHTTP/認証不要、別providerへの自動fallback禁止。
- Clefの収集は全文context、fatal UTF-8、外部diff/textconv無効です。読取不能/未対応sourceやcontext欠落はERROR。TypeSafeの既存context上限・skip動作は維持します。
- 既存のignore/機密/生成物除外範囲を確認してください。機密パス除外はsource contextとproject sourceだけで、非ignoreのdiffには機密内容が残り得ます。範囲を無断で変えたり安全だと断言したりしません。
- 内蔵ルールは全体contextを必要とします。Clefは一括評価の上限超過時点で停止し、追加partition要求・certificate・通常判定を出しません。TypeSafeの既存partition意味論は維持し、Clef形式certificateは発行しません。
- snapshotはメモリ収集結果の固定であり、Gitと全ファイルを同時刻に固定するtransactionやABA変更の証明ではありません。file partition間の関係も一括評価と同等ではありません。

コードを変更した場合は関連テスト、全回帰suite、typecheck、build、Noulint、Biome lintを再実行して記録します。文書の事実更新だけで、完了済みのTypeSafe self-auditを繰り返す必要はありません。quota回復後は明示された送信範囲と費用条件で両モデルのproduction evaluatorを校正し、normal accept、cache再確認、飽和拒否を確認してください。全体入力の413は別問題であり、ファイル分割や監査対象の縮小を完全性証明へすり替えてはいけません。未達項目は理由とfail-closed状況を報告し、成功扱いにしません。秘密値、生レスポンス、repository本文を不用意に保存・表示しません。

READMEだけでなく、このpromptを含む設計・研究・保守文書を検索して更新してください。過去の判断を改竄せず、現行判断・実装済み検査・残存リスク・再調査条件を区別します。依存追加、画像/Choice/Score、閾値変更、無関係な修正、commit、branch、公開・deployは依頼範囲外です。

最終報告では根本原因、完全性モデル、4層の保証、Clef検出方式、fail-closed条件、実装、テスト、実API、文書、残存リスク、未完了事項を分けます。テスト成功だけを入力完全性の証明にしないでください。
```
