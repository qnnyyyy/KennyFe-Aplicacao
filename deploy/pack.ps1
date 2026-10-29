# Empacota o Kenfeh pra subir na VM da Magalu (a mesma do Dokai): servidor, site, o app Coop (.exe pronto),
# o ecosystem do PM2 e o script de instalacao. Saida: kenfeh-vps.tar.gz na Area de Trabalho.
# O pacote completo leva o .env com as chaves: nao compartilhe nem coloque no git.
#   pack.ps1          -> pacote completo (1a vez): leva tambem o .env (com PORT=3001) e uma copia consistente
#                        do banco + uploads (a pasta data\ deste PC)
#   pack.ps1 -Update  -> so codigo + site (rotina): NAO leva .env nem data\, pra nao sobrescrever o que os
#                        usuarios criaram na VM
param([switch]$Update)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path $env:TEMP 'kenfeh-pack'
$out = Join-Path ([Environment]::GetFolderPath('Desktop')) 'kenfeh-vps.tar.gz'
$utf8 = New-Object System.Text.UTF8Encoding($false)

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null

foreach ($d in 'server', 'public') {
  robocopy "$root\$d" "$stage\$d" /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "falha copiando $d" }
}
# do app Coop so o .exe pronto vai (codigo-fonte e instaladores do Windows ficam neste PC)
if (-not (Test-Path "$root\agent\dist\KenfehCoop.exe")) { throw 'agent\dist\KenfehCoop.exe nao existe' }
New-Item -ItemType Directory -Path "$stage\agent\dist" -Force | Out-Null
Copy-Item "$root\agent\dist\KenfehCoop.exe" "$stage\agent\dist"
foreach ($f in 'package.json', 'package-lock.json', 'ecosystem.config.cjs') { Copy-Item "$root\$f" $stage }
Copy-Item "$PSScriptRoot\snapshot-db.js" $stage

if (-not $Update) {
  $db = "$root\data\kennyfe.db"
  if (-not (Test-Path $db)) { throw 'data\kennyfe.db nao existe' }
  New-Item -ItemType Directory -Path "$stage\data" | Out-Null
  node "$PSScriptRoot\snapshot-db.js" $db "$stage\data\kennyfe.db"
  if ($LASTEXITCODE -ne 0) { throw 'falha copiando o banco' }
  if (Test-Path "$root\data\uploads") {
    robocopy "$root\data\uploads" "$stage\data\uploads" /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'falha copiando os uploads' }
  }
  # o .env da VM e o do PC, so que na porta 3001 (a 3000 e do Dokai)
  $envTxt = ([System.IO.File]::ReadAllText("$root\.env", $utf8)) -replace "`r`n", "`n"
  if ($envTxt -match '(?m)^PORT=') { $envTxt = $envTxt -replace '(?m)^PORT=.*$', 'PORT=3001' } else { $envTxt = "PORT=3001`n$envTxt" }
  [System.IO.File]::WriteAllText("$stage\.env", $envTxt, $utf8)
}

# o script roda no Linux: precisa de quebra de linha LF, nao CRLF
$sh = ([System.IO.File]::ReadAllText("$PSScriptRoot\vps-setup.sh", $utf8)) -replace "`r`n", "`n"
[System.IO.File]::WriteAllText("$stage\vps-setup.sh", $sh, $utf8)

if (Test-Path $out) { Remove-Item -Force $out }
tar -czf $out -C $stage .
if ($LASTEXITCODE -ne 0) { throw 'falha criando o tar.gz' }
Remove-Item -Recurse -Force $stage

'{0}  ({1:N1} MB)' -f $out, ((Get-Item $out).Length / 1MB)
