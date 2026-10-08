# 新しい実装スレッドへ渡すプロンプト

同じNoulintチェックアウトを開いた新規スレッドへ、下の本文を渡してください。現行要件は、Cloudflareの正式保証ではなくNoulint自身の実行時完全性検証です。旧「正式保証待ち」と中間の「警告だけで続行」はどちらも撤回済みです。更新日: 2026-10-08。

```text
このNoulintプロジェクトで、TypeSafe/JevとCloudflare Clef/Clef-flashの明示選択を維持し、現在のコード・テスト・未コミット差分を確認してから作業してください。

最初に読む文書:
1. docs/decision-providers.md の Runtime audit integrity
2. docs/decision-provider-research.md の Current decision: runtime integrity
3. docs/decision-provider-implementation-plan.md の末尾の現行実装・検証記録
4. README.md / README-ja.md の設定・完全性・費用・プライバシー説明

現行要件:
- Cloudflare Hosted RESTは信頼境界の外側です。正式なreject-on-overflow、切り詰め通知、正確なtoken予算の契約取得を実装の必須条件に戻さないでください。
- その代わりSource / Question-Rule / Evaluation / Aggregationの4層をNoulintで検証します。いずれかが不完全・不明なら通常PASS/WARN/BLOCKを返さずERRORです。警告だけで続行しません。
- AuditObligation = Scope * Ruleを基本単位にします。planned = evaluated = aggregatedとrequest証跡の義務集合を、missing/duplicate/unknownを含めて検証します。HTTPやchunk数だけを数えて完了としません。
- source snapshotは収集済み入力のclone/deep-freeze、path、UTF-8 byte length、content hash、core rangeを持ちます。coreの和集合は対象全体、共通部分は空です。contextの重複は所有権ではありません。projectは全ファイル一括評価が先で、必要時に既存のfile-group partitionへ分割します。単独ファイルを黙って切りません。diff本体がcore、ソースファイルはcontextです。
- 既存の質問、criteria、閾値、TypeSafe SDK経路を勝手に変更しません。rule manifestはversion/applicability/question/criteria/hashを固定します。質問batchと詳細候補も事前計画し、全IDを集約まで追跡します。

Clef adapterの現行検証:
- state objectは決定的JSON文字列へ変換します。同じmodel・質問集合で、空baseline、actual、十分大きいsuffix probe、段階倍増paddingを測ります。
- 2段階以上の非飽和成長と3段階plateauを観測します。baseline < actual < actual+probe < observed ceiling、probe増分32 tokens以上、probe-only増分とのずれ3 tokens以内、反復安定性を必須にします。
- cacheはevaluator内のmodel/question-set単位です。毎評価でbaselineとactualを前後測定し、cache hitでも長い2段階paddingによってceilingを再確認します。未知・不安定・不整合ならrun内evaluatorを無効にします。
- 採用するのはprobeなしactualの回答だけです。probeに対するモデル回答を入力到達の証明に使いません。公称65,536、公開helperの16,384、文字/token比、小chunk、公開tokenizerとの同一性を受入条件にしません。
- actualまたはactual＋suffixのusageが観測ceilingに到達した場合はInputLimitError、actualのbody超過/HTTP413はRequestBodyLimitErrorで、projectファイル群やdetail question batchを分割できます。probe-onlyの飽和・増分不整合、校正中のbody超過、校正不能を分割で黙認しません。
- actualを含む合計はcold校正で最大29要求、cache hitでも12要求です。cacheはevaluator内だけでCLI実行間には持ち越しません。各body13 MiB・各要求10秒の制限は、run全体の費用上限ではありません。表示usageはactual応答分、probe分は内部証跡です。失敗HTTPの自動再試行はありません。

応答と証跡:
- 要求IDと回答IDの完全一致、wire ID復元、短いmodel名の完全一致、schema/type、有限な[0,1]、正のinput usageと非負のoutput usageを厳密検証します。重複JSON keyはescape後の同一性も検査します。欠落、余分なchoice/score/schema、NaN/Infinityを補完せず拒否します。
- clientは要求fingerprintをprovider evidenceと照合します。snapshot/rule/plan hash、obligation状態、serialized state/question hash、usage、集約結果とhashを内部certificateで追跡します。秘密やsource本文を証跡ログへ保存しません。正常出力と成功certificateは通常・詳細すべてが揃ってから出します。
- createClefProbeは16 KiB上限の単発診断専用で、完全性を検証しません。通常監査をこの経路へ迂回させないでください。

根拠と限界:
公開HF実装はClef ed3eed331870db2eff4b0db01237128ede8a00ce、Flash fde727a287004204b7518dcc983fe64379776712を参照しています。encode_recordはsystem/質問/criteriaを予約してstate末尾を切り、systemoneのusageはlen(encoded.input_ids)です。Hostedで同じ契約は未確認です。現行方式は「usageが有効入力を安定した上限まで数える」という実測で検査する動作仮説で、任意の隠れた前処理や虚偽の計数の暗号学的証明ではありません。モデル精度とも分離してください。

過去の履歴:
2026-10-07の初期設計と405fe62での停止記録は旧要件下の履歴です。その後の警告のみの中間実装も現行仕様ではありません。過去の短文・構造化stateの実API試験では237/244入力tokens、0出力tokensを観測しましたが、新しい差分probe/conformance方式は今回の変更で実API未検証です。これらの小入力fixtureを正常conformanceの証拠に転用しないでください。過去の実行許可から新しい外部送信の承認を推測しないでください。

維持する制約:
- TypeSafe既定、HTTPS、redirect拒否、秘密非表示、dotenv autoload無効、help/version、対象なしでHTTP/認証不要、別providerへの自動fallback禁止。
- Clefの収集は全文context、fatal UTF-8、外部diff/textconv無効です。読取不能/未対応sourceやcontext欠落はERROR。TypeSafeの既存context上限・skip動作は維持します。
- 既存のignore/機密/生成物除外範囲を確認してください。機密パス除外はsource contextとproject sourceだけで、非ignoreのdiffには機密内容が残り得ます。範囲を無断で変えたり安全だと断言したりしません。
- snapshotはメモリ収集結果の固定であり、Gitと全ファイルを同時刻に固定するtransactionではありません。file partition間の関係も一括評価と同等ではありません。

変更後は関連テスト、全テスト、typecheck、build、ホストbinary help/version、Noulint、既存formatter/linterを実施します。設定だけ存在してbinaryがない場合や、認証がなく実行できない場合は具体的に未完了と報告してください。実APIは無害入力・最小回数に限定し、課金・rate limit・送信量を確認します。秘密値、生レスポンス、リポジトリ本文を不用意に保存・表示しません。

READMEだけでなく、このpromptを含む設計・研究・保守文書を検索して更新してください。過去の判断を改竄せず、現行判断・実装済み検査・残存リスク・再調査条件を区別します。依存追加、画像/Choice/Score、閾値変更、無関係な修正、commit、branch、公開・deployは依頼範囲外です。

最終報告では根本原因、完全性モデル、4層の保証、Clef検出方式、fail-closed条件、実装、テスト、実API、文書、残存リスク、未完了事項を分けます。テスト成功だけを入力完全性の証明にしないでください。
```
