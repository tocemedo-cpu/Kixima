// tests/database-url.test.js
// O endereço do pooler de transação do Supabase tem de levar `pgbouncer=true`,
// senão o Prisma rebenta com `42P05 prepared statement already exists`.
const { urlDaBaseDeDados } = require('../src/config/databaseUrl');

const POOLER = 'postgresql://postgres.abcdefgh:SENHA@aws-0-eu-central-1.pooler.supabase.com:6543/postgres';

describe('urlDaBaseDeDados', () => {
  test.each([
    ['sem parâmetros', POOLER, `${POOLER}?pgbouncer=true`],
    ['com outros parâmetros', `${POOLER}?sslmode=require`, `${POOLER}?sslmode=require&pgbouncer=true`],
    ['com ponto no fim (erro de colagem)', `${POOLER}?pgbouncer=true.`, `${POOLER}?pgbouncer=true`],
    ['com ponto no meio dos parâmetros', `${POOLER}?pgbouncer=true.&sslmode=require`, `${POOLER}?pgbouncer=true&sslmode=require`],
    ['pgbouncer=1', `${POOLER}?pgbouncer=1`, `${POOLER}?pgbouncer=true`],
  ])('corrige: %s', (_nome, entrada, esperado) => {
    const r = urlDaBaseDeDados(entrada);
    expect(r.url).toBe(esperado);
    expect(r.corrigido).toBe(true);
  });

  test.each([
    ['já correto', `${POOLER}?pgbouncer=true&sslmode=require`],
    ['pooler de sessão (5432)', 'postgresql://postgres.abc:S@aws-0-eu-central-1.pooler.supabase.com:5432/postgres'],
    ['Postgres local', 'postgresql://kixima:kixima@127.0.0.1:5432/kixima_test'],
    ['ligação direta', 'postgresql://postgres:S@db.abc.supabase.co:5432/postgres'],
  ])('não toca: %s', (_nome, entrada) => {
    const r = urlDaBaseDeDados(entrada);
    expect(r.url).toBe(entrada);
    expect(r.corrigido).toBe(false);
  });

  test('vazio devolve undefined (o Prisma usa a variável como sempre)', () => {
    expect(urlDaBaseDeDados('').url).toBeUndefined();
  });
});
