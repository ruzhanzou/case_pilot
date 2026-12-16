#Requires -Version 5.1
<#
.SYNOPSIS
Stops the native CasePilot session in this checkout, including its background workers.
.EXAMPLE
.\scripts\windows\Stop-CasePilotQGenie.ps1
#>
[CmdletBinding()]
param([ValidateRange(1, 3600)][int]$TimeoutSeconds = 120)

$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot '../../tmp'
$lockPath = Join-Path $runtime 'casepilot.lock'
$sessionPath = Join-Path $runtime 'casepilot.session'

function Test-CasePilotLock {
    if (-not [IO.File]::Exists($lockPath)) { return $false }
    try {
        # Only Start holds the exclusive lock. An old lock file alone means nothing.
        [IO.File]::Open($lockPath, 'Open', 'Read', 'ReadWrite').Dispose()
        return $false
    } catch [IO.IOException] {
        return $true
    }
}

if (-not (Test-CasePilotLock)) {
    Write-Host 'CasePilot is already stopped in this checkout.'
    return
}
if (-not [IO.File]::Exists($sessionPath)) {
    throw 'No session ID. For an older launcher, press Ctrl+C in its window and restart with the updated scripts.'
}
$sessionId = [IO.File]::ReadAllText($sessionPath)
if ($sessionId -cnotmatch '^[0-9a-f]{32}$') { throw 'Invalid CasePilot session ID.' }
$stopPath = Join-Path $runtime "casepilot.$sessionId.stop"
[IO.File]::Open($stopPath, 'OpenOrCreate', 'Write', 'ReadWrite').Dispose()
Write-Host 'Stopping CasePilot. Installation, migration or build steps will finish first.'
$timer = [Diagnostics.Stopwatch]::StartNew()
while (Test-CasePilotLock) {
    # Start removes this session's request after cleanup, even if another run
    # acquires the lock between checks. Avoid holding its session file open.
    if (-not [IO.File]::Exists($stopPath)) { break }
    if ($timer.Elapsed.TotalSeconds -ge $TimeoutSeconds) {
        throw 'Stop requested but shutdown is not confirmed. Check the Start window.'
    }
    Start-Sleep -Milliseconds 250
}
Write-Host 'CasePilot stopped.'
