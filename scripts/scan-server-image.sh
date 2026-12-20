#!/usr/bin/env bash
set -euo pipefail

image=${1:?Specify a local server image}
arch=${2:?Specify amd64 or arm64}
case "$arch" in amd64|arm64) ;; *) echo "Invalid architecture: $arch" >&2; exit 1 ;; esac

trivy=trivy
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  # The runner may be scanning another architecture in a recovery job.
  version=0.77.0
  case "$(uname -m)" in
    x86_64) platform=64bit; sha=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6 ;;
    aarch64|arm64) platform=ARM64; sha=fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595 ;;
    *) echo 'Unsupported runner architecture' >&2; exit 1 ;;
  esac
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl --fail --show-error --silent --location --retry 3 \
    "https://github.com/aquasecurity/trivy/releases/download/v$version/trivy_${version}_Linux-$platform.tar.gz" \
    --output "$tmp/trivy.tar.gz"
  echo "$sha  $tmp/trivy.tar.gz" | sha256sum -c -
  tar -xzf "$tmp/trivy.tar.gz" -C "$tmp" trivy
  trivy="$tmp/trivy"
fi

mkdir -p out/security-reports
report="out/security-reports/trivy-$arch.json"
# Only inspect the image tested locally. Refresh the database normally, and
# keep unfixed findings in the report even when they do not block publishing.
"$trivy" image --image-src docker --platform "linux/$arch" \
  --no-progress --disable-telemetry --skip-version-check --offline-scan \
  --skip-java-db-update --scanners vuln --ignorefile '' --list-all-pkgs \
  --format json --output "$report" "$image"
"$trivy" version --format json
node scripts/check-server-image.mjs "$report" "$arch"
