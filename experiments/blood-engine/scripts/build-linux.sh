#!/bin/sh
# Builds ps_server, ps_cli and ps_desktop for this Linux machine.
# Needs Blood v0.0.28 and, for the desktop app, wgpu-native v29 unpacked in ~/.local/wgpu-native
# (or $WGPU_NATIVE), and the development packages listed in Blood's pkg/ui/README.md.
# The app uses zenity for file dialogs and xdg-open for links when it runs.
set -eu
cd "$(dirname "$0")/.."
blood="${BLOOD:-$(command -v blood || echo "$HOME/.blood/bin/blood")}"
wgpu="${WGPU_NATIVE:-$HOME/.local/wgpu-native}"
if [ ! -f "$wgpu/include/webgpu/webgpu.h" ] || [ ! -f "$wgpu/lib/libwgpu_native.so" ]; then
    echo "build-linux: no wgpu-native in $wgpu. Get v29 from https://github.com/gfx-rs/wgpu-native/releases" >&2
    exit 1
fi
# Blood refuses headers outside the ui package, except those of the compiler's own prefix. So the Clang
# wrapper has to be in that of wgpu-native, and its name has to end in "clang".
wgpu="$(cd "$wgpu" && pwd -P)"
mkdir -p "$wgpu/bin"
cat > "$wgpu/bin/wgpu-clang" <<'WRAPPER'
#!/bin/sh
prefix="$(cd "$(dirname "$0")/.." && pwd -P)"
exec clang -DUI_LINUX_HAS_WGPU=1 -I"$prefix/include" -L"$prefix/lib" -Wl,-rpath,"$prefix/lib" "$@"
WRAPPER
chmod +x "$wgpu/bin/wgpu-clang"

mkdir -p server/out cli/out desktop/out
"$blood" build server.main --release -o server/out/ps_server
"$blood" build cli.main --release -o cli/out/ps_cli
BLOOD_CC="$wgpu/bin/wgpu-clang" "$blood" build desktop.main --release -o desktop/out/ps_desktop
