#!/bin/sh
# Install a pinned GitLab Release executable without Bun or Node.js.
set -eu

fail() {
    printf 'noulint installer: %s\n' "$1" >&2
    exit 1
}

[ "$#" -eq 1 ] || fail 'Usage: sh install.sh vMAJOR.MINOR.PATCH (a protected release tag is required).'
tag=$1
# Match the release tag rule in .gitlab-ci.yml, and reject newlines before using grep.
case "$tag" in
    *[!A-Za-z0-9.+-]*) fail "Invalid release tag: $tag" ;;
esac
printf '%s\n' "$tag" | LC_ALL=C grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$' ||
    fail "Invalid release tag: $tag (expected a protected tag such as v0.1.0)."

os=$(uname -s 2>/dev/null) || os=unknown
arch=$(uname -m 2>/dev/null) || arch=unknown
[ -n "$os" ] || os=unknown
[ -n "$arch" ] || arch=unknown
libc=unknown
if [ "$os" = Linux ]; then
    libc_info=$(getconf GNU_LIBC_VERSION 2>/dev/null) || libc_info=
    case "$libc_info" in
        'glibc '[0-9]*) libc=$libc_info ;;
        *musl*|*Musl*|*MUSL*) libc=musl ;;
    esac
    if [ "$libc" = unknown ]; then
        # Some glibc systems lack getconf; musl's ldd often exits nonzero for --version.
        ldd_info=$(ldd --version 2>&1) || :
        case "$ldd_info" in
            *musl*|*Musl*|*MUSL*) libc=musl ;;
            *'GNU libc'*|*GLIBC*|*glibc*) libc=glibc ;;
        esac
    fi
fi

case "$os/$arch/$libc" in
    Darwin/arm64/*) artifact=noulint-darwin-arm64 ;;
    Linux/x86_64/glibc*) artifact=noulint-linux-x64 ;;
    Linux/aarch64/glibc*|Linux/arm64/glibc*) artifact=noulint-linux-arm64 ;;
    *) fail "Unsupported platform: OS=$os, arch=$arch, libc=$libc. See README Supported Platforms: https://gitlab.com/neuron-grid/noulint/-/blob/main/README.md#supported-platforms" ;;
esac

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
install_dir=$HOME/.local/bin
destination=$install_dir/noulint
mkdir -p "$install_dir" || fail "Could not create $install_dir."
stage_dir=$(mktemp -d "$install_dir/.noulint-install.XXXXXXXX") || fail "Could not stage in $install_dir."
keep_stage=no
swap_pending=no
cleanup() {
    status=$?
    trap - 0
    trap '' 1 2 3 15
    # The staged source disappears only after the same-filesystem rename succeeds.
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
trap cleanup 0
trap 'exit 129' 1
trap 'exit 130' 2
trap 'exit 131' 3
trap 'exit 143' 15

binary=$stage_dir/$artifact
checksum_file=$binary.sha256
for filename in "$artifact" "$artifact.sha256"; do
    url=https://gitlab.com/neuron-grid/noulint/-/releases/$tag/downloads/$filename
    curl --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
        --output "$stage_dir/$filename" "$url" ||
        fail "Download failed for $filename from GitLab Release $tag ($url)."
done
[ -s "$binary" ] && [ -s "$checksum_file" ] || fail "Release $tag has an empty or missing $artifact or checksum."

# Accept exactly one checksum entry for this artifact; reject extra lines or filenames.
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

if [ "$os" = Darwin ]; then
    digest_output=$(shasum -a 256 "$binary") || fail "Could not hash $artifact."
else
    digest_output=$(sha256sum "$binary") || fail "Could not hash $artifact."
fi
actual=${digest_output%% *}
[ "$actual" = "$expected" ] || fail "SHA-256 mismatch for $artifact in release $tag; existing installation was not changed."

chmod 0755 "$binary" || fail "Could not make $artifact executable."
version_output=$("$binary" --version) || fail "Downloaded $artifact failed --version; existing installation was not changed."
[ "$version_output" = "noulint ${tag#v}" ] ||
    fail "Downloaded $artifact reported version '$version_output', expected 'noulint ${tag#v}'; existing installation was not changed."
[ ! -d "$destination" ] || fail "$destination is a directory; cannot replace it."
backup=$stage_dir/previous-noulint
had_previous=no
if [ -e "$destination" ] || [ -L "$destination" ]; then
    cp -pP "$destination" "$backup" || fail "Could not back up $destination; existing installation was not changed."
    had_previous=yes
fi

# Mark the swap before mv: signals can arrive after rename but before the next command.
swap_pending=yes
# Staging inside the install directory keeps the new binary's replacement atomic.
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
