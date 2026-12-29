# Downloads the official 7-Zip release and extracts the engine files SparkZip needs
# (7z.exe, 7z.dll, License.txt). Version and SHA-256 are pinned.
param([string]$Out = "engine")
$ErrorActionPreference = "Stop"
$version = "26.06"
$file = "7z2606-x64.exe"
$sha256 = "9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec"
$url = "https://github.com/ip7z/7zip/releases/download/$version/$file"

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$tmp = Join-Path $env:RUNNER_TEMP "7zsetup"
if (-not $env:RUNNER_TEMP) { $tmp = Join-Path $env:TEMP "7zsetup" }
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$setup = Join-Path $tmp $file
Invoke-WebRequest -Uri $url -OutFile $setup
$actual = (Get-FileHash $setup -Algorithm SHA256).Hash.ToLower()
if ($actual -ne $sha256) { throw "SHA-256 mismatch for $file : $actual" }

$sevenZip = "C:\Program Files\7-Zip\7z.exe"
if (-not (Test-Path $sevenZip)) { throw "7-Zip is needed to unpack the installer" }
& $sevenZip x -y "-o$tmp\x" $setup 7z.exe 7z.dll License.txt | Out-Null
Copy-Item "$tmp\x\7z.exe" $Out -Force
Copy-Item "$tmp\x\7z.dll" $Out -Force
Copy-Item "$tmp\x\License.txt" (Join-Path $Out "License-7zip.txt") -Force
Get-ChildItem $Out
