'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

async function build() {
  const agentRoot = path.resolve(__dirname, '..');
  const distDir = path.join(agentRoot, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  const bundlePath = path.join(distDir, 'agent-bundle.cjs');
  const seaConfigPath = path.join(distDir, 'sea-config.json');
  const exeName = process.platform === 'win32' ? 'fiscototal-agent.exe' : 'fiscototal-agent';
  const exePath = path.join(distDir, exeName);

  console.log('[BUILD] Empacotando agente + drivers Firebird/MySQL...');
  await esbuild.build({
    entryPoints: [path.join(agentRoot, 'src', 'index.js')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile: bundlePath,
    external: ['node:sqlite', 'node:sea'],
    minify: true,
  });

  const seaConfig = {
    main: bundlePath,
    output: exePath,
    disableExperimentalSEAWarning: true,
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  console.log(`[BUILD] Gerando executável autônomo: ${exePath}`);
  execFileSync(process.execPath, ['--build-sea', seaConfigPath], { stdio: 'inherit' });
  console.log(`[BUILD] Concluído com sucesso: ${exePath}`);
}

build().catch((err) => {
  console.error('[BUILD] Falha:', err);
  process.exit(1);
});
