#!/bin/bash
# Tries the two programs in <folder>: what they are, what they need, and what the app and an agent do with them.
#   bash scripts/ffmpeg/check.sh <folder with ffmpeg and ffprobe>
set -euo pipefail
D=$(cd "$1" && pwd)
X=''; [ -f "$D/ffmpeg.exe" ] && X=.exe
F=$D/ffmpeg$X G=$D/ffprobe$X
T=$(mktemp -d)
cd "$T"
case $(uname -s) in MINGW* | MSYS*) export PATH="/usr/bin:$(cygpath "$SYSTEMROOT")/System32" ;; esac # without the libraries of the compiler that Git brings along: a normal PC has none
"$F" -hide_banner -L > licence.txt 2>&1
grep -q 'GNU General Public License' licence.txt && grep -q 'version 3' licence.txt
if grep -a -i -q 'unredistributable\|enable-nonfree' "$F" "$G"; then echo "it says nonfree"; exit 1; fi
ff() { "$F" -hide_banner -v error -y "$@"; }
is() { local got; got=$("$G" -v error -select_streams "$2" -show_entries stream=codec_name -of csv=p=0 "$1" | tr -d '\r\n,'); [ "$got" = "$3" ] || { echo "$1 $2: $got instead of $3"; exit 1; }; echo "ok $1 $3"; }
IN=(-f lavfi -i "testsrc2=size=320x240:rate=12:duration=2" -f lavfi -i "sine=frequency=440:duration=2")
ff "${IN[@]}" -c:v libx264 -preset veryfast -crf 19 -pix_fmt yuv420p -c:a aac a.mp4; is a.mp4 v h264; is a.mp4 a aac
ff "${IN[@]}" -c:v libx265 -pix_fmt yuv420p -c:a libmp3lame b.mkv 2> /dev/null; is b.mkv v hevc; is b.mkv a mp3
ff "${IN[@]}" -c:v libvpx -b:v 1400k -pix_fmt yuv420p -c:a libvorbis c.webm; is c.webm v vp8; is c.webm a vorbis
ff "${IN[@]}" -c:v libvpx-vp9 -b:v 800k -pix_fmt yuv420p -c:a libopus d.webm; is d.webm v vp9; is d.webm a opus
ff -f lavfi -i "testsrc2=size=160x120:rate=5:duration=1" -c:v libaom-av1 -cpu-used 8 e.mkv; is e.mkv v av1; ff -i e.mkv -frames:v 1 e.png; is e.png v png
ff "${IN[@]}" -c:v libtheora -c:a flac f.mkv; is f.mkv v theora; is f.mkv a flac
ff -i a.mp4 -vf "fps=12,scale=160:-1:flags=lanczos" g.gif; is g.gif v gif
ff -i e.png -vcodec libwebp -lossless 0 -compression_level 6 -q:v 82 h.webp; is h.webp v webp
ff -i a.mp4 -vn i.wav; is i.wav a pcm_s16le
ff -i a.mp4 -frames:v 1 j.jpg; is j.jpg v mjpeg
printf '1\n00:00:00,000 --> 00:00:02,000\nAkron Grüße 漢字\n' > k.srt
ff -i a.mp4 -vf "subtitles=k.srt" -c:a copy k.mp4; is k.mp4 v h264
[ "$("$F" -v error -i a.mp4 -map 0:v -f md5 - | tr -d '\r')" != "$("$F" -v error -i k.mp4 -map 0:v -f md5 - | tr -d '\r')" ] && echo "ok subtitles are drawn"
ff -i a.mp4 -vf vidstabdetect=result=t.trf -f null - ; ff -i a.mp4 -vf vidstabtransform=input=t.trf l.mp4; is l.mp4 v h264
ff -f lavfi -i "testsrc2=size=320x240:rate=5:duration=1" -c:v hap m.mov; is m.mov v hap
if [ -n "${NET:-}" ]; then "$F" -v error -i https://akroncode.dev/favicon.ico -f null - 2> net.txt || true; if grep -i -q 'protocol not found\|tls\|i/o error' net.txt; then cat net.txt; exit 1; fi; echo "ok https"; fi
case $(uname -s) in
  Darwin) otool -L "$F" "$G" | grep -v ':$' | grep -v '^	/usr/lib/\|^	/System/' && { echo "needs something a Mac does not have"; exit 1; }; for p in "$F" "$G"; do otool -l "$p" | grep -A4 LC_BUILD_VERSION | grep minos; done ;;
  Linux) if [ -z "$X" ]; then ldd "$F" | awk '{print $1}' | sort -u | tr '\n' ' '; if ldd "$F" | grep -v 'linux-vdso\|ld-linux\|libc\.so\|libm\.so\|libdl\.so\|libpthread\.so\|librt\.so\|libmvec\.so'; then echo "needs something a Linux may not have"; exit 1; fi; objdump -T "$F" | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -1; fi ;;
esac
for w in encoders decoders filters muxers demuxers protocols; do "$F" -hide_banner -$w 2> /dev/null | tr -d '\r' > "$D/has-$w.txt"; done
echo "CHECK OK"
