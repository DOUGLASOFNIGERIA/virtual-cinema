# =============================================================================
# scripts/live-tunnel.ps1
#
# Publishes the local stack under the single Vercel origin by opening
# Cloudflare quick tunnels to identity (8000), boxoffice (8081) and realtime
# (8080), rebuilding the three front ends against those URLs, assembling the
# unified static site and deploying it to the `virtual-cinema-web` project.
#
# The quick-tunnel hostnames are random and last only as long as the
# cloudflared processes run: re-run this script after a machine restart.
#
#   powershell -ExecutionPolicy Bypass -File scripts/live-tunnel.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/live-tunnel.ps1 -SkipDeploy
# =============================================================================

[CmdletBinding()]
param(
    [string]$FrontendOrigin = 'https://virtual-cinema-web-zeta.vercel.app',
    [string]$VercelProject = 'virtual-cinema-web',
    [switch]$SkipDeploy
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Cloudflared = Join-Path $Root 'tools\cloudflared.exe'
if (-not (Test-Path $Cloudflared)) {
    throw 'tools\cloudflared.exe is missing. Download the Windows binary from the Cloudflare GitHub releases.'
}

function Test-Port([int]$Port) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try { $client.Connect('127.0.0.1', $Port); return $true }
    catch { return $false }
    finally { $client.Dispose() }
}

function Read-SharedText([string]$Path) {
    $stream = [System.IO.FileStream]::new($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try { return ([System.IO.StreamReader]::new($stream)).ReadToEnd() } finally { $stream.Dispose() }
}

# --- 1. the stack must be up -------------------------------------------------
foreach ($port in 55432, 27017, 8088, 8000, 8081, 8080) {
    if (-not (Test-Port $port)) { throw "Port $port is down. Start the stack first: powershell -ExecutionPolicy Bypass -File scripts/dev.ps1 -Action start" }
}

# --- 2. keep the browser origin allowed --------------------------------------
$envText = [System.IO.File]::ReadAllText((Join-Path $Root '.env'))
foreach ($key in 'CORS_ALLOWED_ORIGINS', 'REALTIME_ALLOWED_ORIGINS') {
    $envText = [regex]::Replace($envText, "(?m)^$key=(.+)$", {
            param($m)
            $value = $m.Groups[1].Value
            if ($value -split ',' -contains $FrontendOrigin) { $m.Value } else { "$key=$value,$FrontendOrigin" }
        })
}
[System.IO.File]::WriteAllText((Join-Path $Root '.env'), $envText, [System.Text.UTF8Encoding]::new($false))

# --- 3. tunnels --------------------------------------------------------------
$services = @(
    @{ Name = 'identity'; Port = 8000 },
    @{ Name = 'boxoffice'; Port = 8081 },
    @{ Name = 'realtime'; Port = 8080 }
)
$urls = @{}

foreach ($service in $services) {
    $pidPath = Join-Path $Root ".data\pids\tunnel-$($service.Name).pid"
    if (Test-Path $pidPath) {
        $recorded = (Get-Content $pidPath -Raw).Trim()
        if ($recorded) { & taskkill.exe /PID $recorded /T /F 2>$null | Out-Null }
        Remove-Item $pidPath -ErrorAction SilentlyContinue
    }

    $log = Join-Path $Root ".data\logs\tunnel-$($service.Name).log"
    Remove-Item $log -Force -ErrorAction SilentlyContinue
    $inner = "cd /d `"$Root`" && tools\cloudflared.exe tunnel --url http://127.0.0.1:$($service.Port) --no-autoupdate > `"$log`" 2>&1"
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "cmd.exe /c $inner" }
    Set-Content -Path $pidPath -Value $result.ProcessId
}

$deadline = (Get-Date).AddSeconds(60)
foreach ($service in $services) {
    $log = Join-Path $Root ".data\logs\tunnel-$($service.Name).log"
    $url = $null
    while (-not $url -and (Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 800
        if (Test-Path $log) {
            $match = [regex]::Match((Read-SharedText $log), 'https://[a-z0-9-]+\.trycloudflare\.com')
            if ($match.Success) { $url = $match.Value }
        }
    }
    if (-not $url) { throw "No tunnel URL for $($service.Name); see .data\logs\tunnel-$($service.Name).log" }
    $urls[$service.Name] = $url
    Write-Host ("  tunnel {0,-10} {1}" -f $service.Name, $url) -ForegroundColor DarkGray
}

# --- 4. restart the HTTP services so the new CORS list is loaded -------------
$commands = @(
    @{ Name = 'identity'; Command = '.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000 --noreload'; WorkDir = 'services\identity' },
    @{ Name = 'boxoffice'; Command = 'tools\php\php.exe -S 127.0.0.1:8081 -t services\boxoffice\public services\boxoffice\public\router.php'; WorkDir = $null },
    @{ Name = 'realtime'; Command = 'bin\realtime.exe'; WorkDir = $null }
)
foreach ($service in $commands) {
    $pidPath = Join-Path $Root ".data\pids\$($service.Name).pid"
    if (Test-Path $pidPath) {
        $recorded = (Get-Content $pidPath -Raw).Trim()
        if ($recorded) { & taskkill.exe /PID $recorded /T /F 2>$null | Out-Null }
        Remove-Item $pidPath -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 400
    $outLog = Join-Path $Root ".data\logs\$($service.Name).out.log"
    $errLog = Join-Path $Root ".data\logs\$($service.Name).err.log"
    $inner = "cd /d `"$Root`""
    if ($service.WorkDir) { $inner += " && cd `"$($service.WorkDir)`"" }
    $inner += " && $($service.Command) > `"$outLog`" 2> `"$errLog`""
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "cmd.exe /c $inner" }
    Set-Content -Path $pidPath -Value $result.ProcessId
}

$health = @{
    identity  = 'http://127.0.0.1:8000/healthz'
    boxoffice = 'http://127.0.0.1:8081/healthz'
    realtime  = 'http://127.0.0.1:8080/healthz'
}
foreach ($name in $health.Keys) {
    $ready = $false
    for ($i = 0; $i -lt 40 -and -not $ready; $i++) {
        try { Invoke-RestMethod -Uri $health[$name] -TimeoutSec 3 | Out-Null; $ready = $true } catch { Start-Sleep -Milliseconds 700 }
    }
    if (-not $ready) { throw "$name did not become healthy" }
}

# --- 5. rebuild the front ends against the tunnel ----------------------------
$env:VITE_IDENTITY_URL = $urls.identity
$env:VITE_BOXOFFICE_URL = $urls.boxoffice
$env:VITE_REALTIME_URL = $urls.realtime
$env:VITE_WATCHPARTY_URL = '/party/'
$env:VITE_BOXOFFICE_APP_URL = '/boxoffice/'
$env:VITE_WEB_URL = '/'
$env:VITE_BASE_PATH = '/party/'

try {
    npm.cmd run build --workspace @virtualcinema/web
    if ($LASTEXITCODE -ne 0) { throw 'web build failed' }
    npm.cmd run build --workspace @virtualcinema/watch-party
    if ($LASTEXITCODE -ne 0) { throw 'party build failed' }
    # Angular must know it is mounted under /boxoffice/ in the unified site.
    npm.cmd run build --workspace @virtualcinema/box-office -- --base-href /boxoffice/
    if ($LASTEXITCODE -ne 0) { throw 'box office build failed' }
} finally {
    'VITE_IDENTITY_URL', 'VITE_BOXOFFICE_URL', 'VITE_REALTIME_URL', 'VITE_WATCHPARTY_URL',
    'VITE_BOXOFFICE_APP_URL', 'VITE_WEB_URL', 'VITE_BASE_PATH' | ForEach-Object {
        Remove-Item "Env:\$_" -ErrorAction SilentlyContinue
    }
}

# --- 6. assemble the unified site -------------------------------------------
$unified = Join-Path $Root '.data\deploy\unified'
Remove-Item $unified -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $unified | Out-Null
Copy-Item (Join-Path $Root 'apps\web\dist\*') $unified -Recurse -Force
New-Item -ItemType Directory -Force -Path (Join-Path $unified 'party') | Out-Null
Copy-Item (Join-Path $Root 'apps\watch-party\dist\*') (Join-Path $unified 'party') -Recurse -Force
New-Item -ItemType Directory -Force -Path (Join-Path $unified 'boxoffice') | Out-Null
Copy-Item (Join-Path $Root 'apps\box-office\dist\box-office\browser\*') (Join-Path $unified 'boxoffice') -Recurse -Force

$boxConfig = @"
window.__VC_CONFIG__ = {
  identityUrl: "$($urls.identity)",
  boxofficeUrl: "$($urls.boxoffice)",
  realtimeUrl: "$($urls.realtime)",
  watchPartyUrl: "/party/",
  webUrl: "/",
};
"@
[System.IO.File]::WriteAllText((Join-Path $unified 'boxoffice\config.js'), $boxConfig, [System.Text.UTF8Encoding]::new($false))

$vercelConfig = @'
{
  "rewrites": [
    { "source": "/party/:path*", "destination": "/party/index.html" },
    { "source": "/boxoffice/:path*", "destination": "/boxoffice/index.html" },
    { "source": "/:path*", "destination": "/index.html" }
  ]
}
'@
[System.IO.File]::WriteAllText((Join-Path $unified 'vercel.json'), $vercelConfig, [System.Text.UTF8Encoding]::new($false))

# --- 7. deploy ---------------------------------------------------------------
if (-not $SkipDeploy) {
    $deployLog = Join-Path $Root '.data\vercel-unified.log'
    & cmd.exe /c "npx.cmd vercel@latest deploy `"$unified`" --prod --yes --project $VercelProject > `"$deployLog`" 2>&1"
    if ($LASTEXITCODE -ne 0) { throw "vercel deploy failed; see $deployLog" }

    # --prod promotes the project's default domain; point the public alias at
    # this deployment explicitly so the single URL never serves a stale build.
    $output = [System.IO.File]::ReadAllText($deployLog, [System.Text.Encoding]::UTF8)
    $deploymentUrl = [regex]::Matches($output, 'https://[a-z0-9-]+\.vercel\.app') |
        ForEach-Object { $_.Value } |
        Where-Object { $_ -ne $FrontendOrigin } |
        Select-Object -Last 1
    if (-not $deploymentUrl) { throw 'could not read the deployment URL from the Vercel output' }
    $aliasHost = $FrontendOrigin -replace '^https?://', ''
    & cmd.exe /c "npx.cmd vercel@latest alias set $deploymentUrl $aliasHost --scope intellinfo"
    if ($LASTEXITCODE -ne 0) { throw "vercel alias set failed for $aliasHost" }
}

Write-Host "`nLive: $FrontendOrigin" -ForegroundColor Green
Write-Host "Tunnels are ephemeral; re-run this script after a restart." -ForegroundColor Yellow
