$ErrorActionPreference = "Stop"

Write-Output "=== M1 Docker & Caddy Verification ==="

# 1. Ensure Docker Desktop engine is running
$pipeExists = Test-Path "\\.\pipe\dockerDesktopLinuxEngine"
if (-not $pipeExists) {
  Write-Output "Starting Docker Desktop engine..."
  $dockerExe = "C:\Users\E15\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe"
  Start-Process -FilePath $dockerExe
  $ready = $false
  for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 3
    if (Test-Path "\\.\pipe\dockerDesktopLinuxEngine") {
      docker version --format "{{.Server.Version}}" 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) {
        $ready = $true
        break
      }
    }
  }
  if (-not $ready) {
    throw "Docker Desktop Linux engine did not become ready within 135s."
  }
}

$serverVer = docker version --format "{{.Server.Version}}"
Write-Output "1. Docker Engine ready (Server v$serverVer)"

# 2. Build and start docker compose stack
docker compose up -d --build
if ($LASTEXITCODE -ne 0) {
  throw "docker compose up -d --build failed"
}

# Wait for Caddy & web healthcheck
$healthy = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Seconds 2
  try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:8080/api/health" -UseBasicParsing -TimeoutSec 5
    if ($res.StatusCode -eq 200 -and $res.Content -match '"ok":true') {
      $healthy = $true
      Write-Output "2. GET http://127.0.0.1:8080/api/health (via Caddy) -> 200 $($res.Content)"
      Write-Output "   Caddy Security Headers: X-Content-Type-Options=$($res.Headers['X-Content-Type-Options']), X-Frame-Options=$($res.Headers['X-Frame-Options']), Referrer-Policy=$($res.Headers['Referrer-Policy'])"
      break
    }
  } catch {
    # wait for container startup
  }
}

if (-not $healthy) {
  docker compose logs
  throw "Health endpoint did not return 200 OK via Caddy"
}

# 3. Verify Arabic RTL and English LTR through Caddy (:8080)
$arPage = Invoke-WebRequest -Uri "http://127.0.0.1:8080/" -UseBasicParsing
if ($arPage.Content -notmatch 'lang="ar"' -or $arPage.Content -notmatch 'dir="rtl"') {
  throw "Expected Arabic RTL HTML from http://127.0.0.1:8080/"
}
Write-Output "3. Verified Arabic RTL via Caddy (:8080)"

$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$cookie = New-Object System.Net.Cookie("locale", "en", "/", "127.0.0.1")
$session.Cookies.Add($cookie)
$enPage = Invoke-WebRequest -Uri "http://127.0.0.1:8080/" -WebSession $session -UseBasicParsing
if ($enPage.Content -notmatch 'lang="en"' -or $enPage.Content -notmatch 'dir="ltr"') {
  throw "Expected English LTR HTML from http://127.0.0.1:8080/ with locale=en"
}
Write-Output "4. Verified English LTR via Caddy (:8080)"

# 4. Verify SQLite data persistence across container restart
docker compose exec -T web node -e "const Database = require('better-sqlite3'); const db = new Database('/data/db/archive.db'); db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('docker_restart_test', 'persisted-in-volume'); db.close();"
if ($LASTEXITCODE -ne 0) {
  throw "Failed to write persistence marker inside container"
}

docker compose restart web
Start-Sleep -Seconds 4

$persistedVal = docker compose exec -T web node -e "const Database = require('better-sqlite3'); const db = new Database('/data/db/archive.db', { readonly: true }); const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('docker_restart_test'); console.log(row ? row.value : 'MISSING'); db.close();"
if ($persistedVal.Trim() -ne "persisted-in-volume") {
  throw "Expected persisted-in-volume after container restart, got: $persistedVal"
}
Write-Output "5. Verified SQLite data persisted in volume across 'docker compose restart web' ($($persistedVal.Trim()))"

# Clean up test row
docker compose exec -T web node -e "const Database = require('better-sqlite3'); const db = new Database('/data/db/archive.db'); db.prepare('DELETE FROM settings WHERE key = ?').run('docker_restart_test'); db.close();"

Write-Output "=== All M1 Docker & Caddy Verification Checks Passed ==="
