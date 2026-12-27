# Oxpecker AI - Azure Deployment Script
# Default mode is "direct": deploys straight to Azure with the Azure CLI.
# It never commits, never pushes to GitHub. Use -Mode git only when you
# explicitly want the GitHub Actions push path.
param(
    [string]$Mode = "direct",
    [string]$SourceDir = $PSScriptRoot
)

# Default to the repository directory where this script lives.
if (-not (Test-Path $SourceDir)) { throw "SourceDir does not exist: $SourceDir" }
Set-Location -Path $SourceDir

Write-Host "======================================================" -ForegroundColor Cyan
Write-Host "   Oxpecker AI - Azure Deployment Pipeline            " -ForegroundColor Cyan
Write-Host "======================================================" -ForegroundColor Cyan
Write-Host "[+] Source: $SourceDir" -ForegroundColor Yellow

if ($Mode -eq "git") {
    # GitHub Actions deployment path (unchanged behaviour).
    Set-Location -Path $PSScriptRoot
    $CurrentBranch = (git branch --show-current).Trim()
    Write-Host "[+] Active Git Branch: $CurrentBranch" -ForegroundColor Yellow

    Write-Host "[+] Staging all changes..." -ForegroundColor Yellow
    git add .

    $Status = git status --porcelain
    if ($Status) {
        $CommitMsg = "feat(deploy): automatic update " + (Get-Date -Format "yyyy-MM-dd HH:mm:ss")
        Write-Host "[+] Committing: $CommitMsg" -ForegroundColor Yellow
        git commit -m $CommitMsg
    } else {
        Write-Host "[+] Working tree clean, pushing existing commits." -ForegroundColor Green
    }

    Write-Host "[+] Pushing to origin and fork ($CurrentBranch)..." -ForegroundColor Yellow
    git push origin $CurrentBranch
    git push fork $CurrentBranch

    Write-Host "======================================================" -ForegroundColor Green
    Write-Host " SUCCESS: Code pushed to GitHub!" -ForegroundColor Green
    Write-Host " GitHub Actions (.github/workflows/azure-deploy.yml) is" -ForegroundColor Cyan
    Write-Host " automatically deploying Fullstack to Microsoft Azure!" -ForegroundColor Cyan
    Write-Host " Live Site: https://oxpecker.equisaas-bd.com" -ForegroundColor Green
    Write-Host "======================================================" -ForegroundColor Green
}
elseif ($Mode -eq "direct") {
    # Direct Azure deployment — no GitHub Actions involved.
    # Requires: az login, and prebuilt packages at <SourceDir>/frontend-deploy.zip
    # and <SourceDir>/backend-deploy.zip. The frontend zip must be the full
    # prebuilt runtime package (.next + public + node_modules + prisma + server.mjs).
    $Tar = "$env:WINDIR\System32\tar.exe"
    $FrontendZip = Join-Path $SourceDir "frontend-deploy.zip"
    $BackendZip = Join-Path $SourceDir "backend-deploy.zip"

    if (-not (Test-Path $FrontendZip)) { throw "Missing prebuilt frontend package: $FrontendZip" }
    if (-not (Test-Path $BackendZip)) {
        Write-Host "[+] Building backend source zip (Oryx installs requirements on Azure)..." -ForegroundColor Yellow
        $BackendSrc = Join-Path $SourceDir "Backend"
        if (-not (Test-Path $BackendSrc)) { throw "Missing Backend source: $BackendSrc" }
        Push-Location $BackendSrc
        & $Tar -a -c -f $BackendZip --exclude="tests/*" --exclude="__pycache__/*" --exclude=".pytest_cache/*" --exclude="*.git*" .
        Pop-Location
        if ($LASTEXITCODE -ne 0) { throw "Backend zip failed with exit $LASTEXITCODE" }
    }

    Write-Host "[+] Deploying Backend to oxpecker-api..." -ForegroundColor Yellow
    az webapp deploy --resource-group rg-oxpecker-prod --name oxpecker-api --src-path $BackendZip --type zip --clean true --timeout 3600000
    if ($LASTEXITCODE -ne 0) { throw "Backend deployment failed with exit $LASTEXITCODE" }

    Write-Host "[+] Deploying Frontend to oxpecker-web..." -ForegroundColor Yellow
    az webapp deploy --resource-group rg-oxpecker-prod --name oxpecker-web --src-path $FrontendZip --type zip --clean true --timeout 3600000
    if ($LASTEXITCODE -ne 0) { throw "Frontend deployment failed with exit $LASTEXITCODE" }

    Write-Host "======================================================" -ForegroundColor Green
    Write-Host " SUCCESS: Direct Azure deployment finished." -ForegroundColor Green
    Write-Host " Live Site: https://oxpecker.equisaas-bd.com" -ForegroundColor Green
    Write-Host "======================================================" -ForegroundColor Green
}
else {
    throw "Unknown Mode '$Mode'. Use 'git' or 'direct'."
}
