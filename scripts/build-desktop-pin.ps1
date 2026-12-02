$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (!(Test-Path -LiteralPath $csc -PathType Leaf)) {
  throw '.NET Framework 4.x (64-bit) is required to build DesktopPin.'
}
Push-Location -LiteralPath $root
try {
  & $csc /nologo /target:exe /platform:x64 /optimize+ /r:System.Windows.Forms.dll /out:assets\DesktopPin.exe .\DesktopPin.cs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}
