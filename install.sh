#!/bin/sh
# Installs the PiggerCode command line for the current user, or updates it to the latest release.
#
#   curl -fsSL https://raw.githubusercontent.com/Piiiiiger/piggercode/pigger/install.sh | sh
#
# Linux (x64, glibc) and macOS. No root needed: everything goes to ~/.piggercode, and one PATH line is added to
# your shell's profile (PIGGERCODE_NO_PATH_UPDATE=1 leaves that out).
set -eu

fail() {
  printf 'install.sh: %s\n' "$*" >&2
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

detect_target() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "only Linux and macOS are supported" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "no package for $(uname -m)" ;;
  esac
  # A shell translated by Rosetta says x86_64 on Apple silicon.
  if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
  if [ "$os-$arch" = linux-arm64 ]; then fail "there is no package for Linux on ARM; see the README for building from source"; fi
}

# The same line and files as the desktop app uses (ensureHappierCliPathExposure.ts), so the two never add it twice.
expose_on_path() {
  line="export PATH=\"$1:\$PATH\""
  shell="${SHELL:-}"
  case "${shell##*/}" in
    zsh) profiles=".zshrc .zprofile" ;;
    bash) if [ -f "$HOME/.bash_profile" ]; then profiles=".bashrc .bash_profile"; else profiles=".bashrc .profile"; fi ;;
    *) profiles=".profile" ;;
  esac
  for profile in $profiles; do
    if ! grep -qsF "$line" "$HOME/$profile"; then printf '\n%s\n' "$line" >>"$HOME/$profile"; fi
  done
  reload="$HOME/${profiles%% *}"
}

main() {
  repo="${PIGGERCODE_GITHUB_REPO:-Piiiiiger/piggercode}"
  home_dir="${PIGGERCODE_HOME_DIR:-$HOME/.piggercode}"
  for tool in curl tar; do command -v "$tool" >/dev/null 2>&1 || fail "$tool is needed and was not found"; done
  detect_target

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' HUP INT TERM

  # The token goes to curl through a pipe: other users of the computer can read a command line.
  token="${PIGGERCODE_GITHUB_TOKEN:-${GITHUB_TOKEN:-}}"
  printf '%s' "${token:+header = \"Authorization: Bearer $token\"}" |
    curl -fsSL --retry 3 -K - "https://api.github.com/repos/$repo/releases/tags/cli-stable" >"$tmp/release.json" ||
    fail "could not read the latest release from GitHub. After error 403, try again later or set GITHUB_TOKEN: without a token GitHub answers 60 requests an hour for one address"
  checksums="$(sed -n 's|.*"browser_download_url": *"\([^"]*/checksums-happier-v[^"/]*\.txt\)".*|\1|p' "$tmp/release.json" | head -n 1)"
  [ -n "$checksums" ] || fail "the latest release has no package list"
  version="${checksums##*/checksums-happier-v}"
  version="${version%.txt}"
  archive="happier-v$version-$os-$arch.tar.gz"

  echo "Downloading PiggerCode $version for $os-$arch"
  curl -fsSL --retry 3 "$checksums" >"$tmp/checksums.txt" || fail "could not download the package list"
  curl -fL --retry 3 --progress-bar -o "$tmp/$archive" "${checksums%/*}/$archive" || fail "could not download $archive"
  expected="$(sed -n "s/^\([0-9a-f]\{64\}\)  $archive\$/\1/p" "$tmp/checksums.txt")"
  [ -n "$expected" ] || fail "the package list does not name $archive"
  [ "$(sha256 "$tmp/$archive")" = "$expected" ] || fail "$archive is damaged (its checksum does not match)"

  # -o: the files belong to whoever installs, also when that is root.
  tar -xzof "$tmp/$archive" -C "$tmp"
  payload="$tmp/${archive%.tar.gz}"
  "$payload/piggercode" --version >/dev/null 2>&1 || fail "this computer cannot run the package (on Linux it needs glibc)"
  "$payload/piggercode" self __install-payload --component happier-cli --payload-root "$payload" --version "$version" --channel stable

  echo "PiggerCode $version is installed in $home_dir."
  if ! command -v tmux >/dev/null 2>&1; then
    echo "Sessions run in tmux, which is not installed here. Install it first, for example:"
    if [ "$os" = darwin ]; then echo "  brew install tmux"; else echo "  sudo apt install tmux"; fi
  fi
  if [ "${PIGGERCODE_NO_PATH_UPDATE:-}" = 1 ]; then
    echo "Next: $home_dir/bin/piggercode setup"
  else
    expose_on_path "$home_dir/bin"
    echo "Next: open a new terminal (or run: . $reload), then: piggercode setup"
  fi
}

main
