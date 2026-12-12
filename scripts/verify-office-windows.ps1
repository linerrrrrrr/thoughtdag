#Requires -Version 5.1
<#
.SYNOPSIS
Collect offline Windows evidence before and after a manual ThoughtDAG installation.
.DESCRIPTION
Run in a non-elevated Windows PowerShell window with networking disconnected.
Use an independently obtained installer digest and absolute local paths. Run
preflight before installing, then installed before the first launch. Repeat
installed after manually testing and closing the app. Each optional ReportPath
must be a new file. No installer, application, or external command is launched.
Use -Native for the Windows x64 native evaluation build. Omit it for the
embedded WASM comparison build. -RequireServerBundle additionally requires
the optional offline amd64 extension in a native build. If bundled, it is
always checked. No server or container is started.

Exit 0 means only the selected automated checks passed. Exit 1 indicates failed
or incomplete checks. Exit 2 indicates a migration-only run without other
failures. No outcome certifies the manual tests or approves a release.
.EXAMPLE
.\verify-office-windows.ps1 -Mode preflight -Installer $setup -InstallerSha256 $hash -ReportPath $before
.EXAMPLE
.\verify-office-windows.ps1 -Mode installed -Installer $setup -InstallerSha256 $hash -InstallDirectory $install -ReportPath $after
.EXAMPLE
.\verify-office-windows.ps1 -Native -RequireServerBundle -Mode installed -Installer $setup -InstallerSha256 $hash -InstallDirectory $install
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('preflight', 'installed')][string]$Mode,
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$InstallerSha256,
    [Alias('InstallDir')][string]$InstallDirectory,
    [string]$ReportPath,
    [switch]$Migration,
    [switch]$Native,
    [switch]$RequireServerBundle
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# These pins mirror runtime/{native-office,embedded-office,office-image}.mjs.
$catalogDigest = if ($Native) { 'b91c32906ddbf66f3dbff165d6b13b8a4ac8ff0786a8ea9c806d451222f02a38' }
                 else { '5434f8733fc90ecae75cfbb5c31a5c90a1bf75c66a2c114fd770cf11d86f1c2a' }
$serverManifestDigest = 'bff1a9fd46f2b79ada776fd0447c3fccf66cbf44c1996ec9316efa8ac4ee3fd5'
$failures = [System.Collections.Generic.List[string]]::new()
if ($RequireServerBundle -and -not $Native) { $failures.Add('-RequireServerBundle requires -Native') }
$legacy = [System.Collections.Generic.List[string]]::new()
$report = [ordered]@{
    startedUtc = [DateTime]::UtcNow.ToString('o')
    mode = $Mode
    target = $(if ($Native) { 'native-evaluation' } else { 'wasm-evaluation' })
    requireServerBundle = [bool]$RequireServerBundle
    migrationOnly = [bool]$Migration
    releaseAccepted = $false
    manualChecks = [ordered]@{
        status = 'not_verified'
        required = @(
            'Confirm a fresh machine and install without elevation or network access'
            'Keep the network disconnected throughout all tests, including the first launch'
            'Create, open, read and edit a DOCX with Chinese IME, formulas, pictures and tables'
            'Check styles, pagination, headers, footers, comments, revisions and section management'
            'Check highlights, citations, selection questions and extracted context'
            'Save, exit fully, reopen and compare the DOCX and its history'
            'Interrupt an unsaved edit after a draft checkpoint and verify recovery and conflict handling'
        )
    }
    environment = [ordered]@{ powerShell = $PSVersionTable.PSVersion.ToString() }
    installer = [ordered]@{ expectedSha256 = $InstallerSha256.ToLowerInvariant() }
    installed = $null
    failures = $failures
}
if ($Native) {
    $report.manualChecks.required += @(
        'Create and import DOCX, XLSX and PPTX without provisioning any optional service'
        'Edit XLSX sheets, formulas, cached results, formatting and charts and verify after reopening'
        'Edit PPTX slides, text, pictures, charts and notes and verify after reopening'
        'Check concurrent sessions, shared files, reader transitions and quoted selections'
        'Test cancel, discard, write failure, retry, explicit save, export and crash recovery in each format'
        'Verify that app startup and document use do not install or start any external service'
    )
}

function Resolve-LocalDiskPath([string]$Value) {
    if ($Value -notmatch '^[A-Za-z]:[\\/]' -or $Value.Substring(2).Contains(':')) {
        throw "Expected an absolute local path: $Value"
    }
    $full = [System.IO.Path]::GetFullPath($Value)
    $drive = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($full))
    if ($drive.DriveType -notin 'Fixed', 'Removable', 'CDRom', 'Ram') {
        throw "Expected local media: $Value"
    }
    # Do not read a catalog/report through a junction before the recursive scan.
    $cursor = $drive.RootDirectory.FullName
    foreach ($component in $full.Substring($cursor.Length).Split('\')) {
        if (-not $component) { continue }
        $cursor = [System.IO.Path]::Combine($cursor, $component)
        if (([System.IO.Directory]::Exists($cursor) -or [System.IO.File]::Exists($cursor)) -and
            ([System.IO.File]::GetAttributes($cursor) -band [System.IO.FileAttributes]::ReparsePoint)) {
            throw "Unexpected reparse point: $cursor"
        }
    }
    return $full
}

function Get-LocalDigest([string]$File) {
    $hash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
    if (-not $hash) { throw "Cannot read $File" }
    return $hash.ToLowerInvariant()
}

function Get-ActiveAdapterCount {
    # Do not contact a network endpoint. Even an adapter without a default
    # gateway may still reach a document service on the same LAN.
    $active = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
        Where-Object {
            $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' -and
            $_.GetIPProperties().UnicastAddresses.Count -gt 0
        })
    return $active.Count
}

function Find-ExternalComponents {
    $commands = @('node.exe', 'docker.exe', 'dockerd.exe', 'Docker Desktop.exe', 'winword.exe', 'excel.exe', 'powerpnt.exe')
    foreach ($command in $commands) {
        if (Get-Command -Name $command -CommandType Application -ErrorAction SilentlyContinue) { "PATH/$command" }
    }
    foreach ($root in @('HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\SOFTWARE')) {
        $windows = Join-Path $root 'Microsoft\Windows\CurrentVersion'
        foreach ($command in $commands) {
            if (Test-Path -LiteralPath "$windows\App Paths\$command") { "App Paths/$command" }
        }
        if (-not (Test-Path -LiteralPath "$windows\Uninstall")) { continue }
        foreach ($entry in Get-ChildItem -LiteralPath "$windows\Uninstall") {
            $name = $entry.GetValue('DisplayName')
            if ($name -match '^(Node\.js\b|Docker\b|Windows Subsystem for Linux\b|Microsoft Office\b|Microsoft 365 (Apps|Business|Family|Personal)\b|ONLYOFFICE\b)') {
                "Installed/$name"
            }
            if ($Mode -eq 'preflight' -and $name -match '^ThoughtDAG\b') { 'Existing installation/ThoughtDAG' }
        }
    }
    # System32\wsl.exe is also present on Windows images without installed WSL.
    if (Get-AppxPackage -Name 'MicrosoftCorporationII.WindowsSubsystemForLinux') { 'Appx/WSL' }
    $filter = "Name='Microsoft-Windows-Subsystem-Linux' OR Name='VirtualMachinePlatform' OR Name='Microsoft-Hyper-V-All'"
    foreach ($feature in Get-CimInstance -ClassName Win32_OptionalFeature -Filter $filter) {
        if ($feature.InstallState -eq 1) { "Enabled/$($feature.Name)" }
    }
}

function Test-LegacyMarker([System.IO.FileInfo]$File, [byte[]]$Buffer) {
    # ASAR contains uncompressed filenames and scripts. Preserve matches that
    # span read boundaries without loading a whole archive into memory.
    $stream = $File.OpenRead()
    try {
        $tail = ''
        while (($length = $stream.Read($Buffer, 0, $Buffer.Length)) -gt 0) {
            $text = $tail + [System.Text.Encoding]::ASCII.GetString($Buffer, 0, $length)
            if ($text.IndexOf('superdoc', [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
            $tail = $text.Substring([Math]::Max(0, $text.Length - 7))
        }
        return $false
    } finally { $stream.Dispose() }
}

function Test-X64Executable([string]$File) {
    $reader = [System.IO.BinaryReader]::new([System.IO.File]::OpenRead((Resolve-LocalDiskPath $File)))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { return $false }
        $reader.BaseStream.Position = 60
        $reader.BaseStream.Position = $reader.ReadUInt32()
        return ($reader.ReadUInt32() -eq 0x4550 -and $reader.ReadUInt16() -eq 0x8664)
    } finally { $reader.Dispose() }
}

function Get-DesktopRuntime([string]$Archive) {
    # Read only the ASAR header and its package.json member. Searching all
    # scripts for the string would match builds with the runtime disabled.
    $reader = [System.IO.BinaryReader]::new([System.IO.File]::OpenRead((Resolve-LocalDiskPath $Archive)))
    try {
        if ($reader.ReadUInt32() -ne 4) { throw 'Invalid desktop archive' }
        $headerBytes = $reader.ReadUInt32()
        $payloadBytes = $reader.ReadUInt32()
        $jsonBytes = $reader.ReadUInt32()
        if ($headerBytes -ne $payloadBytes + 4 -or $jsonBytes + 8 -gt $headerBytes -or $headerBytes -gt 8MB) {
            throw 'Invalid desktop archive header'
        }
        $header = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($reader.ReadBytes($jsonBytes)))
        $entry = $header.files.'package.json'
        if (-not $entry -or $entry.unpacked -or $entry.offset -notmatch '^\d+$' -or $entry.size -lt 1 -or $entry.size -gt 65536) {
            throw 'Missing or invalid desktop package metadata'
        }
        $offset = 8 + $headerBytes + [long]$entry.offset
        if ($offset + $entry.size -gt $reader.BaseStream.Length) { throw 'Truncated desktop package metadata' }
        $reader.BaseStream.Position = $offset
        $package = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($reader.ReadBytes($entry.size)))
        return $package.documentRuntime
    } finally { $reader.Dispose() }
}

function Test-InstalledPayload([string]$Directory) {
    $base = (Resolve-LocalDiskPath $Directory).TrimEnd('\')
    if ($base.Length -le 3 -or -not [System.IO.Directory]::Exists("$base\resources\payload")) {
        throw 'Specify the installed application directory containing resources\payload'
    }
    $details = [ordered]@{
        directory = $base
        expectedCatalogSha256 = $catalogDigest
        expectedEngineFiles = 0
        verifiedEngineFiles = 0
        scannedFiles = 0
        legacyMarkers = $legacy
        scanMethod = 'Relative paths and case-insensitive uncompressed ASCII markers, including ASAR'
    }
    $report.installed = $details
    $required = @('ThoughtDAG.exe', 'resources\app.asar', 'resources\payload\server.mjs',
            'resources\payload\dist\index.html', 'resources\payload\runtime\embedded-office.mjs',
            'resources\payload\runtime\status-pages\office.html')
    if ($Native) {
        $required += @('resources\payload\runtime\native-office.mjs', 'resources\payload\runtime\onlyoffice-service.mjs',
            'resources\payload\runtime\status-pages\native-office-bridge.js')
        foreach ($relative in @('resources\payload\.env', 'resources\payload\.env.local', 'resources\payload\office\catalog.json')) {
            if ([System.IO.File]::Exists("$base\$relative")) { $failures.Add("Unexpected installed file: $relative") }
        }
        $converter = 'resources\payload\native-office\converter'
        foreach ($relative in @('ThoughtDAG.exe', "$converter\x2t.exe", "$converter\msvcp140.dll",
                "$converter\vcruntime140.dll", "$converter\vcruntime140_1.dll")) {
            try {
                if (-not (Test-X64Executable "$base\$relative")) { $failures.Add("Expected x64 executable: $relative") }
            } catch { $failures.Add("Executable $relative - $($_.Exception.Message)") }
        }
        try {
            $details.documentRuntime = Get-DesktopRuntime "$base\resources\app.asar"
            if ($details.documentRuntime -cne $report.target) { $failures.Add('Desktop runtime is not native-evaluation') }
        } catch { $failures.Add("Desktop runtime: $($_.Exception.Message)") }
    } else { $required += 'resources\payload\runtime\status-pages\office-bridge.js' }
    foreach ($relative in $required) {
        if (-not [System.IO.File]::Exists("$base\$relative")) { $failures.Add("Missing installed file: $relative") }
    }

    $engine = if ($Native) { 'resources\payload\native-office\' } else { 'resources\payload\office\' }
    $catalog = $engine + 'catalog.json'
    $expected = @{}
    try {
        $catalogPath = Resolve-LocalDiskPath "$base\$catalog"
        $details.catalogSha256 = Get-LocalDigest $catalogPath
        if ($details.catalogSha256 -ne $catalogDigest) { throw 'Unexpected document engine catalog digest' }
        $rows = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($catalogPath))
        foreach ($row in $rows) {
            $expected.Add($engine + $row[0].Replace('/', '\'), $row[1])
        }
        $details.expectedEngineFiles = $expected.Count
        if ($expected.Count -eq 0) { throw 'Empty document engine catalog' }
    } catch { $failures.Add("Catalog: $($_.Exception.Message)") }

    $extension = 'resources\payload\office-server\'
    $manifest = $extension + 'amd64\manifest.json'
    $blobs = @{}
    if ($Native) {
        $details.serverBundle = [ordered]@{
            present = [System.IO.Directory]::Exists("$base\$extension")
            expectedManifestSha256 = $serverManifestDigest
            expectedBlobs = 0
            verifiedBlobs = 0
        }
        if ($details.serverBundle.present -or $RequireServerBundle) {
            try {
                $manifestPath = Resolve-LocalDiskPath "$base\$manifest"
                $details.serverBundle.manifestSha256 = Get-LocalDigest $manifestPath
                if ($details.serverBundle.manifestSha256 -ne $serverManifestDigest) { throw 'Unexpected amd64 manifest digest' }
                $image = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($manifestPath))
                foreach ($blob in @($image.config) + $image.layers) {
                    $blobs.Add($extension + 'amd64\' + $blob.digest.Substring(7), $blob)
                }
                $details.serverBundle.expectedBlobs = $blobs.Count
            } catch { $failures.Add("Offline extension: $($_.Exception.Message)") }
        }
    }

    $buffer = [byte[]]::new(65536)
    $directories = [System.Collections.Generic.Stack[System.IO.DirectoryInfo]]::new()
    $directories.Push([System.IO.DirectoryInfo]::new($base))
    while ($directories.Count -gt 0) {
        foreach ($item in $directories.Pop().EnumerateFileSystemInfos()) {
            $name = $item.FullName.Substring($base.Length + 1)
            if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
                $failures.Add("Unexpected reparse point: $name")
                continue
            }
            if ($item -is [System.IO.DirectoryInfo]) { $directories.Push($item); continue }
            if ($name -match 'superdoc|docx-engine_false-|docx-engine\.es-|docx-zip-worker-' -or (Test-LegacyMarker $item $buffer)) {
                $legacy.Add($name)
            }
            $details.scannedFiles++
            if ($Native -and $name.StartsWith($extension, [StringComparison]::OrdinalIgnoreCase)) {
                if ($name -eq $manifest) { continue }
                if ($blobs.ContainsKey($name)) {
                    $blob = $blobs[$name]
                    if ($item.Length -eq $blob.size -and ('sha256:' + (Get-LocalDigest $item.FullName)) -eq $blob.digest) {
                        $details.serverBundle.verifiedBlobs++
                    } else { $failures.Add("Offline extension size or digest mismatch: $name") }
                    $blobs.Remove($name)
                } elseif ($details.serverBundle.expectedBlobs) { $failures.Add("Unlisted offline extension file: $name") }
                continue
            }
            if ($name -eq $catalog -or -not $name.StartsWith($engine, [StringComparison]::OrdinalIgnoreCase)) { continue }
            if ($expected.ContainsKey($name)) {
                if ((Get-LocalDigest $item.FullName) -eq $expected[$name]) { $details.verifiedEngineFiles++ }
                else { $failures.Add("Engine digest mismatch: $name") }
                $expected.Remove($name)
            } elseif ($details.expectedEngineFiles) { $failures.Add("Unlisted engine file: $name") }
        }
    }
    foreach ($missing in $expected.Keys) { $failures.Add("Missing engine file: $missing") }
    foreach ($missing in $blobs.Keys) { $failures.Add("Missing offline extension file: $missing") }
    if ($legacy.Count -and -not $Migration) { $failures.Add('Legacy document editor markers found in the installation') }
}

try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem
    $report.environment.os = $os.Caption
    $report.environment.version = $os.Version
    $report.environment.architecture = $os.OSArchitecture
    if ($Native) {
        $report.environment.processorArchitectures = @(Get-CimInstance -ClassName Win32_Processor |
            Select-Object -ExpandProperty Architecture -Unique)
        if (-not [Environment]::Is64BitOperatingSystem -or $report.environment.processorArchitectures -notcontains 9) {
            $failures.Add('The native evaluation build requires Windows x64')
        }
    }
    $user = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    $report.environment.elevated = $user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($report.environment.elevated) { $failures.Add('Run as a standard user without elevation') }
    $report.environment.activeAdaptersBefore = Get-ActiveAdapterCount
    if ($report.environment.activeAdaptersBefore) { $failures.Add('Network adapters are still connected') }
    $report.environment.detectedComponents = @(Find-ExternalComponents | Sort-Object -Unique)
    if ($report.environment.detectedComponents.Count) { $failures.Add('Environment is not clean; inspect detectedComponents') }
} catch { $failures.Add("Environment inventory: $($_.Exception.Message)") }

try {
    $file = Resolve-LocalDiskPath $Installer
    if ([System.IO.Path]::GetExtension($file) -ne '.exe') { throw 'Expected a Windows installer executable' }
    $report.installer.file = [System.IO.Path]::GetFileName($file)
    $report.installer.sha256 = Get-LocalDigest $file
    if ($report.installer.sha256 -ne $InstallerSha256) { $failures.Add('Installer SHA256 mismatch') }
} catch { $failures.Add("Installer: $($_.Exception.Message)") }

if ($Mode -eq 'installed') {
    try { Test-InstalledPayload $InstallDirectory }
    catch { $failures.Add("Installed payload: $($_.Exception.Message)") }
}

try {
    $report.environment.activeAdaptersAfter = Get-ActiveAdapterCount
    if ($report.environment.activeAdaptersAfter) { $failures.Add('Network adapters connected at end of checks') }
} catch { $failures.Add("Final network inventory: $($_.Exception.Message)") }

$report.finishedUtc = [DateTime]::UtcNow.ToString('o')
$report.checks = if ($failures.Count) { 'failed' } elseif ($Migration) { 'migration_only' } else { 'automated_checks_passed' }
if ($ReportPath) {
    try {
        $path = Resolve-LocalDiskPath $ReportPath
        $bytes = [System.Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 6))
        $output = [System.IO.File]::Open($path, 'CreateNew', 'Write')
        try { $output.Write($bytes, 0, $bytes.Length) } finally { $output.Dispose() }
    } catch {
        $failures.Add("Report: $($_.Exception.Message)")
        $report.checks = 'failed'
    }
}
$report | ConvertTo-Json -Depth 6
if ($failures.Count) { exit 1 }
if ($Migration) { exit 2 }
exit 0
