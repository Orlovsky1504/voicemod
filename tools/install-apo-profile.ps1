<#
  Voicemod Studio -> Equalizer APO profile installer

  Copies an exported profile (voicemod.txt) into the Equalizer APO config folder
  and adds "Include: voicemod.txt" to config.txt (a backup config.txt.bak is created).

  Usage (run PowerShell as Administrator):
    .\install-apo-profile.ps1 -Profile "$env:USERPROFILE\Downloads\voicemod.txt"
    .\install-apo-profile.ps1 -Profile .\voicemod.txt -Remove      # remove the profile / Include line
#>
param(
  [string]$Profile = ".\voicemod.txt",
  [string]$Name = "voicemod.txt",
  [switch]$Remove
)

$ErrorActionPreference = "Stop"

# -Name должен быть простым именем .txt-файла: без путей, без переводов строк (иначе можно выйти из каталога
# config или вписать лишние директивы в config.txt, который исполняется Equalizer APO на системном уровне).
if ($Name -notmatch '^[A-Za-z0-9._-]+\.txt$' -or $Name -eq 'config.txt') {
  Write-Error "Invalid -Name '$Name'. Use a plain file name like voicemod.txt (not config.txt)."
}

function Get-ApoPath {
  foreach ($key in @("HKLM:\SOFTWARE\EqualizerAPO", "HKLM:\SOFTWARE\WOW6432Node\EqualizerAPO")) {
    if (Test-Path $key) {
      $p = (Get-ItemProperty $key).InstallPath
      if ($p) { return $p }
    }
  }
  $default = "C:\Program Files\EqualizerAPO"
  if (Test-Path $default) { return $default }
  return $null
}

$apo = Get-ApoPath
if (-not $apo) {
  Write-Error "Equalizer APO not found. Install it from https://sourceforge.net/projects/equalizerapo/ first."
}

$configDir = Join-Path $apo "config"
$mainConfig = Join-Path $configDir "config.txt"
$target = Join-Path $configDir $Name
$include = "Include: $Name"

if (-not (Test-Path $mainConfig)) { Write-Error "config.txt not found in $configDir" }

if ($Remove) {
  if (Test-Path $target) { Remove-Item $target -Force; Write-Host "Removed $target" }
  # Бэкап + запись в той же кодировке, в которой Get-Content читает файл (раньше -Encoding ASCII
  # превращал кириллицу в именах устройств в config.txt в «?» и не было резервной копии).
  Copy-Item $mainConfig "$mainConfig.bak" -Force
  $lines = @(Get-Content $mainConfig | Where-Object { $_.Trim() -ne $include })
  Set-Content -Path $mainConfig -Value $lines
  Write-Host "Backup: $mainConfig.bak"
  Write-Host "Include line removed from config.txt"
  exit 0
}

if (-not (Test-Path $Profile)) { Write-Error "Profile file not found: $Profile" }

Copy-Item $Profile $target -Force
Write-Host "Profile copied to $target"

$content = Get-Content $mainConfig
if ($content | Where-Object { $_.Trim() -eq $include }) {
  Write-Host "config.txt already contains '$include'"
} else {
  Copy-Item $mainConfig "$mainConfig.bak" -Force
  Add-Content -Path $mainConfig -Value "`r`n$include"
  Write-Host "Added '$include' to config.txt (backup: config.txt.bak)"
}

Write-Host "Done. Equalizer APO applies changes automatically."
