<#
.SYNOPSIS
  Installs a Runelle Windows x64 release archive with SHA-256 verification.

.EXAMPLE
  .\scripts\install-runelle.ps1 -Archive .\runelle-1.1.0-win64.zip -Checksums .\SHA256SUMS -Prefix "$env:LOCALAPPDATA\Runelle"
#>
[CmdletBinding()]
param(
  [string]$Version = "1.1.0",
  [string]$Prefix = (Join-Path $env:LOCALAPPDATA "Runelle"),
  [string]$Archive = "",
  [string]$Checksums = "",
  [string]$BaseUrl = "",
  [switch]$NoPathHint
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$Target = "win64"
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("runelle-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

try {
  if ([string]::IsNullOrEmpty($Archive)) {
    if ([string]::IsNullOrEmpty($BaseUrl)) {
      throw "Specify -Archive <path> for offline installation or -BaseUrl <url> for download."
    }
    $ArchiveName = "runelle-$Version-$Target.zip"
    $Archive = Join-Path $TmpDir $ArchiveName
    $BaseTrim = $BaseUrl.TrimEnd('/')
    Invoke-WebRequest -Uri "$BaseTrim/$ArchiveName" -OutFile $Archive -UseBasicParsing
    if ([string]::IsNullOrEmpty($Checksums)) {
      $Checksums = Join-Path $TmpDir "SHA256SUMS"
      Invoke-WebRequest -Uri "$BaseTrim/SHA256SUMS" -OutFile $Checksums -UseBasicParsing
    }
  } else {
    if (-not (Test-Path -LiteralPath $Archive)) {
      throw "Archive not found: $Archive"
    }
    $Archive = (Resolve-Path -LiteralPath $Archive).Path
    $ArchiveName = [System.IO.Path]::GetFileName($Archive)
  }

  if (-not [string]::IsNullOrEmpty($Checksums)) {
    if (-not (Test-Path -LiteralPath $Checksums)) {
      throw "Checksums file not found: $Checksums"
    }
    $Expected = $null
    foreach ($Line in Get-Content -LiteralPath $Checksums) {
      if ($Line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
        $Hash = $Matches[1].ToLowerInvariant()
        $Name = $Matches[2].Trim()
        if ($Name -eq $ArchiveName) {
          $Expected = $Hash
          break
        }
      }
    }
    if ([string]::IsNullOrEmpty($Expected)) {
      throw "No SHA-256 checksum entry found for $ArchiveName in $Checksums"
    }
    $Actual = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) {
      throw "SHA-256 mismatch for $ArchiveName (expected $Expected, got $Actual)"
    }
    Write-Host "Verified SHA-256: $ArchiveName ($Actual)"
  }

  $ExtractDir = Join-Path $TmpDir "extract"
  Expand-Archive -LiteralPath $Archive -DestinationPath $ExtractDir -Force
  $RootDir = Get-ChildItem -LiteralPath $ExtractDir -Directory | Select-Object -First 1
  if ($null -eq $RootDir) {
    throw "Archive did not contain a top-level directory."
  }

  New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
  Copy-Item -Path (Join-Path $RootDir.FullName "*") -Destination $Prefix -Recurse -Force

  Write-Host "Installed Runelle $Version ($Target) into $Prefix"
  if (-not $NoPathHint) {
    Write-Host "Add to PATH: `$env:Path = `"$Prefix\bin;`$env:Path`""
  }
} finally {
  if (Test-Path -LiteralPath $TmpDir) {
    Remove-Item -LiteralPath $TmpDir -Recurse -Force
  }
}
