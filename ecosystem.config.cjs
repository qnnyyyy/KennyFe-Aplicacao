// PM2 na VM da Magalu (a mesma do Dokai): o Kenfeh roda na porta 3001, porque a 3000 e do Dokai.
// O limite de memoria reinicia so o Kenfeh se ele crescer demais, para nao apertar o Dokai (a VM tem ~1 GB).
module.exports = {
  apps: [
    {
      name: 'kenfeh',
      script: 'server/index.js',
      cwd: __dirname,
      node_args: '--env-file-if-exists=.env --no-warnings=ExperimentalWarning',
      env: { PORT: 3001 },
      max_memory_restart: '300M',
    },
  ],
};
