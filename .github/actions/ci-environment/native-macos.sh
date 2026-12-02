#!/usr/bin/env bash
set -euo pipefail
export HOMEBREW_NO_AUTO_UPDATE=1

prefix=$(brew --prefix)
if [[ "$ASTRA_CI_NATIVE_HIT" == 'true' ]]; then
  tar -xf "$ASTRA_CI_NATIVE/ffmpeg.tar" -C "$prefix"
  sudo tar -xf "$ASTRA_CI_NATIVE/krita.tar" -C /Applications
else
  brew install ffmpeg
  brew install --cask krita
  mkdir -p "$ASTRA_CI_NATIVE"

  # Homebrew bottles use the original prefix for their library paths. Save
  # the exact kegs and opt links and restore only to the matching runner image.
  {
    printf '%s\n' ffmpeg
    brew deps --installed --formula ffmpeg
  } | while IFS= read -r formula; do
    link="opt/${formula##*/}"
    keg=$(cd "$prefix/$link" && pwd -P)
    case "$keg" in
      "$prefix"/Cellar/*) printf '%s\n' "$link" "${keg#"$prefix/"}" ;;
      *) echo "Homebrew keg for $formula is outside the Cellar: $keg" >&2; exit 1 ;;
    esac
  done > "$RUNNER_TEMP/astra-ffmpeg-kegs"
  tar -cf "$ASTRA_CI_NATIVE/ffmpeg.tar" -C "$prefix" -T "$RUNNER_TEMP/astra-ffmpeg-kegs"
  tar -cf "$ASTRA_CI_NATIVE/krita.tar" -C /Applications Krita.app
fi

ffmpeg_bin="$prefix/opt/ffmpeg/bin"
krita=/Applications/Krita.app/Contents/MacOS/krita
test -x "$ffmpeg_bin/ffmpeg"
test -x "$krita"
echo "$ffmpeg_bin" >> "$GITHUB_PATH"
echo "ASTRA_TEST_KRITA=$krita" >> "$GITHUB_ENV"
