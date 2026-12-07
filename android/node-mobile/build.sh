#!/bin/bash
# nodejs-mobile for the Android app, built from source with what its release package lacks:
#   - full ICU (Intl, String.prototype.normalize, \p{…} in regular expressions): the release is configured with
#     --with-intl=none;
#   - ELF segments aligned to 16 KB pages, which Android 15 phones with 16 KB pages require to load a library.
# Runs on Linux (WSL's Ubuntu on Windows: docs/MAINTENANCE.md) with Python 3.11 or older beside the system's (Node 18's
# configure refuses 3.12; on Ubuntu 24.04, python3.11 from the deadsnakes archive). Downloads the source at the
# release's tag, the NDK it is documented to build with (r24: Node 18's V8 does not build with the newer clang of r28)
# and the ICU source Node pins, each checked against its published checksum. Leaves a package laid out as the release is (bin/<abi>/libnode.so,
# include/node), which android/app takes with -Pcadenza.nodeMobile=<dir> or from its default place.
#
#   android/node-mobile/build.sh [work dir, default ~/nm] [abi …, default arm64-v8a x86_64]
set -euo pipefail

TAG=v18.20.4
NDK=android-ndk-r24
NDK_SHA1=eceb18f147282eb93615eff1ad84a9d3962fbb31
# the Android API level the library is built against: the release's floor, below the app's (minSdk 31)
API=24
# parallel jobs: WSL gets about half the machine's memory, and V8's units take a lot each
JOBS=${JOBS:-8}

WORK=${1:-$HOME/nm}
shift || true
ABIS=("$@")
[ ${#ABIS[@]} -gt 0 ] || ABIS=(arm64-v8a x86_64)
OUT=$WORK/out/$TAG-icu
mkdir -p "$WORK"
cd "$WORK"

if [ ! -d src ]; then
  git clone --depth 1 --branch "$TAG" https://github.com/nodejs-mobile/nodejs-mobile.git src
fi
if [ ! -d "$NDK" ]; then
  curl -sSL -o ndk.zip "https://dl.google.com/android/repository/$NDK-linux.zip"
  echo "$NDK_SHA1  ndk.zip" | sha1sum -c
  unzip -q ndk.zip
  rm ndk.zip
fi

# ICU's source as Node pins it (tools/icu/current_ver.dep: its address and MD5)
ICU_URL=$(python3 -c 'import json;print(json.load(open("src/tools/icu/current_ver.dep"))[0]["url"])')
ICU_MD5=$(python3 -c 'import json;print(json.load(open("src/tools/icu/current_ver.dep"))[0]["md5"])')
ICU_TGZ=$WORK/$(basename "$ICU_URL")
if [ ! -f "$ICU_TGZ" ]; then
  curl -sSL -o "$ICU_TGZ.part" "$ICU_URL"
  echo "$ICU_MD5  $ICU_TGZ.part" | md5sum -c
  mv "$ICU_TGZ.part" "$ICU_TGZ"
fi

cd src
# the release's configure line, with full ICU in place of none (android_configure.py, restored first so a second run
# starts from the same file)
git checkout -- android_configure.py
sed -i "s|--with-intl=none|--with-intl=full-icu --with-icu-source=$ICU_TGZ|" android_configure.py
grep -q -- "--with-intl=full-icu" android_configure.py
# (the release's android-configure also offers a patch for V8's trap handler; this tag already carries it in the
# source — the handler is off on Android — so it is not applied again)

# every library linked with 16 KB page alignment (gyp's make output takes LDFLAGS for the target's links)
export LDFLAGS="-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384"

for abi in "${ABIS[@]}"; do
  case $abi in
  arm64-v8a) arch=arm64 ;;
  x86_64) arch=x86_64 ;;
  *) echo "unknown ABI: $abi" >&2; exit 1 ;;
  esac
  make clean >/dev/null 2>&1 || true
  rm -rf android-toolchain
  # (android_configure.py runs Node's configure without looking at its result: a configuration is checked for here)
  rm -f config.gypi
  ./android-configure "$WORK/$NDK" "$API" "$arch"
  grep -Eq "icu_small.: .false" config.gypi || { echo "configure failed for $abi" >&2; exit 1; }
  make -j "$JOBS"
  lib=out/Release/lib.target/libnode.so
  [ -f "$lib" ] || lib=out/Release/obj.target/libnode.so
  mkdir -p "$OUT/bin/$abi"
  # (without its debug information, as the release ships it: some 35 MB less)
  "$WORK/$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip" --strip-unneeded -o "$OUT/bin/$abi/libnode.so" "$lib"
  # (each loadable segment aligned to 16 KB, or the build is refused)
  if "$WORK/$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf" -lW "$OUT/bin/$abi/libnode.so" |
    awk '$1=="LOAD" && $NF!="0x4000" {bad=1} END {exit !bad}'; then
    echo "libnode.so for $abi is not aligned to 16 KB pages" >&2
    exit 1
  fi
done

# the headers, as the release lays them out
tools/copy_libnode_headers.sh android
rm -rf "$OUT/include"
mkdir -p "$OUT/include"
cp -r out_android/libnode/include/node "$OUT/include/node"
echo "built: $OUT"
