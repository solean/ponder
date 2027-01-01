#!/usr/bin/env bash
set -euo pipefail

# Signs a Ponder.app or .dmg with the Developer ID identity, then notarizes and
# staples it unless --no-notarize is given.
#
#   scripts/sign-macos.sh [--no-notarize] <path.app|path.dmg>
#
# The identity and notary keychain profile default to Ixian Labs' and can be
# overridden with PONDER_SIGN_IDENTITY and PONDER_NOTARY_PROFILE. The profile
# is created once per Mac with `xcrun notarytool store-credentials`.

identity=${PONDER_SIGN_IDENTITY:-"Developer ID Application: Ixian Labs LLC (Y7QZU2V2BP)"}
profile=${PONDER_NOTARY_PROFILE:-ponder-notary}

notarize=true
if [[ ${1:-} == --no-notarize ]]; then
  notarize=false
  shift
fi
target=${1:?Usage: sign-macos.sh [--no-notarize] <path.app|path.dmg>}
target=${target%/}
[[ -e $target ]] || { echo "sign-macos: $target does not exist" >&2; exit 1; }

if ! security find-identity -v -p codesigning | grep -qF "\"$identity\""; then
  echo "sign-macos: no valid signing identity \"$identity\" in the keychain." >&2
  echo "Check with: security find-identity -v -p codesigning" >&2
  exit 1
fi

case $target in
  *.app)
    # Launch at login registers this agent with macOS. Only signed bundles carry
    # it: with an ad-hoc signature, the login item breaks for good at the next
    # update.
    agents="$target/Contents/Library/LaunchAgents"
    mkdir -p "$agents"
    cp "$(dirname "$0")/../build/darwin/LaunchAgents/dev.ixianlabs.ponder.login.plist" "$agents/"
    # Finder metadata and quarantine attributes make codesign refuse the bundle.
    xattr -cr "$target"
    # The bundle holds a single executable, so signing the bundle covers it.
    # --options runtime turns on the hardened runtime, which notarization needs.
    codesign --force --options runtime --timestamp --sign "$identity" "$target"
    codesign --verify --deep --strict --verbose=2 "$target"
    ;;
  *.dmg)
    codesign --force --timestamp --sign "$identity" "$target"
    codesign --verify --verbose=2 "$target"
    ;;
  *)
    echo "sign-macos: expected a .app or .dmg, got $target" >&2
    exit 1
    ;;
esac

if [[ $notarize == false ]]; then
  echo "sign-macos: signed $target (not notarized)"
  exit 0
fi

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

# notarytool takes a .zip, .pkg or .dmg. Zip an app with ditto so the bundle
# structure and its signature survive.
upload=$target
if [[ $target == *.app ]]; then
  upload="$workdir/$(basename "$target" .app).zip"
  ditto -c -k --keepParent "$target" "$upload"
fi

echo "sign-macos: submitting $(basename "$target") for notarization (usually a few minutes)..."
result="$workdir/submit.json"
xcrun notarytool submit "$upload" --keychain-profile "$profile" --wait --output-format json >"$result"
status=$(plutil -extract status raw -o - "$result")
id=$(plutil -extract id raw -o - "$result")
if [[ $status != Accepted ]]; then
  echo "sign-macos: notarization $status (submission $id). Apple's log:" >&2
  xcrun notarytool log "$id" --keychain-profile "$profile" >&2 || true
  exit 1
fi
echo "sign-macos: notarization accepted (submission $id)"

xcrun stapler staple "$target"
xcrun stapler validate "$target"

if [[ $target == *.app ]]; then
  spctl --assess --type execute --verbose=2 "$target"
else
  spctl --assess --type open --context context:primary-signature --verbose=2 "$target"
fi
echo "sign-macos: $target is signed, notarized and stapled"
