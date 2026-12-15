$ErrorActionPreference = 'Stop'
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) {
    [Console]::Error.WriteLine('Install Node.js 22.4+ x64 from https://nodejs.org/')
    exit 20
}
& $node.Source (Join-Path $PSScriptRoot 'cli.mjs') @args
exit $LASTEXITCODE
