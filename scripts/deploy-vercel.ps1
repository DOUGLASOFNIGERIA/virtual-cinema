# =============================================================================
# scripts/deploy-vercel.ps1
#
# Assembles the integrated Vercel deployment and publishes it to the single
# origin:
#
#   /            React member app
#   /party/      Vue watch-party room
#   /boxoffice/  Angular box office
#   /identity-api/   Django identity function   (Neon Postgres)
#   /boxoffice-api/  PHP box office function     (Neon Postgres)
#
# The Go realtime service cannot run on Vercel Functions (its Go runtime cannot
# hijack a socket for WebSockets), so this script expects a public URL for it.
# In development that is a Cloudflare quick tunnel started by hand; the URL is
# ephemeral and must be passed again after it changes.
#
# Requires the Vercel CLI to be signed in and the project environment variables
# (DATABASE_URL, TURSO_URL, DJANGO_SECRET_KEY, JWT_*_PEM, ...) to exist.
#
#   powershell -ExecutionPolicy Bypass -File scripts/deploy-vercel.ps1 `
#       -RealtimeUrl https://example.trycloudflare.com
# =============================================================================

[CmdletBinding()]
param(
    # Same-origin path of the realtime service in the integrated deployment.
    # Pass a public tunnel URL instead when the Go service is hosted elsewhere.
    [string]$RealtimeUrl = '/rt-api',

    [string]$VercelProject = 'virtual-cinema-web',
    [string]$Scope = 'intellinfo',
    [string]$FrontendHost = 'virtual-cinema-web-zeta.vercel.app',
    [switch]$SkipDeploy
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if ($RealtimeUrl -notmatch '^(https?://|/)') { throw 'RealtimeUrl must be an http(s) URL or a same-origin path such as /rt-api.' }
if ($RealtimeUrl -match '^https?://') { $RealtimeUrl = $RealtimeUrl.TrimEnd('/') }

Write-Host "`nVirtual Cinema :: assembling the integrated deployment`n" -ForegroundColor Cyan

# --- 1. front ends -----------------------------------------------------------
$env:VITE_IDENTITY_URL = '/identity-api'
$env:VITE_BOXOFFICE_URL = '/boxoffice-api'
$env:VITE_REALTIME_URL = $RealtimeUrl
$env:VITE_WATCHPARTY_URL = '/party/'
$env:VITE_BOXOFFICE_APP_URL = '/boxoffice/'
$env:VITE_WEB_URL = '/'
$env:VITE_BASE_PATH = '/party/'

try {
    npm.cmd run build --workspace @virtualcinema/web
    if ($LASTEXITCODE -ne 0) { throw 'web build failed' }
    npm.cmd run build --workspace @virtualcinema/watch-party
    if ($LASTEXITCODE -ne 0) { throw 'party build failed' }
    # Angular must know it is mounted under /boxoffice/.
    npm.cmd run build --workspace @virtualcinema/box-office -- --base-href /boxoffice/
    if ($LASTEXITCODE -ne 0) { throw 'box office build failed' }
} finally {
    'VITE_IDENTITY_URL', 'VITE_BOXOFFICE_URL', 'VITE_REALTIME_URL', 'VITE_WATCHPARTY_URL',
    'VITE_BOXOFFICE_APP_URL', 'VITE_WEB_URL', 'VITE_BASE_PATH' | ForEach-Object {
        Remove-Item "Env:\$_" -ErrorAction SilentlyContinue
    }
}

# --- 2. assemble ------------------------------------------------------------
$out = Join-Path $Root '.data\deploy\prod'
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path (Join-Path $out 'api\identity'), (Join-Path $out 'api\boxoffice'), (Join-Path $out 'services') | Out-Null

robocopy (Join-Path $Root 'services\identity') (Join-Path $out 'services\identity') /E /XD .venv __pycache__ /NFL /NDL /NJH /NJS /NP | Out-Null
robocopy (Join-Path $Root 'services\boxoffice') (Join-Path $out 'services\boxoffice') /E /NFL /NDL /NJH /NJS /NP | Out-Null

# Edge layer: the Hrana endpoint backed by the project database.
New-Item -ItemType Directory -Force -Path (Join-Path $out 'api\edge') | Out-Null
Copy-Item (Join-Path $Root 'services\edge-pg\index.js') (Join-Path $out 'api\edge\index.js') -Force

# Party API + WebSocket hub (Node runtime; the Go runtime cannot upgrade sockets).
New-Item -ItemType Directory -Force -Path (Join-Path $out 'api\realtime') | Out-Null
Copy-Item (Join-Path $Root 'services\realtime-node\*.js') (Join-Path $out 'api\realtime') -Force

$edgePackage = @'
{
  "private": true,
  "dependencies": {
    "pg": "^8.16.0",
    "ws": "^8.18.0"
  }
}
'@
[System.IO.File]::WriteAllText((Join-Path $out 'package.json'), $edgePackage, [System.Text.UTF8Encoding]::new($false))

$pyEntry = @'
"""Vercel serverless entry point for the Django identity service."""

import os
import sys
from pathlib import Path

identity_src = Path(__file__).resolve().parents[2] / "services" / "identity"
sys.path.insert(0, str(identity_src))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
os.environ.setdefault("IDENTITY_URL_PREFIX", "/identity-api")
os.environ.setdefault("APP_ENV", "production")

from django.core.wsgi import get_wsgi_application  # noqa: E402

app = get_wsgi_application()
handler = app
'@
[System.IO.File]::WriteAllText((Join-Path $out 'api\identity\index.py'), $pyEntry, [System.Text.UTF8Encoding]::new($false))

$phpEntry = @'
<?php

declare(strict_types=1);

/**
 * Vercel serverless entry point for the PHP box office.
 *
 * Mounted at /boxoffice-api; the prefix is stripped in Request::capture().
 */

require __DIR__ . '/../../services/boxoffice/public/index.php';
'@
[System.IO.File]::WriteAllText((Join-Path $out 'api\boxoffice\index.php'), $phpEntry, [System.Text.UTF8Encoding]::new($false))

Copy-Item (Join-Path $Root 'services\identity\requirements.txt') (Join-Path $out 'requirements.txt') -Force
Copy-Item (Join-Path $Root 'apps\web\dist\index.html') $out -Force
Copy-Item (Join-Path $Root 'apps\web\dist\assets') $out -Recurse -Force
Copy-Item (Join-Path $Root 'apps\watch-party\dist') (Join-Path $out 'party') -Recurse -Force
Copy-Item (Join-Path $Root 'apps\box-office\dist\box-office\browser') (Join-Path $out 'boxoffice') -Recurse -Force

$boxConfig = @"
window.__VC_CONFIG__ = {
  identityUrl: "/identity-api",
  boxofficeUrl: "/boxoffice-api",
  realtimeUrl: "$RealtimeUrl",
  watchPartyUrl: "/party/",
  webUrl: "/",
};
"@
[System.IO.File]::WriteAllText((Join-Path $out 'boxoffice\config.js'), $boxConfig, [System.Text.UTF8Encoding]::new($false))

$vercelJson = @'
{
  "functions": {
    "api/identity/index.py": { "maxDuration": 60 },
    "api/boxoffice/index.php": { "runtime": "vercel-php@0.9.0", "maxDuration": 60 },
    "api/edge/index.js": { "maxDuration": 30 },
    "api/realtime/index.js": { "maxDuration": 300 }
  },
  "rewrites": [
    { "source": "/identity-api/:path*", "destination": "/api/identity" },
    { "source": "/boxoffice-api/:path*", "destination": "/api/boxoffice" },
    { "source": "/edge-api/:path*", "destination": "/api/edge" },
    { "source": "/rt-api/:path*", "destination": "/api/realtime" },
    { "source": "/party/:path*", "destination": "/party/index.html" },
    { "source": "/boxoffice/:path*", "destination": "/boxoffice/index.html" },
    { "source": "/:path*", "destination": "/index.html" }
  ]
}
'@
[System.IO.File]::WriteAllText((Join-Path $out 'vercel.json'), $vercelJson, [System.Text.UTF8Encoding]::new($false))

# --- 3. deploy --------------------------------------------------------------
if (-not $SkipDeploy) {
    $log = Join-Path $Root '.data\vercel-prod-backend.log'
    $ok = $false
    for ($attempt = 0; $attempt -lt 5 -and -not $ok; $attempt++) {
        & cmd.exe /c "npx.cmd vercel@latest deploy `"$out`" --prod --yes --project $VercelProject > `"$log`" 2>&1"
        if ($LASTEXITCODE -eq 0) { $ok = $true } else { Start-Sleep -Seconds 5 }
    }
    if (-not $ok) { throw "vercel deploy failed; see $log" }

    $output = [System.IO.File]::ReadAllText($log, [System.Text.Encoding]::UTF8)
    $deployment = [regex]::Matches($output, 'https://[a-z0-9-]+\.vercel\.app') |
        ForEach-Object { $_.Value } |
        Where-Object { $_ -ne "https://$FrontendHost" } |
        Select-Object -Last 1
    if (-not $deployment) { throw 'could not read the deployment URL' }
    & cmd.exe /c "npx.cmd vercel@latest alias set $deployment $FrontendHost --scope $Scope"
    if ($LASTEXITCODE -ne 0) { throw "vercel alias set failed for $FrontendHost" }
}

Write-Host "`nLive: https://$FrontendHost" -ForegroundColor Green
