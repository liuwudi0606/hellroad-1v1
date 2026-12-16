@echo off
cd /d "%~dp0"
setlocal
set PYTHONUTF8=1

where git >nul 2>&1
if errorlevel 1 (
  echo Git not found. Install Git first.
  pause
  exit /b 1
)

if not exist .git (
  git init
  git checkout -b main
)

git add -A
git status
git diff --cached --stat

git commit -m "Deploy hellroad 1v1 web build"
if errorlevel 1 (
  echo Nothing new to commit, continue push...
)

git remote remove origin 2>nul
git remote add origin https://github.com/liuwudi0606/hellroad-1v1.git

git push -u origin main
if errorlevel 1 (
  echo.
  echo Push failed. Create empty repo hellroad-1v1 on GitHub first:
  echo   https://github.com/new
  echo Then run this bat again. Also set Pages source to GitHub Actions.
  pause
  exit /b 1
)

echo.
echo Pushed. Enable Pages: Settings - Pages - Source = GitHub Actions
echo URL: https://liuwudi0606.github.io/hellroad-1v1/
pause
