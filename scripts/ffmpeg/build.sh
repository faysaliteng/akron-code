#!/bin/bash
# Builds ffmpeg and ffprobe from the unchanged sources in sources.txt: one program file each, which needs nothing but
# what every computer of its kind has. Under the GPL, version 3 or later: no option that forbids passing it on.
#   bash scripts/ffmpeg/build.sh <darwin-arm64|darwin-x64|linux-x64|linux-arm64|win32-x64> <folder for the result>
# The Windows one is made on Linux (package gcc-mingw-w64-x86-64-posix). Needed besides a compiler: cmake, ninja, meson,
# pkg-config, and nasm for x64. WORK=<folder> keeps what was built between two runs.
set -euo pipefail
T=$1
mkdir -p "$2"
OUT=$(cd "$2" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
MIRROR=https://github.com/faysaliteng/akron-code/releases/download/sources-1
W=${WORK:-$(mktemp -d)}
P=$W/made
mkdir -p "$W/got" "$W/src" "$P/lib" "$P/include"
J=$(getconf _NPROCESSORS_ONLN)
export PKG_CONFIG_LIBDIR=$P/lib/pkgconfig PKG_CONFIG_PATH= CFLAGS="-O2" CXXFLAGS="-O2" LDFLAGS=""
CM=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$P" -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_PREFIX_PATH="$P" -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DCMAKE_POLICY_VERSION_MINIMUM=3.5)
ME=(--prefix "$P" --libdir lib --default-library static --buildtype release --wrap-mode nofallback -Db_staticpic=true)
HOST=() CROSS='' X=''

case $T in
  darwin-*)
    export MACOSX_DEPLOYMENT_TARGET=13.0 CC=clang CXX=clang++
    CM+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0) ;;
  linux-*)
    # GCC 12: the one before does not know the newest ARM processors that x265 has code for.
    export CC=gcc-12 CXX=g++-12
    # The C++ parts go into the program, so that it does not depend on the C++ library of the computer.
    ln -sf "$($CXX -print-file-name=libstdc++.a)" "$P/lib/libstdc++.a" ;;
  win32-x64)
    H=x86_64-w64-mingw32 CROSS=x86_64-w64-mingw32- X=.exe
    export CC=$H-gcc-posix CXX=$H-g++-posix AR=$H-ar RANLIB=$H-ranlib STRIP=$H-strip NM=$H-nm RC=$H-windres WINDRES=$H-windres
    HOST=(--host="$H")
    CM+=(-DCMAKE_SYSTEM_NAME=Windows -DCMAKE_SYSTEM_PROCESSOR=x86_64 -DCMAKE_C_COMPILER="$CC" -DCMAKE_CXX_COMPILER="$CXX" -DCMAKE_RC_COMPILER="$RC" -DCMAKE_FIND_ROOT_PATH="$P;/usr/$H" -DCMAKE_FIND_ROOT_PATH_MODE_PROGRAM=NEVER -DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY -DCMAKE_ASM_NASM_COMPILER="$(command -v nasm)")
    printf "[binaries]\nc='%s'\ncpp='%s'\nar='%s'\nstrip='%s'\nwindres='%s'\npkg-config='pkg-config'\nnasm='nasm'\n[host_machine]\nsystem='windows'\ncpu_family='x86_64'\ncpu='x86_64'\nendian='little'\n" "$CC" "$CXX" "$AR" "$STRIP" "$RC" > "$W/meson.cross"
    ME+=(--cross-file "$W/meson.cross") ;;
  *) echo "unknown system $T"; exit 2 ;;
esac

sum() { if command -v sha256sum > /dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
# Gets one source (from our own release, else from its maker), compares it and unpacks it; prints its folder.
source_of() {
  local line file url want dir
  line=$(grep "^$1|" "$HERE/sources.txt")
  file=$(cut -d'|' -f3 <<< "$line") url=$(cut -d'|' -f4 <<< "$line") want=$(cut -d'|' -f5 <<< "$line")
  if [ ! -f "$W/got/$file" ] || [ "$(sum "$W/got/$file")" != "$want" ]; then
    curl -fsSL --retry 3 --max-time 300 -o "$W/got/$file" "$MIRROR/$file" 2> /dev/null && [ "$(sum "$W/got/$file")" = "$want" ] || curl -fsSL --retry 3 --max-time 300 -o "$W/got/$file" "$url"
  fi
  [ "$(sum "$W/got/$file")" = "$want" ] || { echo "$file is not the file it should be" >&2; exit 1; }
  dir=$W/src/$1
  rm -rf "${W:?}/src/$1"; mkdir -p "$dir"
  tar -xf "$W/got/$file" -C "$dir" --strip-components 1
  echo "$dir"
}
# lib <name> <function>: builds a library once.
lib() {
  [ -f "$W/$1.done" ] && return 0
  local d t0=$SECONDS
  d=$(source_of "$1")
  (cd "$d" && "$2") > "$W/$1.log" 2>&1 || { tail -60 "$W/$1.log"; echo "FAILED: $1"; exit 1; }
  touch "$W/$1.done"
  echo "$1 $((SECONDS - t0)) s"
}
auto() { ./configure --prefix="$P" ${HOST[@]+"${HOST[@]}"} --disable-shared --enable-static "$@" && make -j"$J" && make install; }
cmak() { local from=$1; shift; cmake -S "$from" -B made "${CM[@]}" "$@" && cmake --build made -j "$J" && cmake --install made; }
mes() { meson setup made "${ME[@]}" "$@" && ninja -C made install; }

b_zlib() { cmak . -DZLIB_BUILD_SHARED=OFF -DZLIB_BUILD_TESTING=OFF -DZLIB_BUILD_EXAMPLES=OFF || return 1; if [ ! -f "$P/lib/libz.a" ]; then cp "$(ls "$P"/lib/libz*.a | head -1)" "$P/lib/libz.a"; fi; }
b_ogg() { cmak . -DINSTALL_DOCS=OFF -DBUILD_TESTING=OFF; }
b_vorbis() { cmak .; }
b_theora() { auto --disable-examples --disable-spec --disable-doc --with-ogg="$P"; }
b_opus() { auto --disable-doc --disable-extra-programs --with-pic; }
b_lame() { auto --disable-frontend --disable-decoder --with-pic; }
b_x264() { if [ "$T" = win32-x64 ]; then ./configure --prefix="$P" --enable-static --enable-pic --disable-cli --host=x86_64-w64-mingw32 --cross-prefix="$CROSS"; else ./configure --prefix="$P" --enable-static --enable-pic --disable-cli; fi && make -j"$J" && make install; }
b_x265() { cmak source -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DENABLE_LIBNUMA=OFF; }
b_vpx() {
  local t
  case $T in darwin-arm64) t=arm64-darwin22-gcc ;; darwin-x64) t=x86_64-darwin22-gcc ;; linux-x64) t=x86_64-linux-gcc ;; linux-arm64) t=arm64-linux-gcc ;; win32-x64) t=x86_64-win64-gcc ;; esac
  CROSS=$CROSS LD='' ./configure --prefix="$P" --target=$t --disable-shared --enable-static --enable-pic --disable-examples --disable-tools --disable-docs --disable-unit-tests --enable-vp9-highbitdepth && make -j"$J" && make install
}
b_aom() { cmak . -DENABLE_TESTS=0 -DENABLE_EXAMPLES=0 -DENABLE_TOOLS=0 -DENABLE_DOCS=0; }
b_dav1d() { mes -Denable_tools=false -Denable_tests=false; }
b_webp() { auto --disable-gl --disable-sdl --disable-png --disable-jpeg --disable-tiff --disable-gif --disable-wic --enable-libwebpmux --enable-libwebpdemux --with-pic; }
b_freetype() { auto --with-harfbuzz=no --with-png=no --with-brotli=no --with-bzip2=no --with-zlib=yes --with-pic; }
b_fribidi() { mes -Ddocs=false -Dbin=false -Dtests=false; }
b_harfbuzz() { mes -Dglib=disabled -Dgobject=disabled -Dcairo=disabled -Dchafa=disabled -Dpng=disabled -Dzlib=disabled -Dicu=disabled -Dfreetype=enabled -Draster=disabled -Dvector=disabled -Dgpu=disabled -Dgpu_demo=disabled -Dsubset=disabled -Dtests=disabled -Dintrospection=disabled -Ddocs=disabled -Dutilities=disabled; }
b_expat() { auto --without-examples --without-tests --without-docbook --without-xmlwf; }
# It reads the fonts and the settings of the computer it runs on, which every Linux has in these places. Nothing is
# installed there while building: that part goes into a folder of its own.
b_fontconfig() {
  meson setup made "${ME[@]}" -Ddoc=disabled -Dnls=disabled -Dtests=disabled -Dtools=disabled -Dcache-build=disabled -Dxml-backend=expat -Dbaseconfig-dir=/etc/fonts -Dcache-dir=/var/cache/fontconfig --sysconfdir /etc --datadir /usr/share &&
    DESTDIR=$W/aside ninja -C made install && cp -R "$W/aside$P/." "$P/"
}
b_ass() { case $T in linux-*) auto --enable-fontconfig --disable-libunibreak ;; *) auto --disable-fontconfig --disable-libunibreak ;; esac; }
b_vidstab() { cmak . -DUSE_OMP=OFF; }
b_snappy() { cmak . -DSNAPPY_BUILD_TESTS=OFF -DSNAPPY_BUILD_BENCHMARKS=OFF; }
# For https on Linux: it trusts whom the computer trusts (/etc/ssl). The system's settings file for OpenSSL is left alone.
b_openssl() {
  local t; case $T in linux-x64) t=linux-x86_64 ;; *) t=linux-aarch64 ;; esac
  ./Configure $t no-shared no-tests no-docs no-apps no-module no-autoload-config --prefix="$P" --libdir=lib --openssldir=/etc/ssl && make -j"$J" build_libs && make install_dev
}
b_nv() { make install PREFIX="$P"; }

case $T in darwin-*) ;; *) lib zlib b_zlib ;; esac
lib libogg b_ogg
lib libvorbis b_vorbis
lib libtheora b_theora
lib opus b_opus
lib lame b_lame
lib x264 b_x264
lib x265 b_x265
lib libvpx b_vpx
lib libaom b_aom
lib dav1d b_dav1d
lib libwebp b_webp
lib freetype b_freetype
lib fribidi b_fribidi
lib harfbuzz b_harfbuzz
lib vid.stab b_vidstab
lib snappy b_snappy
case $T in linux-*) lib expat b_expat; lib fontconfig b_fontconfig; lib openssl b_openssl ;; esac
case $T in linux-x64 | win32-x64) lib nv-codec-headers b_nv ;; esac
lib libass b_ass

OPT=(--prefix="$W/ff" --disable-autodetect --disable-doc --disable-ffplay --disable-debug --enable-gpl --enable-version3
  --enable-zlib --enable-libx264 --enable-libx265 --enable-libvpx --enable-libaom --enable-libdav1d --enable-libwebp --enable-libopus
  --enable-libmp3lame --enable-libvorbis --enable-libtheora --enable-libass --enable-libfreetype --enable-libharfbuzz
  --enable-libfribidi --enable-libvidstab --enable-libsnappy --pkg-config=pkg-config --pkg-config-flags=--static)
LF="-L$P/lib"
case $T in
  darwin-*) OPT+=(--cc=clang --cxx=clang++ --enable-bzlib --enable-iconv --enable-videotoolbox --enable-audiotoolbox --enable-avfoundation --enable-coreimage --enable-appkit --enable-securetransport) ;;
  # x265 and others name gcc's shared library themselves, which -static-libgcc cannot take back.
  linux-*) sed -i 's/ -lgcc_s\b//g' "$P"/lib/pkgconfig/*.pc; OPT+=(--enable-libfontconfig --enable-openssl --enable-pthreads --extra-libs='-lm -lpthread -ldl'); LF="$LF -static-libgcc"; [ "$T" = linux-x64 ] && OPT+=(--enable-ffnvcodec --enable-nvenc --enable-nvdec) ;;
  win32-x64) OPT+=(--enable-cross-compile --cross-prefix="$CROSS" --cc="$CC" --cxx="$CXX" --target-os=mingw32 --arch=x86_64 --enable-schannel --enable-mediafoundation --enable-d3d11va --enable-dxva2 --enable-ffnvcodec --enable-nvenc --enable-nvdec); sed -i 's/ -lgcc_s\b//g' "$P"/lib/pkgconfig/*.pc; LF="$LF -static -static-libgcc" ;;
esac
d=$(source_of ffmpeg)
t0=$SECONDS
(cd "$d" && ./configure "${OPT[@]}" --extra-cflags="-I$P/include" --extra-cxxflags="-I$P/include" --extra-ldflags="$LF" && make -j"$J" && make install) > "$W/ffmpeg.log" 2>&1 || { tail -40 "$W/ffmpeg.log"; echo ---; tail -60 "$d/ffbuild/config.log" || true; echo "FAILED: ffmpeg"; exit 1; }
echo "ffmpeg $((SECONDS - t0)) s"
cp "$W/ff/bin/ffmpeg$X" "$W/ff/bin/ffprobe$X" "$OUT/"
# Windows has none of the compiler's own libraries: a program that asks for one does not start there.
if [ "$T" = win32-x64 ] && "${CROSS}objdump" -p "$OUT/ffmpeg.exe" "$OUT/ffprobe.exe" | grep -i 'DLL Name: \(lib\|.*gcc\|.*stdc\|.*pthread\)'; then echo "needs something a Windows PC does not have"; exit 1; fi

# The licence of everything in it, beside it.
mkdir -p "$OUT/licenses"
while IFS='|' read -r n v f _ _ l; do
  case $n in \#* | '') continue ;; esac
  [ -d "$W/src/$n" ] || continue
  { echo "$n $v ($l), source: $f"; echo; for t in COPYING COPYING.LIB COPYING.LGPLv2.1 COPYING.GPLv3 LICENSE LICENSE.txt LICENSE.TXT LICENSE.md PATENTS docs/FTL.TXT; do [ -f "$W/src/$n/$t" ] && { echo "--- $t"; cat "$W/src/$n/$t"; echo; }; done; true; } > "$OUT/licenses/$n.txt"
done < "$HERE/sources.txt"
ls -l "$OUT"
