$ErrorActionPreference='Stop'
$workspaceRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\')
$statePath=Join-Path $workspaceRoot 'artifacts/runtime/pids.json'
if(!(Test-Path -LiteralPath $statePath)){exit 0}
$runtimeState=Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
if([IO.Path]::GetFullPath($runtimeState.root).TrimEnd('\') -ne $workspaceRoot){throw 'Unexpected runtime workspace'}
foreach($ownedChild in $runtimeState.children){
 $runningChild=Get-CimInstance Win32_Process -Filter "ProcessId=$($ownedChild.pid)" -ErrorAction SilentlyContinue
 if($runningChild -and $runningChild.CommandLine.Contains($workspaceRoot)){Stop-Process -Id $ownedChild.pid -Force}
}
