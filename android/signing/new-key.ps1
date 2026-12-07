# Makes Cadenza's Android release key, once (docs/MAINTENANCE.md, Android signing): a keystore and the properties file
# the Gradle build reads, both in %USERPROFILE%\.cadenza-signing, outside the repository. The password is asked here and
# typed by the developer; it is written only into that properties file (the build reads it from there).
#
# Every update of the app must be signed with this same key: back the folder up. Lost, installed copies cannot be
# updated, only uninstalled and installed again.
#
#   powershell -ExecutionPolicy Bypass -File android\signing\new-key.ps1

$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.cadenza-signing'
$store = Join-Path $dir 'cadenza-release.jks'
$props = Join-Path $dir 'signing.properties'
if (Test-Path $store) {
  Write-Host "A key is already there: $store (nothing changed)."
  exit 0
}

$java = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { 'C:\Program Files\Java\graalvm-jdk-21.0.12+7.1' }
$keytool = Join-Path $java 'bin\keytool.exe'
if (-not (Test-Path $keytool)) { throw "keytool not found: $keytool (set JAVA_HOME)" }

$a = Read-Host 'Password for the key (at least 6 characters)' -AsSecureString
$b = Read-Host 'The same again' -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($a))
$again = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($b))
if ($plain -ne $again) { throw 'The two passwords differ.' }
if ($plain.Length -lt 6) { throw 'At least 6 characters.' }
# (the build reads the properties file as Latin-1: letters, digits and the ASCII signs only)
if ($plain -notmatch '^[\x21-\x7E]+$') { throw 'Use letters, digits and ASCII signs only (no spaces).' }

New-Item -ItemType Directory -Force $dir | Out-Null
# (one key, RSA 4096, valid for 100 years: an app's key outlives its versions)
& $keytool -genkeypair -keystore $store -storetype PKCS12 -alias cadenza -keyalg RSA -keysize 4096 -validity 36500 `
  -storepass $plain -keypass $plain -dname 'CN=Cadenza' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'keytool failed.' }

# (a properties file: backslashes and the like escaped as it reads them)
$esc = $plain.Replace('\', '\\')
@"
storeFile=cadenza-release.jks
storePassword=$esc
keyAlias=cadenza
keyPassword=$esc
"@ | Set-Content -Encoding ascii $props

Write-Host "Made: $store"
Write-Host "      $props"
Write-Host 'Back this folder up; every update must be signed with this key.'
