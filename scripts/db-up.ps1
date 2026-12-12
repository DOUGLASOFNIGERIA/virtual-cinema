# =============================================================================
# db-up.ps1
#
# Bring up a local PostgreSQL cluster that belongs to this repository.
#
#   .data/pg            cluster data directory
#   .data/logs/pg.log   server log
#   127.0.0.1:55432     loopback only, and deliberately not 5432 so it never
#                       collides with another PostgreSQL already on the machine
#
# Idempotent: run it as many times as you like. It initialises once, starts the
# server if it is not already listening, and makes sure the application role,
# database and login work.
#
#   powershell -ExecutionPolicy Bypass -File scripts/db-up.ps1
# =============================================================================

[CmdletBinding()]
param(
    [int]$Port = 55432
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$PgBin = Join-Path $Root 'tools\pgsql\bin'
$PgData = Join-Path $Root '.data\pg'
$PgLogDir = Join-Path $Root '.data\logs'
$PgLog = Join-Path $PgLogDir 'pg.log'
$PgCtl = Join-Path $PgBin 'pg_ctl.exe'
$Psql = Join-Path $PgBin 'psql.exe'

$SuperUser = 'postgres'
# Never commit a superuser secret. Use the caller's value, a per-cluster
# generated secret (stored under the gitignored .data directory), or a fresh
# random one for a brand-new cluster.
$SuperPasswordFile = Join-Path $Root '.data\pg-super-password'
if ($env:VC_PG_SUPER_PASSWORD) {
    $SuperPassword = $env:VC_PG_SUPER_PASSWORD
} elseif (Test-Path $SuperPasswordFile) {
    $savedSuperPassword = Get-Content $SuperPasswordFile -Raw -ErrorAction SilentlyContinue
    if ($null -eq $savedSuperPassword) { $savedSuperPassword = '' }
    $SuperPassword = $savedSuperPassword.Trim()
}
if (-not $SuperPassword) {
    if (Test-Path (Join-Path $PgData 'PG_VERSION')) {
        throw 'PostgreSQL superuser password not found. Set VC_PG_SUPER_PASSWORD or restore .data\pg-super-password.'
    }
    $SuperPassword = [System.Guid]::NewGuid().ToString('N') + [System.Guid]::NewGuid().ToString('N')
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $SuperPasswordFile) | Out-Null
    Set-Content -Path $SuperPasswordFile -Value $SuperPassword -NoNewline -Encoding ASCII
}
$AppUser = 'vc_app'
$AppPassword = 'vc_app'
$AppDatabase = 'virtualcinema'

function Write-Step($m) { Write-Host "  -> $m" -ForegroundColor Cyan }
function Write-Ok($m)   { Write-Host "  ok $m" -ForegroundColor Green }
function Write-Warn2($m){ Write-Host "  !! $m" -ForegroundColor Yellow }

if (-not (Test-Path $PgCtl)) {
    throw 'PostgreSQL binaries not found under tools/pgsql. Run scripts/setup-toolchain.ps1 first.'
}

New-Item -ItemType Directory -Force -Path $PgLogDir | Out-Null

function Test-PortListening([int]$port) {
    return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

function Clear-StalePid {
    $pidFile = Join-Path $PgData 'postmaster.pid'
    if (-not (Test-Path $pidFile)) { return }
    $first = (Get-Content $pidFile -TotalCount 1 -ErrorAction SilentlyContinue)
    $owner = 0
    if ([int]::TryParse($first, [ref]$owner) -and $owner -gt 0) {
        if (Get-Process -Id $owner -ErrorAction SilentlyContinue) { return }
    }
    Write-Step 'clearing a stale postmaster.pid'
    Remove-Item $pidFile -Force
}

# ---------------------------------------------------------------------------
# Initialise the cluster once.
# ---------------------------------------------------------------------------
if (-not (Test-Path (Join-Path $PgData 'PG_VERSION'))) {
    Write-Step "initialising cluster at $PgData"
    New-Item -ItemType Directory -Force -Path $PgData | Out-Null
    $pwFile = Join-Path $env:TEMP ("vc-pg-{0}.txt" -f ([guid]::NewGuid().ToString('N')))
    Set-Content -Path $pwFile -Value $SuperPassword -NoNewline

    & $PgBin\initdb.exe `
        --pgdata $PgData `
        --username $SuperUser `
        --pwfile $pwFile `
        --auth-local trust `
        --auth-host scram-sha-256 `
        --encoding UTF8 `
        --locale C | Out-Null

    Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
}

# Keep the managed settings block authoritative on every run, so a port change
# or a repaired config never needs a manual edit.
$confPath = Join-Path $PgData 'postgresql.conf'
$conf = Get-Content $confPath -Raw
$managed = @"

# --- Virtual Cinema local cluster (managed by scripts/db-up.ps1) ---
listen_addresses = '127.0.0.1'
port = $Port
max_connections = 200
superuser_reserved_connections = 5
shared_buffers = 256MB
fsync = on
log_timezone = 'UTC'
timezone = 'UTC'
log_statement = 'none'
"@
$conf = [regex]::Replace($conf, '(?s)\r?\n# --- Virtual Cinema local cluster.*$', '')
Set-Content -Path $confPath -Value ($conf.TrimEnd() + $managed) -Encoding ASCII

# ---------------------------------------------------------------------------
# Start if not already listening.
# ---------------------------------------------------------------------------
if (Test-PortListening $Port) {
    Write-Ok "PostgreSQL already listening on 127.0.0.1:$Port"
} else {
    Clear-StalePid
    Write-Step "starting PostgreSQL on 127.0.0.1:$Port"

    # Start detached: pg_ctl's child inherits the console, and if PowerShell
    # waits on those inherited handles the command appears to hang forever.
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = 'cmd.exe'
    $startInfo.Arguments = "/c `"`"$PgCtl`" start -D `"$PgData`" -l `"$PgLog`" -w >nul 2>&1`""
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startProc = [System.Diagnostics.Process]::Start($startInfo)
    $startProc.StandardOutput.ReadToEnd() | Out-Null
    $startProc.StandardError.ReadToEnd() | Out-Null
    $startProc.WaitForExit(60000) | Out-Null

    for ($i = 0; $i -lt 30; $i++) {
        if (Test-PortListening $Port) { break }
        Start-Sleep -Milliseconds 500
    }

    if (-not (Test-PortListening $Port)) {
        Write-Warn2 "could not start the server; see $PgLog"
        Get-Content $PgLog -Tail 25 -ErrorAction SilentlyContinue
        throw 'PostgreSQL did not start.'
    }
    Write-Ok "PostgreSQL listening on 127.0.0.1:$Port"
}

# ---------------------------------------------------------------------------
# Role and database.
# ---------------------------------------------------------------------------
# Superuser operations authenticate with the password set at initdb time.
# -w makes a failed login fail immediately instead of prompting forever.
$env:PGPASSWORD = $SuperPassword

function Invoke-Super([string]$sql) {
    $result = & $Psql -h 127.0.0.1 -p $Port -U $SuperUser -d postgres -w -v ON_ERROR_STOP=1 -tAc $sql 2>&1
    if ($null -eq $result) { return '' }
    return (($result | Out-String).Trim())
}

if ((Invoke-Super "SELECT 1 FROM pg_roles WHERE rolname = '$AppUser'") -ne '1') {
    Write-Step "creating role $AppUser"
    Invoke-Super "CREATE ROLE $AppUser LOGIN PASSWORD '$AppPassword' CREATEDB" | Out-Null
} else {
    Invoke-Super "ALTER ROLE $AppUser WITH LOGIN PASSWORD '$AppPassword'" | Out-Null
}

if ((Invoke-Super "SELECT 1 FROM pg_database WHERE datname = '$AppDatabase'") -ne '1') {
    Write-Step "creating database $AppDatabase"
    Invoke-Super "CREATE DATABASE $AppDatabase OWNER $AppUser ENCODING 'UTF8'" | Out-Null
}
Write-Ok "database $AppDatabase owned by $AppUser"

# Connectivity check with the application credentials.
$env:PGPASSWORD = $AppPassword
$pingRaw = (& $Psql -h 127.0.0.1 -p $Port -U $AppUser -d $AppDatabase -w -tAc 'SELECT current_database()' 2>&1)
$ping = if ($null -eq $pingRaw) { '' } else { ($pingRaw | Out-String).Trim() }
Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue

if ($ping -ne $AppDatabase) {
    throw "application login failed for $AppUser@$AppDatabase"
}
Write-Ok 'application login verified'

Write-Host "`nPostgreSQL ready on 127.0.0.1:$Port`n" -ForegroundColor Magenta
