#!/bin/zsh
# Eva setup: checks what Eva needs, downloads the voice models (pinned and verified) and creates the
# local code-signing certificate. Runs before `npm ci` and needs only tools built into macOS, so it
# is also the command to rerun when something is broken. It never touches ~/Eva/config or Eva's data.
#
#   ./scripts/setup.sh            check, download required models, create the certificate
#   ./scripts/setup.sh --whisper  also the optional Whisper speech model and whisper.cpp (needs cmake)
#   ./scripts/setup.sh --check    report only, change nothing (same as ./scripts/doctor.sh)
#   ./scripts/setup.sh --yes      do not ask before downloading
#
# Test-only overrides: EVA_MODELS_DIR, EVA_MODEL_MANIFEST, and --models-only (skip the other checks).
emulate -L zsh
setopt pipefail no_nomatch

ROOT=${0:A:h:h}
MODELS=${EVA_MODELS_DIR:-$HOME/Eva/models}
MANIFEST=${EVA_MODEL_MANIFEST:-$ROOT/scripts/models.tsv}
IDENTITY="Eva Code Signing"
WHISPER_TAG=v1.9.5
CHECK=0 YES=0 WHISPER=0 MODELS_ONLY=0 ADHOC=0
for a in "$@"; do
  case $a in
    --check) CHECK=1 ;;
    --yes) YES=1 ;;
    --whisper) WHISPER=1 ;;
    --models-only) MODELS_ONLY=1 ;;
    *) print -u2 "Unknown option: $a"; exit 2 ;;
  esac
done

problems=0
ok() { print "  ok    $*" }
warn() { print "  note  $*" }
bad() { print "  FIX   $*"; problems=$((problems + 1)) }

# ---------- Prerequisites ----------
check_prereqs() {
  print "Checking this Mac"
  local v=$(sw_vers -productVersion)
  (( ${v%%.*} >= 13 )) && ok "macOS $v" || bad "macOS $v is too old: Eva needs macOS 13 Ventura or later."

  local arch=$(uname -m)
  [[ $(sysctl -n sysctl.proc_translated 2>/dev/null) == 1 ]] && warn "this Terminal runs under Rosetta, so Eva would be built for Intel. Use a native Terminal on Apple Silicon."
  ok "processor: $arch"

  xcode-select -p >/dev/null 2>&1 && ok "Command Line Tools" || bad "Command Line Tools missing. Run: xcode-select --install"

  if command -v node >/dev/null; then
    local nv=$(node -v)
    [[ $nv == v24.* ]] && ok "Node $nv" || bad "Node $nv found, Eva needs Node 24. Install it from https://nodejs.org (the v24 macOS installer)."
  else
    bad "Node is not installed. Install Node 24 from https://nodejs.org (the v24 macOS installer)."
  fi

  if [[ -d "/Applications/Google Chrome.app" || -d "$HOME/Applications/Google Chrome.app" ]]; then
    ok "Google Chrome"
  else
    warn "Google Chrome not found: Eva's web browsing needs it (https://www.google.com/chrome). Everything else works without it."
  fi

  if fdesetup status 2>/dev/null | grep -q "FileVault is On"; then
    ok "FileVault is on"
  else
    warn "FileVault is off (or its status could not be read)."
    warn "Eva will ask before storing keys. Keys stay encrypted with a key in your Keychain, but conversations,"
    warn "memories, settings, imported chat history and file backups are stored unencrypted on disk."
    warn "Turn it on in System Settings > Privacy & Security > FileVault."
  fi
}

# ---------- Models ----------
size_of() { stat -f %z "$1" 2>/dev/null || print -1 }
sha_of() { shasum -a 256 "$1" | cut -d' ' -f1 }
valid() { [[ -f $1 && $(size_of "$1") == $2 && $(sha_of "$1") == $3 ]] }

# Downloads $1 to $4 (size $2, sha256 $3): into a .part file, resumed after a failure, restarted
# if the server cannot resume, and moved into place only after the size and hash match.
fetch() {
  local url=$1 size=$2 sha=$3 out=$4 part="$4.part" try rc
  valid "$out" $size $sha && return 0
  for try in 1 2 3; do
    (( $(size_of "$part") > size )) && rm -f "$part"
    if [[ -f $part ]]; then
      curl -fL --connect-timeout 20 --progress-bar -C - -o "$part" "$url"; rc=$?
      if (( rc == 33 )); then
        print "  this server cannot resume downloads; starting the file again"
        rm -f "$part"
        curl -fL --connect-timeout 20 --progress-bar -o "$part" "$url"; rc=$?
      fi
    else
      curl -fL --connect-timeout 20 --progress-bar -o "$part" "$url"; rc=$?
    fi
    if valid "$part" $size $sha; then
      mv -f "$part" "$out"
      return 0
    fi
    if (( rc == 23 )); then
      print "  could not write the download (is the disk full?)"
      return 1
    fi
    if (( rc == 0 )) || (( $(size_of "$part") >= size )); then
      print "  the file did not match its checksum; discarding it"
      rm -f "$part"
    fi
    (( try < 3 )) && { print "  retrying ($((try + 1)) of 3)…"; sleep $((try * 2)) }
  done
  return 1
}

# Puts a verified file at its target: copy beside it, then rename (same disk, so the swap is atomic
# and an existing file is replaced only by a verified one).
place() {
  mkdir -p "${2:h}" && mv -f "$1" "$2.new" && mv -f "$2.new" "$2"
}

typeset -a SETS
models() {
  SETS=(asr kws vad speaker)
  (( WHISPER )) && SETS+=whisper
  print "\nVoice models in $MODELS"
  if (( ! CHECK )); then
    mkdir -p "$MODELS/.downloads"
    # Leftovers from an interrupted run: half-moved files and extraction folders (partial downloads are kept to resume).
    find "$MODELS" -name '*.new' -type f -delete 2>/dev/null
    find "$MODELS/.downloads" -maxdepth 1 -name 'x-*' -type d -exec rm -r {} + 2>/dev/null
  fi

  local g line type size sha src target need=0
  typeset -a todo
  for g in $SETS; do
    local missing=0
    while IFS=$'\t' read -r grp type size sha src target; do
      [[ $grp == $g && $type != archive ]] || continue
      valid "$MODELS/$target" $size $sha || missing=1
    done < <(grep -v '^#' "$MANIFEST")
    if (( missing )); then
      todo+=$g
      while IFS=$'\t' read -r grp type size sha src target; do
        [[ $grp == $g && $type != member ]] || continue
        valid "$MODELS/$target" $size $sha 2>/dev/null || need=$((need + size))
      done < <(grep -v '^#' "$MANIFEST")
    else
      ok "$g"
    fi
  done
  (( ${#todo} == 0 )) && return 0

  local mb=$(( (need + 1048575) / 1048576 ))
  if (( CHECK )); then
    bad "missing or damaged: ${todo[*]} (about $mb MB to download). Run: ./scripts/setup.sh"
    return 0
  fi
  local free=$(( $(df -k "$MODELS" | awk 'NR==2 {print $4}') * 1024 ))
  if (( free < need * 2 + 104857600 )); then
    bad "not enough free disk space: need about $(( need * 2 / 1048576 + 100 )) MB, have $(( free / 1048576 )) MB."
    return 1
  fi
  print "  to download: ${todo[*]} (about $mb MB)"
  if (( ! YES )); then
    if [[ ! -t 0 ]]; then bad "downloads need confirmation: rerun with --yes"; return 1; fi
    read -q "?  Download now? [y/N] " || { print; bad "models not downloaded"; return 1 }
    print
  fi

  for g in $todo; do
    print "  $g"
    local archive="" xdir="" failed=0
    while IFS=$'\t' read -r grp type size sha src target; do
      [[ $grp == $g ]] || continue
      case $type in
        file)
          valid "$MODELS/$target" $size $sha && continue
          if fetch "$src" $size $sha "$MODELS/.downloads/$sha"; then
            place "$MODELS/.downloads/$sha" "$MODELS/$target" || { failed=1; break }
          else failed=1; break; fi ;;
        archive)
          archive="$MODELS/.downloads/$sha.tar.bz2"
          fetch "$src" $size $sha "$archive" || { failed=1; break }
          xdir="$MODELS/.downloads/x-$sha"
          mkdir -p "$xdir" ;;
        member)
          valid "$MODELS/$target" $size $sha && continue
          if ! tar -xjf "$archive" -C "$xdir" "$src" 2>/dev/null; then
            print "  the archive could not be unpacked (damaged, or the disk is full)"
            rm -f "$archive"; failed=1; break
          fi
          if ! valid "$xdir/$src" $size $sha; then
            print "  $src did not match its checksum"; failed=1; break
          fi
          place "$xdir/$src" "$MODELS/$target" || { failed=1; break } ;;
      esac
    done < <(grep -v '^#' "$MANIFEST")
    [[ -n $xdir ]] && rm -r "$xdir" 2>/dev/null
    if (( failed )); then
      bad "$g was not installed. Your existing files were left as they were. Rerun ./scripts/setup.sh to continue."
    else
      [[ -n $archive ]] && rm -f "$archive"
      ok "$g installed and verified"
    fi
  done
}

whisper_cli() {
  (( WHISPER )) || return 0
  local dir="$HOME/Eva/vendor/whisper.cpp"
  if [[ -x $dir/build/bin/whisper-cli ]]; then ok "whisper.cpp"; return 0; fi
  if (( CHECK )); then bad "whisper.cpp is not built. Run: ./scripts/setup.sh --whisper"; return 0; fi
  command -v cmake >/dev/null || { bad "cmake is needed to build whisper.cpp (for example: brew install cmake)"; return 1 }
  print "  building whisper.cpp $WHISPER_TAG"
  [[ -d $dir ]] || git clone --depth 1 --branch $WHISPER_TAG https://github.com/ggml-org/whisper.cpp "$dir" || { bad "could not download whisper.cpp"; return 1 }
  (cd "$dir" && cmake -B build -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF >/dev/null && cmake --build build -j 4 --config Release --target whisper-cli >/dev/null) \
    && ok "whisper.cpp built" || bad "whisper.cpp did not build"
}

# ---------- Signing ----------
# A stable local identity keeps macOS privacy grants and Eva's Keychain access across rebuilds.
signing() {
  print "\nCode signing"
  if security find-identity -p codesigning 2>/dev/null | grep -q "\"$IDENTITY\""; then
    ok "\"$IDENTITY\" certificate"
    return 0
  fi
  # Without a working certificate Eva still builds, signed ad hoc: a supported path, not an error.
  if (( CHECK )); then warn "no \"$IDENTITY\" certificate: build with npm run package:adhoc, or run ./scripts/setup.sh to create one"; ADHOC=1; return 0; fi
  local tmp=$(mktemp -d) pw=$(openssl rand -hex 16)
  print "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=$IDENTITY\n[ext]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning" > "$tmp/req.cnf"
  if /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tmp/key.pem" -out "$tmp/cert.pem" -days 3650 -config "$tmp/req.cnf" 2>/dev/null \
    && /usr/bin/openssl pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" -out "$tmp/id.p12" -passout "pass:$pw" -name "$IDENTITY" 2>/dev/null \
    && security import "$tmp/id.p12" -k "$HOME/Library/Keychains/login.keychain-db" -P "$pw" -T /usr/bin/codesign >/dev/null; then
    ok "created \"$IDENTITY\" in your login keychain (macOS may ask once to let codesign use it: choose Always Allow)"
    cp /usr/bin/true "$tmp/probe"
    if codesign --force --sign "$IDENTITY" "$tmp/probe" 2>/dev/null; then
      ok "test signature works"
    else
      warn "the certificate cannot sign on this Mac. Build with npm run package:adhoc instead (macOS will ask for permissions again after each rebuild)."
      ADHOC=1
    fi
  else
    warn "could not create the certificate. Build with npm run package:adhoc instead (macOS will ask for permissions again after each rebuild)."
    ADHOC=1
  fi
  rm -f "$tmp"/{key.pem,cert.pem,id.p12,req.cnf,probe}; rmdir "$tmp" 2>/dev/null
}

# ---------- Run ----------
(( MODELS_ONLY )) || check_prereqs
models
whisper_cli
(( MODELS_ONLY )) || signing
print
if (( problems )); then
  print "$problems thing(s) to fix (marked FIX above). Fix them, then run ./scripts/setup.sh again."
  exit 1
fi
if (( CHECK )); then print "All checks passed."
elif (( ADHOC )); then print "Setup done. Next: npm ci, then npm run package:adhoc (no certificate on this Mac)."
else print "Setup done. Next: npm ci, then npm run package."; fi
