#!/usr/bin/env bash
# Instala e sobe o Kenfeh na MESMA VM do Dokai (Ubuntu). Node 24, PM2, firewall e o tunel da Cloudflare ja
# estao la por causa do Dokai: aqui so entra o Kenfeh (porta 3001) e o backup diario do banco dele.
#   sudo bash vps-setup.sh     (na pasta onde o pacote foi extraido, normalmente /opt/kenfeh)
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Rode com sudo: sudo bash $0" >&2
  exit 1
fi

APP="$(cd "$(dirname "$0")" && pwd)"

command -v node >/dev/null || { echo "Node nao encontrado: esta VM deveria ter o Node 24 do Dokai." >&2; exit 1; }
# o Kenfeh usa o SQLite embutido do Node (node:sqlite), que precisa do Node 22.13 ou mais
node -e 'process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)' || { echo "Node $(node -v) e velho demais (precisa do 22.13+)." >&2; exit 1; }
command -v pm2 >/dev/null || npm install -g pm2

# a porta 3001 tem que estar livre (ou ocupada pelo proprio Kenfeh, numa reinstalacao)
if ss -ltn | grep -q ':3001 ' && ! pm2 describe kenfeh >/dev/null 2>&1; then
  echo "A porta 3001 ja esta em uso por outro programa. Nao vou subir o Kenfeh por cima." >&2
  exit 1
fi

cd "$APP"
mkdir -p data/uploads
# o pacote vem do Windows com permissao de escrita para todos: so o root pode mexer no codigo e no banco
chmod -R go-w "$APP"
# o .env tem a chave do TURN e o codigo de cadastro: so o root le
[ -f .env ] && chmod 600 .env
npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

if pm2 describe kenfeh >/dev/null 2>&1; then
  pm2 restart ecosystem.config.cjs --update-env
else
  pm2 start ecosystem.config.cjs
fi
# o "pm2 startup" ja foi feito pelo Dokai: o save grava a lista inteira (dokai + kenfeh) para voltar apos reiniciar a VM
pm2 save

# backup diario do banco (consistente, mesmo com o servidor rodando); guarda 7 dias. 04:10, depois do backup do Dokai (04:00)
cat > "$APP/backup.sh" <<EOF
#!/usr/bin/env bash
set -e
mkdir -p "$APP/backups"
cd "$APP"
dest="$APP/backups/kennyfe-\$(date +%F).db"
rm -f "\$dest"
node "$APP/snapshot-db.js" data/kennyfe.db "\$dest"
find "$APP/backups" -name 'kennyfe-*.db' -mtime +7 -delete
EOF
chmod +x "$APP/backup.sh"
(crontab -l 2>/dev/null | grep -v "$APP/backup.sh" || true; echo "10 4 * * * $APP/backup.sh") | crontab -

sleep 3
echo
echo "Pronto. Teste: curl http://localhost:3001/api/public-config"
curl -s http://localhost:3001/api/public-config || true
echo
