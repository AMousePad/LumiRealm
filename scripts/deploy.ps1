# Builds and copies the runtime files into a Lumiverse data dir. Restart Lumiverse afterwards.
#   ./scripts/deploy.ps1 -Dest "<lumiverse>\data\extensions\lumirealm\repo"
param(
  [string]$Dest = ''
)

$ErrorActionPreference = 'Stop'

$Src = Resolve-Path (Join-Path $PSScriptRoot '..')

if ($Dest -eq '') {
  $destFile = Join-Path $Src '.deploy-dest'
  if ($env:LUMIVERSE_DIR) {
    $Dest = Join-Path $env:LUMIVERSE_DIR 'data\extensions\lumirealm\repo'
  } elseif (Test-Path $destFile) {
    $Dest = (Get-Content $destFile -Raw).Trim()
  } else {
    throw "Pass -Dest <path-to>\data\extensions\lumirealm\repo, set LUMIVERSE_DIR to your Lumiverse checkout, or put the destination path in a .deploy-dest file at the repo root."
  }
}

Push-Location $Src
bun run build
if ($LASTEXITCODE -ne 0) { throw "bun run build failed" }
Pop-Location

$bundle = Join-Path $Src 'dist\backend.js'
$bundleText = Get-Content $bundle -Raw

# Lumiverse refuses to load a backend bundle that matches these patterns, so keep them equal to its own list.
# The quote characters are ASCII escapes because Windows PowerShell 5.1 misparses them literally.
$Q = '[\x22\x27\x60]'
$checks = @(
  @{ label = 'filesystem module access';
     regex = "(?:from\s*$Q(?:node:)?fs(?:\/promises)?$Q|require\s*\(\s*$Q(?:node:)?fs(?:\/promises)?$Q\s*\)|import\s*\(\s*$Q(?:node:)?fs(?:\/promises)?$Q\s*\))" },
  @{ label = 'subprocess module access';
     regex = "(?:from\s*$Q(?:node:)?child_process$Q|require\s*\(\s*$Q(?:node:)?child_process$Q\s*\)|import\s*\(\s*$Q(?:node:)?child_process$Q\s*\))" },
  @{ label = 'direct socket module access';
     regex = "(?:from\s*$Q(?:node:)?(?:net|tls|dgram|http|https)$Q|require\s*\(\s*$Q(?:node:)?(?:net|tls|dgram|http|https)$Q\s*\)|import\s*\(\s*$Q(?:node:)?(?:net|tls|dgram|http|https)$Q\s*\))" },
  @{ label = 'worker or cluster module access';
     regex = "(?:from\s*$Q(?:node:)?(?:worker_threads|cluster)$Q|require\s*\(\s*$Q(?:node:)?(?:worker_threads|cluster)$Q\s*\)|import\s*\(\s*$Q(?:node:)?(?:worker_threads|cluster)$Q\s*\))" },
  @{ label = 'direct SQLite module access';
     regex = "(?:from\s*$Q(?:bun:sqlite|node:sqlite)$Q|require\s*\(\s*$Q(?:bun:sqlite|node:sqlite)$Q\s*\)|import\s*\(\s*$Q(?:bun:sqlite|node:sqlite)$Q\s*\))" },
  @{ label = 'dangerous Bun system API usage';
     regex = '\bBun\.(?:file|write|spawn|spawnSync|serve|connect|listen)\b' },
  @{ label = 'dangerous process API usage';
     regex = '\bprocess\.(?:env|exit|kill|chdir|dlopen)\b' },
  @{ label = 'direct eval() call (sandbox blocks at runtime)';
     regex = '(?<![A-Za-z0-9_$.])eval\s*\(' },
  @{ label = 'Function constructor call (sandbox blocks at runtime)';
     regex = '(?<![A-Za-z0-9_$.])Function\s*\(' },
  @{ label = 'AsyncFunction identifier (dynamic-exec via .constructor)';
     regex = '\bAsyncFunction\b' },
  @{ label = 'GeneratorFunction identifier (dynamic-exec via .constructor)';
     regex = '\bGeneratorFunction\b' },
  @{ label = 'bracket constructor access (dynamic-exec)';
     regex = "\[\s*$Q\s*constructor\s*$Q\s*\]" },
  @{ label = '.constructor.constructor chain (dynamic-exec)';
     regex = '\.\s*constructor\s*\.\s*constructor\b' },
  @{ label = '.constructor string-compile call (dynamic-exec)';
     regex = "\.\s*constructor\s*\(\s*$Q[\s\S]{0,400}?$Q\s*\)" }
)
$runnerBundle = Join-Path $Src 'dist\regex-runner.js'
$scanTargets = @(
  @{ name = 'dist\backend.js';       text = $bundleText }
)
if (Test-Path $runnerBundle) {
  $scanTargets += @{ name = 'dist\regex-runner.js'; text = (Get-Content $runnerBundle -Raw) }
}
$failed = $false
foreach ($t in $scanTargets) {
  foreach ($c in $checks) {
    $m = [regex]::Matches($t.text, $c.regex)
    if ($m.Count -gt 0) {
      $first = $m[0]
      $startIdx = [Math]::Max(0, $first.Index - 60)
      $endIdx = [Math]::Min($t.text.Length, $first.Index + $first.Length + 60)
      $preview = ($t.text.Substring($startIdx, $endIdx - $startIdx)) -replace "`r?`n", ' '
      Write-Host "STATIC SAFETY CHECK FAIL: $($t.name) $($c.label) -- hits=$($m.Count) first context: ...$preview..."
      $failed = $true
    }
  }
}
if ($failed) {
  throw "Lumi's detectDangerousBackendCapabilities (commit 5195652) would block this bundle. Fix the source before deploying."
}
Write-Host "Static safety check passed ($($checks.Count) patterns clean across $($scanTargets.Count) bundle(s))"

$destDist = Join-Path $Dest 'dist'
if (Test-Path $destDist) { Remove-Item -Recurse -Force $destDist }
New-Item -ItemType Directory -Force -Path $destDist | Out-Null

Copy-Item -Force (Join-Path $Src 'dist\backend.js')  (Join-Path $destDist 'backend.js')
if (Test-Path $runnerBundle) { Copy-Item -Force $runnerBundle (Join-Path $destDist 'regex-runner.js') }
Copy-Item -Force (Join-Path $Src 'dist\frontend.js') (Join-Path $destDist 'frontend.js')

Copy-Item -Force (Join-Path $Src 'spindle.json') (Join-Path $Dest 'spindle.json')

Write-Host "Wrote to $Dest."
Write-Host "Backend:  $((Get-Item (Join-Path $destDist 'backend.js')).Length) bytes"
if (Test-Path (Join-Path $destDist 'regex-runner.js')) { Write-Host "Runner:   $((Get-Item (Join-Path $destDist 'regex-runner.js')).Length) bytes" }
Write-Host "Frontend: $((Get-Item (Join-Path $destDist 'frontend.js')).Length) bytes"
Write-Host ""
Write-Host "Next: restart Lumiverse so the extension is re-enabled against the fresh dist/."
