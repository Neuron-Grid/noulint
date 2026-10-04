param(
    [Parameter(Position = 0)]
    [Alias('Tag')]
    [string]$Version
)

# .gitlab-ci.ymlのRELEASE_TAG_PATTERNと条件をそろえます。
# URLに末尾の改行が混入しないよう、タグの末尾まで一致することを\zで確認します。
$versionPattern = '\Av(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?\z'
if ([string]::IsNullOrEmpty($Version) -or -not [regex]::IsMatch($Version, $versionPattern)) {
    throw 'Invalid release tag: specify a CI-style v tag such as v0.1.0 using -Version v0.1.0.'
}

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$detectedOS = [System.Runtime.InteropServices.RuntimeInformation]::OSDescription
$detectedArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
$isWindows = [System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform(
    [System.Runtime.InteropServices.OSPlatform]::Windows
)
if (-not $isWindows -or $detectedArch -ne [System.Runtime.InteropServices.Architecture]::X64) {
    throw "Unsupported platform: detected OS '$detectedOS', architecture '$detectedArch'. This installer supports Windows x64 only (not ARM64). See README Supported Platforms: https://gitlab.com/neuron-grid/noulint/-/blob/main/README.md#supported-platforms"
}

if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw 'LOCALAPPDATA must be an absolute per-user directory.'
}
$localAppDataRoot = [IO.Path]::GetPathRoot($env:LOCALAPPDATA)
if (-not [IO.Path]::IsPathRooted($env:LOCALAPPDATA) -or $localAppDataRoot -eq '\' -or $localAppDataRoot -cmatch '\A[A-Za-z]:\z') {
    throw 'LOCALAPPDATA must be an absolute per-user directory.'
}

function Test-PathEntry {
    param(
        [string]$PathValue,
        [string]$Directory,
        [scriptblock]$ExpandPathEntry
    )

    if ([string]::IsNullOrEmpty($PathValue)) { return $false }
    $expected = $Directory.Replace('/', '\').TrimEnd([char[]]@('\', '/'))
    foreach ($entry in ($PathValue -split ';')) {
        $trimmedEntry = $entry.Trim().Trim('"')
        $candidate = (& $ExpandPathEntry $trimmedEntry).Replace('/', '\').TrimEnd([char[]]@('\', '/'))
        if ([string]::Equals($candidate, $expected, [StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    return $false
}

function Add-UserPathEntry {
    param(
        [string]$Directory,
        [string]$MachinePath,
        [scriptblock]$ExpandPathEntry,
        [scriptblock]$OpenUserPathKey
    )

    $key = & $OpenUserPathKey
    if ($null -eq $key) { throw 'Cannot open the current user environment registry key.' }
    try {
        # 再インストール時も、未展開の%VAR%表記と既存のレジストリ値の型を保ちます。
        $rawPath = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $hasPath = $key.GetValueNames() -contains 'Path'
        if ($null -eq $rawPath) { $rawPath = '' }
        if ($rawPath -isnot [string]) { throw 'User PATH is not a string; refusing to overwrite it.' }
        if (Test-PathEntry -PathValue $rawPath -Directory $Directory -ExpandPathEntry $ExpandPathEntry) { return }
        if (Test-PathEntry -PathValue $MachinePath -Directory $Directory -ExpandPathEntry $ExpandPathEntry) { return }

        $kind = if ($hasPath) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::String }
        if ($kind -ne [Microsoft.Win32.RegistryValueKind]::String -and $kind -ne [Microsoft.Win32.RegistryValueKind]::ExpandString) {
            throw 'User PATH has an unsupported registry value type; refusing to overwrite it.'
        }
        $separator = if ($rawPath.Length -eq 0 -or $rawPath.EndsWith(';')) { '' } else { ';' }
        $updatedPath = "$rawPath$separator$Directory"
        try {
            [Environment]::SetEnvironmentVariable('Path', $updatedPath, [EnvironmentVariableTarget]::User)
            if ($kind -eq [Microsoft.Win32.RegistryValueKind]::ExpandString) {
                $key.SetValue('Path', $updatedPath, $kind)
            }
        } catch {
            $updateFailure = $_
            try {
                if ($hasPath) { $key.SetValue('Path', $rawPath, $kind) }
                else { $key.DeleteValue('Path', $false) }
            } catch {
                throw "Could not update User PATH: $($updateFailure.Exception.Message). Could not restore its previous registry value: $($_.Exception.Message)."
            }
            throw $updateFailure
        }
    } finally {
        $key.Dispose()
    }
}

function Write-InstallWarning {
    param([string]$Message)

    # パイプラインの停止やStop設定によるエラーで、元のエラーを上書きしないようにします。
    try { [Console]::Error.WriteLine("noulint installer: $Message") } catch {}
}

function Save-ReleaseAsset {
    param([string]$Uri, [string]$Destination)

    $response = Invoke-WebRequest -Uri $Uri -OutFile $Destination -UseBasicParsing -PassThru -ErrorAction Stop
    $baseResponse = $response.BaseResponse
    if ($null -eq $baseResponse) { throw "Could not verify the final URL for $Uri." }
    $finalUri = if ($null -ne $baseResponse.PSObject.Properties['ResponseUri']) {
        $baseResponse.ResponseUri
    } elseif ($null -ne $baseResponse.PSObject.Properties['RequestMessage']) {
        $baseResponse.RequestMessage.RequestUri
    } else {
        $null
    }
    if ($null -eq $finalUri -or $finalUri.Scheme -cne 'https') {
        throw "Release asset download did not finish over HTTPS: $Uri."
    }
}

$artifactName = 'noulint-windows-x64.exe'
$releaseUrl = 'https://gitlab.com/neuron-grid/noulint/-/releases/{0}/downloads' -f [Uri]::EscapeDataString($Version)
$installDirectory = Join-Path (Join-Path $env:LOCALAPPDATA 'Noulint') 'bin'
[IO.Directory]::CreateDirectory($installDirectory) | Out-Null
$destinationPath = Join-Path $installDirectory 'noulint.exe'
$id = [guid]::NewGuid().ToString('N')
$stagedPath = Join-Path $installDirectory ".noulint-$id.exe"
$checksumPath = "$stagedPath.sha256"
$backupPath = Join-Path $installDirectory ".noulint-$id.backup.exe"
$rejectedPath = Join-Path $installDirectory ".noulint-$id.rejected.exe"
$restorePath = Join-Path $installDirectory ".noulint-$id.restore.exe"
$hadExisting = [IO.File]::Exists($destinationPath)
$swapPending = $false

try {
    Save-ReleaseAsset -Uri "$releaseUrl/$artifactName" -Destination $stagedPath
    Save-ReleaseAsset -Uri "$releaseUrl/$artifactName.sha256" -Destination $checksumPath

    if ((Get-Item -LiteralPath $stagedPath -ErrorAction Stop).Length -eq 0) {
        throw "Empty release asset: $artifactName."
    }
    $checksumText = Get-Content -LiteralPath $checksumPath -Raw -ErrorAction Stop
    $checksumMatch = [regex]::Match($checksumText, '\A([0-9a-f]{64})  noulint-windows-x64\.exe(?:\r?\n)?\z')
    if (-not $checksumMatch.Success) {
        throw "Invalid SHA-256 checksum file for $artifactName: expected one hash and the exact artifact filename."
    }
    $actualHash = (Get-FileHash -LiteralPath $stagedPath -Algorithm SHA256 -ErrorAction Stop).Hash
    if (-not [string]::Equals($actualHash, $checksumMatch.Groups[1].Value, [StringComparison]::OrdinalIgnoreCase)) {
        throw "SHA-256 checksum mismatch for $artifactName (expected $($checksumMatch.Groups[1].Value), got $actualHash)."
    }

    # アトミックな置き換え直後の中断に備え、あらかじめロールバックを有効にします。
    $swapPending = $true
    if ($hadExisting) {
        [IO.File]::Replace($stagedPath, $destinationPath, $backupPath)
    } else {
        [IO.File]::Move($stagedPath, $destinationPath)
    }

    try {
        $reportedVersion = (& $destinationPath --version) -join "`n"
    } catch {
        throw "Installed executable failed --version verification: $($_.Exception.Message)"
    }
    if ($LASTEXITCODE -ne 0 -or $reportedVersion.Trim() -cne "noulint $($Version.Substring(1))") {
        throw "Installed executable failed --version verification (expected noulint $($Version.Substring(1)), got '$($reportedVersion.Trim())'; exit code $LASTEXITCODE)."
    }

    $machinePath = [Environment]::GetEnvironmentVariable('Path', [EnvironmentVariableTarget]::Machine)
    $expandPathEntry = {
        param([string]$PathEntry)
        [Environment]::ExpandEnvironmentVariables($PathEntry)
    }
    $openUserPathKey = {
        [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    }
    Add-UserPathEntry -Directory $installDirectory -MachinePath $machinePath -ExpandPathEntry $expandPathEntry -OpenUserPathKey $openUserPathKey
    $swapPending = $false
} finally {
    $restored = $false
    if ($swapPending) {
        try {
            if ($hadExisting -and [IO.File]::Exists($backupPath)) {
                # 復元に失敗しても前の実行ファイルを失わないよう、コピーを使います。
                [IO.File]::Copy($backupPath, $restorePath)
                if ([IO.File]::Exists($destinationPath)) {
                    [IO.File]::Replace($restorePath, $destinationPath, $rejectedPath)
                } else {
                    [IO.File]::Move($restorePath, $destinationPath)
                }
                $restored = $true
            } elseif ($hadExisting) {
                if (-not [IO.File]::Exists($stagedPath)) {
                    Write-InstallWarning "Rollback could not find the previous executable backup at $backupPath. Check $destinationPath."
                }
            } elseif (-not [IO.File]::Exists($stagedPath)) {
                # Moveに失敗した場合は一時ファイルが残るため、インストール先は削除しません。
                # 別のインストーラーが配置したファイルを削除しないための判定です。
                [IO.File]::Delete($destinationPath)
                $restored = $true
            }
        } catch {
            Write-InstallWarning "Rollback failed: $($_.Exception.Message). Check $destinationPath; previous executable backup (if any) retained at $backupPath."
        }
    }
    foreach ($temporaryPath in @($stagedPath, $checksumPath, $rejectedPath, $restorePath)) {
        try {
            if ([IO.File]::Exists($temporaryPath)) { [IO.File]::Delete($temporaryPath) }
        } catch {
            Write-InstallWarning "Could not remove temporary file $temporaryPath`: $($_.Exception.Message)"
        }
    }
    if (-not $swapPending -or $restored) {
        try {
            if ([IO.File]::Exists($backupPath)) { [IO.File]::Delete($backupPath) }
        } catch {
            Write-InstallWarning "Could not remove previous executable backup $backupPath`: $($_.Exception.Message)"
        }
    }
}

Write-Output $reportedVersion.Trim()
Write-Output "Installed Noulint to $destinationPath. Open a new terminal to use noulint from your user PATH."
