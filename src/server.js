'use strict';

const http = require('http');
const path = require('path');
const config = require('./config');
const { runMigrations } = require('./db/migrate');
const { seedIfEmpty } = require('./db/seed');
const { pool, query } = require('./db/pool');
const { handleApi } = require('./routes/api');
const { serveStaticFile } = require('./utils/http');
const { syncCompanyWithSefaz } = require('./services/sefazService');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath.startsWith('/api/')) {
    return handleApi(req, res);
  }

  const target = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  return serveStaticFile(res, PUBLIC_DIR, target);
});

async function runScheduledSefazSweep() {
  try {
    const res = await query(
      `SELECT * FROM companies
       WHERE active = TRUE
         AND cert_pfx_enc IS NOT NULL
         AND (last_sync_at IS NULL OR last_sync_at < NOW() - INTERVAL '62 minutes')
       ORDER BY id ASC`
    );
    for (const company of res.rows) {
      await syncCompanyWithSefaz({ company, actor: null });
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (err) {
    console.error('[SEFAZ] Erro no agendamento automático:', err.message);
  }
}

async function startAutoSyncScheduler() {
  if (!config.sefazAutoSyncMinutes || config.sefazAutoSyncMinutes <= 0) return;
  const intervalMs = config.sefazAutoSyncMinutes * 60 * 1000;
  console.log(`[SEFAZ] Auto-sync ativado a cada ${config.sefazAutoSyncMinutes} minuto(s) para todas as empresas.`);
  setInterval(runScheduledSefazSweep, intervalMs);
}

async function bootstrap() {
  await runMigrations();
  await seedIfEmpty();

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[FiscoTotal] Servidor rodando em http://0.0.0.0:${config.port}`);
  });

  startAutoSyncScheduler();
}

function shutdown(signal) {
  console.log(`[FiscoTotal] Recebido ${signal}, encerrando...`);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error('[FATAL] Falha ao iniciar FiscoTotal:', err);
    process.exit(1);
  });
}

module.exports = { server, bootstrap };
