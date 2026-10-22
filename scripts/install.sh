#!/bin/sh
# BunやNode.jsを使わず、指定バージョンの実行ファイルをGitLab Releaseからインストールします。
set -eu

fail() {
    printf 'noulint installer: %s\n' "$1" >&2
    exit 1
}

# 各関数は結果をシェル変数に設定します。fail はサブシェルを使わずにスクリプト全体を終了します。

# タグの条件を.gitlab-ci.ymlとそろえ、改行を含む入力はgrepに渡さず拒否します。
validate_tag() {
    case "$1" in
        *[!A-Za-z0-9.+-]*) fail "Invalid release tag: $1" ;;
    esac
    printf '%s\n' "$1" | LC_ALL=C grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$' ||
        fail "Invalid release tag: $1 (expected a protected tag such as v0.1.0)."
}

# Linuxのlibcを判定して libc に設定します。判定できない場合は unknown です。
detect_linux_libc() {
    libc=unknown
    libc_info=$(getconf GNU_LIBC_VERSION 2>/dev/null) || libc_info=
    case "$libc_info" in
        'glibc '[0-9]*) libc=$libc_info ;;
        *musl*|*Musl*|*MUSL*) libc=musl ;;
    esac
    if [ "$libc" = unknown ]; then
        # glibc環境でもgetconfがない場合はlddで判定します。
        # muslのlddは--versionで0以外の終了コードを返すことがあるため、その場合も出力を使います。
        ldd_info=$(ldd --version 2>&1) || :
        case "$ldd_info" in
            *musl*|*Musl*|*MUSL*) libc=musl ;;
            *'GNU libc'*|*GLIBC*|*glibc*) libc=glibc ;;
        esac
    fi
}

# os、arch、libc を設定します。
detect_platform() {
    os=$(uname -s 2>/dev/null) || os=unknown
    arch=$(uname -m 2>/dev/null) || arch=unknown
    [ -n "$os" ] || os=unknown
    [ -n "$arch" ] || arch=unknown
    libc=unknown
    if [ "$os" = Linux ]; then
        detect_linux_libc
    fi
}

# 対応するプラットフォームの配布物名を artifact に設定します。
select_artifact() {
    case "$os/$arch/$libc" in
        Darwin/arm64/*) artifact=noulint-darwin-arm64 ;;
        Linux/x86_64/glibc*) artifact=noulint-linux-x64 ;;
        Linux/aarch64/glibc*|Linux/arm64/glibc*) artifact=noulint-linux-arm64 ;;
        *) fail "Unsupported platform: OS=$os, arch=$arch, libc=$libc. See README Supported Platforms: https://gitlab.com/neuron-grid/noulint/-/blob/main/README.md#supported-platforms" ;;
    esac
}

require_tools() {
    command -v curl >/dev/null 2>&1 || fail 'curl is required to download GitLab Release assets.'
    if [ "$os" = Darwin ]; then
        command -v shasum >/dev/null 2>&1 || fail 'shasum is required to verify SHA-256 on macOS.'
    else
        command -v sha256sum >/dev/null 2>&1 || fail 'sha256sum is required to verify SHA-256 on Linux.'
    fi
    case "${HOME:-}" in
        /*) ;;
        *) fail 'HOME must be an absolute directory for installation into ~/.local/bin.' ;;
    esac
}

[ "$#" -eq 1 ] || fail 'Usage: sh install.sh vMAJOR.MINOR.PATCH (a protected release tag is required).'
tag=$1
validate_tag "$tag"
detect_platform
select_artifact
require_tools
install_dir=$HOME/.local/bin
destination=$install_dir/noulint
mkdir -p "$install_dir" || fail "Could not create $install_dir."
stage_dir=$(mktemp -d "$install_dir/.noulint-install.XXXXXXXX") || fail "Could not stage in $install_dir."
keep_stage=no
swap_pending=no
cleanup() {
    status=$1
    trap - 0
    trap '' 1 2 3 15
    swap_pending=$2
    binary=$3
    had_previous=$4
    destination=$5
    backup=$6
    stage_dir=$7
    keep_stage=$8
    # 一時ファイルがなくなるのは、同じファイルシステム内での名前変更に成功した場合だけです。
    if [ "$swap_pending" = yes ] && [ ! -e "$binary" ] && [ ! -L "$binary" ]; then
        if [ "$had_previous" = yes ]; then
            if [ ! -d "$destination" ] && mv -f "$backup" "$destination"; then
                printf 'noulint installer: previous installation was restored.\n' >&2
            else
                keep_stage=yes
                printf 'noulint installer: rollback failed; previous executable is retained at %s.\n' "$backup" >&2
            fi
        elif rm -f "$destination"; then
            printf 'noulint installer: new installation was removed.\n' >&2
        else
            printf 'noulint installer: could not remove unverified %s.\n' "$destination" >&2
        fi
    fi
    if [ "$keep_stage" != yes ]; then
        rm -rf "$stage_dir" || printf 'noulint installer: could not clean up %s.\n' "$stage_dir" >&2
    fi
    exit "$status"
}
trap 'cleanup "$?" "${swap_pending:-no}" "${binary:-}" "${had_previous:-no}" "${destination:-}" "${backup:-}" "${stage_dir:-}" "${keep_stage:-no}"' 0
trap 'exit 129' 1
trap 'exit 130' 2
trap 'exit 131' 3
trap 'exit 143' 15

# 実行ファイルとチェックサムを stage_dir に取得します。
download_assets() {
    for filename in "$artifact" "$artifact.sha256"; do
        url=https://gitlab.com/neuron-grid/noulint/-/releases/$tag/downloads/$filename
        curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
            --output "$stage_dir/$filename" "$url" ||
            fail "Download failed for $filename from GitLab Release $tag ($url)."
    done
    [ -s "$binary" ] && [ -s "$checksum_file" ] || fail "Release $tag has an empty or missing $artifact or checksum."
}

# この実行ファイルのチェックサム1行だけを受け付け、余分な行や別のファイル名は拒否します。
# 期待するdigestを expected に設定します。
read_expected_digest() {
    exec 3< "$checksum_file"
    IFS= read -r checksum_line <&3 || fail "Malformed $artifact.sha256: expected a newline-terminated entry."
    extra_line=
    if IFS= read -r extra_line <&3 || [ -n "$extra_line" ]; then
        fail "Malformed $artifact.sha256: expected exactly one entry."
    fi
    exec 3<&-
    expected=${checksum_line%% *}
    case "$expected" in
        ''|*[!0123456789abcdef]*) fail "Malformed $artifact.sha256: expected a lowercase SHA-256 digest." ;;
    esac
    [ "${#expected}" -eq 64 ] && [ "$checksum_line" = "$expected  $artifact" ] ||
        fail "Malformed $artifact.sha256: expected the digest and exact artifact name."
}

# 取得した実行ファイルのSHA-256が expected と一致することを確認します。
verify_digest() {
    if [ "$os" = Darwin ]; then
        digest_output=$(shasum -a 256 "$binary") || fail "Could not hash $artifact."
    else
        digest_output=$(sha256sum "$binary") || fail "Could not hash $artifact."
    fi
    actual=${digest_output%% *}
    [ "$actual" = "$expected" ] || fail "SHA-256 mismatch for $artifact in release $tag; existing installation was not changed."
}

binary=$stage_dir/$artifact
checksum_file=$binary.sha256
download_assets
read_expected_digest
verify_digest

chmod 0755 "$binary" || fail "Could not make $artifact executable."
version_output=$("$binary" --version) || fail "Downloaded $artifact failed --version; existing installation was not changed."
[ "$version_output" = "noulint ${tag#v}" ] ||
    fail "Downloaded $artifact reported version '$version_output', expected 'noulint ${tag#v}'; existing installation was not changed."
[ ! -d "$destination" ] || fail "$destination is a directory; cannot replace it."
backup=$stage_dir/previous-noulint
had_previous=no
if [ -e "$destination" ] || [ -L "$destination" ]; then
    [ -f "$destination" ] || [ -L "$destination" ] ||
        fail "$destination is not a regular file or symlink; cannot replace it."
    cp -pP "$destination" "$backup" || fail "Could not back up $destination; existing installation was not changed."
    had_previous=yes
fi

# 名前変更の直後にシグナルが届く場合に備え、mvの前に置き換え開始を記録します。
swap_pending=yes
# インストール先と同じディレクトリに一時ファイルを置き、実行ファイルをアトミックに置き換えます。
mv -f "$binary" "$destination" || fail "Could not install $destination."
installed_version=$("$destination" --version) || fail "Installed $artifact failed --version."
[ "$installed_version" = "noulint ${tag#v}" ] ||
    fail "Installed $artifact reported version '$installed_version', expected 'noulint ${tag#v}'."
swap_pending=no
printf 'Installed noulint %s at %s\n' "${tag#v}" "$destination"
case ":${PATH:-}:" in
    *":$install_dir:"*) ;;
    *) printf 'Add %s to PATH (for example: export PATH="%s:$PATH").\n' "$install_dir" "$install_dir" ;;
esac
