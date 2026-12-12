# =============================================================================
# migrate.ps1
#
# The single schema authority for the whole product.
#
# db/postgres/migrations/*.sql are applied in filename order and recorded in
# schema_migrations with a SHA-256 checksum. Every migration runs in one
# transaction, so a failure leaves the database untouched.
#
#   scripts/migrate.ps1                 apply anything not yet applied
#   scripts/migrate.ps1 -Status         show what is applied
#   scripts/migrate.ps1 -Reset          drop the public schema and rebuild (dev only)
#
# Django, Go and PHP all read this schema; none of them own it.
# =============================================================================

[CmdletBinding()]
param(
    [int]$Port = 55432,
    [switch]$Status,
    [switch]$Reset
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Psql = Join-Path $Root 'tools\pgsql\bin\psql.exe'
$MigrationDir = Join-Path $Root 'db\postgres\migrations'

$Database = 'virtualcinema'
$AppUser = 'vc_app'
$AppPassword = 'vc_app'

function Write-Step($m) { Write-Host "  -> $m" -ForegroundColor Cyan }
function Write-Ok($m)   { Write-Host "  ok $m" -ForegroundColor Green }
function Write-Warn2($m){ Write-Host "  !! $m" -ForegroundColor Yellow }

if (-not (Test-Path $Psql)) {
    throw 'psql not found. Run scripts/setup-toolchain.ps1 and scripts/db-up.ps1 first.'
}

$env:PGPASSWORD = $AppPassword

# psql writes NOTICE lines to stderr. With $ErrorActionPreference = 'Stop' that
# would surface as a terminating error even on success, so every native call is
# run with 'Continue' and judged purely on its exit code.
function Invoke-Psql {
    param([string[]]$PsqlArgs, [switch]$AllowError)

    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $Psql @PsqlArgs 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }

    if ($code -ne 0 -and -not $AllowError) {
        throw ("psql failed (exit $code):`n" + ($output | Out-String))
    }
    return [pscustomobject]@{ Code = $code; Text = (($output | Out-String).Trim()) }
}

function Invoke-Sql([string]$sql) {
    $result = Invoke-Psql -PsqlArgs @(
        '-h', '127.0.0.1', '-p', "$Port", '-U', $AppUser, '-d', $Database,
        '-w', '-v', 'ON_ERROR_STOP=1', '-tAc', $sql
    )
    return $result.Text
}

# Connectivity guard with a readable message.
$who = $null
try {
    $who = Invoke-Sql 'SELECT current_database()'
} catch {
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    throw "Cannot reach $Database on 127.0.0.1:$Port. Start it with scripts/db-up.ps1."
}
if ($who -ne $Database) {
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    throw "Connected to '$who', expected '$Database'."
}

# ---------------------------------------------------------------------------
# Ledger table.
# ---------------------------------------------------------------------------
function Initialize-LedgerTable {
    Invoke-Sql @'
CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    checksum   TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    duration_ms INTEGER NOT NULL DEFAULT 0
)
'@ | Out-Null
}

if ($Reset) {
    Write-Warn2 'Reset requested: dropping schema public (this deletes all data)'
    Invoke-Sql 'DROP SCHEMA public CASCADE' | Out-Null
    Invoke-Sql 'CREATE SCHEMA public' | Out-Null
    Initialize-LedgerTable
    Write-Ok 'schema rebuilt empty'
} else {
    Initialize-LedgerTable
}

function Get-Applied {
    $map = @{}
    $rows = Invoke-Sql "SELECT version || '|' || checksum FROM schema_migrations ORDER BY version"
    if ($rows -ne '') {
        foreach ($row in ($rows -split "`r?`n")) {
            if ($row -eq '') { continue }
            $parts = $row -split '\|', 2
            $map[$parts[0]] = $parts[1]
        }
    }
    return $map
}

$files = Get-ChildItem -Path $MigrationDir -Filter '*.sql' | Sort-Object Name

# ---------------------------------------------------------------------------
# Status mode.
# ---------------------------------------------------------------------------
if ($Status) {
    $applied = Get-Applied
    Write-Host "`nMigration status ($Database)" -ForegroundColor Magenta
    foreach ($file in $files) {
        $sum = (Get-FileHash -Algorithm SHA256 -Path $file.FullName).Hash.ToLower()
        if ($applied.ContainsKey($file.Name)) {
            if ($applied[$file.Name] -eq $sum) {
                Write-Host ("  applied {0}" -f $file.Name) -ForegroundColor Green
            } else {
                Write-Host ("  DRIFTED {0}" -f $file.Name) -ForegroundColor Red
            }
        } else {
            Write-Host ("  pending {0}" -f $file.Name) -ForegroundColor Yellow
        }
    }
    Write-Host ''
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    return
}

# ---------------------------------------------------------------------------
# Apply.
# ---------------------------------------------------------------------------
Write-Host "`nApplying migrations to $Database" -ForegroundColor Magenta

$applied = Get-Applied
$count = 0

foreach ($file in $files) {
    $sum = (Get-FileHash -Algorithm SHA256 -Path $file.FullName).Hash.ToLower()

    if ($applied.ContainsKey($file.Name)) {
        if ($applied[$file.Name] -ne $sum) {
            Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
            throw "$($file.Name) changed after it was applied. Add a new migration instead of editing history."
        }
        continue
    }

    Write-Step $file.Name
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()

    Invoke-Psql -PsqlArgs @(
        '-h', '127.0.0.1', '-p', "$Port", '-U', $AppUser, '-d', $Database,
        '-w', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-q', '-f', $file.FullName
    ) | Out-Null

    $stopwatch.Stop()
    $ms = [int]$stopwatch.Elapsed.TotalMilliseconds

    Invoke-Sql ("INSERT INTO schema_migrations (version, checksum, duration_ms) VALUES ('{0}', '{1}', {2})" -f $file.Name, $sum, $ms) | Out-Null
    Write-Ok ("{0} ({1} ms)" -f $file.Name, $ms)
    $count++
}

if ($count -eq 0) {
    Write-Ok 'already up to date'
} else {
    Write-Ok "$count migration(s) applied"
}

# ---------------------------------------------------------------------------
# Sanity report.
# ---------------------------------------------------------------------------
$tables = Invoke-Sql "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
$triggers = Invoke-Sql "SELECT count(*) FROM information_schema.triggers WHERE trigger_schema = 'public'"
$users = Invoke-Sql 'SELECT count(*) FROM users'
$ledgerSum = Invoke-Sql 'SELECT coalesce(sum(amount), 0) FROM ledger_postings'

Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue

Write-Host "  tables=$tables triggers=$triggers seeded_users=$users ledger_sum=$ledgerSum`n" -ForegroundColor DarkGray
