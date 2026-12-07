[CmdletBinding()]
param(
    # Not Mandatory: in an agent shell with an open stdin the missing-value prompt waits forever.
    [string]$QaExePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

if ([string]::IsNullOrWhiteSpace($QaExePath)) {
    throw 'QA_EXE_REQUIRED'
}

function Get-BinaryEvidence([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    $file = Get-Item -LiteralPath $Path
    [pscustomobject]@{
        path = $file.FullName
        version = $file.VersionInfo.FileVersion
        modifiedUtc = $file.LastWriteTimeUtc.ToString('o')
        sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}

$resolved = [System.IO.Path]::GetFullPath($QaExePath)
if ([System.IO.Path]::GetFileName($resolved).ToLowerInvariant() -ne 'nai-blue-qa.exe') {
    throw 'QA_EXE_INVALID_NAME'
}

$binary = Get-BinaryEvidence $resolved
$registrations = @()
if ($null -ne $binary) {
    $registrations = @(
        [pscustomobject]@{
            registryPath = 'qa-explicit-exe'
            registeredVersion = $binary.version
            executable = $binary
        }
    )
}

$running = @(Get-CimInstance Win32_Process -Filter "Name = 'NAI-Blue-QA.exe'" | Select-Object ProcessId, ExecutablePath)

[pscustomobject]@{
    observedAtUtc = [DateTime]::UtcNow.ToString('o')
    target = 'qa'
    registeredInstallations = $registrations
    runningProcesses = $running
} | ConvertTo-Json -Depth 6
