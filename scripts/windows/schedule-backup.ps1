# Programa el respaldo diario en el Programador de tareas de Windows.
#
#   .\scripts\windows\schedule-backup.ps1                            # todos los dias a las 20:00
#   .\scripts\windows\schedule-backup.ps1 -At 13:30 -CopyTo E:\tendio
#   .\scripts\windows\schedule-backup.ps1 -Remove                    # deja de respaldar solo
#
# -CopyTo guarda BACKUP_COPY_DIR en .env: conviene una carpeta fuera de este disco.
param(
    [string]$At = '20:00',
    [string]$CopyTo,
    [switch]$Remove,
    [string]$TaskName = 'Tendio - respaldo diario'
)
$ErrorActionPreference = 'Stop'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "Se quito la tarea '$TaskName'."
    return
}

$backend = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$node = (Get-Command node).Source

if ($CopyTo) {
    $envFile = Join-Path $backend '.env'
    if (-not (Test-Path $envFile)) { throw "No existe $envFile" }
    # ReadAllLines/WriteAllLines usan UTF-8 sin BOM en cualquier version de PowerShell.
    $lines = @([IO.File]::ReadAllLines($envFile) | Where-Object { $_ -notmatch '^\s*BACKUP_COPY_DIR=' })
    # Comillas simples: dotenv no interpreta las barras invertidas de la ruta.
    $lines += "BACKUP_COPY_DIR='$CopyTo'"
    [IO.File]::WriteAllLines($envFile, [string[]]$lines)
}

$action = New-ScheduledTaskAction -Execute $node -Argument 'scripts\db\db-tools.js backup' -WorkingDirectory $backend
$trigger = New-ScheduledTaskTrigger -Daily -At $At
# Si el equipo estaba apagado a esa hora, se ejecuta al volver a encenderlo.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Output "Respaldo diario programado a las $At. Resultado de cada dia: backups\backup.log"
