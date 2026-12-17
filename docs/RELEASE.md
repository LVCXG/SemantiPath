# Releasing SemantiPath

Covers code signing and publishing a GitHub Release. Until the installer is signed, Windows
SmartScreen shows a "Windows protected your PC" prompt and most users will not click through it.

## 1. Choose a certificate

Public CAs no longer issue code signing certificates with exportable software keys; the private
key must live in a FIPS 140-2 Level 2 token or HSM. That is why `build.ps1` defaults to the
certificate-store path rather than a PFX file.

| Option | Approximate cost | Notes |
|---|---|---|
| **Azure Trusted Signing** | ~USD 10 / month | Microsoft's own cloud HSM. Individual verification is supported, so no company registration. No hardware token. Usually the cheapest path for a solo maintainer. |
| **OV certificate** | ~USD 200–400 / year | Requires organization registration. Typically shipped on a USB token or a cloud HSM. |
| **EV certificate** | ~USD 300–600 / year | Historically granted instant SmartScreen reputation. Microsoft has since moved to reputation-based trust for both OV and EV, so paying the premium no longer guarantees the warning disappears. |

Verify current pricing and Microsoft policy before buying — both change.

**Reputation takes time.** Even with a valid signature, SmartScreen may keep warning until the
binary accumulates downloads. Plan for a few days to a few weeks, and do not treat a persistent
warning as a broken signature.

## 2. Prerequisites

- Windows SDK, for `signtool.exe`. `build.ps1` looks in
  `%ProgramFiles(x86)%\Windows Kits\10\bin\<version>\x64\` (newest first), then on `PATH`.
- The certificate installed in the Windows certificate store, with its private key accessible.
  Confirm with `certmgr.msc` (current user) or `certlm.msc` (local machine).
- The certificate's SHA-1 thumbprint.

## 3. Build signed

Set the variables, then build exactly as usual. Signing is opt-in; with no variables set the
build stays unsigned and installer QA is unaffected.

```powershell
$env:SEMANTIPATH_SIGN_THUMBPRINT  = 'A1B2C3...'          # SHA-1 thumbprint
$env:SEMANTIPATH_SIGN_STORE       = 'My'                 # store name, default My
$env:SEMANTIPATH_SIGN_MACHINE_STORE = '1'                # only if the cert is in LocalMachine
$env:SEMANTIPATH_SIGN_TIMESTAMP_URL = 'http://timestamp.digicert.com'   # optional override

.\scripts\bootstrap-build.ps1
.\scripts\build.ps1
npm test
node test/windows-smoke.mjs
```

`build.ps1` signs in this order, which matters:

1. `.artifacts\app\SemantiPath.exe` — **before** Inno Setup runs, so the installer ships a signed executable.
2. `dist\SemantiPath-<version>-win-x64-setup.exe` — the file users actually download.
3. `dist\SHA256SUMS.txt` — regenerated **after** signing, because the signature changes the bytes.

A PFX also works, mainly for a test certificate:

```powershell
$env:SEMANTIPATH_SIGN_PFX      = 'C:\path\cert.pfx'
$env:SEMANTIPATH_SIGN_PASSWORD = '...'
```

Never commit a PFX or its password. `build.ps1` reads them from the environment only.

### Timestamping is not optional

`build.ps1` always passes `/tr` and `/td SHA256`. Without an RFC 3161 timestamp, the signature
becomes invalid the moment the certificate expires, and every already-installed copy starts
failing verification. If your TSA is unreachable the build fails — that is intentional.

## 4. Verify before publishing

```powershell
$setup = 'dist\SemantiPath-0.10.0-win-x64-setup.exe'
Get-AuthenticodeSignature $setup | Format-List Status, StatusMessage, SignerCertificate
(Get-AuthenticodeSignature $setup).SignerCertificate.Subject

# the executable inside the installed app must be signed too
Get-AuthenticodeSignature '.artifacts\app\SemantiPath.exe' | Format-List Status
```

Both must report `Status: Valid`. `HashMismatch` means the file changed after signing — rebuild.

Also confirm the hash file matches the signed installer:

```powershell
(Get-FileHash $setup -Algorithm SHA256).Hash.ToLowerInvariant()
Select-String -Path dist\SHA256SUMS.txt -Pattern 'SemantiPath-0.10.0'
```

## 5. Publish the release

`gh` is not installed in this environment, so use the web UI:

1. Bump the version in `package.json`, `package-lock.json`, `src/windows/SemantiPath.Windows.csproj`
   and `installer/SemantiPath.iss`, and add the matching section at the top of `CHANGELOG.md`.
   All four version files must agree or the installer name will not match.
2. Commit and push to `main`.
3. Open <https://github.com/LVCXG/SemantiPath/releases/new>.
4. Tag: `v0.10.0` (create a new tag). Title: `SemantiPath 0.10.0`.
5. Description: paste the CHANGELOG section for that version.
6. Upload **only** the current installer and its hash line:
   - `SemantiPath-0.10.0-win-x64-setup.exe`
   - `SHA256SUMS.txt` — `build.ps1` hashes every `*.exe` present in `dist`. Keep `dist` limited
     to the current installer (only `SemantiPath-0.10.0-win-x64-setup.exe` and its hash line
     should remain), or upload a file containing only the released version's line.
7. Publish.

## 6. After publishing

- The README release badge resolves once a release exists. Confirm it shows the version, not
  "no releases".
- Install the published asset on a machine that has never had SemantiPath, and confirm
  SmartScreen behaviour matches what you expect.
- Record the acceptance evidence, as previous versions did, in
  `docs/installer-acceptance-<version>.json`.

## Common pitfalls

| Symptom | Cause |
|---|---|
| `signtool.exe was not found` | Windows SDK missing. Install it, or unset the signing variables. |
| `No certificate found with the supplied thumbprint` | Wrong store, or the cert is in LocalMachine without `SEMANTIPATH_SIGN_MACHINE_STORE=1`. |
| `HashMismatch` on verification | The file was modified after signing. Rebuild rather than re-signing in place. |
| Signature valid but SmartScreen still warns | Reputation, not a defect. See section 1. |
| `SHA256SUMS.txt` does not match the release asset | The hash was taken before signing, or you uploaded an older installer. |
| Installer name mismatch after a version bump | One of the four version files was missed. |
