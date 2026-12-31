# Blood 0.0.28 refuses `..` members, out-of-workspace path deps and junctions, so the
# desktop workspace needs a real copy of ../engine. The copy is generated and gitignored.
$ErrorActionPreference = "Stop"
$src = Join-Path $PSScriptRoot "..\engine"
$dst = Join-Path $PSScriptRoot "engine"
if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
New-Item -ItemType Directory "$dst\src" | Out-Null
Copy-Item "$src\package.blood" $dst
Get-ChildItem "$src\src\*.blood" | Where-Object Name -NotLike "*_tests.blood" | Copy-Item -Destination "$dst\src"
