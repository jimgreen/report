param(
    [string]$BindHost = "",
    [Nullable[int]]$Port = $null,
    [string]$Workspace = "",
    [string]$Runtime = "",
    [string]$Scene = "",
    [switch]$Reload,
    [string]$PythonExe = "",
    [switch]$Foreground
)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

# 优先使用 Python 3.11，避免不同大版本环境混用
$pyCmd = $null
$pyPrefix = @()
if ($PythonExe) {
    $pyCmd = $PythonExe
} elseif (Test-Path "D:\Python\Python311\python.exe") {
    $pyCmd = "D:\Python\Python311\python.exe"
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    $pyCmd = "py"
    $pyPrefix = @("-3.11")
} else {
    $pyCmd = "python"
}

$argsList = @((Join-Path $PSScriptRoot "run.py"))
if ($BindHost) {
    $argsList += @("--host", $BindHost)
}
if ($null -ne $Port) {
    $argsList += @("--port", "$Port")
}
if ($Workspace) {
    $argsList += @("--workspace", $Workspace)
}
if ($Runtime) {
    $argsList += @("--runtime", $Runtime)
}
if ($Scene) {
    $argsList += @("--scene", $Scene)
}
if ($Reload) {
    $argsList += "--reload"
}

if ($Foreground) {
    $argsList += "--foreground"
    Write-Host "前台调试模式启动 Report Web 服务 ($pyCmd $($pyPrefix -join ' '))..." -ForegroundColor Cyan
} else {
    $argsList += "--daemon"
    Write-Host "后台脱离模式启动 Report Web 服务 ($pyCmd $($pyPrefix -join ' '))..." -ForegroundColor Cyan
}

& $pyCmd @pyPrefix @argsList
exit $LASTEXITCODE
