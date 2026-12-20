#!/usr/bin/env bash
# Run a GNOME Shell automation script in a headless GNOME Shell.
#
# Session isolation only, not a security sandbox: the shell runs as the same
# Linux user with that user's permissions, host files remain readable, and the
# host network namespace is used. It never connects to the host GNOME session's
# D-Bus bus, Wayland display, or user configuration directories.

set -euo pipefail

usage() {
    cat <<'EOF'
Usage: scripts/run-headless-test.sh [OPTIONS] AUTOMATION_SCRIPT

Options:
  --extension PATH        Install and enable the extension package at PATH
  --disable-animations    Run with animations disabled
  --hotplug               Start without the default virtual monitor
  -h, --help              Show this help

The shell runs with a private D-Bus session bus, HOME, XDG_RUNTIME_DIR, and
temporary XDG data/config/cache directories. Temporary files are removed on
exit.
EOF
}

extension=""
test_options=()

while [[ $# -gt 0 ]]; do
    case "$1" in
        --extension)
            [[ $# -ge 2 ]] || { echo "error: --extension requires a path" >&2; exit 2; }
            extension="$2"
            shift 2
            ;;
        --disable-animations|--hotplug)
            test_options+=("$1")
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            break
            ;;
        -*)
            echo "error: unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            break
            ;;
    esac
done

if [[ $# -lt 1 ]]; then
    echo "error: missing automation script" >&2
    usage >&2
    exit 2
fi

script="$1"
shift

if [[ $# -gt 0 ]]; then
    echo "error: unexpected argument: $1" >&2
    exit 2
fi

# Resolve paths before the shell changes to its temporary home directory.
if [[ "$script" != /* ]]; then
    script="$PWD/$script"
fi
if [[ -n "$extension" && "$extension" != /* ]]; then
    extension="$PWD/$extension"
fi

if [[ ! -f "$script" ]]; then
    echo "error: automation script not found: $script" >&2
    exit 1
fi
if [[ -n "$extension" && ! -e "$extension" ]]; then
    echo "error: extension package not found: $extension" >&2
    exit 1
fi

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/gnome-minitaskbar-test.XXXXXX")"
runtime_dir="$tmp_dir/runtime"
home_dir="$tmp_dir/home"
mkdir -m 700 "$runtime_dir"
mkdir "$home_dir"

cleanup() {
    rm -rf "$tmp_dir"
}
trap cleanup EXIT

args=(
    gnome-shell-test-tool
    --headless
    "${test_options[@]}"
)
if [[ -n "$extension" ]]; then
    args+=(--extension "$extension")
fi
args+=("$script")

set +e
dbus-run-session -- env \
    HOME="$home_dir" \
    XDG_RUNTIME_DIR="$runtime_dir" \
    GSETTINGS_BACKEND=keyfile \
    NO_AT_BRIDGE=1 \
    "${args[@]}"
status=$?
set -e

exit "$status"
