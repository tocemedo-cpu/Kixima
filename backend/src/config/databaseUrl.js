// src/config/databaseUrl.js
// Endereço da base de dados tal como o Prisma o deve receber.
//
// PORQUE EXISTE. O pooler de TRANSAÇÃO do Supabase (porta 6543) não suporta
// prepared statements. O Prisma usa-os por omissão, e só os desliga com
// `?pgbouncer=true` no endereço. Sem esse parâmetro o pooler responde, mas ao fim
// de uns pedidos aparece `42P05 prepared statement "sNN" already exists` — e cada
// página que lê a base de dados mostra "Ocorreu um erro interno", umas vezes sim,
// outras não, consoante a ligação que apanha. É muito fácil perder o parâmetro (ou
// ficar com um ponto a mais, `pgbouncer=true.`) ao colar a variável no painel.
//
// O QUE FAZ. Só toca em endereços do pooler de transação do Supabase: garante
// `pgbouncer=true` (e limpa o lixo no fim do valor). Qualquer outro endereço — o
// Postgres local, o pooler de sessão (5432), a ligação direta — passa intacto.
function corrigirParametros(texto) {
  return texto
    // `pgbouncer=true.` / `pgbouncer=true,` / `pgbouncer=true ` → `pgbouncer=true`
    .replace(/(pgbouncer=true)[^&\s]+/i, '$1')
    // `pgbouncer=1` / `pgbouncer=True` → forma canónica
    .replace(/pgbouncer=(1|True|TRUE)(?=&|$)/, 'pgbouncer=true');
}

function ePoolerDeTransacao(url) {
  return /pooler\.supabase\.com:6543(?:[/?]|$)/i.test(url);
}

function urlDaBaseDeDados(url = process.env.DATABASE_URL) {
  const bruto = String(url || '').trim();
  if (!bruto || !ePoolerDeTransacao(bruto)) return { url: bruto || undefined, corrigido: false };

  let corrigido = corrigirParametros(bruto);
  if (!/[?&]pgbouncer=true(?=&|$)/i.test(corrigido)) {
    corrigido += `${corrigido.includes('?') ? '&' : '?'}pgbouncer=true`;
  }
  return { url: corrigido, corrigido: corrigido !== bruto };
}

module.exports = { urlDaBaseDeDados, ePoolerDeTransacao };
