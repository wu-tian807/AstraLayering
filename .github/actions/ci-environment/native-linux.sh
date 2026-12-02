#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

packages=(ffmpeg krita python3-pyqt5 xauth xvfb)
if [[ "$ASTRA_CI_NATIVE_HIT" == 'true' ]]; then
  test -f "$ASTRA_CI_NATIVE/ready"
  # The cache key includes the runner image. These archives are the packages
  # missing from that image, including Playwright's Linux libraries.
  archives=("${ASTRA_CI_NATIVE}/"*.deb)
  if (( ${#archives[@]} )); then
    # APT queues explicit debs as file: acquisitions. Disable remote sources
    # while allowing those local acquisitions and dependency ordering.
    sudo apt-get -o Dir::Etc::sourcelist=/dev/null -o Dir::Etc::sourceparts=/dev/null \
      install --no-install-recommends -y "${archives[@]}"
  fi
else
  downloads=$(mktemp -d "$RUNNER_TEMP/astra-apt.XXXXXXXX")
  chmod 755 "$downloads"
  apt_config=/etc/apt/apt.conf.d/99astra-ci-archives
  trap 'sudo rm -f "$apt_config"; sudo rm -rf "$downloads"' EXIT
  printf 'Dir::Cache::Archives "%s";\nBinary::apt-get::APT::Keep-Downloaded-Packages "true";\n' "$downloads" \
    | sudo tee "$apt_config" >/dev/null

  download_packages() {
    sudo timeout --kill-after=10s "$1" bash -e -c '
      apt-get -o APT::Update::Error-Mode=any update
      apt-get install --download-only --no-install-recommends -y "$@"
    ' _ "${packages[@]}"
  }
  # Bound only package acquisition so switching mirrors cannot interrupt dpkg.
  if ! download_packages 5m; then
    echo "::warning::Downloading Linux test packages failed on the runner mirror. Retrying with archive.ubuntu.com."
    sudo sed -Ei 's#https?://[[:alnum:].-]+\.archive\.ubuntu\.com/ubuntu/?([[:space:]]|$)#https://archive.ubuntu.com/ubuntu\1#g' \
      /etc/apt/sources.list.d/ubuntu.sources
    if ! download_packages 15m; then
      echo "::error::Unable to download Linux test packages after switching to archive.ubuntu.com."
      exit 1
    fi
  fi
  sudo apt-get install --no-download --no-install-recommends -y "${packages[@]}"
  pnpm exec playwright install-deps chromium

  mkdir -p "$ASTRA_CI_NATIVE"
  archives=("$downloads/"*.deb)
  if (( ${#archives[@]} )); then
    cp "${archives[@]}" "$ASTRA_CI_NATIVE/"
  fi
  touch "$ASTRA_CI_NATIVE/ready"
fi

krita=$(command -v krita)
test -x "$krita"
command -v Xvfb >/dev/null
command -v xauth >/dev/null
echo "ASTRA_TEST_KRITA=$krita" >> "$GITHUB_ENV"
