Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repo = Get-Location
$root = Join-Path $repo 'build/vsix'
$stage = Join-Path $root 'extension'

# Read the authoritative version from package.json so every artefact stays in sync.
$pkg = Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version
if (-not $version) { throw 'Could not read version from package.json' }
Write-Output "Packaging version $version"

# --- Stage fresh build output (prevents shipping stale code) ---
# Compiled JS bundles.
$distSrc = Join-Path $repo 'dist'
$distDst = Join-Path $stage 'dist'
if (-not (Test-Path $distSrc)) { throw "Missing $distSrc - run 'npm run package' first" }
New-Item -ItemType Directory -Force -Path $distDst | Out-Null
foreach ($js in @('extension.js', 'askpass.js', 'proxyHost.js')) {
  Copy-Item (Join-Path $distSrc $js) (Join-Path $distDst $js) -Force
}

# Webview media assets.
$mediaSrc = Join-Path $repo 'media'
$mediaDst = Join-Path $stage 'media'
New-Item -ItemType Directory -Force -Path $mediaDst | Out-Null
foreach ($m in @('icon.svg', 'icon.png', 'viewer.css', 'viewer.js')) {
  Copy-Item (Join-Path $mediaSrc $m) (Join-Path $mediaDst $m) -Force
}

# Manifest metadata files.
foreach ($doc in @('package.json', 'README.md', 'CHANGELOG.md', 'LICENSE')) {
  Copy-Item (Join-Path $repo $doc) (Join-Path $stage $doc) -Force
}

# Keep the VSIX manifest version aligned with package.json.
$manifestPath = Join-Path $root 'extension.vsixmanifest'
$manifest = Get-Content $manifestPath -Raw
$manifest = [regex]::Replace($manifest, '(<Identity[^>]*\sVersion=")[^"]*(")', "`${1}$version`${2}")
Set-Content -Path $manifestPath -Value $manifest -NoNewline

$out = Join-Path $repo "vnc-studio-$version.vsix"
if (Test-Path $out) { Remove-Item $out -Force }

$files = Get-ChildItem -Recurse -File $root

$zip = [System.IO.Compression.ZipFile]::Open($out, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($f in $files) {
    # Build a zip entry name relative to $root using forward slashes.
    $rel = $f.FullName.Substring($root.Length + 1) -replace '\\', '/'
    $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
    $in = [System.IO.File]::OpenRead($f.FullName)
    $es = $entry.Open()
    try { $in.CopyTo($es) } finally { $es.Dispose(); $in.Dispose() }
    Write-Output "added: $rel"
  }
} finally {
  $zip.Dispose()
}
Write-Output "VSIX: $out ($((Get-Item $out).Length) bytes)"
