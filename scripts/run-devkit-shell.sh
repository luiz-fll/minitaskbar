#!/usr/bin/env bash
# Run an interactive nested GNOME Shell with the Mutter devkit viewer.
#
# This isolates session and configuration state, but it is NOT a security
# sandbox: the process runs as the same Linux user with that user's
# permissions, the host filesystem is readable through `--ro-bind / /`, the
# host Wayland socket is intentionally exposed so the devkit viewer can open
# its window, and networking is not unshared. Do not use it to run untrusted
# code.
#
# The host GNOME session is never restarted, reconfigured, or controlled.
# The nested shell uses a private D-Bus session, temporary HOME/XDG
# directories, and a private PipeWire instance.

set -euo pipefail

usage() {
    cat <<'EOF'
Usage: scripts/run-devkit-shell.sh [OPTIONS]

Options:
  --extension PATH    Install and enable the extension package at PATH in the
                      isolated shell
  -h, --help          Show this help

Requirements:
  - mutter-devkit installed (provides /usr/libexec/mutter-devkit)
  - A host Wayland display (WAYLAND_DISPLAY) for the devkit viewer window
  - bubblewrap (bwrap), dbus-run-session, pipewire, gnome-shell

The host's X11 display and PipeWire instance are not used. All writable state
is created under a temporary directory and removed on exit. This is
session/configuration isolation, not a security sandbox: host files stay
readable, the host Wayland socket is exposed for the viewer, networking is not
unshared, and the process keeps your user's permissions. Close the devkit
viewer window (or press Ctrl+C in this terminal) to stop the nested shell.
EOF
}

extension=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --extension)
            [[ $# -ge 2 ]] || { echo "error: --extension requires a path" >&2; exit 2; }
            extension="$2"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "error: unexpected argument: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [[ -n "$extension" ]]; then
    if [[ "$extension" != /* ]]; then
        extension="$PWD/$extension"
    fi
    if [[ ! -f "$extension" ]]; then
        echo "error: extension package not found: $extension" >&2
        exit 1
    fi
fi

for tool in bwrap dbus-daemon dbus-run-session pipewire gnome-shell; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "error: required tool not found: $tool" >&2
        exit 1
    fi
done

if [[ ! -x /usr/libexec/mutter-devkit ]]; then
    echo "error: /usr/libexec/mutter-devkit not found; install mutter-devkit" >&2
    exit 1
fi

if [[ -n "$extension" ]] && ! command -v gnome-extensions >/dev/null 2>&1; then
    echo "error: required tool not found: gnome-extensions" >&2
    exit 1
fi

host_runtime="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
host_wayland="${WAYLAND_DISPLAY:-wayland-0}"
if [[ "$host_wayland" != /* && ! -S "$host_runtime/$host_wayland" ]]; then
    echo "error: host Wayland socket not found at $host_runtime/$host_wayland" >&2
    echo "The interactive devkit requires a Wayland host display." >&2
    exit 1
fi

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/gnome-minitaskbar-devkit.XXXXXX")"
runtime_dir="$tmp_dir/runtime"
home_dir="$tmp_dir/home"
data_dir="$tmp_dir/data"
config_dir="$tmp_dir/config"
cache_dir="$tmp_dir/cache"
state_dir="$tmp_dir/state"
mkdir -p "$runtime_dir" "$home_dir" "$data_dir" "$config_dir" "$cache_dir" "$state_dir"
chmod 700 "$runtime_dir"

if [[ "$host_wayland" != /* ]]; then
    ln -s "$host_runtime/$host_wayland" "$runtime_dir/$host_wayland"
fi

child_pid=""

cleanup() {
    trap - EXIT INT TERM
    if [[ -n "$child_pid" ]]; then
        kill -TERM -- "-$child_pid" 2>/dev/null || true
        for _ in $(seq 1 20); do
            kill -0 -- "-$child_pid" 2>/dev/null || break
            sleep 0.05
        done
        kill -KILL -- "-$child_pid" 2>/dev/null || true
        wait "$child_pid" 2>/dev/null || true
    fi
    rm -rf "$tmp_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -n "$extension" ]]; then
    uuid="$(
        env \
            -u DBUS_SESSION_BUS_ADDRESS \
            -u DBUS_SYSTEM_BUS_ADDRESS \
            HOME="$home_dir" \
            XDG_RUNTIME_DIR="$runtime_dir" \
            XDG_DATA_HOME="$data_dir" \
            XDG_CONFIG_HOME="$config_dir" \
            XDG_CACHE_HOME="$cache_dir" \
            XDG_STATE_HOME="$state_dir" \
            GSETTINGS_BACKEND=keyfile \
            gnome-extensions install --force --print-uuid "$extension"
    )"
    uuid="${uuid//$'\r'/}"
    uuid="${uuid//$'\n'/}"
    if [[ -z "$uuid" ]]; then
        echo "error: gnome-extensions did not return an extension UUID" >&2
        exit 1
    fi
    mkdir -p "$config_dir/glib-2.0/settings"
    cat > "$config_dir/glib-2.0/settings/keyfile" <<EOF
[org/gnome/shell]
enabled-extensions = ["$uuid"]
EOF
fi

bwrap_args=(
    --die-with-parent
    --unshare-pid
    --unshare-ipc
    --ro-bind / /
    --dev-bind /dev /dev
    --tmpfs /dev/shm
    --tmpfs /run/dbus
    --proc /proc
    --bind "$tmp_dir" "$tmp_dir"
    --chdir "$tmp_dir"
)

# GNOME Shell connects to the system bus during startup. Inside the bubblewrap
# environment, /run/dbus is replaced by a tmpfs and this private bus is started
# instead, so host system services (logind, Polkit, UPower, ...) are never
# reached.
cat > "$tmp_dir/systembus.conf" <<'EOF'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>system</type>
  <listen>unix:path=/run/dbus/system_bus_socket</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
EOF

inner_script='
    dbus-daemon --config-file="$TMP_DIR/systembus.conf" --nofork \
        >"$TMP_DIR/systembus.log" 2>&1 &
    system_bus_pid=$!
    pipewire >"$TMP_DIR/pipewire.log" 2>&1 &
    pipewire_pid=$!
    trap "kill $pipewire_pid $system_bus_pid 2>/dev/null || true" EXIT INT TERM
    for _ in $(seq 1 50); do
        [ -S "$XDG_RUNTIME_DIR/pipewire-0" ] && break
        sleep 0.1
    done
    for _ in $(seq 1 50); do
        [ -S /run/dbus/system_bus_socket ] && break
        sleep 0.1
    done
    /usr/bin/gnome-shell --devkit --wayland --no-x11 \
        --wayland-display=gnome-minitaskbar-devkit
'

setsid env \
    HOME="$home_dir" \
    XDG_RUNTIME_DIR="$runtime_dir" \
    XDG_DATA_HOME="$data_dir" \
    XDG_CONFIG_HOME="$config_dir" \
    XDG_CACHE_HOME="$cache_dir" \
    XDG_STATE_HOME="$state_dir" \
    GSETTINGS_BACKEND=keyfile \
    TMP_DIR="$tmp_dir" \
    dbus-run-session -- \
    env \
        -u DISPLAY \
        HOME="$home_dir" \
        XDG_RUNTIME_DIR="$runtime_dir" \
        XDG_DATA_HOME="$data_dir" \
        XDG_CONFIG_HOME="$config_dir" \
        XDG_CACHE_HOME="$cache_dir" \
        XDG_STATE_HOME="$state_dir" \
        GSETTINGS_BACKEND=keyfile \
        DBUS_SYSTEM_BUS_ADDRESS=unix:path=/run/dbus/system_bus_socket \
        GTK_A11Y=none \
        NO_AT_BRIDGE=1 \
        bwrap "${bwrap_args[@]}" \
        sh -c "$inner_script" &
child_pid=$!

set +e
wait "$child_pid"
status=$?
set -e

exit "$status"
