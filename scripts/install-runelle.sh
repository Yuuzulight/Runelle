#!/bin/sh
set -eu

# Portable POSIX installer for Runelle release archives.
# Supports both offline verification (--archive + --checksums) and HTTPS download (--base-url).
# Never invokes sudo silently and verifies SHA-256 before extracting.

VERSION="${RUNELLE_VERSION:-1.1.0}"
PREFIX="${RUNELLE_PREFIX:-${HOME:-/usr/local}/.local/runelle}"
BASE_URL="${RUNELLE_BASE_URL:-}"
ARCHIVE=""
CHECKSUMS=""
TARGET=""
SHOW_PATH_HINT=1

usage() {
  cat >&2 <<'EOF'
Usage: install-runelle.sh [options]

Options:
  --version <ver>       Release version (default: 1.1.0)
  --prefix <dir>        Installation prefix (default: $HOME/.local/runelle)
  --target <target>     Override target (linux-x64, linux-arm64, darwin-arm64)
  --archive <path>      Local release archive (.tar.gz) for offline install
  --checksums <path>    Local SHA256SUMS file for offline verification
  --base-url <url>      Base URL serving release archives and SHA256SUMS
  --no-path-hint        Suppress PATH setup instructions
  -h, --help            Show this help message
EOF
  exit 2
}

detect_target() {
  os_name="$(uname -s)"
  arch_name="$(uname -m)"
  case "$os_name" in
    Linux)  os_key="linux" ;;
    Darwin) os_key="darwin" ;;
    *)      echo "install-runelle.sh: unsupported OS: $os_name" >&2; exit 2 ;;
  esac
  case "$arch_name" in
    x86_64|amd64)  arch_key="x64" ;;
    arm64|aarch64) arch_key="arm64" ;;
    *)             echo "install-runelle.sh: unsupported architecture: $arch_name" >&2; exit 2 ;;
  esac
  target_val="${os_key}-${arch_key}"
  case "$target_val" in
    linux-x64|linux-arm64|darwin-arm64) printf '%s\n' "$target_val" ;;
    *) echo "install-runelle.sh: unsupported target combination: $target_val" >&2; exit 2 ;;
  esac
}

compute_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    echo "install-runelle.sh: no SHA-256 tool found (need sha256sum, shasum, or openssl)" >&2
    exit 2
  fi
}

download_file() {
  src_url="$1"
  dst_path="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$src_url" -o "$dst_path"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dst_path" "$src_url"
  else
    echo "install-runelle.sh: neither curl nor wget is available for download" >&2
    exit 2
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)      [ "$#" -ge 2 ] || usage; VERSION="$2"; shift 2 ;;
    --prefix)       [ "$#" -ge 2 ] || usage; PREFIX="$2"; shift 2 ;;
    --target)       [ "$#" -ge 2 ] || usage; TARGET="$2"; shift 2 ;;
    --archive)      [ "$#" -ge 2 ] || usage; ARCHIVE="$2"; shift 2 ;;
    --checksums)    [ "$#" -ge 2 ] || usage; CHECKSUMS="$2"; shift 2 ;;
    --base-url)     [ "$#" -ge 2 ] || usage; BASE_URL="$2"; shift 2 ;;
    --no-path-hint) SHOW_PATH_HINT=0; shift ;;
    -h|--help)      usage ;;
    *)              echo "install-runelle.sh: unknown option: $1" >&2; usage ;;
  esac
done

[ -n "$TARGET" ] || TARGET="$(detect_target)"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/runelle-install-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

if [ -z "$ARCHIVE" ]; then
  if [ -z "$BASE_URL" ]; then
    echo "install-runelle.sh: specify --archive <path> for offline install or --base-url <url>" >&2
    exit 2
  fi
  ARCHIVE_NAME="runelle-${VERSION}-${TARGET}.tar.gz"
  ARCHIVE="$TMP_DIR/$ARCHIVE_NAME"
  download_file "${BASE_URL%/}/$ARCHIVE_NAME" "$ARCHIVE"
  if [ -z "$CHECKSUMS" ]; then
    CHECKSUMS="$TMP_DIR/SHA256SUMS"
    download_file "${BASE_URL%/}/SHA256SUMS" "$CHECKSUMS"
  fi
else
  [ -r "$ARCHIVE" ] || { echo "install-runelle.sh: unreadable archive: $ARCHIVE" >&2; exit 2; }
  ARCHIVE_NAME="$(basename -- "$ARCHIVE")"
fi

if [ -n "$CHECKSUMS" ]; then
  [ -r "$CHECKSUMS" ] || { echo "install-runelle.sh: unreadable checksums file: $CHECKSUMS" >&2; exit 2; }
  EXPECTED="$(awk -v f="$ARCHIVE_NAME" '$2 == f || $2 == ("*" f) { print $1; exit }' "$CHECKSUMS")"
  [ -n "$EXPECTED" ] || { echo "install-runelle.sh: no checksum entry found for $ARCHIVE_NAME in $CHECKSUMS" >&2; exit 1; }
  ACTUAL="$(compute_sha256 "$ARCHIVE")"
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    echo "install-runelle.sh: SHA-256 mismatch for $ARCHIVE_NAME (expected $EXPECTED, got $ACTUAL)" >&2
    exit 1
  fi
  echo "Verified SHA-256: $ARCHIVE_NAME ($ACTUAL)"
fi

STAGE_DIR="$TMP_DIR/extract"
mkdir -p "$STAGE_DIR"
tar -xzf "$ARCHIVE" -C "$STAGE_DIR"

# Locate extracted root directory
ROOT_DIR=""
for cand in "$STAGE_DIR"/*; do
  if [ -d "$cand" ]; then
    ROOT_DIR="$cand"
    break
  fi
done
[ -n "$ROOT_DIR" ] || { echo "install-runelle.sh: archive did not contain a top-level directory" >&2; exit 1; }

mkdir -p "$PREFIX"
cp -R "$ROOT_DIR"/. "$PREFIX"/

if [ -d "$PREFIX/bin" ]; then
  for binf in "$PREFIX/bin"/*; do
    [ -f "$binf" ] || continue
    case "$binf" in
      *.o|*.obj) ;;
      *) chmod 755 "$binf" ;;
    esac
  done
fi

echo "Installed Runelle $VERSION ($TARGET) into $PREFIX"
if [ "$SHOW_PATH_HINT" -eq 1 ]; then
  echo "Add to PATH: export PATH=\"$PREFIX/bin:\$PATH\""
fi
