#!/usr/bin/env bash
set -euo pipefail
sudo apt-get update
sudo apt-get install -y curl unzip xvfb dbus-x11 gnome-keyring libsecret-1-0 libsecret-tools libgtk-3-0 libnss3 libasound2t64 libgbm1 libatk-bridge2.0-0 libxss1 libxtst6 libdrm2 libxkbcommon0 libfontconfig1 libgraphite2-3 fonts-liberation
mkdir -p .tools/fonts .tools/browser
curl -fsSL 'https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-unknown-linux-gnu.tar.gz' | tar -xz -C .tools tectonic
for font in Roboto-Regular.ttf Roboto-Bold.ttf Roboto-Italic.ttf Roboto-BoldItalic.ttf; do
  curl -fsSL "https://raw.githubusercontent.com/googlefonts/roboto/38062f4b4a0be4346d07a928408da21602545e9e/src/hinted/$font" -o ".tools/fonts/$font"
done
curl -fsSL 'https://storage.googleapis.com/chrome-for-testing-public/154.0.8037.57/linux64/chrome-linux64.zip' -o .tools/chrome-linux.zip
unzip -q -o .tools/chrome-linux.zip -d .tools/browser
chmod +x .tools/tectonic .tools/browser/chrome-linux64/chrome
node --version
npm --version
uv --version
uv run --frozen python --version
.tools/browser/chrome-linux64/chrome --version
.tools/tectonic --version

# Ubuntu hosted runners restrict user namespaces for unprofiled downloads.
# Grant only these two pinned test executables permission to create their sandbox.
if [[ "${GITHUB_ACTIONS:-}" == "true" && -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]]; then
  sudo apt-get install -y apparmor
  sudo tee /etc/apparmor.d/jobapplyer-verification >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>
profile jobapplyer-verification-chrome "$PWD/.tools/browser/chrome-linux64/chrome" flags=(unconfined) {
  userns,
}
profile jobapplyer-verification-electron "$PWD/node_modules/electron/dist/electron" flags=(unconfined) {
  userns,
}
EOF
  sudo apparmor_parser -r /etc/apparmor.d/jobapplyer-verification
fi
