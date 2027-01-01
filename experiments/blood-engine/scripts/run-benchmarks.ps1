<#
.SYNOPSIS
    Compares the engine with IronCalc, HyperFormula and .xlsx libraries on the same workload.
.DESCRIPTION
    Builds the benchmark, the daemon and the CLI, then runs every program one after the other and
    writes engine_xlsx_results.json and results.md to the scratch folder. The programs for the other
    libraries live there, too: rust/ (Cargo), bun/ (package.json) and py/ (a venv with openpyxl and
    xlsxwriter, and run.py). They are not part of this repository.
    out/ps_engine.wasm is used as it is, as building it needs an LLVM with the wasm32 backend.
.EXAMPLE
    .\run-benchmarks.ps1
    .\run-benchmarks.ps1 -SkipBuild -Groups report
#>
[CmdletBinding()]
param(
    [string]$ScratchDir = 'E:\scratch\peculiar-sheets\2027-01-01-benchmarks',
    [string]$BloodExe = "$env:LOCALAPPDATA\Programs\Blood\bin\blood.exe",
    [ValidateSet('fixture', 'engines', 'files', 'memory', 'report')]
    [string[]]$Groups = @('fixture', 'engines', 'files', 'memory', 'report'),
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$EngineRoot = Split-Path -Parent $PSScriptRoot
$Runner = Join-Path $ScratchDir 'py\run.py'
if (-not (Test-Path $Runner)) { throw "No benchmark programs in $ScratchDir" }

if (-not $SkipBuild) {
    New-Item -ItemType Directory -Force (Join-Path $EngineRoot 'bench\out'), (Join-Path $ScratchDir 'bin') | Out-Null
    Push-Location $EngineRoot
    try {
        & $BloodExe build bench.main --release -o bench/out/ps_bench.exe
        if ($LASTEXITCODE -ne 0) { throw 'bench build failed' }
        & $BloodExe build server.main --release -o (Join-Path $ScratchDir 'bin\ps_server.exe')
        if ($LASTEXITCODE -ne 0) { throw 'server build failed' }
        & $BloodExe build cli.main --release -o (Join-Path $ScratchDir 'bin\ps_cli.exe')
        if ($LASTEXITCODE -ne 0) { throw 'cli build failed' }
    } finally {
        Pop-Location
    }
    # The CPU level that Blood builds for by default
    $env:RUSTFLAGS = '-C target-cpu=x86-64-v3'
    cargo build --release --manifest-path (Join-Path $ScratchDir 'rust\Cargo.toml')
    if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }
}

$env:PS_REPO = Split-Path -Parent (Split-Path -Parent $EngineRoot)
$env:PYTHONIOENCODING = 'utf-8'
& (Join-Path $ScratchDir 'py\venv\Scripts\python.exe') $Runner @Groups
exit $LASTEXITCODE
