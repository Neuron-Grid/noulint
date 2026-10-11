# System Oneプロバイダーの実装とreadiness

このページはプロバイダー保守担当者向けです。現在の正規境界、監査完全性の検証、モデルごとのadmission予算、readinessをまとめます。実APIの結果は、日付と実行経路を確認してから別途記録してください。

## 現在のreadiness

| Provider / model | 選択 | Readiness |
| --- | --- | --- |
| TypeSafe / Jev `1.13.0` | 既定 | `baseline`。manifest validationは`verified-adapter`。certificate readinessはfull self-auditまで`pending-evidence`で、本番対応済みとは扱わない。 |
| Cloudflare / Clef | `NOULINT_PROVIDER=cloudflare` | `experimental-opt-in`。CLIでは`--experimental-provider`が必要。 |
| Cloudflare / Clef-flash | Cloudflare model binding | `experimental-opt-in`。CLIでは`--experimental-provider`が必要。 |

限定API conformanceではadapter応答を確認しましたが、production CLIのfull self-auditはJevのローカルbyte予算超過でfail-closedしました。20 obligationがすべて`ERROR`となり、questionは送信されず、aggregationとcertificateは発行されていません。Noulint coreのproduction readinessは未承認です。詳細は[API verification](decision-provider-research.md#2026-10-10-production-adapter-api-verification)と[CLI self-audit](decision-provider-research.md#2026-10-10-production-cli-self-audit)を参照してください。過去の実API測定、合成fixture、今回の結果を混同しないでください。設計変更の根拠は[研究記録](decision-provider-research.md#current-decision-runtime-integrity)、時点別の実行記録は[実装計画](decision-provider-implementation-plan.md)にあります。

## 現在の検証状況

責務別module分割後の回帰testは437 passed、5 skipped、0 failed（442 tests、36 files）です。skipはPowerShell/Windows依存です。typecheckとLinux ARM64 buildは成功し、binaryの`--version`と`--help`も確認しました。Biome lint `src/scripts/test`は144 files・0 errors、HEADから変更された41 TypeScript filesのcheckも0 errorsです（作業開始時からの変更を含みます）。`src/scripts/test`全体のcheckでは、未変更22 filesに29件のformat/import-order errorが残り、changed error filesはありません。過去の検証記録は[実装計画](decision-provider-implementation-plan.md#current-implementation-status-2026-10-10)を参照してください。

## 正規のSystem One境界

provider、model、provider/model bindingを別のIDとして管理します。モデルを特定provider専属とはみなしません。接続先、wire format、provider固有の識別子はadapterとcatalogに置き、監査coreには持ち込みません。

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

通常経路では、TypeSafeのJev `1.13.0`を固定して送信します。Cloudflare adapterはカタログ上のモデルbindingを選びます。自動provider fallbackはありません。CLIの認証情報もproviderを自動選択しません。

## Provider/model追加手順

新しいbindingを追加するときは、次の境界に変更を閉じ込めます。

1. `src/type/review/system-one.ts`でprovider/model IDとcanonical型を確認します。provider、model、provider/model bindingは別identityです。
2. `src/review/providers/system-one/catalog.ts`にprovider/model definition、binding、capability、limits、usage semantics、conformance mode、readinessを登録します。`src/review/provider-registry.ts`にadapter factoryとselectionを接続します。
3. `src/review/providers/<adapter>.ts`で`SystemOneProvider`を実装します。共通のstrict request/response validationは`src/review/providers/system-one/contract.ts`、hashing・immutable value・共通errorは`src/review/providers/system-one/foundation.ts`、bounded HTTP transportが必要なら`src/review/providers/system-one/http.ts`を使います。`system-one/core.ts`は既存のnamed exportを維持する互換窓口です。`typesafe.ts`がcanonical Jev adapter、`typesafe/decision.ts`が旧SDK evaluator、`typesafe/input-limit.ts`が両経路の上限エラー判定を担当します。`cloudflare-clef.ts`のHTTP実行と`cloudflare-clef/response.ts`の応答正規化を分離し、provider固有の補正はこのadapter内に留めます。接続設定が増える場合は`src/type/api/config.ts`と`src/config/api-config.ts`、CLI選択やopt-inが必要な場合はCLI optionの型とparserも更新します。
4. `test/system-one-test-helpers.ts`の`providerCases`へ追加し、`test/system-one.test.ts`の共有adapter contract testsを通します。attempt/retryは`test/system-one-transport.test.ts`、binding/capabilityは`test/system-one-capabilities.test.ts`、bounded HTTPは`test/system-one-http.test.ts`で確認します。設定選択、CLI設定、監査フローはそれぞれ`test/provider-selection.test.ts`、`test/provider-cli-config.test.ts`、`test/provider-audit-flow.test.ts`で確認します。
5. `scripts/verify-system-one.ts`で承認された実API conformanceを確認し、実結果を研究記録とreadinessへ反映します。診断用の回答集計とサイズ制限付きJSON読取は`scripts/system-one-verification/diagnostics.ts`が担当します。offline fixtureはHosted evidenceの代わりになりません。adapter検証だけでfull self-auditやproduction readinessを宣言しません。

provider固有の分岐をaudit coreへ広げず、監査義務、aggregation、certificateの意味を変更しません。

## AuditObligationとContextPlan

既定の20 ruleは`global` scopeで、`@target` source全体を必要とします。project監査ではruleごとに1つ、change監査ではdiffごとに1つのobligationを決定的に作ります。rule・questionのID、version、definition hash、question hashを評価前に固定します。

必要に応じてcustom ruleは`file`または`relation` scopeを指定できます。その場合は対象fileまたは依存relationごとにobligationを作ります。関係するsource pathとdependency relationはContextPlanへ記録します。fileごとの評価を複数回行っただけでは、file間の関係を評価した証拠になりません。

各ContextPlanは少なくとも次を固定します。

- obligation、rule、question、scopeのID
- 必須source、実際に選択したsource、欠落source
- dependency relation
- sourceごとの全byte範囲とcontent hash
- serialized stateとquestionのhash
- 選択bindingとcapability version
- 送信前のbyte budgetとadmission結果

各sourceは現在、1つのfull-file chunkとして計画します。欠落source、truncated input、不完全なbyte coverage、admission失敗があれば、そのobligationは成功できません。question batchを分けても、required source contextは縮小しません。sourceをpartitionしてglobal ruleを通すfallbackはありません。

計画、評価、集約、certificateのobligation ID集合は重複なく一致しなければなりません。unknown、missing、duplicate、unsupported、unverifiable stateはERRORです。モデルが返した確率は判定精度の結果であり、pipeline完全性の証拠とは分けます。

## MECEの正式定義

MECEは、各pipeline段階の期待集合と実際の証跡を独立に照合する契約です。後段のもっともらしいmodel answerで前段の欠落を補えません。収集入口は`src/review/source.ts`の`collectReviewInput`です。MECEの内部実装は`src/review/mece/`にあり、`source-manifest.ts`がsource manifest、`rule-manifest.ts`がrule/question定義、`obligations.ts`が義務と必須source、`plan.ts`がContextPlanとrequestの計画、`plan-integrity.ts`が計画全体とrequestの再検証、`context-plan-integrity.ts`が個々のContextPlanのidentity・source/chunk coverage・capability検証を担当します。`evaluation.ts`と`evaluation-evidence.ts`が評価と証跡検証、`failure-report.ts`が未完了の証跡、`certificate.ts`が集約・certificate生成と検証を担当します。`src/review/mece.ts`は検証済みplanの作成入口と既存のnamed exportを維持します。抽出moduleは内部実装であり、package entrypointの公開APIは`src/index.ts`のままです。

### Audit universe

まずsource modeとscopeを適用し、その後に obligation universe `U` を決定的に作ります。これはsourceとruleの単純なCartesian productではありません。

- `global`: enabled ruleごとに、projectまたはdiff scopeのobligationを1つ作ります。
- `file`: enabled ruleごとに、収集済みsource fileごとのobligationを作ります。
- `relation`: enabled ruleが宣言したdependency relationごとにobligationを作ります。

適用scopeに属さない組は`U`に入りません。obligation IDはscopeとrule/relationから決定的に作り、重複を許しません。

### 8つの独立した完全性条件

| Artifact | 期待集合と成功条件 | fail-closed条件 |
| --- | --- | --- |
| Source | 固定候補inventory `expectedSources`を、included filesと理由付きexclusionsへ一度ずつ分類します。included pathはsnapshot filesとactual sourcesに一致し、content hashも一致します。diff inputもbyte lengthとhashで固定します。 | unknown、missing、duplicate、未分類path、truncated source、snapshot不一致はERRORです。`unsupported`または`read-error` exclusionがある監査はcertificateを作れません。 |
| Rule | built-in universeではexpected rule IDsとmanifest IDsが一致します。custom universeは呼出側が渡したrule definitionsから成り、definition、scope、required sources、relationsを検証します。disabled ruleは明示的な理由を持ちます。 | 欠落・未知・重複ID、重複question ID、不正なscope/relation、理由のないdisabled ruleはplan failureです。未提供のcustom ruleをcoreが推測することはできません。 |
| Question | enabled ruleが要求するquestion ID集合とquestion definitionsが完全一致し、型、version、parent rule、hashがplanに固定されます。 | missing/unknown/duplicate IDまたは不正なquestion definitionはplan failureです。質問definitionの欠落はevaluation lifecycleの`generated-not-sent`とは別の失敗です。 |
| AuditObligation | `U`から決定的に作ったobligation ID集合がplanned setです。各IDはscope、rule、対応するquestionへ一意に結び付きます。 | planned set内のduplicate、unknown、missing IDやscope適用の不一致はERRORです。 |
| Context | obligationごとにContextPlanを1つ作ります。required sources、source IDs、missing sources、dependency relations、included chunks、全byte範囲、content/state/question hashes、bindingとbudgetを照合します。成功にはrequired sourceの欠落がなく、byte coverageがcompleteで、requestがadmittedであることが必要です。 | source/relation不一致、hash不一致、duplicate/unknown chunk、missing source、truncation、byte coverage不完全、capability不一致またはbudget超過はERRORです。 |
| Evaluation | obligationごとにterminal evaluationを1件だけ記録し、planned request、ContextPlan、question、provider/model、hashへ結びます。成功certificateでは全件が`answered`で、確率とstatusが妥当です。 | `ERROR`または未回答evaluation、invalid probability/status、request/context/question/evidenceの不一致はsuccessful certificateを禁止します。 |
| Aggregation | 成功時は各obligationを1件ずつ集約し、probabilityがfiniteな`0..1`で、statusが同じ確率のclassificationと一致します。 | missing/unknown/duplicate obligation、無効probability、status不一致はERRORです。 |
| Certificate | manifests、snapshot、obligations、contexts、evaluations、aggregation、request evidenceと各hashを再検証します。certificateのlifecycleは全obligationでcompleteです。provider readinessは別項目として記録します。 | 集合差、hash/evidence mismatch、ERROR/未回答、未admitted request、certificate self-verification failureはcertificateを発行しません。 |

successful certificateでは、各項目のID配列から作る集合について、次がすべて等しく、各配列に重複がありません。

```text
planned
= contextPlanned
= evaluated
= aggregated
= certificate obligations
= U
```

`contextPlanned`はContextPlanの`obligationId`、`aggregated`はaggregation resultの`obligationId`、`certificate obligations`はcertificate内のobligation ID集合です。certificateの`planned`、`evaluated`、`aggregated` fieldもそれぞれ同じ集合でなければなりません。件数が同じだけでは十分ではありません。

ContextPlanはruleが宣言したrequired sourcesとdependency relationsを正確に満たすか検証します。ただし、rule作者が意味上必要なsourceやdependencyを宣言し忘れていないことまでは自動証明しません。rule定義とdependency宣言の正しさは別の設計責務です。

`questionState`の現行値は`generated-not-sent`、`sent-unanswered`、`answer-malformed`、`answered`です。request admission failureまたは未送信は`generated-not-sent`、provider評価失敗は`sent-unanswered`、応答validation failureは`answer-malformed`になります。plan作成前のrule/question definition欠落はこれらのstateへ丸めません。`createMeceFailureReport`がERRORのterminal lifecycleを記録する場合でも、aggregationとcertificateは`not-issued`です。ERROR recordの存在は成功監査ではありません。audit completenessとmodel judgment accuracyも別です。

## Capability予算

以下はcatalogに登録したローカルadmission制限です。byte数はtokenizer換算やHosted service limitの保証ではありません。requestは送信前にシリアライズし、質問数、UTF-8 byte数、body size、supported question typeを検査します。context windowから25%のmarginを引いた保守的なbyte予算を使います。

| Binding | 登録context window | input byte上限 | state + 最長question上限 | body上限 | question数上限 |
| --- | ---: | ---: | ---: | ---: | ---: |
| TypeSafe / Jev `1.13.0` | 64,000 tokens、16,000 margin | 48,000 bytes | 24,000 bytes | 1 MiB | なし |
| Cloudflare / Clef | 65,536 tokens、16,384 margin | 49,152 bytes | 追加制約なし | 13 MiB | 64 |
| Cloudflare / Clef-flash | 24,576 tokens、6,144 margin | 18,432 bytes | 追加制約なし | 13 MiB | 64 |

Jevのstateと最長questionの合計は、現在のadmissionで24,000 UTF-8 bytesを超えられません。2026-10-10のself-audit時点では、117 source filesの合計1,263,567 bytes（約1.3 MB）から、最低でも1,327,569-byte state/questionと1,327,640-byte request bodyが必要と計測しました。これはJevのstate/question 24,000-byte、input 48,000-byte、body 1,048,576-byte上限をすべて超えたため、request送信前にERRORとなりました。byte数はその時点のsource inventoryに対する測定値で、documentationの変更後は変わります。ClefもFlashもadmission予算を超えたsourceを分割して正常扱いしません。必要なcontextが選択bindingの予算に収まらない場合は、そのbindingで監査成功を返しません。

Capabilityにあるusageはprovider報告値です。usage増加はmodel-visible contextの完全性を証明しません。通常のproduction経路はcalibration probeを追加送信しません。providerごとのusage意味論、retry、quota、HTTP errorはadapter/catalogとevidenceに限定し、coreの完全性規則へ一般化しません。

## Snapshotとcertificate

CLIは`source.ts`を入口に、`source/git.ts`でGit index/diff I/O、`source/inventory.ts`でsource inventoryとcollection stability、`snapshot/filesystem.ts`でfilesystem identity取得とno-follow読取、`snapshot.ts`でimmutable snapshotの生成・照合を扱います。完全なsource contextを収集し、path、content hash、filesystemまたはGit identity、expected source set、exclusionsをsnapshot manifestへ記録します。除外一覧はローカルのsnapshot evidenceであり、provider payloadには別途含めません。Git ignore、sensitive path、generated path、unsupported sourceなどの除外を明示します。ruleが必要とするsourceを利用できなければfail-closedにします。差分本文にも機密情報が含まれる可能性があるため、除外はsecret scanの代わりではありません。

filesystem identityはbigintの`lstat`値から取得し、`dev`、`ino`、`mode`、`size`、`mtimeNs`、`ctimeNs`を文字列としてsnapshotへ保存します。directory identityには`dev`、`ino`、`mode`、`mtimeNs`、`ctimeNs`を記録し、Git source identityには`mode`、object ID、stageを使います。

projectとsupplementary source contextでは、機密pathを従来どおりsource collectionから除外します。diffまたはstaged sourceでは、Git ignoreで除外されていない機密pathが変更対象にあれば、diff本文の読取・送信前にERRORにします。これはpath ruleであり、通常ファイル内の任意のsecretを検出しません。

収集処理中にsource inventoryを照合します。最初のprovider request前と、certificate公開前にも入力を再収集してsnapshotを照合します。file addition、deletion、rename、contentまたはmembershipの差異があればERRORです。filesystemとGitを同一時点に固定するtransactionではありません。ABA変更を含め、全ての同時変更を排除できるとは主張しません。

成功certificateにはsnapshot、rule/question、obligation、ContextPlan、evaluation、request evidence、usage、aggregation、readinessを含め、hashを検証します。source本文やcredentialは含めません。CLIの`--certificate`はreal Git rootと出力先の既存parentのrealpathを使い、解決後の新しいpathがrepository外にあることを要求します。出力先が既存なら拒否し、同じparent内でstageしたfileをlinkして公開した直後にsnapshotを再検証します。再検証に失敗した場合はdestinationの`dev`と`ino`がstage済みfileと一致するときだけrollbackし、他者による置換先は削除しません。rollback errorは明示します。artifactが一時的に見えること、identity確認とunlinkの間の競合、rollback失敗後にartifactが残る可能性があり、強いatomicity保証はありません。公開後の一時directory cleanup失敗ではcertificateを残し、warningと`published-with-cleanup-failure`状態を返します。audit integrityがverifiedでもprovider readinessがpendingまたはexperimentalのことがあります。

## Transportと失敗時の扱い

TypeSafeとCloudflareの各bindingは、timeout、retry、request/response size、question type、usage unitを別々に宣言します。現在のTypeSafe、Clef、Clef-flashのnormal evaluationは、設定されたHTTP 429または529 retryを最大3 attemptまで行います。各attemptの成功、失敗、status、usageを証跡に残し、最終結果の完全性を再検証します。別providerへのfallbackはしません。

ERROR時もusage attempt ledgerを保持します。finalization、usage合計overflow、certificate公開の失敗後も個々のattemptを残します。合計値が安全に計算できない場合は不完全なusage合計を出さず、attempt ledgerだけを保持します。

Oversized request、unsupported capability、source mutation、provider error、invalid response、missing evaluation、aggregation mismatch、certificate mismatchは正常なPASS/WARN/BLOCKを出さずERRORにします。usageが不明なattemptもrequest evidenceに残します。usage集計は料金請求額ではありません。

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

診断transportは`cloudflare-clef/diagnostics.ts`、入力準備は`clef/input.ts`、応答検証は`clef/response.ts`、usage校正は`clef/usage-calibration.ts`、診断の実行制御は`clef/integrity.ts`にあります。この結果は通常の`ReviewResult`でも、完全性がverifiedされた監査証跡でもありません。`scripts/verify-clef-hosted.ts`も`not-proven-diagnostic`を出力します。いずれも通常のprovider registry評価経路ではなく、通常評価に校正probeを追加しません。

過去の仮定、観測根拠、現在の判断は[研究記録](decision-provider-research.md#current-decision-runtime-integrity)にあります。今回の限定API conformance結果とproduction CLI self-auditは[研究記録](decision-provider-research.md#2026-10-10-production-adapter-api-verification)および[実装計画](decision-provider-implementation-plan.md)に記録しました。
