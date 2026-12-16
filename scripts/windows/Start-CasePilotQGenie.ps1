#Requires -Version 5.1
<#
.SYNOPSIS
Starts CasePilot. Press Ctrl+C or run Stop-CasePilotQGenie.ps1 in another console.
.EXAMPLE
.\scripts\windows\Start-CasePilotQGenie.ps1 -LanAddress 192.168.1.100
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [ValidateNotNullOrEmpty()][string]$LanAddress,
    [ValidateRange(1, 65535)][int]$WebPort = 3000,
    [ValidateRange(1, 65535)][int]$ApiPort = 8000,
    [switch]$OpenFirewall,
    [switch]$InstallDependencies
)

$ErrorActionPreference = 'Stop'
if ($ApiPort -eq $WebPort) { throw 'WebPort and ApiPort must be different.' }
$address = '127.0.0.1'
if ($LanAddress) {
    $ip = $null
    if (-not [ipaddress]::TryParse($LanAddress, [ref]$ip) -or
        $ip.ToString() -ne $LanAddress -or
        $LanAddress -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -or
        $LanAddress -notin (Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred).IPAddress) {
        throw 'Use a private IPv4 address assigned to this PC. Run ipconfig to check.'
    }
    $address = $LanAddress
    Write-Warning 'Use only on a trusted LAN. Other devices can reach the app and its demo account.'
} elseif ($OpenFirewall) {
    throw 'OpenFirewall requires LanAddress.'
}

$firewallRule = $null
$lock = $null
Push-Location -LiteralPath (Join-Path $PSScriptRoot '../..')
try {
    # Two launches would rebuild the same Web bundle and start two beat schedulers.
    $null = New-Item -ItemType Directory -Path tmp -Force
    try {
        $lock = [IO.File]::Open((Join-Path $PWD 'tmp/casepilot.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    } catch [IO.IOException] {
        throw 'Cannot lock tmp/casepilot.lock. Stop the previous CasePilot session first.'
    }
    # A delayed stop request must never be picked up by a subsequent launch.
    $sessionId = [guid]::NewGuid().ToString('N')
    $sessionPath = Join-Path $PWD 'tmp/casepilot.session'
    $stopPath = Join-Path $PWD "tmp/casepilot.$sessionId.stop"
    [IO.File]::WriteAllText($sessionPath, $sessionId)

    & node -e "const [major,minor]=process.versions.node.split('.').map(Number); if (major<22 || (major===22 && minor<13) || process.arch!=='x64') process.exit(1)"
    if ($LASTEXITCODE) { throw 'Install x64 Node.js 22.13+ (recommended: 24 LTS).' }

    $python = Join-Path $PWD '.venv/Scripts/python.exe'
    $versionCheck = "import sys; sys.exit(sys.version_info[:2] not in ((3,13), (3,14)))"
    if (-not (Test-Path -LiteralPath $python)) {
        if (Get-Command py.exe -ErrorAction SilentlyContinue) {
            $version = if ((& py.exe --list) -match '3\.13\b') { '-3.13' } else { '-3.14' }
            & py.exe $version -m venv .venv
        } else {
            & python.exe -c $versionCheck
            if ($LASTEXITCODE) { throw 'Install Python 3.13 or 3.14.' }
            & python.exe -m venv .venv
        }
        if ($LASTEXITCODE) { throw 'Could not create .venv. Install Python 3.13 or 3.14.' }
    }
    & $python -c $versionCheck
    if ($LASTEXITCODE) { throw 'Move the incompatible .venv aside, then rerun with Python 3.13 or 3.14.' }
    & $python -c @'
from importlib.metadata import version
from importlib.util import find_spec
import sys
required = ('casepilot_api', 'casepilot_agent', 'celery', 'alembic', 'uvicorn', 'dotenv')
if not all(map(find_spec, required)):
    sys.exit(1)
sys.exit(tuple(map(int, version('python-dotenv').split('.')[:2])) < (1, 2))
'@
    if ([IO.File]::Exists($stopPath)) { return }
    if ($InstallDependencies -or $LASTEXITCODE) {
        & $python -X utf8 -m pip install -e apps/api -e apps/agent 'python-dotenv>=1.2,<2'
        if ($LASTEXITCODE) { throw 'Python dependency installation failed.' }
    }
    if ([IO.File]::Exists($stopPath)) { return }
    if ($InstallDependencies -or !(Test-Path apps/web/node_modules/vinext/dist/cli.js)) {
        $pnpm = Get-Command pnpm -CommandType Application | Select-Object -First 1
        & $pnpm.Source install --frozen-lockfile
        if ($LASTEXITCODE) { throw 'Web dependency installation failed. Check pnpm 11.' }
    }

    if ([IO.File]::Exists($stopPath)) { return }
    if ($OpenFirewall) {
        $firewallRule = New-NetFirewallRule -DisplayName "CasePilot LAN ($PID)" -Direction Inbound `
            -Action Allow -Profile Private -Protocol TCP -LocalPort $WebPort,$ApiPort `
            -LocalAddress $address -RemoteAddress LocalSubnet -PolicyStore ActiveStore
    }
    & $python -X utf8 -u scripts/windows/start_casepilot.py $address $WebPort $ApiPort $stopPath
    if ($LASTEXITCODE) { throw 'CasePilot failed. Check the messages above.' }
} finally {
    try {
        if ($firewallRule) {
            Remove-NetFirewallRule -Name $firewallRule.Name -PolicyStore ActiveStore
        }
        if ($lock) {
            [IO.File]::Delete($sessionPath)
            [IO.File]::Delete($stopPath)
        }
    } finally {
        if ($lock) { $lock.Dispose() }
        Pop-Location
    }
}
