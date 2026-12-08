param(
    [string]$CommitMessage = ""
)
$ErrorActionPreference = "Stop"
$LocalRoot = "C:\GCTI\new-neo-scenario-editor"
$RemoteRoot = "/data/new-neo-scenario-editor"
$TmpArchive = Join-Path $env:TEMP ("wise_ivr_sync_" + [guid]::NewGuid().ToString("N") + ".tar.gz")
$RemoteTmp = "/tmp/wise_ivr_sync_" + [guid]::NewGuid().ToString("N") + ".tar.gz"

Push-Location $LocalRoot
try {
    tar --exclude='.git' `
        --exclude='.venv' `
        --exclude='__pycache__' `
        --exclude='*.pyc' `
        --exclude='node_modules' `
        --exclude='dist' `
        --exclude='.env' `
        --exclude='data' `
        --exclude='cache' `
        --exclude='logs' `
        --exclude='ssl' `
        -czf $TmpArchive .
    if ($LASTEXITCODE -ne 0) { throw "Local tar failed with exit code $LASTEXITCODE" }

    scp -q -o BatchMode=yes $TmpArchive "wise-240:$RemoteTmp"
    if ($LASTEXITCODE -ne 0) { throw "scp upload failed with exit code $LASTEXITCODE" }

    ssh -o BatchMode=yes wise-240 "mkdir -p $RemoteRoot && tar -xzf $RemoteTmp -C $RemoteRoot && rm -f $RemoteTmp"
    if ($LASTEXITCODE -ne 0) { throw "Remote extract failed with exit code $LASTEXITCODE" }

    Write-Output "SYNC_OK: $LocalRoot -> wise-240:$RemoteRoot"

    if ($CommitMessage -ne "") {
        $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($CommitMessage))
        ssh -o BatchMode=yes wise-240 "cd $RemoteRoot && git add -A && if git diff --cached --quiet; then echo GIT_NO_CHANGES; else echo $b64 | base64 -d | git commit -F -; fi"
        if ($LASTEXITCODE -ne 0) { throw "Remote git commit failed with exit code $LASTEXITCODE" }
    }
} finally {
    Pop-Location
    if (Test-Path $TmpArchive) { Remove-Item -Force $TmpArchive }
}
