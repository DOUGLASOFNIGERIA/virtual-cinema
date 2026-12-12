# =============================================================================
# setup-toolchain.ps1
#
# Idempotent, portable toolchain provisioner for Virtual Cinema.
#
# Everything it needs lives inside the repository under tools/ and .data/, so
# the project runs on a clean Windows machine with no global installs:
#
#   tools/php      PHP 8.4 CLI (pdo_pgsql, pgsql, openssl, mbstring, curl, sodium)
#   tools/pgsql    PostgreSQL 17 server + client
#   tools/mongodb  MongoDB 9 server
#   bin/edge-sim   local Turso/Hrana edge server (Go, prebuilt)
#   .data/         runtime state: postgres cluster, edge db, keys, logs
#
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File scripts/setup-toolchain.ps1
# =============================================================================

[CmdletBinding()]
param(
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root 'tools'
$Cache = Join-Path $Tools '_cache'
$Data = Join-Path $Root '.data'

function Write-Step($message) { Write-Host "  -> $message" -ForegroundColor Cyan }
function Write-Ok($message)   { Write-Host "  ok $message" -ForegroundColor Green }
function Write-Warn2($message){ Write-Host "  !! $message" -ForegroundColor Yellow }

Write-Host "`nVirtual Cinema :: toolchain" -ForegroundColor Magenta

foreach ($dir in @($Tools, $Cache, $Data)) {
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
}

# ---------------------------------------------------------------------------
# PHP
# ---------------------------------------------------------------------------
$phpExe = Join-Path $Tools 'php\php.exe'
if (-not (Test-Path $phpExe)) {
    $zip = Join-Path $Cache 'php.zip'
    if (-not (Test-Path $zip)) {
        throw "PHP archive missing. Expected $zip. Download the PHP 8.4 x64 Thread Safe zip and place it there."
    }
    Write-Step 'extracting PHP'
    if (Test-Path (Join-Path $Tools 'php')) { Remove-Item (Join-Path $Tools 'php') -Recurse -Force }
    Expand-Archive -Path $zip -DestinationPath (Join-Path $Tools 'php') -Force
}

$phpIni = Join-Path $Tools 'php\php.ini'
if (-not (Test-Path $phpIni) -or $Force) {
    Write-Step 'writing php.ini'
    $template = Join-Path $Tools 'php\php.ini-development'
    $content = Get-Content $template -Raw

    # Point extension loading at the bundled ext/ directory (absolute, so the
    # built-in server can be launched from any working directory).
    $extDir = (Join-Path $Tools 'php\ext').Replace('\', '/')
    # Collapse every extension_dir line (active or commented) into nothing, then
    # insert exactly one right under the [PHP] header.
    $content = $content -replace '(?m)^;?\s*extension_dir\s*=\s*.*$\r?\n?', ''
    $content = $content -replace '\[PHP\]', ('[PHP]' + "`r`n" + 'extension_dir="' + $extDir + '"')

    # Turn on exactly the extensions this project needs.
    foreach ($ext in @('curl', 'mbstring', 'openssl', 'pdo_pgsql', 'pgsql', 'sodium', 'fileinfo', 'intl')) {
        $content = $content -replace "(?m)^;extension=$ext\s*$", "extension=$ext"
    }

    # Deterministic, testable settings.
    $content = $content -replace '(?m)^;?date\.timezone\s*=.*$', 'date.timezone = UTC'
    $content = $content -replace '(?m)^;?memory_limit\s*=.*$', 'memory_limit = 512M'
    $content = $content -replace '(?m)^;?max_execution_time\s*=.*$', 'max_execution_time = 60'
    $content = $content -replace '(?m)^;?error_reporting\s*=.*$', 'error_reporting = E_ALL'
    $content = $content -replace '(?m)^;?display_errors\s*=.*$', 'display_errors = Off'
    $content = $content -replace '(?m)^;?log_errors\s*=.*$', 'log_errors = On'
    $content = $content -replace '(?m)^;?post_max_size\s*=.*$', 'post_max_size = 16M'
    $content = $content -replace '(?m)^;?upload_max_filesize\s*=.*$', 'upload_max_filesize = 16M'

    Set-Content -Path $phpIni -Value $content -Encoding UTF8
}

$modules = & $phpExe -m 2>&1
$required = @('pdo_pgsql', 'pgsql', 'openssl', 'mbstring', 'curl', 'sodium', 'json')
$missing = @()
foreach ($module in $required) {
    if (-not ($modules | Where-Object { $_ -eq $module })) { $missing += $module }
}
if ($missing.Count -gt 0) {
    Write-Warn2 ("PHP is missing extensions: " + ($missing -join ', '))
} else {
    Write-Ok ("PHP " + (& $phpExe -r 'echo PHP_VERSION;'))
}

# ---------------------------------------------------------------------------
# PostgreSQL
# ---------------------------------------------------------------------------
$initdb = Join-Path $Tools 'pgsql\bin\initdb.exe'
if (-not (Test-Path $initdb)) {
    $zip = Join-Path $Cache 'pgsql.zip'
    if (Test-Path $zip) {
        Write-Step 'extracting PostgreSQL'
        $tmp = Join-Path $Tools 'pgsql_tmp'
        if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
        Expand-Archive -Path $zip -DestinationPath $tmp -Force
        $inner = Join-Path $tmp 'pgsql'
        if (Test-Path $inner) {
            if (Test-Path (Join-Path $Tools 'pgsql')) { Remove-Item (Join-Path $Tools 'pgsql') -Recurse -Force }
            Move-Item $inner (Join-Path $Tools 'pgsql')
        } else {
            Move-Item $tmp (Join-Path $Tools 'pgsql')
        }
        if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    } else {
        Write-Warn2 "PostgreSQL binaries missing. Expected $zip (EnterpriseDB binary zip)."
    }
}
if (Test-Path $initdb) {
    Write-Ok ("PostgreSQL " + (& (Join-Path $Tools 'pgsql\bin\postgres.exe') --version 2>&1))
}

# ---------------------------------------------------------------------------
# MongoDB
# ---------------------------------------------------------------------------
$mongod = Join-Path $Tools 'mongodb\MongoDB\Server\9.0\bin\mongod.exe'
if (Test-Path $mongod) {
    Write-Ok 'MongoDB server present'
} else {
    Write-Warn2 'MongoDB server missing (tools/mongodb/...); realtime chat persistence needs it.'
}

# ---------------------------------------------------------------------------
# edge-sim
# ---------------------------------------------------------------------------
$edgeSim = Join-Path $Root 'bin\edge-sim.exe'
if (Test-Path $edgeSim) {
    Write-Ok 'edge-sim binary present'
} else {
    Write-Warn2 'bin/edge-sim.exe missing. Build with: cd services/edge-sim; go build -o ../../bin/edge-sim.exe .'
}

# ---------------------------------------------------------------------------
# Node
# ---------------------------------------------------------------------------
try {
    $nodeVersion = (& node --version) 2>&1
    Write-Ok "Node $nodeVersion"
} catch {
    Write-Warn2 'Node not found on PATH; the three frontends need it.'
}

Write-Host "`nToolchain ready.`n" -ForegroundColor Magenta
