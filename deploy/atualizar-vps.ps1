# Atualiza o Kenfeh na VM com UM comando: empacota so codigo + site (sem mexer em banco/uploads/.env do
# servidor), envia, reinicia so o Kenfeh (o Dokai nao e tocado) e apaga o pacote.
#   powershell -ExecutionPolicy Bypass -File deploy\atualizar-vps.ps1
$ErrorActionPreference = 'Stop'
$key = Join-Path $HOME '.ssh\dokai'
$server = 'ubuntu@201.23.64.189'
$pacote = Join-Path ([Environment]::GetFolderPath('Desktop')) 'kenfeh-vps.tar.gz'

function Falhou($msg) { throw "Parou: $msg (o site no ar nao foi alterado)" }

Write-Output '[1/2] Empacotando e enviando para o servidor...'
& "$PSScriptRoot\pack.ps1" -Update
if (-not (Test-Path $pacote)) { Falhou 'o pacote nao foi gerado' }

scp -i $key $pacote "${server}:~/"
if ($LASTEXITCODE -ne 0) { Falhou 'falha ao enviar o pacote' }

Write-Output '[2/2] Instalando no servidor e reiniciando o Kenfeh...'
ssh -i $key $server 'sudo tar -xzf ~/kenfeh-vps.tar.gz -C /opt/kenfeh && rm ~/kenfeh-vps.tar.gz && sudo chmod -R go-w /opt/kenfeh && cd /opt/kenfeh && sudo npm ci --omit=dev --no-audit --no-fund && sudo /usr/bin/pm2 restart ecosystem.config.cjs --update-env && sudo /usr/bin/pm2 save && sleep 3 && curl -s http://localhost:3001/api/public-config'
if ($LASTEXITCODE -ne 0) { throw 'O servidor reportou erro ao atualizar. Veja a mensagem acima.' }

Remove-Item -Force $pacote
Write-Output "`nAtualizado. Confira em https://kenfeh.shop"
