<#
.SYNOPSIS
    Packages Blood Sheets (Desktop GUI + Agent CLI/MCP + Core Daemon + Sample Workbook)
    into a single portable Windows x64 zip download.
#>
[CmdletBinding()]
param(
    [switch]$SkipBuild,
    [string]$Version = "0.1.0",
    [string]$BloodExe = "$env:LOCALAPPDATA\Programs\Blood\bin\blood.exe"
)

$ErrorActionPreference = 'Stop'
$EngineRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DistDir = Join-Path $EngineRoot 'dist'
$BundleName = "BloodSheets-windows-x64"
$StageDir = Join-Path $DistDir $BundleName
$ZipPath = Join-Path $DistDir "$BundleName.zip"
$ShaPath = "$ZipPath.sha256"

if (-not $SkipBuild) {
    if (-not (Test-Path $BloodExe)) {
        $found = Get-Command blood -ErrorAction SilentlyContinue
        if ($found) { $BloodExe = $found.Source } else { throw "blood.exe not found at $BloodExe" }
    }
    Push-Location $EngineRoot
    try {
        Write-Host "[1/4] Building release binaries..."
        & $BloodExe build server.main --release -o server/out/ps_server.exe
        if ($LASTEXITCODE -ne 0) { throw "server build failed" }
        & $BloodExe build cli.main --release -o cli/out/ps_cli.exe
        if ($LASTEXITCODE -ne 0) { throw "cli build failed" }
        & $BloodExe build desktop.main --release -o desktop/out/ps_desktop.exe
        if ($LASTEXITCODE -ne 0) { throw "desktop build failed" }
    } finally {
        Pop-Location
    }
}

Write-Host "[2/4] Staging $StageDir..."
if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

Copy-Item (Join-Path $EngineRoot 'desktop\out\ps_desktop.exe') (Join-Path $StageDir 'BloodSheets.exe')
Copy-Item (Join-Path $EngineRoot 'cli\out\ps_cli.exe')         (Join-Path $StageDir 'ps_cli.exe')
Copy-Item (Join-Path $EngineRoot 'server\out\ps_server.exe')   (Join-Path $StageDir 'ps_server.exe')

# Write README.md
$readme = @'
# Blood Sheets (Windows x64 Portable)

A native Windows spreadsheet app, local core daemon, and AI agent CLI/MCP server — written in pure Blood with zero Electron or webview overhead.

## What's Inside
- **`BloodSheets.exe`** — Native D3D12 desktop spreadsheet app (double-click to open, or pass any `.xlsx`, `.pswb`, or `.csv` file).
- **`ps_cli.exe`** — Fast agent & terminal CLI (29 commands + `ps_cli.exe mcp` stdio MCP bridge).
- **`ps_server.exe`** — Local `127.0.0.1` core daemon auto-started on demand by `BloodSheets.exe` and `ps_cli.exe`. Keep it in the same folder.
- **`sample-dashboard.xlsx`** — Ready-to-open showcase workbook (banded table, structured formulas, live `SPARKLINE`s, AutoFilter, Data Bars, Color Scale, Data Validation, comments, hyperlinks, Column & Pie charts, and dynamic array summary).
- **`install.ps1`** — Optional helper to add this folder to your user `PATH` and print ready-to-paste MCP config.

## Quick Start
1. **Desktop:** Double-click `BloodSheets.exe` (or run `.\BloodSheets.exe sample-dashboard.xlsx`).
2. **Drive it live from a terminal:**
   ```powershell
   .\ps_cli.exe inspect
   .\ps_cli.exe read Data!A1:F8
   .\ps_cli.exe set B2=150000
   .\ps_cli.exe eval '=SUM(Sales[Q4])'
   .\ps_cli.exe audit --strict
   ```
   Edits made by `ps_cli.exe` or an MCP agent appear live in the open `BloodSheets.exe` window and share the same `Ctrl+Z` undo stack.

## Connect an AI Agent (MCP)
Run `.\install.ps1` or register `ps_cli.exe mcp` directly:
```powershell
claude mcp add sheets -- "C:\path\to\BloodSheets-windows-x64\ps_cli.exe" mcp
```
Generic MCP JSON config (Cursor, Windsurf, Codex, OpenCode, etc.):
```json
{
  "mcpServers": {
    "sheets": {
      "command": "C:\\path\\to\\BloodSheets-windows-x64\\ps_cli.exe",
      "args": ["mcp"]
    }
  }
}
```

## Key Desktop Shortcuts
- `Ctrl+O` / `Ctrl+S` / `Ctrl+Shift+S`: Open / Save (`.xlsx` default) / Save As
- `Ctrl+Z` / `Ctrl+Y`: Undo / Redo (shared with live CLI/MCP edits)
- `Ctrl+B` / `Ctrl+I` / `Ctrl+U`: Bold / Italic / Underline
- `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+D`: Copy / Cut / Paste / Fill Down
- `Ctrl+F` / `Ctrl+Shift+L` / `Ctrl+K` / `Shift+F2`: Find / Toggle Filter / Link / Note
- `F2` / `Alt+Down`: Edit cell / Open filter or validation dropdown

## Requirements
- Windows 10 or Windows 11 (x64) with Direct3D 12
- Microsoft Visual C++ 2015-2022 Redistributable (x64) (`vcruntime140.dll`, already installed on most systems)
'@
Set-Content -Path (Join-Path $StageDir 'README.md') -Value $readme -Encoding UTF8

# Write install.ps1 helper
$installScript = @'
<#
.SYNOPSIS
    Adds this Blood Sheets folder to your user PATH and prints ready-to-use MCP configuration.
#>
[CmdletBinding()]
param(
    [switch]$AddToPath,
    [switch]$DesktopShortcut
)

$ErrorActionPreference = 'Stop'
$Dir = $PSScriptRoot
$CliExe = Join-Path $Dir 'ps_cli.exe'
$AppExe = Join-Path $Dir 'BloodSheets.exe'

if ($AddToPath) {
    $current = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @()
    if ($current) { $parts = $current -split ';' | Where-Object { $_ -ne '' } }
    if ($parts -notcontains $Dir) {
        $next = ($parts + $Dir) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $next, 'User')
        Write-Host "Added to User PATH: $Dir" -ForegroundColor Green
        Write-Host "Restart your terminal to use 'ps_cli' and 'BloodSheets' from anywhere."
    } else {
        Write-Host "Already in User PATH: $Dir" -ForegroundColor Yellow
    }
}

if ($DesktopShortcut) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnkPath = Join-Path $desktop 'Blood Sheets.lnk'
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnkPath)
    $sc.TargetPath = $AppExe
    $sc.WorkingDirectory = $Dir
    $sc.Description = 'Blood Sheets'
    $sc.Save()
    Write-Host "Created Desktop shortcut: $lnkPath" -ForegroundColor Green
}

$escaped = $CliExe.Replace('\', '\\')
Write-Host ""
Write-Host "=== Claude Code MCP ===" -ForegroundColor Cyan
Write-Host "claude mcp add sheets -- `"$CliExe`" mcp"
Write-Host ""
Write-Host "=== Generic MCP JSON ===" -ForegroundColor Cyan
Write-Host @"
{
  "mcpServers": {
    "sheets": {
      "command": "$escaped",
      "args": ["mcp"]
    }
  }
}
"@
if (-not $AddToPath -and -not $DesktopShortcut) {
    Write-Host ""
    Write-Host "Tip: run '.\install.ps1 -AddToPath -DesktopShortcut' to add PATH + Desktop shortcut." -ForegroundColor DarkGray
}
'@
Set-Content -Path (Join-Path $StageDir 'install.ps1') -Value $installScript -Encoding UTF8

# Generate sample-dashboard.xlsx using the staged ps_cli.exe + ps_server.exe
Write-Host "[3/4] Generating sample-dashboard.xlsx via staged binaries..."
$TempState = Join-Path ([System.IO.Path]::GetTempPath()) ("blood-sheets-pkg-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempState | Out-Null
$SamplePath = Join-Path $StageDir 'sample-dashboard.xlsx'
$StagedCli = Join-Path $StageDir 'ps_cli.exe'
try {
    $openJson = & $StagedCli --state-dir $TempState --json open --blank
    if ($LASTEXITCODE -ne 0) { throw "open --blank failed: $openJson" }
    $docId = ($openJson | ConvertFrom-Json).doc.doc_id

    $patchObj = @{
        actor = "packager"
        summary = "Build sample dashboard"
        ops = @(
            @{ op = "rename_sheet"; sheet = "Sheet1"; new_name = "Dashboard" },
            @{ op = "set_table"; sheet = "Dashboard"; start = "A1"; rows = @(
                @("Region", "Q1", "Q2", "Q3", "Q4", "Trend", "Status"),
                @("North",   124000, 138500, 131200, 162400, "=SPARKLINE(B2:E2)", "Active"),
                @("South",    98200,  91400, 104800, 117300, '=SPARKLINE(B3:E3,"column")', "Active"),
                @("East",    143600, 151900, 149300, 171800, "=SPARKLINE(B4:E4)", "Active"),
                @("West",     87400,  95600, 112700, 128900, '=SPARKLINE(B5:E5,"column")', "Review"),
                @("Central",  65300,  72100,  68900,  83500, "=SPARKLINE(B6:E6)", "Active"),
                @("Total",   "=SUM(Sales[Q1])", "=SUM(Sales[Q2])", "=SUM(Sales[Q3])", "=SUM(Sales[Q4])", "", "")
            )},
            @{ op = "add_table"; sheet = "Dashboard"; table_name = "Sales"; range = "A1:G7"; header_row = $true; total_row = $true; banded_rows = $true },
            @{ op = "set_format"; sheet = "Dashboard"; range = "B2:E7"; num_fmt = "currency" },
            @{ op = "set_format"; sheet = "Dashboard"; range = "A1:G1"; bold = $true },
            @{ op = "set_format"; sheet = "Dashboard"; range = "A7:G7"; bold = $true },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "A"; width = 96.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "B"; width = 104.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "C"; width = 104.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "D"; width = 104.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "E"; width = 104.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "F"; width = 104.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "G"; width = 82.0 },
            @{ op = "set_col_width"; sheet = "Dashboard"; col = "H"; width = 24.0 },
            @{ op = "set_freeze"; sheet = "Dashboard"; rows = 1; cols = 1 },
            @{ op = "add_cond_format"; sheet = "Dashboard"; range = "E2:E6"; rule_kind = "data_bar"; bar_rgb = "#2563EB" },
            @{ op = "add_cond_format"; sheet = "Dashboard"; range = "B2:B6"; rule_kind = "color_scale3"; min_rgb = "#EF4444"; mid_rgb = "#F59E0B"; max_rgb = "#10B981" },
            @{ op = "set_validation"; sheet = "Dashboard"; range = "G2:G6"; validation_kind = "list"; items = @("Active", "Review", "Closed"); show_dropdown = $true },
            @{ op = "set_comment"; sheet = "Dashboard"; cell = "E4"; author = "Blood Sheets"; text = "Top Q4 region (+15% vs Q3). Try editing Q1-Q4 values to watch sparklines and charts update live!" },
            @{ op = "set_cell"; sheet = "Dashboard"; cell = "A9"; value = "Top Regions (Dynamic Array)" },
            @{ op = "merge_cells"; sheet = "Dashboard"; range = "A9:C9" },
            @{ op = "set_format"; sheet = "Dashboard"; range = "A9:C9"; bold = $true; fill_rgb = "#1E3A5F"; text_rgb = "#FFFFFF" },
            @{ op = "set_cell"; sheet = "Dashboard"; cell = "A10"; value = "=SORT(FILTER(A2:E6,E2:E6>120000),5,-1)" },
            @{ op = "set_format"; sheet = "Dashboard"; range = "B10:E14"; num_fmt = "currency" },
            @{ op = "add_chart"; sheet = "Dashboard"; chart_kind = "column"; title = "Quarterly Revenue by Region"; categories_ref = "Dashboard!A2:A6"; anchor_col = "I"; anchor_row = 0; width_px = 450.0; height_px = 260.0; series = @(
                @{ name = "Dashboard!B1"; values_ref = "Dashboard!B2:B6" },
                @{ name = "Dashboard!C1"; values_ref = "Dashboard!C2:C6" },
                @{ name = "Dashboard!D1"; values_ref = "Dashboard!D2:D6" },
                @{ name = "Dashboard!E1"; values_ref = "Dashboard!E2:E6" }
            )},
            @{ op = "add_chart"; sheet = "Dashboard"; chart_kind = "pie"; title = "Q4 Revenue Share"; categories_ref = "Dashboard!A2:A6"; anchor_col = "I"; anchor_row = 10; width_px = 450.0; height_px = 250.0; series = @(
                @{ name = "Q4"; values_ref = "Dashboard!E2:E6" }
            )}
        )
    } | ConvertTo-Json -Depth 10

    $patchFile = Join-Path $TempState 'sample-patch.json'
    [System.IO.File]::WriteAllText($patchFile, $patchObj, [System.Text.UTF8Encoding]::new($false))
    $patchOut = & $StagedCli --state-dir $TempState patch $docId --file $patchFile
    if ($LASTEXITCODE -ne 0) { throw "patch failed: $patchOut" }
    $auditOut = & $StagedCli --state-dir $TempState audit $docId --strict
    if ($LASTEXITCODE -ne 0) { throw "sample audit failed: $auditOut" }
    $saveOut = & $StagedCli --state-dir $TempState save $docId $SamplePath
    if ($LASTEXITCODE -ne 0) { throw "save failed: $saveOut" }
    & $StagedCli --state-dir $TempState server stop --force | Out-Null
} finally {
    if (Test-Path $TempState) { Remove-Item -Recurse -Force $TempState -ErrorAction SilentlyContinue }
}

Write-Host "[4/4] Creating $ZipPath..."
if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $StageDir,
    $ZipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $true
)

$hash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -Path $ShaPath -Value "$hash  $BundleName.zip" -Encoding ASCII

$zipSize = (Get-Item $ZipPath).Length
Write-Host ""
Write-Host "Packaged successfully!" -ForegroundColor Green
Write-Host ("  Archive : {0} ({1:N2} MB)" -f $ZipPath, ($zipSize / 1MB))
Write-Host ("  SHA-256 : {0}" -f $hash)
Write-Host "  Contents:"
Get-ChildItem $StageDir | ForEach-Object {
    Write-Host ("    - {0,-24} {1,10:N0} bytes" -f $_.Name, $_.Length)
}
