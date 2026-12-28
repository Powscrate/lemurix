#!/usr/bin/env bash
# Lemurix installer for Linux and macOS.
#
#   curl -fsSL https://raw.githubusercontent.com/Powscrate/lemurix/main/install.sh | bash
#
# Downloads the matching prebuilt binary from GitHub Releases, verifies its
# SHA256 checksum against the release's SHA256SUMS, installs it to
# ~/.local/bin (override with LEMURIX_BIN_DIR), and makes sure that folder
# is on your PATH. No Node.js required.
#
# Options:
#   --version <tag>   install a specific release (e.g. v0.4.0); default: latest
#   --uninstall       remove the binary and the PATH block (keeps your data)
#   --purge           with --uninstall: also delete config, sessions, cache
#   --yes             don't ask for confirmation (non-interactive purge)
#   -h, --help        show this help
#
# Environment overrides (advanced / testing):
#   LEMURIX_VERSION, LEMURIX_BIN_DIR,
#   LEMURIX_RELEASE_BASE_URL (default https://github.com/Powscrate/lemurix/releases)
#   LEMURIX_API_BASE_URL     (default https://api.github.com/repos/Powscrate/lemurix)
set -euo pipefail
umask 022

REPO="Powscrate/lemurix"
RELEASE_BASE="${LEMURIX_RELEASE_BASE_URL:-https://github.com/$REPO/releases}"
API_BASE="${LEMURIX_API_BASE_URL:-https://api.github.com/repos/$REPO}"
BIN_DIR="${LEMURIX_BIN_DIR:-$HOME/.local/bin}"
VERSION="${LEMURIX_VERSION:-}"
UNINSTALL=0
PURGE=0
YES=0

say() { printf '%s\n' "$*"; }
err() { printf 'lemurix-install: error: %s\n' "$*" >&2; exit 1; }
confirm_no_tty() {
  # curl | bash makes stdin the script stream — read answers from /dev/tty.
  [ "$YES" = 1 ] && return 0
  local ans=""
  if [ -r /dev/tty ]; then
    printf '%s [y/N] ' "$1" >/dev/tty
    IFS= read -r ans </dev/tty || ans=""
  fi
  case "$ans" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

usage() {
  say "Usage: install.sh [--version <tag>] [--uninstall] [--purge] [--yes]"
  say "Installs the Lemurix CLI binary from GitHub Releases (checksum-verified)."
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || err "--version needs a value (e.g. v0.4.0)"; VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#--version=}"; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "unknown option: $1 (try --help)" ;;
  esac
done

add_path_block() {
  local rc="$1"
  touch "$rc"
  if grep -q '# >>> lemurix >>>' "$rc" 2>/dev/null; then return 0; fi
  {
    printf '\n# >>> lemurix >>>\n'
    printf 'export PATH="%s:$PATH"\n' "$BIN_DIR"
    printf '# <<< lemurix <<<\n'
  } >>"$rc"
  say "Added $BIN_DIR to PATH in $rc"
  say "  (takes effect in new terminals; for this shell run:"
  say "     export PATH=\"$BIN_DIR:\$PATH\")"
}

remove_path_blocks() {
  local rc tmp
  for rc in "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.zshrc" "$HOME/.profile"; do
    [ -f "$rc" ] || continue
    if grep -q '# >>> lemurix >>>' "$rc" 2>/dev/null; then
      tmp="$(mktemp)"
      awk '/# >>> lemurix >>>/{skip=1} !skip{print} /# <<< lemurix <<</{skip=0}' "$rc" >"$tmp"
      cat "$tmp" >"$rc"
      rm -f "$tmp"
      say "Removed lemurix PATH block from $rc"
    fi
  done
}

pick_rc() {
  case "${SHELL:-}" in
    *zsh*) echo "$HOME/.zshrc" ;;
    *bash*)
      if [ -f "$HOME/.bash_profile" ] && [ ! -f "$HOME/.bashrc" ]; then
        echo "$HOME/.bash_profile"
      else
        echo "$HOME/.bashrc"
      fi
      ;;
    *) echo "$HOME/.profile" ;;
  esac
}

config_dir() { echo "${XDG_CONFIG_HOME:-$HOME/.config}/lemurix"; }
data_dir() { echo "${XDG_DATA_HOME:-$HOME/.local/share}/lemurix"; }
cache_dir() { echo "${XDG_CACHE_HOME:-$HOME/.cache}/lemurix"; }

# ---------------------------------------------------------------- uninstall
if [ "$UNINSTALL" = 1 ]; then
  if [ -f "$BIN_DIR/lemurix" ]; then
    rm -f "$BIN_DIR/lemurix" && say "Removed $BIN_DIR/lemurix"
  else
    say "No binary found at $BIN_DIR/lemurix — nothing to remove there."
  fi
  remove_path_blocks
  if [ "$PURGE" = 1 ]; then
    if confirm_no_tty "Also delete Lemurix config, sessions and cache ($(config_dir), $(data_dir), $(cache_dir))?"; then
      rm -rf "$(config_dir)" "$(data_dir)" "$(cache_dir)"
      say "Purged Lemurix data directories."
    else
      say "Skipped purge (your data was kept)."
    fi
  fi
  say "Lemurix uninstalled. Your provider keys lived in $(config_dir) — delete that folder yourself if you purged with --yes or skipped."
  exit 0
fi

# ------------------------------------------------------------------- detect
os_raw="$(uname -s)"
arch_raw="$(uname -m)"
case "$os_raw" in
  Linux) os="linux" ;;
  Darwin) os="macos" ;;
  *) err "Unsupported OS '$os_raw'. Supported: Linux, macOS. (Windows: use install.ps1.)" ;;
esac
case "$arch_raw" in
  x86_64|amd64) arch="x64" ;;
  aarch64|arm64) arch="arm64" ;;
  *) err "Unsupported CPU architecture '$arch_raw'. Supported: x86_64, arm64." ;;
esac
asset="lemurix_PLACEHOLDER_${os}_${arch}"

# ------------------------------------------------------------------- curl
# https-only downloads for real URLs; plain http is tolerated only for the
# opt-in LEMURIX_*_BASE_URL test-mirror overrides (e.g. a localhost server).
fetch_to() { # $1=url $2=outfile
  local proto=""
  case "$1" in https://*) proto="--proto =https" ;; esac
  # intentional word-splitting of $proto (empty or one flag)
  curl -fsSL --retry 3 --retry-delay 2 $proto -o "$2" "$1"
}
fetch_stdout() { # $1=url
  local proto=""
  case "$1" in https://*) proto="--proto =https" ;; esac
  curl -fsSL --retry 3 --retry-delay 2 $proto "$1"
}

# ------------------------------------------------------------------ version
if [ -z "$VERSION" ] || [ "$VERSION" = "latest" ]; then
  say "Looking up the latest Lemurix release…"
  latest_json="$(fetch_stdout "$API_BASE/releases/latest" 2>/dev/null)" \
    || err "Could not reach $API_BASE/releases/latest — check your network connection."
  VERSION="$(printf '%s' "$latest_json" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$VERSION" ] || err "Could not determine the latest release tag from the GitHub API."
fi
case "$VERSION" in v*) ;; *) VERSION="v$VERSION" ;; esac
asset="lemurix_${VERSION}_${os}_${arch}"
download_base="$RELEASE_BASE/download/$VERSION"

# -------------------------------------------------------------- download+verify
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT
say "Downloading $asset ($VERSION)…"
fetch_to "$download_base/$asset" "$tmpdir/$asset" \
  || err "Download failed: $download_base/$asset (does release $VERSION exist for $os/$arch?)"
say "Downloading SHA256SUMS…"
fetch_to "$download_base/SHA256SUMS" "$tmpdir/SHA256SUMS" \
  || err "Download failed: $download_base/SHA256SUMS"
expected="$(awk -v n="$asset" '$2 == n || $2 == "*" n {print $1; exit}' "$tmpdir/SHA256SUMS")"
[ -n "$expected" ] || err "SHA256SUMS has no entry for $asset — refusing to install unverified binary."
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmpdir/$asset" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmpdir/$asset" | awk '{print $1}')"
else
  err "Neither sha256sum nor shasum found — cannot verify the download. Install coreutils or use the manual method."
fi
[ "$actual" = "$expected" ] || err "Checksum mismatch for $asset (expected $expected, got $actual) — refusing to install."
say "Checksum verified (SHA256 OK)."

# ------------------------------------------------------------------- install
mkdir -p "$BIN_DIR"
if command -v install >/dev/null 2>&1; then
  install -m 0755 "$tmpdir/$asset" "$BIN_DIR/lemurix"
else
  cp "$tmpdir/$asset" "$BIN_DIR/lemurix" && chmod 0755 "$BIN_DIR/lemurix"
fi
if [ "$os" = "macos" ] && command -v xattr >/dev/null 2>&1; then
  xattr -d com.apple.quarantine "$BIN_DIR/lemurix" 2>/dev/null || true
fi
say "Installed $BIN_DIR/lemurix"

case ":$PATH:" in
  *":$BIN_DIR:"*) : ;; # already on PATH
  *)
    add_path_block "$(pick_rc)"
    ;;
esac

say ""
"$BIN_DIR/lemurix" --version | sed 's/^/  /'
say "Done. Run: lemurix        (then /login in the TUI to connect a free provider)"
say "Update any time with: lemurix update"
