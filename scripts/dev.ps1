# =============================================================================
# scripts/dev.ps1  ::  start, stop and inspect the whole local stack
#
#   powershell -ExecutionPolicy Bypass -File scripts/dev.ps1 -Action start
#   powershell -ExecutionPolicy Bypass -File scripts/dev.ps1 -Action status
#   powershell -ExecutionPolicy Bypass -File scripts/dev.ps1 -Action stop
#   powershell -ExecutionPolicy Bypass -File scripts/dev.ps1 -Action restart
#
# Every child process is launched through WMI (Win32_Process.Create) so it is
# detached from this shell and survives the command that started it.
# =============================================================================

[CmdletBinding()]
param(
    [ValidateSet('start', 'stop', 'status', 'restart')]
    [string]$Action = 'start',

    # Skip the Postgres bring-up step (useful when the database is remote).
    [switch]$SkipDatabase
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$LogDir = Join-Path $Root '.data\logs'
$PidDir = Join-Path $Root '.data\pids'
New-Item -ItemType Directory -Force -Path $LogDir, $PidDir | Out-Null

$Services = @(
    @{ Name = 'edge-sim'; Port = 8088
       Command = 'bin\edge-sim.exe -addr 127.0.0.1:8088 -db .data/edge.db -schema db/turso/schema.sql'
       Health  = 'http://127.0.0.1:8088/healthz' }
    @{ Name = 'identity'; Port = 8000
       Command = '.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000 --noreload'
       WorkDir = 'services\identity'
       Health  = 'http://127.0.0.1:8000/healthz' }
    @{ Name = 'boxoffice'; Port = 8081
       Command = 'tools\php\php.exe -S 127.0.0.1:8081 -t services\boxoffice\public services\boxoffice\public\router.php'
       Health  = 'http://127.0.0.1:8081/healthz' }
    @{ Name = 'realtime'; Port = 8080
       Command = 'bin\realtime.exe'
       Health  = 'http://127.0.0.1:8080/healthz' }
)

function Test-Port([int]$Port) {
    try {
        $client = [System.Net.Sockets.TcpClient]::new()
        $task = $client.ConnectAsync('127.0.0.1', $Port)
        if (-not $task.Wait(400)) { $client.Dispose(); return $false }
        $open = $client.Connected
        $client.Dispose()
        return $open
    } catch {
        return $false
    }
}

function Test-Health([string]$Url) {
    try {
        $response = Invoke-RestMethod -Uri $Url -TimeoutSec 4 -ErrorAction Stop
        if ($response.PSObject.Properties.Name -contains 'checks') {
            foreach ($check in $response.checks.PSObject.Properties) {
                if ($check.Value -ne 'ok') { return $false }
            }
        }
        return $true
    } catch {
        return $false
    }
}

function Get-PidPath([string]$Name) { Join-Path $PidDir "$Name.pid" }

function Get-RecordedPid([string]$Name) {
    $path = Get-PidPath $Name
    if (-not (Test-Path $path)) { return $null }
    $raw = (Get-Content $path -ErrorAction SilentlyContinue | Select-Object -First 1)
    if (-not $raw) { return $null }
    return [int]$raw
}

function Start-Detached([string]$Name, [string]$CommandLine, [string]$WorkDir) {
    $outLog = Join-Path $LogDir "$Name.out.log"
    $errLog = Join-Path $LogDir "$Name.err.log"

    $inner = "cd /d `"$Root`""
    if ($WorkDir) { $inner += " && cd `"$WorkDir`"" }
    $inner += " && $CommandLine > `"$outLog`" 2> `"$errLog`""

    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = "cmd.exe /c $inner"
    }
    if ($result.ReturnValue -ne 0) {
        throw "could not start ${Name}: Win32_Process.Create returned $($result.ReturnValue)"
    }
    Set-Content -Path (Get-PidPath $Name) -Value $result.ProcessId
    return $result.ProcessId
}

function Stop-ServiceByName([string]$Name) {
    # $pid is a read-only automatic variable in PowerShell, so never reuse it.
    $recordedPid = Get-RecordedPid $Name
    if ($recordedPid) {
        $process = Get-Process -Id $recordedPid -ErrorAction SilentlyContinue
        if ($process) {
            # cmd.exe is the recorded parent; kill the whole tree.
            & taskkill.exe /PID $recordedPid /T /F 2>$null | Out-Null
            Write-Host ("  stopped {0,-10} pid {1}" -f $Name, $recordedPid) -ForegroundColor DarkGray
        }
        Remove-Item (Get-PidPath $Name) -ErrorAction SilentlyContinue
    } else {
        Write-Host ("  {0,-10} was not running" -f $Name) -ForegroundColor DarkGray
    }
}

function Show-Status {
    Write-Host "`nVirtual Cinema :: local stack`n" -ForegroundColor Cyan

    $rows = @()
    if (Test-Port 55432) {
        $rows += [pscustomobject]@{ Service = 'postgres'; Port = 55432; State = 'up' }
    } else {
        $rows += [pscustomobject]@{ Service = 'postgres'; Port = 55432; State = 'down' }
    }
    if (Test-Port 27017) {
        $rows += [pscustomobject]@{ Service = 'mongodb'; Port = 27017; State = 'up' }
    } else {
        $rows += [pscustomobject]@{ Service = 'mongodb'; Port = 27017; State = 'down' }
    }
    foreach ($service in $Services) {
        $healthy = Test-Health $service.Health
        $state = if ($healthy) { 'ok' } elseif (Test-Port $service.Port) { 'starting' } else { 'down' }
        $rows += [pscustomobject]@{ Service = $service.Name; Port = $service.Port; State = $state }
    }

    $rows | Format-Table -AutoSize | Out-String | Write-Host
}

switch ($Action) {
    'start' {
        Write-Host "`nVirtual Cinema :: starting`n" -ForegroundColor Cyan

        if (-not $SkipDatabase) {
            if (-not (Test-Port 55432)) {
                & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'db-up.ps1')
            } else {
                Write-Host '  postgres   already listening on 55432' -ForegroundColor DarkGray
            }
        }

        if (-not (Test-Port 27017)) {
            $mongod = Join-Path $Root 'tools\mongodb\MongoDB\Server\9.0\bin\mongod.exe'
            if (Test-Path $mongod) {
                $dbPath = Join-Path $Root '.data\mongo'
                New-Item -ItemType Directory -Force -Path $dbPath | Out-Null
                Start-Detached -Name 'mongod' `
                    -CommandLine "`"$mongod`" --dbpath `"$dbPath`" --bind_ip 127.0.0.1 --port 27017 --quiet" | Out-Null
                Write-Host '  started mongod on 27017' -ForegroundColor DarkGray
            } else {
                Write-Warning 'mongod.exe not found under tools\mongodb; party chat will be unavailable'
            }
        } else {
            Write-Host '  mongodb    already listening on 27017' -ForegroundColor DarkGray
        }

        foreach ($service in $Services) {
            if (Test-Port $service.Port) {
                Write-Host ("  {0,-10} already listening on {1}" -f $service.Name, $service.Port) -ForegroundColor DarkGray
                continue
            }
            $workDir = if ($service.ContainsKey('WorkDir')) { $service.WorkDir } else { $null }
            $childPid = Start-Detached -Name $service.Name -CommandLine $service.Command -WorkDir $workDir
            Write-Host ("  started {0,-10} pid {1}" -f $service.Name, $childPid) -ForegroundColor DarkGray
        }

        Write-Host "`nwaiting for health checks..." -ForegroundColor DarkGray
        $deadline = (Get-Date).AddSeconds(45)
        $allHealthy = $true
        foreach ($service in $Services) {
            $healthy = $false
            while ((Get-Date) -lt $deadline) {
                if (Test-Health $service.Health) { $healthy = $true; break }
                Start-Sleep -Milliseconds 700
            }
            if (-not $healthy) {
                $allHealthy = $false
                Write-Host ("  {0,-10} did not become healthy (see .data\logs\{0}.err.log)" -f $service.Name) -ForegroundColor Yellow
            }
        }

        Show-Status
        if ($allHealthy) { Write-Host 'Everything is up.' -ForegroundColor Green }
        else { Write-Host 'Some services need attention.' -ForegroundColor Yellow }
    }

    'stop' {
        Write-Host "`nVirtual Cinema :: stopping`n" -ForegroundColor Cyan
        foreach ($service in $Services) { Stop-ServiceByName $service.Name }
        Stop-ServiceByName 'mongod'
        Write-Host '  postgres   left running (stop it with scripts\db-down.ps1)' -ForegroundColor DarkGray
        Show-Status
    }

    'restart' {
        & powershell -ExecutionPolicy Bypass -File $PSCommandPath -Action stop
        Start-Sleep -Seconds 1
        $startArgs = @('-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Action', 'start')
        if ($SkipDatabase) { $startArgs += '-SkipDatabase' }
        & powershell @startArgs
    }

    'status' { Show-Status }
}
