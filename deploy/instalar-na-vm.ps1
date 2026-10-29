# Primeira instalacao do Kenfeh na VM da Magalu (a mesma do Dokai). Leva o banco, os uploads e o .env DESTE PC.
# Se o Kenfeh ja estiver instalado na VM, PARA sem mexer em nada (para atualizar use atualizar-vps.ps1).
# O Dokai nao e tocado: o Kenfeh e um processo a parte (PM2 "kenfeh", porta 3001, pasta /opt/kenfeh).
#   powershell -ExecutionPolicy Bypass -File deploy\instalar-na-vm.ps1
$ErrorActionPreference = 'Stop'
$key = Join-Path $HOME '.ssh\dokai'
$server = 'ubuntu@201.23.64.189'
$pacote = Join-Path ([Environment]::GetFolderPath('Desktop')) 'kenfeh-vps.tar.gz'

function Falhou($msg) { throw "Parou: $msg" }

Write-Output '[1/4] Conferindo a VM...'
$estado = ssh -i $key $server 'if [ -e /opt/kenfeh/data/kennyfe.db ]; then echo JA_INSTALADO; else echo LIVRE; fi'
if ($LASTEXITCODE -ne 0) { Falhou 'nao consegui falar com a VM (ssh)' }
if ("$estado" -notmatch 'LIVRE') { Falhou 'o Kenfeh ja esta instalado na VM com banco proprio; use deploy\atualizar-vps.ps1' }

Write-Output '[2/4] Empacotando (codigo, site, banco, uploads e .env)...'
& "$PSScriptRoot\pack.ps1"
if (-not (Test-Path $pacote)) { Falhou 'o pacote nao foi gerado' }

Write-Output '[3/4] Enviando para a VM...'
scp -i $key $pacote "${server}:~/"
if ($LASTEXITCODE -ne 0) { Falhou 'falha ao enviar o pacote' }

Write-Output '[4/4] Instalando e ligando o Kenfeh...'
ssh -i $key $server 'sudo mkdir -p /opt/kenfeh && sudo tar -xzf ~/kenfeh-vps.tar.gz -C /opt/kenfeh && rm ~/kenfeh-vps.tar.gz && cd /opt/kenfeh && sudo bash vps-setup.sh'
if ($LASTEXITCODE -ne 0) { throw 'O servidor reportou erro na instalacao. Veja a mensagem acima.' }

Remove-Item -Force $pacote
Write-Output "`nKenfeh rodando na VM (localhost:3001). Falta so apontar kenfeh.shop para ele no painel da Cloudflare."
