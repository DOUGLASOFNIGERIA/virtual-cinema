# =============================================================================
# scripts/smoke_all.ps1  ::  one command that proves the whole stack works
#
#   powershell -ExecutionPolicy Bypass -File scripts/smoke_all.ps1
#
# Runs the three service smoke suites, the Go unit tests and the ledger
# invariants. Exits non-zero if anything fails.
# =============================================================================

[CmdletBinding()]
param(
    [switch]$SkipGoTests
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$python = Join-Path $Root 'services\identity\.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
    throw "identity virtualenv not found at $python"
}

$failures = New-Object System.Collections.Generic.List[string]

function Invoke-Step([string]$Name, [scriptblock]$Body) {
    Write-Host "`n=== $Name ===" -ForegroundColor Cyan
    try {
        & $Body
        if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) {
            $failures.Add($Name)
            Write-Host "  FAILED ($LASTEXITCODE)" -ForegroundColor Red
        }
    } catch {
        $failures.Add($Name)
        Write-Host "  FAILED: $($_.Exception.Message)" -ForegroundColor Red
    }
}

Invoke-Step 'identity smoke' { & $python 'scripts\smoke_identity.py' }
Invoke-Step 'boxoffice smoke' { & $python 'scripts\smoke_boxoffice.py' }
Invoke-Step 'realtime smoke' { & $python 'scripts\smoke_realtime.py' }

if (-not $SkipGoTests) {
    Invoke-Step 'go tests' {
        Push-Location 'services\realtime'
        try {
            $env:GOPROXY = 'https://goproxy.io,direct'
            & go test ./...
        } finally {
            Pop-Location
        }
    }
}

Invoke-Step 'ledger invariants' {
    $env:PGPASSWORD = 'vc_app'
    try {
        $sql = @'
SELECT 'unbalanced=' || count(*) FROM (SELECT tx_id FROM ledger_postings GROUP BY tx_id HAVING sum(amount) <> 0) x
UNION ALL SELECT 'global_sum=' || coalesce(sum(amount),0) FROM ledger_postings
UNION ALL SELECT 'overdrawn_users=' || count(*) FROM accounts WHERE owner_type='user' AND balance < 0
UNION ALL SELECT 'balance_drift=' || count(*) FROM (
    SELECT a.id FROM accounts a LEFT JOIN ledger_postings p ON p.account_id=a.id
    GROUP BY a.id, a.balance HAVING a.balance <> coalesce(sum(p.amount),0)
) d;
'@
        $report = & tools\pgsql\bin\psql.exe -h 127.0.0.1 -p 55432 -U vc_app -d virtualcinema -w -tAc $sql
        $report | ForEach-Object { Write-Host "  $_" }
        $bad = $report | Where-Object {
            $_ -match '^(unbalanced|overdrawn_users|balance_drift)=(?!0$)'
        }
        if ($bad) { throw "ledger invariants violated: $($bad -join ', ')" }
    } finally {
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    }
}

Write-Host ''
if ($failures.Count -eq 0) {
    Write-Host 'All smoke suites passed.' -ForegroundColor Green
    exit 0
}

Write-Host "Failures: $($failures -join ', ')" -ForegroundColor Red
exit 1
