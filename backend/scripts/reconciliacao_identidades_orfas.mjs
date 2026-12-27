// Varredura SOMENTE LEITURA de identidades Auth órfãs (B3/B5, PR #918).
// Sem modo de escrita: exclusão/prazo/agendamento são gate de Jordão.
// Uso: node scripts/reconciliacao_identidades_orfas.mjs [--idade-minima-dias=7] [--incluir-email]
import { createClient } from '@supabase/supabase-js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { varrerIdentidadesOrfas } = require('../services/reconciliacaoIdentidadesOrfas.js');

const args = process.argv.slice(2);
let idadeMinimaDias = 7;
let incluirEmail = false;
for (const arg of args) {
  if (arg === '--incluir-email') incluirEmail = true;
  else if (arg.startsWith('--idade-minima-dias=')) {
    idadeMinimaDias = Number(arg.split('=')[1]);
    if (!Number.isFinite(idadeMinimaDias) || idadeMinimaDias < 0) {
      console.error('Uso: reconciliacao_identidades_orfas.mjs [--idade-minima-dias=N] [--incluir-email]');
      process.exit(2);
    }
  } else {
    console.error('Uso: reconciliacao_identidades_orfas.mjs [--idade-minima-dias=N] [--incluir-email]');
    process.exit(2);
  }
}

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const projectRef = process.env.MATOPIBA_SUPABASE_PROJECT_REF;
if (!url || !key || !projectRef) {
  console.error('Defina SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e MATOPIBA_SUPABASE_PROJECT_REF.');
  process.exit(2);
}
let host;
try { host = new URL(url).host; } catch { console.error('SUPABASE_URL inválida.'); process.exit(2); }
if (host !== `${projectRef}.supabase.co`) {
  console.error('Projeto Supabase divergente do esperado; execução recusada.');
  process.exit(2);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
try {
  const relatorio = await varrerIdentidadesOrfas(supabase, { idadeMinimaDias, incluirEmail });
  console.log(JSON.stringify(relatorio, null, 2));
} catch (err) {
  // Fail-closed: sem leitura completa de todas as fontes não há relatório.
  console.error(err.message || err);
  process.exit(1);
}
