$ErrorActionPreference='Stop'
$workspaceRoot=Resolve-Path (Join-Path $PSScriptRoot '../..')
Push-Location $workspaceRoot
try{node scripts/dev.mjs}finally{Pop-Location}
