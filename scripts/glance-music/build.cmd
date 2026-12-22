@echo off
setlocal
cd /d "%~dp0"
if not defined VSCMD_VER (
  for /f "usebackq tokens=*" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do call "%%i\Common7\Tools\VsDevCmd.bat" -arch=x64 -no_logo
)
cl /nologo /EHsc /std:c++17 /W4 /O2 /Fo"%TEMP%\noctis-bands.obj" /Fe"%TEMP%\noctis-bands.exe" bands.test.cpp || exit /b 1
"%TEMP%\noctis-bands.exe" || exit /b 1
cl /nologo /EHsc /std:c++17 /W4 /O2 /Fo"%TEMP%\noctis-levels.obj" /Fe"noctis-levels.exe" levels.cpp ole32.lib || exit /b 1
