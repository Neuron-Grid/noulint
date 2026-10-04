# `--details N|all` を実装する詳細計画

作成日: 2026-10-04
状態: 計画作成済み。本番コード・新機能テストは未実装。設計書と本計画の確認後に実装を開始する。

## ゴールと要件

`--details 3` で通常レビューの非PASS判定を最大3件選び、ファイル・行範囲・対応する質問を表示する。`--details all` は非PASS判定を全件選ぶ。理由の文章は生成しない。

- **上限の単位は通常のルール別判定の件数**。API回数や箇所数ではない。
- 引数なしの出力、送信内容、しきい値、終了コードの方針は維持する。
- 追加評価の判定は通常判定を上書きせず、位置に関する別の評価として表示する。
- 同じ判定に複数の関連箇所が見つかっても、詳細対象としては1件と数える。
- 実装・自動テストで実APIや実際の資格情報を使用しない。

操作、入力の検証、選択順、例外時の扱いは [設計書](../specs/2026-10-04-review-details-design.md) を仕様の基準とする。以下のパスと検証コマンドはリポジトリルートを基準にする。

## 現行コードの再利用箇所

| 既存の部品 | 使用方法 |
| --- | --- |
| `cli-options.ts`: `parseCliOptions()`、`optionValue()` | `--details N|all` と `--details=N|all` を既存の引数解析に追加する |
| `review-analysis.ts`: `analyzeReviewResult()`、`classify()` | 通常判定の取得・並べ替えと、箇所別確率の分類に使う。しきい値を複製しない |
| `rules.ts`: `QUESTIONS`、`PROJECT_QUESTIONS` | 通常評価と詳細表示で同じ質問を参照する |
| `review-client.ts`: `createReviewRequest()`、`isTokenLimitError()` | SDK設定、送信先検証、リダイレクト禁止、ログ無効化、正確なトークン超過判定を再利用する |
| `review-report.ts`、`review-result.ts` | 出力行・チャンネル・コンソールへの書き込みを再利用する |

位置付き候補の処理は既存コードに見つからなかったため、`review` 領域に追加する。通常のファイル収集、Gitコマンド、分割アルゴリズムは変更しない。

テストでは `test/git-test-helpers.ts` の `withTemporaryRepository()` と `test/cli-test-helpers.ts` の実行・資格情報除去処理を再利用する。HTTPだけをmockし、対象の判定選択・位置作成・追加評価・出力処理は実際に動かす。

## 実行時の流れ

1. 通常レビューを従来の方法で実行し、結果を従来の形式で表示する。
2. 詳細が要求された場合だけ、成功したレビュー範囲と結果を保持する。
3. 全範囲の通常レビューが終わってから、非PASS判定を確率降順で選択する。
4. 選ばれた判定について、元の入力に結び付けた候補を追加評価する。
5. 詳細と選択件数を表示し、通常判定とAPI失敗の有無から終了コードを決める。

通常処理を終えてから選ぶことで、分割レビューの先頭区分がN件の枠を先取りすることを防ぐ。引数なしと `--details 0` の場合は、詳細用の入力保持・候補作成・追加リクエストを行わない。

## データの境界

### 既存結果はAPI応答の形のまま保持する

`src/type/review-source.ts` に数値または `all` の共有型と、省略可能な `ReviewOptions.details` を追加する。省略を無効、0を0件、`all` を全件として区別する。

`ReviewResult.answers` は現在のNoul回答の形を維持する。サーバーが返していない位置や質問を、その応答のフィールドとして扱わない。詳細用の型は新規の `src/type/review-details.ts` にまとめる。

| 詳細用データ | 必須の情報 |
| --- | --- |
| 通常レビュー範囲 | 安定した区分番号、`ReviewInput`、`ReviewResult` |
| 詳細対象 | 区分番号と元の `ReviewRow`。通常判定と確率を保持する |
| 位置候補 | 区分内の候補ID、パス、入力側の基準、開始・終了行、評価に使う候補テキスト |
| 箇所別結果 | 元候補への参照、箇所別確率と判定。通常確率とは別に保持する |
| 詳細結果 | 対象、元の質問、箇所別結果、取得状態、対応できない入力の有無 |

`ReviewRow` と既存の入力・結果型を再利用し、同じ形の独自型を増やさない。型定義は実装上必要な最小限にする。ソーステキストは評価用で、表示用データにそのまま流さない。

### 選択件数を区分とルールの組で管理する

対象候補を「区分番号とルールID」で識別し、全区分で一つのN件上限を使う。`all` は対象候補をすべて返す。数値は対象総数との小さい方を選ぶ。PASSは選択候補から除く。

同点時は区分順、既存ルール順を保つ。元の確率を平均せず、表示用に丸めた値も並べ替えに使わない。プログラムから `runReview()` を呼ぶ場合にも、不正な数値をAPI送信前に拒否する。

## 位置を取得する具体的な方法

### プロジェクトソースは行範囲で候補化する

収集済み `sourceContext` の内容から連続した行範囲を作る。初期設定は1候補64行、重なり16行とする。すべての実在行を候補で覆い、末尾の改行だけで架空の行を増やさない。空ファイルには位置候補を作らない。

この設定は実装上の固定値で、CLI設定は追加しない。モデル精度を確認した値ではないため、適用範囲は「行範囲の候補」と明示する。正確な関数の境界を取得したとは表示しない。

### 差分は変更前と変更後を区別する

標準unified diffのファイルヘッダーと `@@ -oldStart,oldCount +newStart,newCount @@` を読み、変更ブロックを候補化する。行数の省略、0行、複数ブロック、追加、削除を扱う。

候補には変更前と変更後の行範囲を保持する。通常の差分はindexと作業ツリー、staged差分はHEADとindexに対応する。削除だけの変更について変更後の位置を捏造しない。

Gitの引用形式のパスを復元し、既存の `changedPaths` と照合する。UTF-8・スペース・特殊文字を含むパス、名前変更前後のパスをテストする。削除ファイルは `reviewablePaths` に存在しなくても、送信済みの差分から候補化できる。

標準形式として解釈できない外部diff、combined diff、バイナリ、原ソースとの対応を保証できないtextconvなどは、対応できない範囲として記録する。解析できた部分だけで「全箇所確認済み」とは表示しない。位置やコードの補完のためにファイルを再読込しない。

### 選択したルールと候補を独立したNoulで評価する

各候補について、選ばれたルールがその範囲に当てはまるかを質問する。複数箇所の検出に対応するため、位置を一つだけ選ぶChoiceにはしない。

追加質問には元のルール質問、候補ID、パス、範囲、入力側、候補内容を含める。質問IDは対応付け用で、対象を伝える役割は質問本文に持たせる。差分では変更の導入・悪化だけを判定し、既存の未変更コードだけを根拠にしない。

元のレビュー範囲のソース・差分を文脈として維持する。ただし、詳細用の評価方針では、対象候補を判定し、他のコードを文脈として使うことを明示する。通常評価の方針と送信内容は変更しない。別区分の省略されたコードを推測しない。

同一区分の質問を初期最大16問でまとめて送る。正確な `max_tokens_exceeded` の場合だけ質問の組を二分し、1問でも失敗したら終了コード2のAPI失敗として記録する。詳細処理で元ソースの切り詰めや再分割は行わない。Nは、この質問数・リクエスト数の上限にしない。

要求した回答ID、Noul型、有限で0から1の確率を確認してから候補に対応付ける。回答欠落や未知IDなどの不正な応答を、箇所の未特定として隠さない。正しい値は `classify()` で分類する。

## 詳細出力と失敗時の扱い

次は出力構造の例で、ファイル名と数値は説明用の架空データ。実装時には元の質問全文を表示し、省略・翻訳・理由生成は行わない。

```text
DETAIL 1/3
  Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800
  Scope: project
  Question: Does the supplied project source introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?
  Related candidate: "src/state.ts":12-35 (project source)
    Local result: UNCERTAIN; p=0.560

Details: 3 selected / 3 eligible; 0 omitted by count.
```

| 状況 | 扱い |
| --- | --- |
| 位置候補が非PASS | 関連候補として範囲と箇所別判定を表示する |
| 候補なし、または全候補がPASS | 元の質問を残して「該当箇所を特定できず」。元の判定を維持する |
| 入力の一部を位置に対応付けられない | 未対応範囲があると表示する。対応不能そのものでは終了コードを変えない |
| 件数によって選ばれなかった判定 | 通常結果には残し、詳細の対象外件数に含める |
| 詳細用APIの失敗・不正な応答 | 取得済みの詳細を残してERRORにする。後続の選択済み対象は処理可能なら続行する |

API失敗のメッセージは既存の `requestError()` と同じ伏せ字処理を経由させる。リクエスト全体、state、コード本文はログに出さない。詳細の失敗で通常レビュー区分の完了件数やBLOCK件数を増減させない。

通常判定のBLOCKは終了コード1、通常判定にBLOCKなしは0。通常レビューまたは詳細APIに失敗があれば2を優先する。箇所別判定だけがBLOCKでも、通常判定にBLOCKがなければ1へ変更しない。

## 実装ブロックと依存関係

全ブロックは `pending`。同じ層では変更ファイルが重ならないため並列に実装できる。層0が型・選択の基礎、層4が利用者向けの一連の操作まで成立する完了ブロックになる。

| 層 | ブロック |
| --- | --- |
| 0 | `detail-contract` |
| 1 | `detail-cli`、`detail-locations`、`detail-report` |
| 2 | `detail-requests` |
| 3 | `detail-workflow` |
| 4 | `detail-verify-docs` |

```mermaid
flowchart TD
  detail-contract[detail-contract: 型と対象選択]
  detail-cli[detail-cli: CLI解析]
  detail-locations[detail-locations: 位置候補]
  detail-report[detail-report: 詳細表示]
  detail-requests[detail-requests: 追加評価]
  detail-workflow[detail-workflow: 全体への組み込み]
  detail-verify-docs[detail-verify-docs: 検証とREADME]
  detail-contract --> detail-cli
  detail-contract --> detail-locations
  detail-contract --> detail-report
  detail-locations --> detail-requests
  detail-cli --> detail-workflow
  detail-report --> detail-workflow
  detail-requests --> detail-workflow
  detail-workflow --> detail-verify-docs
```

機械可読の進行管理は `.agent/scratch/lego-plan.json` に保存する。ブロックID、依存先、変更ファイル、作業順、完了条件を本計画と対応させる。進行管理ファイルは `.gitignore` で除外する。

### `detail-contract`: Define detail limits and target selection

- **依存先**: なし。
- **変更ファイル**: `src/type/review-source.ts`、新規 `src/type/review-details.ts`、新規 `src/review/review-details.ts`、新規 `test/review-details.test.ts`。
- **作業順**: 共有の上限型とオプションを追加する。区分・候補・結果型を定義する。既存の通常判定を使う対象選択とプログラム入力の数値検証を実装する。最後に選択テストを追加する。
- **完了条件**: WARN2件とBLOCK1件の固定データで、3とallは全3件、1はBLOCK1件、0は0件。PASS除外、同点順、別区分の同じルールの扱いを確認する。
- **状態**: `pending`。

```sh
bun --no-env-file test test/review-details.test.ts
bun --no-env-file run typecheck
```

### `detail-cli`: Parse numeric and all detail options

- **依存先**: `detail-contract`。
- **変更ファイル**: `src/cli/cli-options.ts`、新規 `test/cli-options.test.ts`。
- **作業順**: 状態と解析結果に詳細指定を追加する。通常形式とequals形式を扱う。値の省略・重複・不正値を拒否する。HELPを更新し、最後に引数テストを追加する。
- **完了条件**: 数値、all、0、各モードとの組み合わせが正しく解析される。不正な値でcwdや別オプションを誤消費せず、既存のhelp/versionとモード選択を維持する。
- **状態**: `pending`。

```sh
bun --no-env-file test test/cli-options.test.ts test/cli.test.ts
bun --no-env-file run typecheck
```

### `detail-locations`: Build snapshot-bound location candidates

- **依存先**: `detail-contract`。
- **変更ファイル**: 新規 `src/review/review-locations.ts`、新規 `test/review-locations.test.ts`。
- **作業順**: プロジェクトの行候補を作る。unified diffのファイルと変更ブロックを解析する。old/new、削除、特殊パスを扱う。対応不能範囲を記録し、最後に位置テストを追加する。
- **完了条件**: 固定入力の期待パスと行範囲が一致する。CRLF、末尾改行、ブロックの境界、引用パスを扱い、未対応入力に位置を捏造しない。
- **状態**: `pending`。

```sh
bun --no-env-file test test/review-locations.test.ts test/review-source.test.ts
bun --no-env-file run typecheck
```

### `detail-report`: Render questions and local detail results

- **依存先**: `detail-contract`。
- **変更ファイル**: `src/review/review-report.ts`、`src/review/review-result.ts`、`test/review-result.test.ts`。
- **作業順**: 既存の出力行型を使う詳細フォーマッターを追加する。元の質問・区分・関連候補を表示する。未特定・未対応・失敗と件数集計を扱う。最後に既存のレポートテストを拡張する。
- **完了条件**: 通常確率と箇所別確率を別表示にし、質問全文と対応範囲が一致する。コード本文を表示せず、詳細なしの既存文字列・チャンネル・終了結果を維持する。
- **状態**: `pending`。

```sh
bun --no-env-file test test/review-result.test.ts
bun --no-env-file run typecheck
```

### `detail-requests`: Evaluate selected rules against candidate locations

- **依存先**: `detail-locations`。
- **変更ファイル**: `src/review/rules.ts`、`src/review/review-client.ts`、`src/review/review-details.ts`、新規 `test/review-detail-requests.test.ts`、`test/review-request-payload.test.ts`。
- **作業順**: モード別の質問参照を共通化する。既存のrequest関数に質問上書きと詳細用方針を追加する。選択したルールと位置候補の質問を作る。バッチ送信とトークン超過時の二分、応答の対応付けを実装する。最後にHTTP境界のテストを追加する。
- **完了条件**: 選択したルールだけを詳細評価する。複数候補を保持し、回答IDや確率の不正を検出する。詳細用バッチの二分は有限回で終わり、通常送信内容は既存の期待値と一致する。
- **状態**: `pending`。

```sh
bun --no-env-file test test/review-detail-requests.test.ts test/review-request-payload.test.ts
bun --no-env-file run typecheck
```

### `detail-workflow`: Wire details through CLI and partitioned reviews

- **依存先**: `detail-cli`、`detail-report`、`detail-requests`。
- **変更ファイル**: `src/cli/cli.ts`、`src/review/review.ts`、`src/review/review-request.ts`、`test/cli.test.ts`、`test/review.test.ts`、`test/review-request-partitions.test.ts`、新規 `test/review-request-details.test.ts`。
- **作業順**: mainから詳細指定を渡す。通常経路を維持したまま、要求時だけ区分と結果を保持する。全区分完了後に対象を選ぶ。追加評価・表示・ERROR集計を組み込む。最後にCLI・レビュー・分割の結合テストを追加する。
- **完了条件**: 前の区分の低い確率より後の区分の高い確率が優先される。Nを区分ごとに使い直さない。部分失敗時も完了済み結果を残し、追加評価失敗だけを理由に通常レビューを分割し直さない。
- **状態**: `pending`。

```sh
bun --no-env-file test test/cli.test.ts test/review.test.ts test/review-request-partitions.test.ts test/review-request-details.test.ts
bun --no-env-file run typecheck
```

### `detail-verify-docs`: Document and verify the complete detail feature

- **依存先**: `detail-workflow`。
- **変更ファイル**: `README-ja.md`、`README.md`、`.agent/domain-map.json`、新規 `test/cli-details.test.ts`。
- **作業順**: READMEの文体を確認する。承認済みの読者向けに利用例と注意点を更新する。実際の領域間importが変わった場合だけドメイン記録を更新する。最後にCLIから実際のパイプラインを通すHTTP mockテストを追加し、全体検証を実行する。
- **完了条件**: 数値・all・0・引数なしをmainから確認できる。全テスト、型検査、ネイティブビルドが成功し、READMEにNの意味・位置特定の限界・費用・終了コードが記載される。
- **状態**: `pending`。

```sh
bun --no-env-file test
bun --no-env-file run typecheck
bun --no-env-file run build
```

## テストを固定する観点

期待値は実装から計算せず、固定入力と独立した値を使う。スナップショットテストは使用しない。引数検証はCLIのテスト、対象選択は選択のテストに置き、結合テストへ全組み合わせを複製しない。

### 選択とCLI

| ケース | 観測する結果 |
| --- | --- |
| BLOCK1件・WARN2件、指定3/all | 同じ3件の判定が詳細対象になる |
| 非PASSが指定数より多い | 元の確率が高い順にN件だけ選ぶ。残りは通常一覧に残る |
| 0、全PASS、レビュー対象なし | 詳細用の追加APIを呼ばない |
| 小数・負数・省略・重複・安全整数超過 | CLI入力エラーと終了コード2 |
| 各モード・cwd・equals形式 | 詳細指定がレビュー対象やモードを変えない |

### 位置と追加評価

| ケース | 観測する結果 |
| --- | --- |
| projectの64行境界・CRLF・末尾改行 | 全実在行を覆い、架空の行を追加しない |
| diffの追加・削除・複数ブロック・引用パス | 正しい元パスとold/new範囲に結び付く |
| 一つの判定に関連候補が複数 | 詳細対象は1件のまま複数範囲を表示する |
| 候補がすべてPASS・位置に対応できない入力 | 未特定・未対応を明示し、元判定を上書きしない |
| HTTP失敗・回答欠落・未知ID・不正確率 | 成功済み結果を残してERROR。トークン超過の二分は1問で停止する |

### 結合・回帰・機密情報

| ケース | 観測する結果 |
| --- | --- |
| 後の区分に高い確率の判定がある | 全区分での上位N件を選ぶ。区分をまたいで枠を再利用しない |
| staged内容と作業ツリーが異なる | 位置はレビューしたindex側の入力に対応する |
| 通常WARNから箇所別BLOCK、または通常BLOCKから箇所別PASS | 通常判定の終了コードを維持する |
| ignored・除外対象・APIキーを含む失敗メッセージ | 除外内容を新しく読まず、コード本文・キーを詳細出力に露出させない |
| 引数なし | 従来のAPI送信内容、出力、終了コードが既存テストと一致する |

## READMEの更新と対象外

承認済みの読者は次の2種類。

- CLI利用者: `--details N` と `--details all` の使い方、判定と質問の読み方、位置が特定できない場合を説明する。
- CI運用担当者: 通常判定と追加評価の区別、終了コード、NがAPI回数や費用の上限ではないこと、既存のデータ送信方針を説明する。

両READMEの使い方、判定結果と終了コード、プライバシーとAPI利用を更新する。新しいドキュメントページや依存パッケージは追加しない。判定種類のフィルター、理由生成、JSON出力、課金額上限は今回の実装対象外。

## 検証の実行条件と実装前の状態

各ブロックの検証は60秒、全体テストは120秒、ビルドは240秒を実行時間の目安上限とする。時間切れを成功とは扱わない。実APIの精度・費用・処理時間は自動テストでは証明できないため、コード送信先と対象を承認したうえで行う別の手動確認に残す。

計画作成時に以下を実行し、25件成功、0件失敗、368 assertionsを確認した。

```sh
bun --no-env-file test test/review-result.test.ts test/cli.test.ts test/review-request-payload.test.ts test/review-request-partitions.test.ts
```

新機能のテスト、全体テスト、型検査、ビルドはこの計画の実装完了条件であり、今回成功したと主張するものではない。設計書・計画・進行管理ファイルはコミットしない。

実装開始は設計書と本計画の確認後とする。最初に `detail-contract` を完了させ、その後は依存関係に従って同じ層を並列に進める。完了時には通常実行の互換性と `--details all` の非PASS全件指定を最終確認する。
