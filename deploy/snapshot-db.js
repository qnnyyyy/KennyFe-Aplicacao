// Copia consistente do banco SQLite (mesmo com o servidor rodando em modo WAL).
// uso: node snapshot-db.js <origem> <destino>   (o destino nao pode existir)
const { DatabaseSync } = require('node:sqlite');

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
  console.error('uso: node snapshot-db.js <origem> <destino>');
  process.exit(1);
}
new DatabaseSync(src).exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
console.log('snapshot ok:', dest);
