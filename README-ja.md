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

シェル版は、インストール先がFIFOなどの特殊ファイルの場合、置き換えずにエラーを返します。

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

`~/.config/noulint/config.toml`がある場合は、そこに書いた`model_provider`と`model`でプロバイダーとモデルを選びます。ファイルがない場合は、従来どおり`NOULINT_PROVIDER`で`typesafe`（既定）または`cloudflare`を選びます。空値や未知の値は設定エラーです。認証情報の有無では自動選択せず、障害時も別サービスへ転送しません。既定のbindingはTypeSafeのJev `jev-latest`エイリアスです。binding readinessの`self-audited`（certificate readiness `ready`）は、`jev-1.13.0`で実行した当時のfull-repository self-auditを記録しています。その実行はpartition-local評価を使っており、現在のsource snapshotやmodelの判定精度を保証しません。`jev-latest`は現在別のバージョンを指している可能性があります。Cloudflare ClefとClef-flashはexperimentalで、利用には`--experimental-provider`が必要です。選択したプロバイダーは共通のfail-closed監査検証を通ります。certificateでは監査の完全性、プロバイダーのreadiness、モデルの判定精度を分けて記録します。

既定では、`TYPESAFE_API_KEY`を使い、`https://api.typesafe.ai`にレビュー内容を送信します。モデルには`jev-latest`エイリアスを指定します。応答の`model`は`jev-`で始まる名前なら受け付けますが、1回の監査ではすべての応答が同じモデルを返す必要があります。APIキーはプロセス環境変数からのみ読み取り、コマンドライン引数では受け付けません。単体実行ファイルは`.env`や`bunfig.toml`を自動で読み込みません。ソースからの実行にも`bun --no-env-file`を使います。`.env`に保存するだけでは、CLIに認証情報は渡りません。

zshでキーを一時的に設定する際は、次の方法でシェル履歴にキーを残さずに入力できます。

```zsh
read -r -s "TYPESAFE_API_KEY?TypeSafe API key: "
printf '\n'
export TYPESAFE_API_KEY
```

継続して利用する場合は、既存のシークレット管理ツール、CI/CDの保護された変数、利用環境に適した環境変数の設定方法を使ってください。キーをコミットしたり、コマンドライン引数に含めたりしないでください。

### ユーザー設定ファイルでプロバイダーを選ぶ

`~/.config/noulint/config.toml`にプロバイダーとモデルの選択、カスタム接続先を記述してください。設定ファイルは`version = 1`のスキーマに基づいて厳密に検証します。未知のキーや不正な値があれば、送信前にエラーになります。ルートの`model`は利用者が選ぶモデルID、provider定義内の`model`はAPIへ送るモデル名です。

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

APIキーとテナント値はプロセス環境変数から読み込みます。例の`system-one.example`と`vendor-model-v1`を、利用するプロバイダーのホスト名とモデル名に置き換えてください。設定ファイルに書くのは環境変数名で、認証情報の値は含めません。`env_key`を省略すると`Authorization`を送りません。接続先はHTTPSにし、`<base_url>/v1/systemone`で標準System One形式を受け付ける必要があります。HTTP、URL内の認証情報、query、fragmentは拒否します。末尾のスラッシュは取り除きます。

この例では、2つの環境変数を設定してから、レビュー対象のGitリポジトリ内で単体実行ファイルを実行します。zshでは、次の方法でAPIキーをシェル履歴に残さずに入力できます。

```zsh
unset NOULINT_PROVIDER NOULINT_API_URL NOULINT_API_KEY
read -r -s "TEAM_SYSTEM_ONE_API_KEY?Custom System One API key: "
printf '\n'
read -r "TEAM_SYSTEM_ONE_TENANT?Tenant ID: "
export TEAM_SYSTEM_ONE_API_KEY TEAM_SYSTEM_ONE_TENANT
noulint --project --experimental-provider
```

`unset`の行は、ユーザー設定と競合する環境変数の設定を解除します。APIキーは`Authorization: Bearer <key>`、テナント値は`X-Tenant`ヘッダーとして送信します。固定値の`X-Client: noulint`ヘッダーはTOML設定から読み込みます。APIがテナントヘッダーを必要としない場合は、設定から`env_http_headers`を削除してください。

依存関係をインストール済みのNoulintソースから実行する場合は、同じ環境変数をexportしたうえで、リポジトリのルートから次のコマンドを実行してください。

```sh
bun --no-env-file "./src/cli/cli.ts" --project --experimental-provider
```

対応する環境変数のプレースホルダーは[`.env.example`](.env.example)にも記載しています。Noulintは`.env`を自動で読み込まないため、選択したプロバイダーの値をプロセス環境変数やシークレット管理ツールから渡してください。プロバイダーの選択は`~/.config/noulint/config.toml`で設定します。この例はexperimentalのため、`--experimental-provider`が必要です。

この設定では、`https://system-one.example/v1/systemone`にJSONを送信します。次のリクエストとレスポンスはAPI形式を示す例です。実際のレビュー用のstateとquestionsはNoulintが生成します。

```json
{
  "model": "vendor-model-v1",
  "state": "The operation failed.",
  "questions": {
    "failed": {
      "type": "noul",
      "instructions": "Did the operation fail?"
    }
  }
}
```

APIはHTTP 200で、次のようなJSONを返す必要があります。

```json
{
  "model": "vendor-model-v1",
  "answers": {
    "failed": { "type": "noul", "noul": 0.99 }
  },
  "usage": { "input_tokens": 12, "output_tokens": 1 }
}
```

応答の質問IDは、リクエストと完全に一致させてください。共通の検証処理は`noul`、`choice`、`score`に対応しています。回答が不正または不完全な場合、そのリクエストは失敗になります。異なるパスやリクエスト・レスポンス形式のAPIには、アダプターの実装が必要です。予算値や応答モデル名の照合については、[カスタムプロバイダーの設定リファレンス](docs/decision-providers.md#ユーザー設定のカスタムprovider)を参照してください。

`model_provider`には`typesafe`、`cloudflare`、またはカスタムIDを指定します。組み込みモデルは次の組み合わせで選びます。

| `model_provider` | `model` |
| --- | --- |
| `typesafe` | `jev` |
| `cloudflare` | `clef`または`clef-flash` |

カスタムIDは、小文字英字で始まり、小文字英字・数字・`_`・`-`を使う64文字以内の名前です。`typesafe`と`cloudflare`は予約IDです。`model_providers`に定義するとエラーになります。providerの定義と選択は上記のユーザー設定だけから読み込みます。リポジトリ内の設定はproviderの定義や選択に使いません。

設定ファイルがある場合の環境変数の扱いは、次のとおりです。

| 環境変数 | 扱い |
| --- | --- |
| `NOULINT_PROVIDER` | 設定内のprovider選択と異なる場合はエラーです。 |
| `NOULINT_CLOUDFLARE_MODEL` | Cloudflareを選択した場合、設定内のmodelと一致させます。 |
| `NOULINT_API_URL`、`NOULINT_API_KEY` | Cloudflareまたはカスタムproviderで、どちらかが設定されているとエラーです。空値も競合します。 |

TypeSafeは既存の認証環境変数を使います。Cloudflareは`CLOUDFLARE_ACCOUNT_ID`と`CLOUDFLARE_API_TOKEN`を使います。選択していないproviderの認証情報は参照しません。

カスタムプロバイダーは、組み込みと共通のSystem One request、admission、応答検証、再試行を使います。

- 応答model: 既定では送信modelとの完全一致を要求します。`response_model`でexactまたはprefixを指定できます。監査内でmodel名が混在するとERRORです。
- 成功条件: HTTP 200かつ妥当な応答だけが成功です。
- 再試行: HTTP 200以外、内容不正、timeoutは最大4 attemptまで再試行します。待ち時間は指数backoffと有効な`Retry-After`値の大きい方を使い、最大1秒です。
- 接続失敗: DNS解決失敗、到達不可、接続拒否では再試行しません。

カスタムproviderの予算値はローカルの安全制限です。APIがその容量に対応する保証ではありません。`eligibility = "baseline"`を指定してもreadinessは`pending-evidence`のままです。baselineは`--experimental-provider`を省略できることだけを示します。`experimental-opt-in`のbindingでは`--experimental-provider`が必要です。

`NOULINT_API_URL`と`NOULINT_API_KEY`はTypeSafe専用設定として現行の動作を維持し、将来削除する予定です。これらの値でproviderを自動選択することはありません。

ユーザー設定ファイルまたは環境変数でTypeSafeを選択した場合、送信先は以下のHTTPS URLの条件とAPIプロトコルを満たす信頼できるエンドポイントに変更できます。TypeSafe互換の送信先に許可リストによる制限はありません。変更するには、次の2つのプロセス環境変数を両方とも明示的に設定してください。

| 変数 | 内容 |
| --- | --- |
| `NOULINT_API_URL` | TypeSafeのHTTPSベースURLです。ポートやベースパスも指定できます。 |
| `NOULINT_API_KEY` | TypeSafeの送信先用APIキーです。`NOULINT_API_URL`が設定されている場合、`TYPESAFE_API_KEY`で代用することはありません。 |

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
- `jev-`で始まる`model`と、非負の安全な整数の`usage.input_tokens`・`usage.output_tokens`を返します。

この応答検証はすべての評価に適用します。欠落や不正があれば`ERROR`（終了コード`2`）にし、回答やメタデータを補いません。

ベースURLの末尾にあるスラッシュは取り除きます。このプロトコルに対応していれば、プロバイダーごとの追加実装は不要です。URLとキーを変更しても、別形式のリクエストやレスポンスに変換することはありません。公開APIの`runReview`でも、既存の`apiKey`・`apiUrl`をTypeSafe互換接続として利用できます。

### Cloudflareの設定

ユーザー設定ファイルがない場合、次のプロセス環境変数でClefを明示的に選べます。

| 変数 | 内容 |
| --- | --- |
| `NOULINT_PROVIDER` | `cloudflare`を指定します。 |
| `CLOUDFLARE_ACCOUNT_ID` | 対象アカウントの32桁の16進IDです。 |
| `CLOUDFLARE_API_TOKEN` | 対象アカウントに限定したWorkers AI権限付きAPIトークンです。 |
| `NOULINT_CLOUDFLARE_MODEL` | `clef`（既定）または`clef-flash`。カタログ接頭辞は付けません。 |

Cloudflare選択時は、`NOULINT_API_URL`・`NOULINT_API_KEY`を併用できません。空値でも競合します。未選択の`TYPESAFE_API_KEY`は使いません。TypeSafe選択時はCloudflareの設定を無視します。

アカウントIDとトークンの前後の空白は取り除きます。未設定・空白の値を必須とするのはレビュー対象がある場合だけです。ただし、空白でない不正なIDや不正なモデル名は、対象が空でも設定エラーになります。help/versionは設定検証より先に処理します。

Clefはexperimentalです。利用する場合は`--experimental-provider`を指定します。アカウントIDとトークンをプロセス環境へ設定して実行してください。

```sh
NOULINT_PROVIDER=cloudflare noulint --project --experimental-provider
NOULINT_PROVIDER=cloudflare NOULINT_CLOUDFLARE_MODEL=clef-flash noulint --project --experimental-provider
```

すべてのプロバイダーで、評価前にsource snapshot、rule・question manifest、監査義務、context planを固定します。要求と回答のID、ローカルでのbyte coverage、評価、集約、certificateを検証します。欠落、重複、未知、未対応、予算超過があれば`ERROR`にし、監査未完了の通常判定を表示しません。対象なしなら認証・HTTPなしで成功します。

通常レビューは計画した評価requestだけを送信し、校正probeを追加送信しません。上限内の再試行も個別attemptとして記録します。`--details`は追加評価となり、費用や処理時間が増える場合があります。登録済みのrequest・context予算はアプリケーション側の安全制限で、サービスの保証ではありません。TypeSafe/Jevにはrequestサイズのローカルadmission上限を設けません。Provider側の入力上限エラーでは、引き続きERRORとして完全なcertificateを発行しません。responseサイズ、timeout、retry、厳密な回答検証は維持します。provider usageは入力byte coverageや請求額を証明しません。現在の境界とreadinessは[プロバイダーの境界と対応状況](docs/decision-providers.md)を参照してください。

実装では監査の意味論と整合性を`src/audit/`、Providerに依存しない実行を`src/engine/`、外部I/Oを`src/adapters/`と`src/git/`、表示を`src/reporting/`に分けています。`src/review/`が公開APIの背後でこれらを組み立てます。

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

報告行は、`output`を渡さなければ対応するconsoleのメソッドへ出力します。`output`は各行を`{ channel, message }`として受け取ります。providerへのHTTP requestは、`fetch`を渡さなければglobal `fetch`を使います。どちらのoptionも、監査・完全性・certificateの検証は変えません。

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

Noulintはsource本文を切り詰めたり、黙って省略したりしません。組み込みruleのversion 3は、標準で`source-partitions`を使います。大きい入力は、serialized requestの24,000 bytesを目安に、file、block、行の境界で分割します。小さい入力は全文のまま送ります。partitionのサイズはquestionを1問ずつ含めて判定し、questionをまとめるためだけにfileを分割しません。その後、同じcontextを使うquestionを目安に収まる範囲でまとめます。大きなcontextを保つと、requestの件数と合計サイズが増える場合があります。この値は分割計画の目安であり、送信を拒否するローカル上限ではありません。分割できない1行やquestionが目安を超えても、bindingが許可すれば送信します。

各sourceの全byteをpartition全体で被覆し、ruleごとに割り当てたpartitionの違反確率の最大値を結果にします。表示とcertificateには、評価範囲が`partition-local`であることを記録します。別々のpartitionにあるコード間の意味的な関係を評価した証拠にはなりません。検出した静的依存の分断が0件でも、この制約は変わりません。custom ruleは`whole-context`を明示でき、relation ruleも全文contextを維持します。

組み込みruleから派生した`--details`も分割方針を継承し、候補位置をanchorとして該当するsource partitionへ質問を割り当てます。候補位置と本文は質問にも含めます。変更の監査ではdiff全文を各requestに含め、周辺のsource contextを分割します。bindingの有限予算を超える場合、sourceの欠落、不正な回答、評価の未完了は引き続きfail-closedにします。通常評価では、HTTP失敗、timeout、不正なHTTP 200応答、再試行対象の例外に対し、同じrequestを最大4回送ります。DNS解決失敗、ネットワーク到達不可、接続拒否では直ちに停止します。requestの失敗が確定した後は、後続requestと詳細監査のbatchを送りません。未送信分は「生成済み・未送信」として記録し、不正応答を含む全attemptとusageも保持します。

ステージ済みの変更は、`--staged`でレビューします。無視対象のパスを除いた`git diff --cached`を使います。

```zsh
noulint --staged
```

`--working-tree`は、既定の`git diff`レビューの別名として利用できます。

どのモードでも、現在の作業ツリーのGit無視ルールを使います。ステージ済みの内容をレビューする場合も同じです。サブディレクトリの`.gitignore`、否定パターン、`.git/info/exclude`、設定済みのグローバル除外ルールは、Git本来の仕様に従います。

Git rootの`.noulint/config.toml`に書くと、リポジトリ内のpathを追加で除外できます。

```toml
exclude = ["eval/prompt-quality/", "generated/example.ts"]
```


設定は`exclude`配列だけを持つ厳密なTOMLです。不正なTOML、未知の項目、不正なpath型、空path、絶対path、`.`または`..`のpath要素、制御文字、`*`、`?`、先頭の`!`、backslash、除外path上のsymlinkがあれば、requestを送る前にエラーにします。設定file自体のsymlinkも拒否します。staged modeではindex entryだけでpathの安全性を検査し、作業ツリーのsymlink状態は参照しません。ユーザー設定`~/.config/noulint/config.toml`にもrootの`exclude`配列を指定できます。CLIではユーザー設定に`exclude`があれば、空配列を含めてリポジトリ設定より優先します。library APIはユーザー設定を自動読込しません。

`diff`、`working-tree`、`project`は作業ツリーの`.noulint/config.toml`を読みます。`--staged`はGit index内の設定だけを読みます。対象の作業ツリーまたはindexに旧`.noulint.json`しかなく、明示的な除外設定の上書きもない場合は、ソースを送信せず終了コード2で止まります。旧設定の項目を上記のTOMLの`exclude`配列へ移し、`--staged`ではTOMLファイルをステージしてください。Git ignoreの判定は、どのmodeでも作業ツリーから行います。

無視対象のパスは、差分テキストと補足用ソースコードの両方から除外します。差分から除外するパスがある場合は、類似度の比較でその内容を読まないよう、名前変更やコピーの検出を無効にします。このため、除外されていないファイルの名前変更も、削除と追加として表示される場合があります。UTF-8以外のファイルパスを検出した場合は、無視ルールを正しく判定できないため、エラーを返して処理を中止します。

別のリポジトリを指定するには、`--cwd`を使います。

```zsh
noulint --cwd "/path/to/project"
noulint --project --cwd "/path/to/project"
```

指定した場所から、`.git`ディレクトリまたは`.git`ファイルがあるGit作業ツリーのルートを特定できる必要があります。サブディレクトリを指定した場合も、そのディレクトリが属するリポジトリ全体をレビューします。指定したサブディレクトリだけのレビューにはなりません。

`.git`ファイルを使うGit worktreeにも対応しています。Gitリポジトリでない場所、ベアリポジトリ、ルートに`.git`がないリポジトリでは、どのモードでも終了コード`2`で失敗します。

完了した監査のcertificate bundleを、real Git repository rootの外に新規作成します。出力先の親directoryは事前に作成してください。Noulintは親directoryのrealpathを使って出力先を検査し、既存fileへの出力を拒否します。

```zsh
noulint --project --certificate "/tmp/noulint-project-audit.json"
```

公開したbundleは、APIキーなしで後から検証できます。

```zsh
bun --no-env-file scripts/verify-certificate.ts "/tmp/noulint-project-audit.json" --repo . --replan
```

この検証では、bundleとcertificateのhashを再計算し、すべてのsource fileを読み直します。監査coreを呼ばずに、chunk hash、byte被覆、requestとpartitionの対応、evaluationの組、集約を確認します。`--replan`は現在のtreeからplanを作り直し、同じplan hashになることも確認します。certificateが一致するsource treeは1つだけです。監査結果を記録するdocumentation変更を含め、その後の変更はpath付きで報告されます。監査結果は、監査したcommitの後の別の変更で記録してください。

再計画では、リポジトリ設定に加えて現在のCLIユーザー設定の除外を使います。旧`.noulint.json`またはlibrary APIで明示した除外を使ったcertificateは再計画をskipします。整合性の検証は再計画なしで行えます。

監査が未完了ならcertificateを公開しません。certificateにはsourceとplanのhash、監査義務、元のcontext plan、partition plan、評価、集約、usage、provider readinessを記録します。partition planには各chunkのbyte範囲・行範囲・content hashを載せ、sourceごとの被覆を証明します。検出したimport依存と、詳細質問ごとの候補を含むpartitionも記録します。各requestには、partition、state hash、検証済み回答のhashを記録します。集約結果には、最大値を出したpartitionを記録します。source本文は含みません。stage済みfileを既存fileへ上書きせずlinkし、その直後にsource snapshotを再検証します。再検証に失敗した場合は、destinationのdeviceとinodeがstage済みfileと一致するときだけrollbackします。別プロセスによる置換先は削除せず、rollback errorを報告します。再検証までartifactが一時的に見えることがあり、identity確認からunlinkまでの競合やrollback失敗によってartifactが残る可能性があります。公開後に一時fileのcleanupが失敗した場合はcertificateを維持して警告します。強いatomic publication保証はありません。

ヘルプとバージョンは、GitやAPIキーなしで表示できます。

```zsh
noulint --help
noulint --version
```

どのモードも、対象リポジトリに対しては読み取り専用です。Noulintはステージ、リセット、コミット、チェックアウトを行わず、対象ファイルも変更しません。

既定の差分レビューは`git diff`と同じく、ステージ済みの変更と未追跡ファイルを含みません。ステージ済みの変更には`--staged`、プロジェクトの現在のソースコード全体には`--project`を使ってください。

完全なcontextを使うレビューでは、Gitの標準diffを使い、外部diffとtextconvを無効にします。無視対象を除外する必要がある場合は、類似度判定でそのファイルを読まないようrename検出も無効にします。Gitコマンドの出力は最大32 MiBまでバッファーに保持します。上限を超える差分は、一部だけを送信せず、エラーにします。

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

Nは非PASSのrule判定数です。WARNが2件、BLOCKが1件なら、`--details 3`と`--details all`は3件すべてを選びます。一つの判定に関連候補が複数あっても1件です。未特定や追加評価失敗も選択済みの1件として扱い、別の判定で補充しません。Nが非PASS総数を超える場合は全件を選びます。

元の違反確率が高い順に選び、同点では既存ルール順を維持します。Nは非PASSのルール判定ごとに数えます。Nの枠はレビュー全体で共通です。APIリクエスト数や候補位置数の上限ではありません。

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
- 箇所を特定できない場合は、その状態を表示します。バイナリや、標準unified diffとして解析できず原ソースとの対応を確認できない入力は未対応として表示します。一部だけ対応できた場合も、未対応範囲があることを明示します。
- 候補ごとに計画した文脈で評価します。`all`も全箇所の特定やモデル判断の正しさを保証しません。

NはAPIリクエスト数、追加質問数、ファイル数、箇所数、費用の上限ではありません。一つの通常判定に複数の質問・リクエストが必要になる場合があります。`all`や大きなNは費用と処理時間を増やす可能性があります。

詳細質問は最大16問のbatchに分けて計画します。各batchは監査義務が必要とする全文source contextを保持し、専用の証跡を作ります。位置を取得するためにcontextを切り詰めません。batchが未対応、予算超過、または未完了の場合は詳細監査を`ERROR`にします。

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
| `2` | 設定、Git、CLI入力、API評価、監査完全性、certificate検証のいずれかに失敗しました。 |

境界値の`0.30`はPASSと判定します。終了コードが`1`になるのは、`BLOCK`判定がある場合だけです。このしきい値はTypeSafeの既定値ではなく、Noulint独自の方針です。マージを禁止する必須条件として使う前に、対象プロジェクトに合わせて調整してください。

監査が未完了なら、モデル判定より優先して終了コード`2`にします。監査が完了した場合、通常判定にBLOCKがあれば`1`、なければ`0`です。

`--details`の箇所別評価だけがBLOCKになっても終了コード`1`にはなりません。通常のBLOCKが箇所別PASSで解除されることもありません。詳細用APIの失敗・不正な応答は`2`にします。`ERROR`出力には、検証済みの詳細失敗レポートに含まれる質問ID、状態、失敗コードを表示する場合があります。プロバイダーのエラー本文や認証情報は表示しません。Noulintは要求された監査が完了するまで通常・詳細の出力を保留します。通常レビューが未完了の場合は詳細評価より優先します。単なる未特定や件数による対象外では、通常の終了コードを変えません。未対応の詳細範囲は`ERROR`です。

## プライバシーと API に送信するデータ

レビュー対象と関連するコードを、選択したプロバイダーへ送信します。TypeSafeはTypeSafe AIまたは設定した互換API、ClefはCloudflareの`api.cloudflare.com`が送信先です。送信内容には次のものが含まれます。

- レビュー対象のファイルパス。
- 差分モードでは、無視対象を除いたGitのUTF-8差分出力。既定では未ステージの差分、`--staged`ではステージ済みの差分です。
- プロジェクトモードと差分の文脈として収集したソースファイルの全文。どのプロバイダーでもsource contextを切り詰めません。contextをpartitionに分けた場合、各requestには行境界で区切った一部を載せ、partition全体ですべてのbyteを送ります。
- 計画した評価に含めるsource path。除外一覧はローカルの監査snapshotに記録しますが、providerへ別の一覧としては送信しません。
- 評価方針と、関数型プログラミング・SOLID原則に関する質問。

差分とソースコードはローカル端末の外へ送信され、設定したAPIで処理されます。`NOULINT_API_URL`を変更すると、コードと、その送信先用に設定したAPIキーの送信先も変わります。プロジェクト全体のレビューでは、リクエストが大幅に大きくなる場合があります。実行前に、そのリポジトリのコードを送信してよいか確認してください。

Gitの無視ルールまたは有効なTOMLの除外設定に一致するパスは、ソースコードや差分を収集する前に除外します。プロジェクト全体と補足用source contextでは、ファイル名などに基づき、次のものも除外します。

- `.env`などの環境設定ファイル、認証情報、秘密鍵、キーストア、シークレットのファイル。
- よく使われるロックファイル、生成物のディレクトリ、ミニファイ済みのファイル、バイナリファイル。

diffまたはステージ済み変更に、Git ignoreまたはTOML設定で除外されていない機密pathが含まれる場合は、diff本文を収集・送信する前にERRORにします。機密pathを黙ってdiffから取り除きません。

作業ツリー内のシンボリックリンクはたどりません。必須sourceが読取不能または未対応で利用できない場合、その監査義務を完了できません。ステージ済みsourceはindexから読み取るため、シンボリックリンクの参照先を示す文字列を含む場合があります。リンク先のファイルは読み取りません。完全なcontextを使うレビューでは、外部diff・textconv変換を無効にし、収集byteをUTF-8として厳密にdecodeします。

complete-contextのworking tree収集では、機密・生成物のpathを除いた通常ファイルの数と取得済みの総サイズから、利用可能なCPU数を上限にWorker数を自動選択します。1,024ファイル未満は逐次処理です。ファイル数が多いと並列数を増やし、平均サイズが64 KiB以上の場合は4 Worker以下に抑えます。処理するbatchのあるWorkerだけを起動して再利用します。batchは最大64ファイル、取得済みidentityのサイズで4 MiBを目安とし、それを超える単一ファイルは単独で処理します。Workerは既存のno-follow readerとidentity検証を使い、UTF-8復号と内容hashの生成も行います。結果を元の順序に戻し、全Workerの終了後にsnapshotのclosing passを実行します。少量入力とstaged blobの収集は逐次処理です。同期collection APIと、certificateをlinkする前後の同期検証は維持します。

ファイル名による機密情報や生成物の除外は、収集するsource contextに適用します。diff・ステージ済みレビューでは、Git ignoreまたは設定で除外されていない機密pathが変更対象に含まれると、diff本文の収集前にERRORにします。Git ignoreによる除外は、追跡済みファイルも含めて差分とsource収集から除外します。Git ignore以外の除外pathもsnapshotに記録し、必須sourceが含まれない監査はfail-closedにします。この判定はpath ruleによるもので、通常のファイル内にある任意のsecretを検出するものではありません。

無視ルールだけではシークレット検出の代わりになりません。送信前に`git diff`または`git diff --cached`を確認し、レビュー対象となるソースファイルに認証情報を置かないでください。

`--details`の追加評価でも同じ送信先、モデル、APIキーを使います。各requestでレビュー対象全体のsource contextを送り、質問には候補のパス・行範囲・コードを含めます。Git ignoreまたはTOML設定で除外されていない機密pathがdiffにあれば、通常評価と同じく本文収集前にERRORにします。追加送信の可否と費用も実行前に確認してください。

詳細出力にはコード本文、APIキー、リクエストの`state`を含めません。ただし、パスと行範囲は表示するため、CIログの公開範囲に注意してください。特殊文字を含むパスはエスケープします。

NoulintはAPIキーやprovider response本文を表示しません。provider errorは内容を伏せて報告します。request attemptとusageはモデル判定とは分けて記録します。

## プロバイダー対応状況

| プロバイダーとモデル | 現在のreadiness |
| --- | --- |
| TypeSafe / Jev `jev-latest` | 既定のbaseline bindingです。`self-audited`（certificate readinessは`ready`）は、2026-10-11の`jev-1.13.0`実行を記録しています。当時はpartition-local評価であり、現在のsource snapshotやmodelの判定精度を保証しません。`jev-latest`は現在別のバージョンを指している可能性があります。Noulint coreの本番承認は別に判断します。 |
| Cloudflare / Clef | experimentalです。利用には`--experimental-provider`が必要です。Hosted入力coverageは証明されていません。 |
| Cloudflare / Clef-flash | experimentalです。利用には`--experimental-provider`が必要です。Hosted入力coverageは証明されていません。 |

provider registryでは、プロバイダー、モデル、provider/model bindingを別のIDで管理します。各bindingに質問・request・入力・timeout・retry・usage・readinessのcapabilityを記録します。有限のbyte予算は保守的なmarginを含む場合があります。request上限の`null`はローカルadmission制限なしを意味し、プロバイダー容量の保証ではありません。Cloudflareとユーザー定義Providerの予算は有限のままです。通常レビューで校正probeは送りません。provider usageだけでは入力全体が届いたことを証明できません。

production adapterを使った限定API conformance確認を[証跡](docs/decision-provider-research.md#2026-10-10-production-adapter-api-verification)に記録しました。retryなしの7 POSTで、usage既知はinput 1,391・output 71 tokens、2 requestはusage不明、診断1 requestはusage未記録です。この確認で`verified-adapter`となりました。その後の`self-audited`記録は、当時のpartition-local契約のもとでの実行結果です。

2026-10-10のproduction CLI self-auditはexit code `2`でfail-closedしました。20件すべての監査義務が`ERROR`となり、questionは生成されましたが送信されていません。HTTP requestは0件で、aggregationとcertificateは発行されていません。原因はJevのローカルbyte予算超過で、provider responseの失敗ではありません（[2026-10-10記録](docs/decision-provider-research.md#2026-10-10-production-cli-self-audit)）。

当時のpartition-local契約のもとで、2026-10-11にTypeSafe/Jevのproduction CLI self-auditを実行し、exit code `0`で完了しました。

- 167 source files（1,422,846 bytes）を103 partitionで被覆しました。
- HTTP requestは103件で、すべてHTTP 200でした。retryとusage不明はありません。
- partition単位のevaluation 2,060件（20 obligation × 103 partition）はすべて回答済みでした。
- verifiedなversion 2 certificateをrepository外へ公開しました。モデルの判定はPASS 9、UNCERTAIN 11、BLOCK 0でした。

このcertificateの被覆、chunk hash、request対応、集約は、別の検証scriptでsource fileと照合して確認しました。この履歴上のcertificateが証明するのは当時のpartition-local契約だけで、現在のsource snapshotやmodelの判定精度を保証するものではありません。Jevのreadiness昇格と上記の数値も当時の実行記録です。Noulint coreの本番承認は別に判断し、Cloudflare両modelはexperimentalのままです。詳細は[2026-10-11記録](docs/decision-provider-research.md#2026-10-11-production-cli-self-audit)を参照してください。

回帰testは469 passed、platform依存の5件をskip、0 failed（42 files、計474 tests）でした。typecheckとdarwin-arm64 buildは成功し、binaryは`noulint 0.1.0`を表示しました。`src`、`scripts`、`test`のBiome lintは0 errorsです。warningとinfoは、この変更で触れていないfileのものです。過去のHosted測定は今回のAPI runと分けて扱ってください。現在の契約は[保守担当者向け文書](docs/decision-providers.md)を参照してください。

## 単体実行ファイルをビルドする

開発・保守にはBun 1.4以降が必要です。ソースコードをチェックアウトしたディレクトリで、次のコマンドを実行してください。

```zsh
bun install --frozen-lockfile
bun --no-env-file run typecheck
bun --no-env-file test --parallel --concurrent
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
