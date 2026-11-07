# 新しい実装スレッドへ渡すプロンプト

次の本文を、同じNoulint checkoutを開いた新しい実装スレッドへ渡してください。現在のAPI verificationと検証結果を先に確認し、実行中の外部requestを重複させないでください。

```text
このNoulint checkoutの現在の実装と、未完了のverificationを確認してください。最初にgit diff、作業ツリー、実行中のHosted API verificationの状態を確認します。作業中のAPI検証があれば重複実行しません。結果が記録されるまで成功・失敗を推測しません。

先に読む文書:
1. docs/decision-providers.md: 正規のprovider境界とMECE契約
2. docs/decision-provider-research.md: 過去の仮定、証拠、現在の判断
3. docs/decision-provider-implementation-plan.md: 実装状況と過去の検証履歴
4. README.mdとREADME-ja.md: CLI、送信内容、provider readiness

現在の責務境界:
- `src/audit/`が監査の意味論と不変条件を所有し、`src/engine/`は`src/engine/ports/system-one.ts`のcanonical Providerだけで計画を実行します。
- Providerとsource収集・証明書公開は`src/adapters/`、Git実装は`src/git/`、表示は`src/reporting/`、組立ては`src/review/`です。既存の公開APIと`src/type/`のnamed re-exportを維持します。
- `.agent/domain-map.json`と`test/architecture.test.ts`の依存方向を保ち、型だけの循環も追加しません。snapshot検証を待ってから証明書を公開し、通常の表示はその後に出します。

現在のprovider model:
- TypeSafe / Jev `jev-latest`が既定bindingです。eligibilityは`baseline`です。binding validationの`self-audited`（certificate readiness `ready`）は、2026-10-11の`jev-1.13.0`に対する歴史的なfull-repository self-auditを記録します。当時のpartition-local評価は、現行built-in ruleのdefinition version 3と`source-partitions`契約を証明しません。`jev-latest`は現在別のバージョンを指している可能性があります。これはbindingのreadinessであり、Noulint coreの本番承認ではありません。
- Cloudflare / ClefとClef-flashは`experimental-opt-in`です。CLIでは`--experimental-provider`を指定します。Hosted input coverageは証明されていません。
- provider、model、provider/model bindingを別identityとして扱います。新providerを追加する場合はcanonical `SystemOneProvider` adapterとcapability dataの内側に置きます。
- 通常のprovider registry経路は追加calibration probeを送りません。`createClefUsageDiagnostics`と`createClefUsageDiagnosticsEvaluator`は`{ kind: "usage-diagnostic", completeness: "not-proven", observedResult, telemetry }`を返し、normal `ReviewResult`やverified evidenceではありません。`scripts/verify-clef-hosted.ts`は`not-proven-diagnostic`を出力します。日付付きHosted測定は履歴として区別します。
- Clef bindingは、response shapeとprobability値を検証したscoreに限り、weighted scoreとの差が0.0005以下かつreported valueが小数第3位の丸め値と完全一致する場合、weighted scoreへ正規化します。Clef-flashや他providerには適用しません。これはresponse検証の緩和ではありません。

監査の不変条件:
- source snapshot、rule/question manifest、AuditObligation、ContextPlanを評価前に固定します。
- 既定の20 ruleはglobal scopeで、project全体またはdiff全体を必要とします。custom ruleはfileまたはrelation scopeを宣言できます。
- ContextPlanはrequired source、dependency relation、full-file byte range、content hash、binding、budgetを記録します。
- question batchを分けてもrequired source contextは縮小しません。built-in 20 ruleはdefinition version 3の`source-partitions`を使い、送信を拒否する上限とは独立した24,000 bytesの目安で、HTTP前に決定論的で行境界に揃えたcontext partitionを計画します。Jevのrequest上限は`null`のままで、分割不能な1行やquestionが目安を超えるだけでは拒否しません。有限のbinding予算がある場合は、それも別途検証します。partitionごとの評価結果は最大値で集約し、certificateと表示には`partition-local`の評価範囲を示します。この集約はpartitionをまたぐ関係を評価した証拠にはなりません。暗黙のsource partition fallback（provider error後の再分割を含む）と別providerへの自動fallbackは禁止です。派生detail questionは親ruleのcontext policyを継承し、question anchorを引き継いで検証します。
- planned、context-planned、evaluated、aggregated、certificate obligation集合にmissing、duplicate、unknownがあればERRORです。
- diff/stagedでは、Git ignoreで除外されていない機密pathが変更対象にあれば、diff本文の読取・送信前にERRORです。projectとsupplementary source contextのpath除外は従来どおりです。このpath ruleは任意のfile contentからsecretを検出する機能ではありません。
- snapshotはcollection中、最初のprovider request前、certificate公開前に照合します。filesystem transactionや全ABA変更への保証を主張しません。
- `--certificate`はreal Git rootと出力parentのrealpathでrepository外を確認し、存在しないpathへstage fileをlinkした直後にsnapshotを再検証します。失敗時はdestinationの`dev`/`ino`がstage fileと一致する場合だけrollbackし、他者の置換先を削除しません。rollback errorを報告します。artifactが一時的に見えること、identity確認とunlinkの競合、rollback失敗時にartifactが残る可能性があり、強いatomicityは保証しません。一時file cleanup失敗は公開済みcertificateを残してwarningと別statusにします。
- finalization、usage total overflow、certificate publication failureでもrequest usage attempt ledgerを保ちます。totalが安全に計算できなければ、部分的なaggregateではなくattempt ledgerを保持します。
- 正常な通常判定とcertificateはrequested audit全体が完了してから出します。certificateのintegrityとprovider readiness、model accuracyは別に扱います。

ローカルadmissionとpartition配送:
- Jevのrequest caps（質問数、body、input、context、state-plus-question）は`null`で、ローカルadmission上限を設けません。response上限は1 MiBです。
- 24,000 bytesはpartitionを組み立てる配送目安です。Jevのrequest rejection capではありません。単一requestが目安を超えても、Jevのadmission判定だけを理由に拒否しません。
- Clef: input 49,152 bytes、body 13 MiB、最大64 questions。
- Clef-flash: input 18,432 bytes、body 13 MiB、最大64 questions。
- Clef系の値は保守的なapplication admission budgetで、Hosted service limitやmodel-visible coverageの保証ではありません。2026-10-10に約1.3 MBのglobal projectがJevの当時のローカル上限を超えた記録は、日付付き測定です。現在のbuilt-in ruleはpartition単位で計画します。単独の1行または空partitionがbindingのadmission budgetを超える場合はHTTP前にERRORにします。sourceを切り詰めません。

Verification:
- `scripts/verify-system-one.ts`によるlimited production-adapter API conformanceを実施済みです。2026-10-10の7 POST、retry 0、known usage input 1,391 / output 71、usage unknown 2件、diagnostic usage未記録1件の内訳は`docs/decision-provider-research.md#2026-10-10-production-adapter-api-verification`を参照してください。この証拠を重複実行せず、full auditやproduction readinessの証明として扱いません。
- Jevの正常3-question requestとClef/Clef-flashの正常requestは、小さいconformance入力への応答確認です。Hosted input coverage、model accuracy、CLI full auditを証明しません。この限定conformanceで得たのは`verified-adapter`までです。Jevの`self-audited`記録は、2026-10-11のfull self-auditに基づく歴史的なbinding評価です。Cloudflare両modelはexperimental opt-inのままです。
- API検証を行う場合は承認されたscopeを維持し、credential、Authorization header、repository本文、raw responseをlogやfixtureへ保存しません。run状況を確認してから新しいrequestが必要か判断します。
- `bun --no-env-file run test`は435 passed、5 skipped、0 failed（440 tests、29 files。skipはPowerShell/Windows依存）。typecheck/build成功、Linux ARM64 binary `--version`は`noulint 0.1.0`。Biome lint `src/scripts/test`は102 files・0 errors、変更58 TypeScript filesのcheckは0 errors（non-blocking warnings/infosあり）。full-tree checkの40 format/import-order errorsは未変更31 filesのみで、JSON diagnosticsでは`changedErrorFiles=[]`。一括修正しません。
- 2026-10-10 production CLI self-auditはexit 2でfail-closedしました。20 obligationsすべてERROR、questionsはgenerated-not-sent、HTTP requests 0、usage ledger `[]`、aggregation/certificate not-issued、出力fileなしです。原因はJevのbody、input byte、state-plus-longest-question budget超過です。測定時のinventoryは117 files / 1,263,567 source bytes（約1.3 MB）、minimum state/question 1,327,569 bytes、request body 1,327,640 bytesでした。docs更新でbyte数が変わるため、時点付き測定として扱います。上限は24,000 / 48,000 / 1,048,576 bytesです。詳細は`docs/decision-provider-research.md#2026-10-10-production-cli-self-audit`を参照してください。
- 2026-10-10時点のcoreはincomplete auditをPASSやcertificateにしませんでした。2026-10-11のself-auditは、当時のpartition-local contractのもとでexit 0、103 partition、103 HTTP request、2,060 evaluation、verified certificate version 2となりました（`docs/decision-provider-research.md#2026-10-11-production-cli-self-audit`）。この旧certificateは当時の局所評価範囲を示す履歴で、現在のbuilt-in definition version 3やpartition-local評価の意味論を証明しません。Jevの`self-audited` readiness記録も当時の判断です。Noulint coreはproduction-ready未承認で、Clef両modelはexperimentalのままです。暗黙source partitioning（provider error後の再分割など）とbindingのadmission budget緩和は禁止です。
- 小規模CLI fixture用の`git init`は実行toolに拒否され未実施です。回避せず、offline certificate testsやlimited API conformanceをproduction CLI self-auditと混同しません。rootはdocumentation完了後、最終コード監査を再実行します。
- 旧2026-10-09 Hosted calibrationと旧CLI self-auditは履歴です。current provider bindingの検証済み結果へ転用しません。

verification後は、docs/decision-provider-research.mdとdocs/decision-provider-implementation-plan.mdへ、実際のbinding、経路、時刻、request範囲、known/unknown usage、failure、自己監査evidenceを記録します。API結果とoffline fixtureを分けます。readinessがpendingまたはexperimentalのbindingを本番対応済みと報告しません。

変更範囲は依頼された内容に限ります。MECE検証の緩和、暗黙のsource partitioning、provider fallback、dependency追加、question semantics変更、閾値変更、無関係なrefactor、commit、branch作成、publish、deployは依頼されない限り行いません。
```
