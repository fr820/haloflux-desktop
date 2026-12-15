# Read-only OS facts. Based on Ryder191/haloflux, PolyForm Noncommercial 1.0.0.
# Keep PowerShell 5.1-compatible ASCII on disk. Never return process command lines.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$issues = [Collections.Generic.List[string]]::new()
function Add-QueryFailure([string]$Stage, $Failure) {
    $denied = $Failure.CategoryInfo.Category -in @('PermissionDenied','SecurityError','AuthenticationError') -or
        $Failure.Exception -is [UnauthorizedAccessException] -or $Failure.Exception.StatusCode -eq 'AccessDenied' -or
        $Failure.Exception.HResult -in @(-2147024891,-2147217405) -or $Failure.FullyQualifiedErrorId -match 'AccessDenied|0x80041003|0x80070005'
    if ($denied) { $issues.Add('ACCESS_DENIED_' + $Stage) } else { $issues.Add('QUERY_FAILED_' + $Stage) }
}

$packages = @()
$processes = @()
$listeners = @()
$daemons = @()
$signatures = @{}
$protected = '^[A-Z]:\\(?:Program Files\\)?WindowsApps\\OpenAI\.Codex_\d+(?:\.\d+){3}_x64__2p2nqsd0c76g0\\app\\ChatGPT\.exe$'
try {
    $packages = @(Get-AppxPackage -Name OpenAI.Codex | ForEach-Object {
        $exe = [IO.Path]::Combine([string]$_.InstallLocation, 'app\ChatGPT.exe')
        [pscustomobject]@{
            family = [string]$_.PackageFamilyName; fullName = [string]$_.PackageFullName
            architecture = [string]$_.Architecture; publisher = [string]$_.Publisher
            signatureKind = [string]$_.SignatureKind; status = [string]$_.Status
            storeVersion = [string]$_.Version; executable = $(if ($exe -match $protected) { $exe })
        }
    })
} catch { Add-QueryFailure 'APPX' $_ }
try {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 9222 | ForEach-Object {
        [pscustomobject]@{ pid = [int]$_.OwningProcess; address = [string]$_.LocalAddress }
    })
} catch {
    if ($_.FullyQualifiedErrorId -notlike 'CmdletizationQuery_NotFound*') { Add-QueryFailure 'LISTENER' $_ }
}
try {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $processes = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" -Property ProcessId,ExecutablePath,CreationDate,SessionId | ForEach-Object {
        if (!$_.ExecutablePath) { $issues.Add('ACCESS_DENIED_PROCESS_PATH') }
        [pscustomobject]@{
            pid = [int]$_.ProcessId
            sameSession = $_.SessionId -eq $session
            created = $_.CreationDate.ToUniversalTime().Ticks.ToString()
            executable = $(if ($_.ExecutablePath -match $protected) { $_.ExecutablePath })
        }
    })
} catch { Add-QueryFailure 'PROCESS' $_ }
foreach ($exe in @($packages + $processes | ForEach-Object { $_.executable } | Where-Object { $_ } | Sort-Object -Unique)) {
    try {
        # Node launched from pwsh can forward an incompatible module search path to 5.1.
        Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
        $signature = Get-AuthenticodeSignature -LiteralPath $exe
        $signatures[$exe] = @{ status = [string]$signature.Status; publisher = [string]$signature.SignerCertificate.Subject }
    } catch { Add-QueryFailure 'SIGNATURE' $_ }
}
try {
    # WMI filters the legacy CLI invocation. Do not return arguments or paths.
    $filter = "Name='node.exe' AND CommandLine LIKE '%cli.mjs%[_]serve%--port%9222%'"
    $daemons = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId |
        ForEach-Object { [int]$_.ProcessId })
} catch { Add-QueryFailure 'DAEMON' $_ }
[pscustomobject]@{
    hostVersion = $PSVersionTable.PSVersion.ToString()
    packages = $packages; processes = $processes; listeners = $listeners
    daemons = $daemons; signatures = $signatures; issues = @($issues)
} | ConvertTo-Json -Compress -Depth 5
