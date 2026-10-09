# Noulint

[English](README.md)

Noulintは、Gitの差分やプロジェクトのソースコードを読み取り専用でレビューするCLIです。既定ではTypeSafe AI APIとJevを使い、関数型プログラミングとSOLID原則に関する設計上の問題を評価します。

Noulの値が`1.0`に近いほど違反を示す根拠が強く、`0.0`に近いほど違反がないことを示す根拠が強いと判断します。`0.5`に近い値は、判断の不確かさを表します。

## 対応環境

単体実行ファイルは、次のOS・アーキテクチャ・libcの組み合わせに対応しています。

| OS | アーキテクチャ | libc | 対応状況 | 配布ファイル |
| --- | --- | --- | --- | --- |
| macOS | arm64 / Apple Silicon | - | 対応 | `noulint-darwin-arm64` |
| Windows | x64 | - | 対応 | `noulint-windows-x64.exe` |
| Linux | x64 | glibc | 対応 | `noulint-linux-x64` |
| Linux | arm64 / AArch64 | glibc | 対応 | `noulint-linux-arm64` |
| macOS | x64 / Intel | - | 非対応 | - |
| Linux | x64 | musl | 非対応 | - |
| Linux | arm64 | musl | 非対応 | - |

Windows ARM64を含め、表にないOSやCPUアーキテクチャには対応していません。macOSは**Apple Siliconのみ**に対応し、Intel Macには対応していません。Rosetta 2経由の利用もサポート対象外です。Linuxは**glibcのみ**に対応し、Alpine Linux/muslには対応していません。

このリポジトリでは、OSやglibcの最低バージョンを定めておらず、検証もしていません。対応する配布ファイルがあっても、すべてのOSバージョンで動作するとは限りません。

## 利用に必要なもの

単体実行ファイルでレビューするには、`PATH`上にGitがあり、対象のGitリポジトリにアクセスできる必要があります。ローカルにチェックアウトするか、`--cwd`でアクセス可能なディレクトリを指定してください。Gitは同梱していません。NoulintはGitの最低バージョンも制限していません。

レビュー内容を送信する場合は、設定したAPIエンドポイントへのネットワーク接続と、そのAPIキーが必要です。既定の送信先は`https://api.typesafe.ai`、キーを読み取るプロセス環境変数は`TYPESAFE_API_KEY`です。`--version`と`--help`の実行には、GitやAPIキーは必要ありません。単体実行ファイルとインストーラーは、BunやNode.jsがなくても動作します。

インストーラーには、このプロジェクトのGitLab Releaseにある配布ファイルへHTTPSでアクセスできる環境も必要です。macOSでは`curl`と`shasum`、Linuxでは`curl`と`sha256sum`を使います。

認証なしでダウンロードするには、Releaseとパッケージの配布ファイルが公開されている必要があります。非公開またはアクセス制限のあるGitLabプロジェクトでは、別途認証して手動でダウンロードする場合があります。インストーラーが認証情報の入力を求めることはありません。

## 単体実行ファイルをインストールする

信頼できるチェックアウトからインストーラーを実行し、**公開済みの保護されたリリースタグ**を指定してください。次の`v0.1.0`は例なので、利用したいタグに置き換えてください。このタグがすでに公開されていることを示すものではありません。

```sh
sh scripts/install.sh v0.1.0
```

Windows PowerShellでは、次のように実行します。

```powershell
.\scripts\install.ps1 -Version v0.1.0
```

シェル版インストーラーは、Apple SiliconのmacOSと、glibcを使うLinux x64/AArch64に対応しています。sudoを使わず、`$HOME/.local/bin/noulint`にインストールします。

`$HOME/.local/bin`が`PATH`にない場合は、追加方法を表示します。たとえば、シェルの設定ファイルに`export PATH="$HOME/.local/bin:$PATH"`を追加してください。インストーラーはシェルの設定を変更しません。

PowerShell版はWindows x64専用です。`$env:LOCALAPPDATA\Noulint\bin\noulint.exe`にインストールし、未登録の場合に限り、そのディレクトリをユーザーの`PATH`に追加します。反映後は新しいターミナルを開いてください。システム全体の`PATH`は変更しません。

どちらのインストーラーも、指定バージョンの実行ファイルと対応する`.sha256`ファイルをGitLab Releaseからダウンロードします。SHA-256チェックサムとバージョンを検証してから、既存の実行ファイルを置き換えます。

ダウンロードの失敗、非対応の環境、チェックサムの形式不正や不一致、無効なタグが原因で検証に失敗した場合は、既存の実行ファイルを置き換えません。インストール後も`--version`を実行し、確認に失敗した場合は以前の状態への復元を試みます。Bun、Node.js、npmは不要です。

次のコマンドで、`PATH`から実行できることを確認してください。APIキーは不要です。

```sh
noulint --version
noulint --help
```

### 手動でインストールし、チェックサムを検証する

[対応環境](#対応環境)の表に合う配布ファイルを選び、同じバージョンの[GitLab Release](https://gitlab.com/neuron-grid/noulint/-/releases)から、そのファイルと対応する`.sha256`ファイルをダウンロードしてください。`PATH`上のディレクトリへコピーする前に、必ずチェックサムを検証します。

Apple SiliconのmacOSで、ダウンロードした2つのファイルがカレントディレクトリにある場合は、次のコマンドを順に実行します。チェックサムの検証に失敗した場合は、以降のコマンドを実行せず、インストールを中止してください。

```sh
shasum -a 256 -c noulint-darwin-arm64.sha256
mkdir -p "$HOME/.local/bin"
install -m 0755 noulint-darwin-arm64 "$HOME/.local/bin/noulint"
"$HOME/.local/bin/noulint" --version
```

glibcを使うLinuxでは、アーキテクチャに応じて次のコマンドで検証します。

- x64: `sha256sum -c noulint-linux-x64.sha256`
- AArch64: `sha256sum -c noulint-linux-arm64.sha256`

検証済みの実行ファイルを`install -m 0755`で`$HOME/.local/bin/noulint`に配置してください。必要に応じて、そのディレクトリを`PATH`に追加します。

Windows x64のPowerShellでは、2つのファイルをカレントディレクトリにダウンロードしてから実行します。

```powershell
$artifact = 'noulint-windows-x64.exe'
$line = (Get-Content -LiteralPath "$artifact.sha256" -Raw) -replace '\r?\n\z', ''
$actual = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
if ($line -cne "$actual  $artifact") { throw 'SHA-256 checksum mismatch or malformed checksum file' }
$bin = Join-Path $env:LOCALAPPDATA 'Noulint\bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
Copy-Item -LiteralPath $artifact -Destination (Join-Path $bin 'noulint.exe')
& (Join-Path $bin 'noulint.exe') --version
```

Windowsで手動インストールする場合は、`$env:LOCALAPPDATA\Noulint\bin`がユーザーの`PATH`に未登録なら追加してください。

リリース全体のチェックサムをまとめた`SHA256SUMS`も配布しています。チェックサムは、信頼できる接続を通じて、対応するReleaseから取得してください。安全に置き換え・復元するため、手動コピーよりもインストーラーの利用を推奨します。

リリースパイプラインでは、macOSバイナリの署名、公証、公証チケットの添付（stapling）は行いません。macOS Gatekeeperへの対応として、本番向けの公開配布前に、リリース担当者による署名・公証と配布先端末でのテストが必要になる場合があります。これらは別途実施してください。

## API の送信先とキーを設定する

`NOULINT_PROVIDER`で`typesafe`（既定）または`cloudflare`を選びます。空値や未知の値は設定エラーです。認証情報の有無では自動選択せず、障害時も別サービスへ転送しません。**TypeSafe/JevとCloudflare Clef/Clef-flashを選択できます。ClefではNoulintの実行時完全性検証を必須とし、不完全・検証不能な監査はERRORにします。両モデルで入力の成長・反復安定性・overflowを実測しましたが、必要なplateau校正は日次枠超過で未完了です。Clefを本番検証済みとは扱わないでください。入力完全性とモデルの判断精度は別です。**

既定では、`TYPESAFE_API_KEY`を使い、`https://api.typesafe.ai`にレビュー内容を送信します。モデルは`jev-latest`です。APIキーはプロセス環境変数からのみ読み取り、コマンドライン引数では受け付けません。単体実行ファイルは`.env`や`bunfig.toml`を自動で読み込みません。ソースからの実行にも`bun --no-env-file`を使います。`.env`に保存するだけでは、CLIに認証情報は渡りません。

zshでキーを一時的に設定する際は、次の方法でシェル履歴にキーを残さずに入力できます。

```zsh
read -r -s "TYPESAFE_API_KEY?TypeSafe API key: "
printf '\n'
export TYPESAFE_API_KEY
```

継続して利用する場合は、既存のシークレット管理ツール、CI/CDの保護された変数、利用環境に適した環境変数の設定方法を使ってください。キーをコミットしたり、コマンドライン引数に含めたりしないでください。

`NOULINT_PROVIDER=typesafe`またはプロバイダー未指定の場合、送信先は以下のHTTPS URLの条件とAPIプロトコルを満たす信頼できるエンドポイントに変更できます。TypeSafe互換の送信先に許可リストによる制限はありません。変更するには、次の2つのプロセス環境変数を両方とも明示的に設定してください。

| 変数 | 内容 |
| --- | --- |
| `NOULINT_API_URL` | HTTPSのベースURLです。ポートやベースパスも指定できます。 |
| `NOULINT_API_KEY` | 指定した送信先のAPIキーです。`NOULINT_API_URL`が設定されている場合、`TYPESAFE_API_KEY`で代用することはありません。 |

`NOULINT_API_URL`が未設定のまま、空でない`NOULINT_API_KEY`を設定するとエラーになります。URLに空文字列や無効な値を明示的に設定した場合もエラーです。キーの未設定や空白は、レビュー内容の送信が必要な場合にのみエラーになります。

URLはHTTPSの絶対URLにしてください。次の要素を含むURLは受け付けません。

- URLに埋め込まれた認証情報
- クエリやフラグメント
- 空白や制御文字
- バックスラッシュ
- 無効なポート

既定の送信先を含め、リダイレクトには追従しません。HTTPSのIPアドレス指定、プライベートネットワーク内のホスト、有効なカスタムポート、ベースパスは利用できます。DNSの名前解決先も制限していません。

APIキーとリポジトリのコードの両方を渡してよい、信頼できる送信先だけを使ってください。ローカルの開発サーバーを含め、HTTPには対応していません。

送信先は、TypeSafe SDKの次のプロトコルに対応している必要があります。

- Bearer認証付きの`POST`を`<base URL>/v1/systemone`で受け付けます。
- リクエストには`model`、`state`、`questions`を含めます。
- 要求したIDと完全一致する回答を返します。各回答には`type: "noul"`と、有限な`0..1`の`noul`が必要です。
- 空白だけでない`model`と、非負の安全な整数の`usage.input_tokens`・`usage.output_tokens`を返します。

この応答検証は通常・分割・詳細のすべてに適用します。欠落や不正があれば`ERROR`（終了コード`2`）にし、回答やメタデータを補いません。

ベースURLの末尾にあるスラッシュは取り除きます。このプロトコルに対応していれば、プロバイダーごとの追加実装は不要です。URLとキーを変更しても、別形式のリクエストやレスポンスに変換することはありません。公開APIの`runReview`でも、既存の`apiKey`・`apiUrl`をTypeSafe互換接続として利用できます。

### Cloudflareの設定

次のプロセス環境変数を設定すると、Clefでレビューできます。

| 変数 | 内容 |
| --- | --- |
| `NOULINT_PROVIDER` | 明示的に`cloudflare`を指定します。 |
| `CLOUDFLARE_ACCOUNT_ID` | 対象アカウントの32桁の16進IDです。 |
| `CLOUDFLARE_API_TOKEN` | 対象アカウントに限定したWorkers AI権限付きAPIトークンです。 |
| `NOULINT_CLOUDFLARE_MODEL` | `clef`（既定）または`clef-flash`。カタログ接頭辞は付けません。 |

Cloudflare選択時は、`NOULINT_API_URL`・`NOULINT_API_KEY`を併用できません。空値でも競合します。未選択の`TYPESAFE_API_KEY`は使いません。TypeSafe選択時はCloudflareの設定を無視します。

アカウントIDとトークンの前後の空白は取り除きます。未設定・空白の値を必須とするのはレビュー対象がある場合だけです。ただし、空白でない不正なIDや不正なモデル名は、対象が空でも設定エラーになります。help/versionは設定検証より先に処理します。

Clefはプロジェクト・差分・ステージ済み差分・詳細レビューに対応します。アカウントIDとトークンをプロセス環境へ注入した状態で実行してください。

```sh
NOULINT_PROVIDER=cloudflare noulint --project
NOULINT_PROVIDER=cloudflare NOULINT_CLOUDFLARE_MODEL=clef-flash noulint --project
```

対象のあるClefレビューでは、不変の入力snapshotとrule manifestを作り、scopeとruleの組である監査義務を評価から集約まで追跡します。厳密な回答照合とusage差分probeを実行し、欠落・重複・未知ID・飽和・検証不能があればERRORにします。全検証が終わるまで通常判定は表示しません。対象なしなら認証・HTTPなしで成功します。

完全性検証にも課金対象になり得る追加リクエストを使います。元のactual要求を含む合計は、同じ質問集合の初回校正で1評価あたり最大29回、校正済みでも12回です。校正cacheはevaluator内だけで、次のCLI実行へ持ち越しません。詳細質問のbatch分割でさらに増えます。1要求のtimeoutは最大120秒です。bodyごとの13 MiB制限はtoken予算や総費用の上限ではありません。既存のactual応答usageは維持し、追加の表示ではevaluationとintegrity/conformanceのrequestを分け、拒否・再試行を含むrequest数と既知・未知usageを示します。これらのcounterは請求額ではありません。現行のlive conformance状況とquotaによる停止は[完全性モデルと限界](docs/decision-providers.md#runtime-audit-integrity)を確認してください。

### 公開APIから使う

`runReview`には接続情報を明示的に渡します。環境変数からのプロバイダー選択やキーの読み込みは行いません。ソースチェックアウトでTypeSafeを選ぶ例です。

```ts
import { runReview } from "./src/index.ts";

const apiKey = process.env["TYPESAFE_API_KEY"];
if (!apiKey) throw new Error("Set TYPESAFE_API_KEY in the process environment.");

const outcome = await runReview({
    cwd: process.cwd(),
    source: "diff",
    provider: { name: "typesafe", apiKey },
});
process.exitCode = outcome.exitCode;
```

TypeSafeの`provider`には`apiUrl`も指定できます。Cloudflareの形は`{ name: "cloudflare", accountId, apiToken, model: "clef" }`で、CLIと同じfail-closedの完全性検証とbodyサイズ制限を適用します。`ReviewProvider`・`ClefModel`は名前付きでexportする型です。

既存のトップレベル`apiKey`・`apiUrl`・`apiKeyEnvironmentVariable`はTypeSafe用として維持します。いずれかを`provider`と併用するとエラーになります。

## 使い方

以下のコマンドは選択したプロバイダーを使います。既定はTypeSafeです。Cloudflareを使う場合は、上記の環境変数を設定してください。

追跡済みファイルのうち、まだステージしていない変更をレビューします。Gitがファイル内容を読む前に、Gitの無視ルールに一致するパスを除外します。送信する差分は、残ったパスについてGitが出力したUTF-8テキストです。

```zsh
noulint
```

プロジェクト全体のソースコードをレビューする場合は、`--project`を指定します。

```zsh
noulint --project
```

プロジェクト全体のレビューでは、`git ls-files --cached --others --exclude-standard`で追跡済みファイルと、無視されていない未追跡ファイルを列挙します。追跡しているファイルも、Gitの無視ルールに一致すれば除外します。`git add -f`で追加したファイルも同様です。

機密情報を含むと判断されるパス、生成物、依存パッケージ、シンボリックリンク、バイナリファイルは、プロジェクトのソースコードの送信対象から除外します。

TypeSafeの`--project`は、まず全対象ファイルを一括送信します。HTTPステータスが`400`で、`detail.error_type`が`max_tokens_exceeded`の場合だけ、自動で分割して再送信します。上限に収まる親ディレクトリはまとめたままにし、超過した区分だけをサブディレクトリ単位に分割します。直下のファイルはひとまとめにし、サブディレクトリで分けられない場合はファイル群を二分します。単独でも上限を超えるファイルは切り詰めず、未完了とします。差分レビューでは、この分割処理は行いません。

Clefは完全性probeを伴う全プロジェクト評価を行います。actualまたはactual＋suffixのusageが観測済み上限に達した場合は入力上限です。actual要求のHTTP 413/code 5021も入力context上限で、その他の413はbody上限です。内蔵ルールにはファイル間の関係が必要なため、一括評価できなければ追加のファイル分割要求を送らずERRORにします。詳細質問のbatchは、全文contextを維持したまま分割できます。probe-onlyの飽和や増分不整合、不安定なusageはERRORとし、そのrunのevaluatorを無効にします。単独でも過大なファイルと過大な差分も、byteを捨てずERRORにします。

TypeSafeは従来どおり区分ごとの結果と警告を表示します。分割には追加のAPIリクエストが必要で、区分間の関係をまとめて評価できないため、一括レビューと同等ではありません。Clefではファイル分割による監査を成功certificateや通常判定へ変換しません。

ステージ済みの変更は、`--staged`でレビューします。無視対象のパスを除いた`git diff --cached`を使います。

```zsh
noulint --staged
```

`--working-tree`は、既定の`git diff`レビューの別名として利用できます。

どのモードでも、現在の作業ツリーのGit無視ルールを使います。ステージ済みの内容をレビューする場合も同じです。サブディレクトリの`.gitignore`、否定パターン、`.git/info/exclude`、設定済みのグローバル除外ルールは、Git本来の仕様に従います。

無視対象のパスは、差分テキストと補足用ソースコードの両方から除外します。差分から除外するパスがある場合は、類似度の比較でその内容を読まないよう、名前変更やコピーの検出を無効にします。このため、除外されていないファイルの名前変更も、削除と追加として表示される場合があります。UTF-8以外のファイルパスを検出した場合は、無視ルールを正しく判定できないため、エラーを返して処理を中止します。

別のリポジトリを指定するには、`--cwd`を使います。

```zsh
noulint --cwd "/path/to/project"
noulint --project --cwd "/path/to/project"
```

指定した場所から、`.git`ディレクトリまたは`.git`ファイルがあるGit作業ツリーのルートを特定できる必要があります。サブディレクトリを指定した場合も、そのディレクトリが属するリポジトリ全体をレビューします。指定したサブディレクトリだけのレビューにはなりません。

`.git`ファイルを使うGit worktreeにも対応しています。Gitリポジトリでない場所、ベアリポジトリ、ルートに`.git`がないリポジトリでは、どのモードでも終了コード`2`で失敗します。

ヘルプとバージョンは、GitやAPIキーなしで表示できます。

```zsh
noulint --help
noulint --version
```

どのモードも、対象リポジトリに対しては読み取り専用です。Noulintはステージ、リセット、コミット、チェックアウトを行わず、対象ファイルも変更しません。

既定の差分レビューは`git diff`と同じく、ステージ済みの変更と未追跡ファイルを含みません。ステージ済みの変更には`--staged`、プロジェクトの現在のソースコード全体には`--project`を使ってください。

差分レビューでは、除外されていないパスに対し、Gitに設定された差分ドライバーとテキスト変換ドライバーを使います。これらはプログラムを実行する場合があるため、信頼できるリポジトリとユーザーのGit設定でのみNoulintを実行してください。Gitコマンドの出力は最大32 MiBまでバッファーに保持します。上限を超える差分は、一部だけを送信せず、エラーにします。

APIキーが必要なのは、レビュー対象の内容を設定済みの送信先へ送る場合だけです。無視対象を除いて差分が残らなかった場合や、レビュー可能なソースファイルがない場合は、APIにリクエストせず正常終了します。

### 非PASS判定の詳細を確認する

通常レビューで気になった判定の質問と関連候補を確認するには、`--details`を指定します。

```zsh
noulint --details 3
noulint --details=all
noulint --project --details all
noulint --staged --details 2
```

| 指定 | 動作 |
| --- | --- |
| 指定なし | 通常レビューのみ実行します。 |
| `--details N` / `--details=N` | UNCERTAIN、WARN、BLOCKの通常判定から最大N件を選びます。 |
| `--details all` / `--details=all` | 非PASSの通常判定を全件選びます。PASSは含めません。 |
| `--details 0` | 追加評価と詳細表示を行わず、通常の出力を維持します。 |

Nは「区分とルール」の組で数える通常判定の件数です。WARNが2件、BLOCKが1件なら、`--details 3`と`--details all`は3件すべてを選びます。一つの判定に関連候補が複数あっても1件です。未特定や追加評価失敗も選択済みの1件として扱い、別の判定で補充しません。Nが非PASS総数を超える場合は全件を選びます。

元の違反確率が高い順に選び、同点では区分順、既存ルール順を維持します。分割レビューでは、成功した通常レビュー結果を集めてから全体で選びます。同じルールでも別区分の判定は別件ですが、区分ごとにNの枠を使い直すことはありません。失敗した区分の判定は推測しません。

NにはASCII数字だけで表した0以上の安全な整数（最大`9007199254740991`）を指定してください。`all`は小文字の完全一致だけを受け付けます。値の省略、重複指定、負数、小数、指数表記、空値、安全な整数の上限超過は終了コード`2`です。

詳細部分の表示例です。質問は、通常評価に実際に使った差分用またはプロジェクト用の全文を表示します。理由の文章は生成しません。

```text
DETAIL 1/1
Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800
Scope: project
Question: Does the supplied project source introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?
Related candidate: "src/state.ts":1-64 (project source)
  Local result: UNCERTAIN; p=0.560
Details: 1 selected / 3 eligible; 2 omitted by count.
```

`Original`は通常判定、`Local result`は関連候補への追加評価です。箇所別の判定と確率は通常判定とは別の値で、通常判定を上書きしません。末尾の`selected`は選択件数、`eligible`は成功した通常レビューの非PASS総数、`omitted by count`は件数指定による対象外件数です。

位置は、保存済みの入力から作った候補を追加のNoul質問で評価して取得します。位置取得のためにファイルやGitを読み直すことはありません。

- プロジェクトでは64行、重なり16行の行範囲を候補にします。正確な関数境界や原因行を示すものではありません。
- 標準unified diffでは変更ブロックを候補にします。通常差分は変更前のindexと変更後の作業ツリー、ステージ済み差分は変更前のHEADと変更後のindexを区別します。削除だけの変更に変更後の位置は作りません。
- 箇所を特定できない場合は、その状態を表示します。カスタム差分ドライバーやtextconv、バイナリ、combined diffなど、原ソースへの対応を確認できない入力は未対応として表示します。一部だけ対応できた場合も、未対応範囲があることを明示します。
- 分割された場合は区分内の文脈で評価します。区分をまたぐ関係はまとめて確認できません。`all`も全箇所の特定やモデル判断の正しさを保証しません。

NはAPIリクエスト数、追加質問数、ファイル数、箇所数、費用の上限ではありません。一つの通常判定に複数の質問・リクエストが必要になる場合があります。`all`や大きなNは費用と処理時間を増やす可能性があります。

両プロバイダーとも詳細用初期バッチは同一区分で最大16問です。TypeSafeでは、正確な`max_tokens_exceeded`の場合だけ質問バッチを二分します。1問でも上限を超える場合はAPI失敗です。Noulintは位置取得のために文脈を追加で切り詰めません。Clefの詳細も通常レビューと同じ完全性検証を通し、選択された全候補質問の計画と証跡を別途追跡します。確認済みの入力上限・body上限では質問batchを二分します。1問でも失敗する場合、未対応範囲、証跡欠落、集約未完了はERRORです。

## 判定結果と終了コード

| Noul P(violation) | 判定結果 |
| ---: | --- |
| `<= 0.30` | PASS |
| `0.30 .. < 0.70` | UNCERTAIN |
| `0.70 .. < 0.90` | WARN |
| `>= 0.90` | BLOCK |

| 終了コード | 意味 |
| ---: | --- |
| `0` | 通常判定にBLOCKがなく、処理が完了しました。 |
| `1` | 少なくとも1つの通常判定がBLOCKになりました。 |
| `2` | 設定、Git、CLIの入力、APIリクエストのいずれかでエラーが発生しました。分割レビューの未完了区分、詳細用APIの失敗・不正な応答も含みます。 |

境界値の`0.30`はPASSと判定します。終了コードが`1`になるのは、`BLOCK`判定がある場合だけです。このしきい値はTypeSafeの既定値ではなく、Noulint独自の方針です。マージを禁止する必須条件として使う前に、対象プロジェクトに合わせて調整してください。

区分ごとの評価値は平均しません。未完了の区分が1つでもあれば、BLOCK判定の有無にかかわらず終了コードは`2`です。すべて完了し、1区分でもBLOCKなら`1`、BLOCKがなければ`0`になります。

`--details`の箇所別評価だけがBLOCKになっても終了コード`1`にはなりません。通常のBLOCKが箇所別PASSで解除されることもありません。詳細用APIの失敗・不正な応答は`2`にします。TypeSafeは取得済み結果を残しますが、Clefは計画全体が完了するまで通常結果を表示しません。通常レビューの未完了エラーがある場合はそれを優先します。単なる未特定や件数による対象外では、通常の終了コードを変えません。未対応の詳細範囲はClefではERROR、TypeSafeでは従来どおり未対応として表示します。

## プライバシーと API に送信するデータ

レビュー対象と関連するコードを、選択したプロバイダーへ送信します。TypeSafeはTypeSafe AIまたは設定した互換API、ClefはCloudflareの`api.cloudflare.com`が送信先です。送信内容には次のものが含まれます。

- レビュー対象のファイルパス。
- 差分モードでは、無視対象を除いたGitのUTF-8差分出力。既定では未ステージの差分、`--staged`ではステージ済みの差分です。
- プロジェクトモードでは、レビュー対象のうち、無視されていないすべてのソースファイル。差分レビューで使うファイル単位・合計サイズの上限による切り詰めは行いません。
- 差分レビューの補足ソース。TypeSafeは1ファイル最大128 KiB、合計最大512 KiBです。Clefでは収集済み文脈の全文を保持し、不正UTF-8や読取不能・未対応ソースはERRORにします。
- 評価方針と、関数型プログラミング・SOLID原則に関する質問。

差分とソースコードはローカル端末の外へ送信され、設定したAPIで処理されます。`NOULINT_API_URL`を変更すると、コードと、その送信先用に設定したAPIキーの送信先も変わります。プロジェクト全体のレビューでは、リクエストが大幅に大きくなる場合があります。実行前に、そのリポジトリのコードを送信してよいか確認してください。

Gitの無視ルールに一致するパスは、ソースコードや差分を収集する前に除外します。補足用ソースコードとプロジェクト全体のソースコードを収集する際は、ファイル名などに基づき、次のものも除外します。

- `.env`などの環境設定ファイル、認証情報、秘密鍵、キーストア、シークレットのファイル。
- よく使われるロックファイル、生成物のディレクトリ、ミニファイ済みのファイル、バイナリファイル。

作業ツリー内のシンボリックリンクはたどりません。Clefでは、未対応または読取不能な対象ソースがあれば、対象がそれらだけでもERRORにします。TypeSafeの読み飛ばし動作は維持します。Clefは外部diff・textconv変換を無効にし、収集byteをUTF-8として厳密にdecodeします。ステージ済みの補足用ソースコードはインデックスから読み取るため、シンボリックリンクの参照先を示す文字列を含む場合があります。リンク先のファイルは読み取りません。

ファイル名による機密情報や生成物の除外は、補足用ソースコードとプロジェクト全体のソースコードに適用します。**差分テキストには適用しません。** 無視されていない追跡済みファイルの差分は、機密情報や生成物を含む可能性があります。

無視ルールだけではシークレット検出の代わりになりません。送信前に`git diff`または`git diff --cached`を確認し、レビュー対象となるソースファイルに認証情報を置かないでください。

`--details`の追加評価でも同じ送信先、モデル、APIキーを使います。元のレビュー範囲の全文を文脈として再送し、質問には対象候補のパス・行範囲・コードを含めます。分割レビューでは該当区分の全文です。既存の除外方針を維持しますが、差分に対する機密パス除外は行いません。追加送信の可否と費用も実行前に確認してください。

詳細出力にはコード本文、APIキー、リクエストの`state`を含めません。ただし、パスと行範囲は表示するため、CIログの公開範囲に注意してください。特殊文字を含むパスはエスケープします。

TypeSafe SDKのログ出力は無効にしています。NoulintはAPIキーを表示しません。通常・分割・詳細のいずれでも、アダプターはAPIや通信の生のエラー内容を表示せず、HTTPの失敗ではステータスだけを伝えます。リクエストエラーには、設定済みのキーを伏せ字にする処理も適用します。

## プロバイダー対応状況

| 経路 | 状態 |
| --- | --- |
| TypeSafe・TypeSafe互換HTTPS接続 | 既存SDKと厳密な応答検証を使います。分割・詳細も維持します。 |
| Cloudflare Clef・Clef-flash | REST経由のプロジェクト・差分・詳細に対応。snapshot、rule、実行時usage、集約を検証し、検証不能ならfail-closedにします。 |
| Clef実API確認 | Differential校正では必要な3点plateauを確認できていません。通常accept、cache再確認、飽和拒否はHosted RESTで未検証です。日次quota応答で校正を停止しました。repository全体の自己監査は別途、両モデルともHTTP 413となりcertificateなしで停止しました。quota回復だけではこの入力上限は解消しません。[2026-10-09の記録](docs/decision-provider-research.md#2026-10-09-hosted-calibration-and-current-verification-status)を参照してください。 |

Clefの公開スキーマは長いstateの自動切り詰めを認めています。単一応答やusageの単一値では入力完全性を確認できません。Noulintは同じ質問集合でusageの成長から飽和までを観測し、校正済み上限も再確認します。baseline、actual、actual＋十分大きいprobeの値が安定し、飽和未満で増分が整合する場合だけ、probeなしのactual回答を採用します。公称window、文字数からのtoken推測、公開tokenizerとの同一性では採否を決めません。

この検証は、usageが有効入力token数を安定した切り詰め上限まで数えるという、実測で確認する動作仮説に依存します。任意の内容依存前処理や不正確な使用量報告は検出できない可能性があります。Cloudflareの正式保証は不要ですが、Noulintの検証は必須です。PASSはモデル判断であり、意味的な正しさの証明ではありません。今回の校正ではFlashの256,000 tokensを飽和候補として観測しましたが、必要なplateauは未確認です。通常accept、cache再確認、飽和拒否もHostedで未検証のため、Clefを本番検証済みとは扱いません。

Flashへの変更やファイルの小型化だけでは、Hosted RESTの安全な入力予算は確定しません。13 MiBのbody制限も送信サイズだけを制限します。校正入力がbody上限を大きく下回る状態でCloudflare code 5021のHTTP 413を観測しました。body上限ではなく入力contextの超過です。現行の完全性契約、証跡、残存リスクは[保守担当者向け記録](docs/decision-providers.md#runtime-audit-integrity)を参照してください。

通常のClefレビューと内部診断は、固定の`api.cloudflare.com`を使い、リダイレクトとPOST再試行をしません。内部probeは別途16 KiBの診断上限を持ち、CLIや`runReview`からは呼べません。通常レビューはソースコードをCloudflareへ送信し、TypeSafeへ自動転送しません。実装済み部分と未解決事項は[保守担当者向け記録](docs/decision-providers.md)で区別しています。

Workers AIの公式Free枠は1日10,000 Neuronsです。Freeは超過時にエラーとなり、Paidは超過分が課金されます。API tokenの所持、少数のrequest、UTC日付の切り替わりだけでは無課金を保証できません。今回の校正では両モデルがquota errorを返し、UTC 00:05、06時台、19時台にも再び拒否されました（最終確認は2026-10-10 JST）。アカウントのplan、残量、実際の請求額、モデル品質、閾値の同等性は未確認です。校正には合成入力を使いました。範囲と結果は[2026-10-09の検証記録](docs/decision-provider-implementation-plan.md#2026-10-09-hosted-calibration-and-validation-status)を参照してください。

## 単体実行ファイルをビルドする

開発・保守にはBun 1.4以降が必要です。ソースコードをチェックアウトしたディレクトリで、次のコマンドを実行してください。

```zsh
bun install --frozen-lockfile
bun --no-env-file run typecheck
bun --no-env-file test
bun --no-env-file run build
```

`bun --no-env-file run build`は、実行中の環境向けのファイルだけをビルドします。対象を明示する場合は、次のうち該当するコマンドを実行してください。

```zsh
bun --no-env-file run build -- bun-darwin-arm64
bun --no-env-file run build -- bun-linux-x64
bun --no-env-file run build -- bun-linux-arm64
bun --no-env-file run build -- bun-windows-x64
```

すべての配布対象をビルドするには、次のコマンドを使います。

```zsh
bun --no-env-file run build:release
```

必要な署名と最終的な動作テストを済ませてから、配布するファイルの内容をもとに、個別のチェックサムファイルと`dist/SHA256SUMS`を生成してください。

```zsh
bun --no-env-file run checksums
```

チェックサムを生成した後は、配布ファイルを変更しないでください。

CIでは、Bunの単体実行ファイル向けオプション`--compile --target`を使います。x64 Linuxランナー上で、Linux AArch64用のglibcターゲット`bun-linux-arm64`をクロスコンパイルします。この際、Bunは対象環境のランタイムをダウンロードする場合があります。

ビルドやクロスコンパイルの成功だけでは、配布先のOS・アーキテクチャでのインストールや動作を確認したことにはなりません。ネイティブ環境での動作を保証する前に、それぞれの配布先で検証してください。

共通のビルドスクリプトは、次と同等の処理を実行します。

```zsh
bun --no-env-file build \
    --compile \
    --target=bun-darwin-arm64 \
    --env=disable \
    --no-compile-autoload-dotenv \
    --no-compile-autoload-bunfig \
    --no-compile-autoload-tsconfig \
    --no-compile-autoload-package-json \
    "./src/cli/cli.ts" \
    --outfile "./dist/noulint-darwin-arm64"
```

`--env=disable`は、ビルド時の環境変数の値が実行ファイルに埋め込まれるのを防ぎます。自動読み込みを無効にする各オプションは、実行時にプロジェクト内の`.env`、`bunfig.toml`、`tsconfig.json`、`package.json`を読み込ませないためのものです。

バージョン情報は、このリポジトリの`package.json`から取り込み、実行ファイルに含めます。実行時にソースコードのチェックアウトや`node_modules`は必要ありません。

## GitLab CI/CD で配布する

リポジトリ直下の`.gitlab-ci.yml`は、コンテナを使うGitLab Runner上で、次の2種類のパイプラインを実行します。

- ブランチとマージリクエストのパイプラインは、`bun.lock`に基づいて依存パッケージをインストールします。型チェックとテストを実行し、Linux x64の実行ファイルをビルドして、`--version`と`--help`の動作を確認します。
- `v0.1.0`などの保護されたバージョンタグでは、対応する4環境向けに並列ビルドします。個別の`.sha256`と`SHA256SUMS`を生成・検証し、一式をGitLab Generic Package Registryにアップロードします。それらのファイルへのバージョン別リンクを含むGitLab Releaseも作成します。macOS x64はビルドしません。

公開時の認証には、自動で渡される`CI_JOB_TOKEN`を使います。個人アクセストークンや独自のCI/CDシークレットは不要です。プロジェクトのPackage Registryを有効にし、設定したコンテナイメージを使えるLinux x86-64のDockerまたはKubernetesランナーを用意してください。

初回リリースの前に、**Settings > Repository > Protected tags**で`v*`を保護してください。タグを作成できるユーザーをリリース担当者に限定してください。保護されていないSemVerタグは、リリースジョブで拒否します。タグは`v`に`package.json`のバージョンを続けた文字列と完全に一致する必要があります。

たとえば、`package.json`のバージョンを`0.1.0`に更新してマージした後、次のように実行します。

```zsh
git tag -a v0.1.0 -m "Noulint v0.1.0"
git push origin v0.1.0
```

Generic Package Registryでは、先頭の`v`を含むタグ全体をパッケージバージョンとして使います。ビルドジョブの成果物は1週間で失効します。継続的な配布には、アップロードしたパッケージファイルとGitLab Releaseのリンクを使います。

リリースジョブはLinux x64上で、macOS arm64、Windows x64、Linux AArch64向けにクロスコンパイルします。CIが実行して動作確認するのは、Linux x64の実行ファイルだけです。残る3環境については、ビルドとチェックサムを検証しますが、ネイティブ環境での実行は検証しません。

macOSバイナリの署名、公証、公証チケットの添付も行いません。配布先で検証済みとする前に、その環境での動作テストと、必要に応じた署名を別途行ってください。チェックサムは、配布する最終ファイルから生成します。

## Bun パッケージとして配布する

`package.json`には、Bun互換の`bin`、配布対象を絞った`files`、バージョン、Bunの必要バージョンを定義しています。パッケージを公開すれば、Bunユーザーはそのパッケージ名でインストールできます。

たとえば、組織が所有するスコープを選んで公開した場合は、次のように実行します。`@scope/noulint`は実際のパッケージ名に置き換えてください。

```zsh
bun add --global "@scope/noulint"
```

このリポジトリのビルドコマンドでは、npmへの公開は行いません。現在の`noulint`パッケージは`private`のままです。公開する場合は、担当者が次の準備を済ませたうえで、明示的に公開してください。

1. レジストリで利用可能なパッケージ名を確認するか、所有するスコープを選びます。
2. `private`を削除します。
3. 配布用のライセンスを選び、追加します。現在のメタデータは`UNLICENSED`です。
4. パッケージの公開をドライランで確認します。

Bunパッケージを利用する場合は、利用者の環境にもBunが必要です。主な配布方法は単体実行ファイルです。

## リリース前のチェックリスト

リリースタグのpush、GitLab Releaseの手動作成、Generic Package Registryへのアップロードの前に、次を確認してください。

1. ロックファイルを変更せずに依存パッケージをインストールします。テストと型チェックを実行し、フォーマッターとリンターで検査します。
2. 配布予定の全ターゲットをビルドします。
3. macOSの署名・公証が必要な場合は、チェックサムの計算前に、リリース担当者の認証情報を使って別途実施します。CIは署名・公証を行いません。
4. 各実行ファイルの最終版を、実際の配布先のOS・アーキテクチャでテストします。クロスコンパイルだけで動作検証済みとはしないでください。
5. 各ファイルの`.sha256`と`dist/SHA256SUMS`を生成・検証します。それ以降は配布ファイルを変更しません。

公開時には、次の項目も確認してください。

- 実行ファイルとチェックサムをGitLab ReleaseまたはGeneric Package Registryにアップロードします。
- npmにも公開する場合は、[Bun パッケージとして配布する](#bun-パッケージとして配布する)で説明した名前とライセンスの準備を済ませます。

ビルドスクリプト自体は、公開、アップロード、署名、公証を行いません。GitLabパイプラインでは、バージョンが一致する保護済みのリリースタグでのみ公開します。
