<#
.SYNOPSIS
  Lemurix installer for Windows.

.DESCRIPTION
  Downloads the Lemurix binary from GitHub Releases, verifies its SHA256
  checksum against the release's SHA256SUMS, installs it to
  %LOCALAPPDATA%\Programs\Lemurix\bin, and adds that folder to your user
  PATH. No Node.js required.

  Quick start:
    irm https://raw.githubusercontent.com/Powscrate/lemurix/main/install.ps1 | iex

.PARAMETER Version
  Specific release tag to install (e.g. v0.4.0). Default: latest release.

.PARAMETER Uninstall
  Remove the binary and the PATH entry (keeps your data).

.PARAMETER Purge
  With -Uninstall: also delete config, sessions and cache.

.PARAMETER Yes
  Don't ask for confirmation (non-interactive purge).
#>
param(
  [string]$Version = '',
  [switch]$Uninstall,
  [switch]$Purge,
  [switch]$Yes
)

$ErrorActionPreference = 'Stop'
# PowerShell 5.1 defaults to TLS 1.0/1.1 for some stacks — GitHub needs 1.2+.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = 'Powscrate/lemurix'
$ReleaseBase = $env:LEMURIX_RELEASE_BASE_URL
if ([string]::IsNullOrWhiteSpace($ReleaseBase)) { $ReleaseBase = "https://github.com/$Repo/releases" }
$ApiBase = $env:LEMURIX_API_BASE_URL
if ([string]::IsNullOrWhiteSpace($ApiBase)) { $ApiBase = "https://api.github.com/repos/$Repo" }

$LocalAppData = $env:LOCALAPPDATA
if ([string]::IsNullOrWhiteSpace($LocalAppData)) {
  $LocalAppData = Join-Path $HOME 'AppData\Local'
}
$BinDir = Join-Path $LocalAppData 'Programs\Lemurix\bin'
$ExePath = Join-Path $BinDir 'lemurix.exe'

function Confirm-Action([string]$Prompt) {
  if ($Yes) { return $true }
  $ans = Read-Host "$Prompt [y/N]"
  return ($ans -match '^(y|yes)$')
}

function Remove-PathEntry {
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ([string]::IsNullOrEmpty($userPath)) { return }
  $kept = @($userPath -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $BinDir.TrimEnd('\') })
  [Environment]::SetEnvironmentVariable('Path', ($kept -join ';'), 'User')
}

function Get-DataDirs {
  @(
    (Join-Path $HOME '.config\lemurix'),
    (Join-Path $HOME '.local\share\lemurix'),
    (Join-Path $HOME '.cache\lemurix')
  )
}

# ---------------------------------------------------------------- uninstall
if ($Uninstall) {
  if (Test-Path $ExePath) {
    Remove-Item $ExePath -Force
    Write-Host "Removed $ExePath"
  } else {
    Write-Host "No binary found at $ExePath - nothing to remove there."
  }
  Remove-PathEntry
  Write-Host 'Removed Lemurix folder from your user PATH (if present).'
  if ($Purge) {
    if (Confirm-Action 'Also delete Lemurix config, sessions and cache?') {
      foreach ($dir in (Get-DataDirs)) {
        if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
      }
      $programDir = Split-Path (Split-Path $BinDir -Parent) -Parent
      if (Test-Path $programDir) { Remove-Item $programDir -Recurse -Force }
      Write-Host 'Purged Lemurix data directories.'
    } else {
      Write-Host 'Skipped purge (your data was kept).'
    }
  }
  Write-Host 'Lemurix uninstalled.'
  return
}

# -------------------------------------------------------------------- detect
$archRaw = $env:PROCESSOR_ARCHITECTURE
$suffix = $null
if ($archRaw -eq 'AMD64') {
  $suffix = 'windows_x64'
} elseif ($archRaw -eq 'ARM64') {
  # No native ARM64 build yet — the x64 binary runs under Windows-on-ARM emulation.
  $suffix = 'windows_x64'
  Write-Warning 'Windows ARM64 detected: installing the x64 build (runs under emulation).'
} else {
  throw "Unsupported CPU architecture '$archRaw'. Supported: x64 (AMD64)."
}

# ------------------------------------------------------------------- version
if ([string]::IsNullOrWhiteSpace($Version) -or $Version -eq 'latest') {
  Write-Host 'Looking up the latest Lemurix release...'
  try {
    $latest = Invoke-RestMethod -Uri "$ApiBase/releases/latest" -Headers @{ 'User-Agent' = 'lemurix-installer' }
  } catch {
    throw "Could not reach $ApiBase/releases/latest - check your network connection. ($($_.Exception.Message))"
  }
  $Version = $latest.tag_name
  if ([string]::IsNullOrWhiteSpace($Version)) { throw 'Could not determine the latest release tag from the GitHub API.' }
}
if (-not $Version.StartsWith('v')) { $Version = "v$Version" }
$asset = "lemurix_${Version}_${suffix}.exe"
$downloadBase = "$ReleaseBase/download/$Version"

# -------------------------------------------------------------- download+verify
$tmpDir = Join-Path $env:TEMP ("lemurix-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  $assetPath = Join-Path $tmpDir $asset
  $sumsPath = Join-Path $tmpDir 'SHA256SUMS'
  Write-Host "Downloading $asset ($Version)..."
  try {
    Invoke-WebRequest -Uri "$downloadBase/$asset" -OutFile $assetPath -UseBasicParsing
  } catch {
    throw "Download failed: $downloadBase/$asset - does release $Version exist for $suffix? ($($_.Exception.Message))"
  }
  Write-Host 'Downloading SHA256SUMS...'
  Invoke-WebRequest -Uri "$downloadBase/SHA256SUMS" -OutFile $sumsPath -UseBasicParsing

  $expected = $null
  foreach ($line in (Get-Content $sumsPath)) {
    if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
      if ($Matches[2].Trim() -eq $asset) { $expected = $Matches[1].ToLowerInvariant() }
    }
  }
  if ([string]::IsNullOrWhiteSpace($expected)) {
    throw "SHA256SUMS has no entry for $asset - refusing to install unverified binary."
  }
  $actual = (Get-FileHash -Path $assetPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    throw "Checksum mismatch for $asset (expected $expected, got $actual) - refusing to install."
  }
  Write-Host 'Checksum verified (SHA256 OK).'

  # ------------------------------------------------------------------- install
  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
  Copy-Item -Path $assetPath -Destination $ExePath -Force
  Write-Host "Installed $ExePath"

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $segments = @()
  if ($userPath) { $segments = $userPath -split ';' | Where-Object { $_ } }
  $already = $false
  foreach ($seg in $segments) {
    if ($seg.TrimEnd('\') -eq $BinDir.TrimEnd('\')) { $already = $true }
  }
  if (-not $already) {
    $newPath = (@($segments) + $BinDir) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "Added $BinDir to your user PATH (new terminals pick it up automatically)."
  }
  if (($env:Path -split ';') -notcontains $BinDir) { $env:Path = "$env:Path;$BinDir" }

  Write-Host ''
  & $ExePath --version | ForEach-Object { Write-Host "  $_" }
  Write-Host 'Done. Run: lemurix (then /login in the TUI to connect a free provider)'
  Write-Host 'Update any time with: lemurix update'
} finally {
  if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}
