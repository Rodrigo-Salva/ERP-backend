# Arranca Tendio en esta computadora y abre el navegador.
#
#   .\scripts\windows\tendio.ps1              # arrancar (si ya esta en marcha, solo abre el navegador)
#   .\scripts\windows\tendio.ps1 -Stop        # detener
#   .\scripts\windows\tendio.ps1 -Shortcut    # crear el acceso directo "Tendio" en el escritorio
#   .\scripts\windows\tendio.ps1 -Rebuild     # recompilar aunque no haya commits nuevos
#
# Antes de aplicar cambios pendientes en la base hace un respaldo.
# Solo texto ASCII: Windows PowerShell 5.1 lee este archivo como ANSI.
param(
    [switch]$Stop,
    [switch]$Shortcut,
    [switch]$Rebuild,
    [switch]$NoBrowser,
    [switch]$NoMigrate,
    [int]$BackendPort = 3000,
    [int]$FrontendPort = 5173
)
$ErrorActionPreference = 'Stop'

$backend = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$frontend = Join-Path (Split-Path -Parent $backend) 'frontend'
$state = Join-Path $backend '.tmp'
$pidFile = Join-Path $state "tendio-$BackendPort.pids"
$stampFile = Join-Path $state 'tendio-build.txt'
$url = "http://localhost:$FrontendPort"

function Test-Listening([int]$port) {
    [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

function Invoke-Step([string]$directory, [string]$title, [string[]]$arguments) {
    Write-Host $title
    Push-Location $directory
    try {
        & npm.cmd @arguments
        # Un segundo intento: algunas herramientas se detienen la primera vez solo para avisar.
        if ($LASTEXITCODE -ne 0) { & npm.cmd @arguments }
        if ($LASTEXITCODE -ne 0) { throw "Fallo: $title" }
    }
    finally { Pop-Location }
}

function Wait-For([string]$address, [string]$log) {
    foreach ($attempt in 1..60) {
        try {
            Invoke-WebRequest -Uri $address -UseBasicParsing -TimeoutSec 3 | Out-Null
            return
        }
        catch { Start-Sleep -Seconds 1 }
    }
    throw "No responde $address. Revisa $log"
}

function Stop-Tendio {
    if (-not (Test-Path $pidFile)) {
        Write-Host 'Tendio no fue arrancado con este script.'
        return
    }
    foreach ($id in Get-Content $pidFile) {
        $process = Get-Process -Id $id -ErrorAction SilentlyContinue
        # El numero pudo reutilizarlo otro programa tras reiniciar el equipo.
        if ($process -and $process.ProcessName -eq 'node') { Stop-Process -Id $id -Force }
    }
    Remove-Item $pidFile
    Write-Host 'Tendio detenido.'
}

function Start-Tendio {
    if ((Test-Listening $BackendPort) -and (Test-Listening $FrontendPort)) {
        Write-Host 'Tendio ya esta en marcha.'
        return
    }
    if ((Test-Listening $BackendPort) -or (Test-Listening $FrontendPort)) {
        throw "Hay una parte ya abierta (puerto $BackendPort o $FrontendPort). Cierrala o usa -Stop."
    }
    foreach ($folder in $backend, $frontend) {
        if (-not (Test-Path (Join-Path $folder 'node_modules'))) { throw "Falta 'npm install' en $folder" }
    }
    New-Item -ItemType Directory -Force $state | Out-Null

    if (-not $NoMigrate) {
        Push-Location $backend
        try {
            & npm.cmd run -s db:status | Out-Null
            $pending = $LASTEXITCODE -ne 0
        }
        finally { Pop-Location }
        if ($pending) {
            Invoke-Step $backend 'Respaldando la base antes de actualizarla...' @('run', '-s', 'db:backup')
            Invoke-Step $backend 'Actualizando la base...' @('run', '-s', 'db:deploy')
        }
    }

    $version = "$(git -C $backend rev-parse HEAD) $(git -C $frontend rev-parse HEAD)"
    $built = (Test-Path (Join-Path $backend 'dist\main.js')) -and
        (Test-Path (Join-Path $frontend '.next\BUILD_ID')) -and
        (Test-Path $stampFile) -and ((Get-Content $stampFile -Raw).Trim() -eq $version)
    if ($Rebuild -or -not $built) {
        Invoke-Step $backend 'Preparando el sistema (solo tras una actualizacion)...' @('run', '-s', 'prisma:generate')
        Invoke-Step $backend 'Compilando el servidor...' @('run', '-s', 'build')
        Invoke-Step $frontend 'Compilando la pantalla...' @('run', '-s', 'build')
        Set-Content -Path $stampFile -Value $version
    }

    $env:PORT = "$BackendPort"
    $env:BACKEND_URL = "http://127.0.0.1:$BackendPort"
    $env:APP_ORIGIN = $url
    $node = (Get-Command node).Source
    $backendLog = Join-Path $state 'backend.log'
    $frontendLog = Join-Path $state 'frontend.log'
    $api = Start-Process $node -ArgumentList 'dist\main.js' -WorkingDirectory $backend -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $backendLog -RedirectStandardError "$backendLog.err"
    # 127.0.0.1: el sistema no queda expuesto a la red.
    $web = Start-Process $node -ArgumentList 'node_modules\next\dist\bin\next', 'start', '-p', "$FrontendPort", '-H', '127.0.0.1' `
        -WorkingDirectory $frontend -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $frontendLog -RedirectStandardError "$frontendLog.err"
    Set-Content -Path $pidFile -Value $api.Id, $web.Id

    Write-Host 'Arrancando...'
    try {
        Wait-For "http://127.0.0.1:$BackendPort/api/v1/health" "$backendLog.err"
        Wait-For "http://127.0.0.1:$FrontendPort/login" "$frontendLog.err"
    }
    catch {
        Stop-Tendio
        throw
    }
    Write-Host "Tendio en marcha: $url"
}

if ($Shortcut) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'Tendio.lnk'))
    $link.TargetPath = (Get-Command powershell.exe).Source
    $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    $link.WorkingDirectory = $backend
    $link.Save()
    Write-Host "Acceso directo creado en $desktop"
    return
}
if ($Stop) {
    Stop-Tendio
    return
}
try {
    Start-Tendio
    if (-not $NoBrowser) { Start-Process $url }
}
catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    # Al abrirlo desde el acceso directo la ventana se cerraria sin dejar leer el error.
    if (-not $NoBrowser) { Read-Host 'Pulsa Enter para cerrar' }
    exit 1
}
