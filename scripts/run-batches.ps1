<#
.SYNOPSIS
  Windows launcher for the unattended batch runner (scripts/run-batches.sh).

.DESCRIPTION
  Runs scripts/run-batches.sh under Git Bash (one fresh headless Claude session per batch,
  see docs/AUTO_BATCH_SETUP.md), keeps the PC from sleeping while it runs (the request is
  released automatically when this script exits) and writes the console output to
  docs/auto-run.console.log. Every argument is passed through to run-batches.sh.

  The runner's own progress log is docs/auto-run.log; anything that needs a person is in
  docs/HANDOFF.md; docs/auto-run.pid holds "<this script's pid> <bash pid>" while it runs.

.EXAMPLE
  # Detached (keeps running after the terminal closes):
  Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/run-batches.ps1','--max-batches','14'

.EXAMPLE
  # Foreground:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-batches.ps1 --max-batches 14

.EXAMPLE
  # Stop a detached run:
  $ids = (Get-Content docs/auto-run.pid) -split ' '; Stop-Process -Id $ids -Force
#>
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$RunnerArgs)

$ErrorActionPreference = 'Stop'
$repo = (git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
Set-Location $repo

$bash = @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe") |
  Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $bash) { $bash = (Get-Command bash -ErrorAction SilentlyContinue).Source }
if (-not $bash) { throw 'Git Bash (bash.exe) not found. Install Git for Windows.' }

$pidFile = Join-Path $repo 'docs/auto-run.pid'
if (Test-Path $pidFile) {
  $old = (Get-Content $pidFile) -split ' ' | Where-Object { $_ }
  if ($old | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }) {
    throw "A batch run is already active (docs/auto-run.pid: $($old -join ' ')). Stop it first."
  }
}

Add-Type -Namespace Ffx -Name Power -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern uint SetThreadExecutionState(uint esFlags);
'@
$ES_CONTINUOUS = [uint32]'0x80000000'
$ES_SYSTEM_REQUIRED = [uint32]1
[void][Ffx.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)

$console = Join-Path $repo 'docs/auto-run.console.log'
$consoleErr = Join-Path $repo 'docs/auto-run.console.err.log'
try {
  $argList = @('scripts/run-batches.sh') + $RunnerArgs
  $p = Start-Process -FilePath $bash -ArgumentList $argList -NoNewWindow -PassThru `
    -RedirectStandardOutput $console -RedirectStandardError $consoleErr
  "$PID $($p.Id)" | Set-Content -Encoding ascii $pidFile
  $p.WaitForExit()
  exit $p.ExitCode
}
finally {
  [void][Ffx.Power]::SetThreadExecutionState($ES_CONTINUOUS)
  Remove-Item $pidFile -ErrorAction SilentlyContinue
}
