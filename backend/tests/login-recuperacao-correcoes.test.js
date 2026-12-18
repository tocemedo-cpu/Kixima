// tests/login-recuperacao-correcoes.test.js
// Correções de login / "Esqueci a senha" / 2FA encontradas na análise de kixima.net:
//   - email com maiúsculas ou espaços (teclado do telemóvel, autopreenchimento) entra;
//   - o estado da conta ("aguarda aprovação") só é dito a quem sabe a senha;
//   - redefinir a senha limpa o bloqueio por tentativas falhadas;
//   - o link de recuperação é de uso único mesmo com pedidos em simultâneo;
//   - o nome vai escapado no HTML do email; o link não usa o cabeçalho Host em produção;
//   - em produção sem email configurado não se gera link nem se escreve o token no registo;
//   - o código 2FA tem bloqueio por conta; o login com 2FA fica auditado com o nome certo.
const { request, app, prisma, PASSWORD } = require('./helpers');
const notificationService = require('../src/services/notificationService');
const authService = require('../src/services/authService');
const config = require('../src/config/env');
const totp = require('../src/utils/totp');
const bloqueio = require('../src/services/loginAttemptService');

const COMPRADOR = 'comprador@petroangola.co.ao';
const FINANCEIRO = 'financeiro@petroangola.co.ao';
const FORNECEDOR = 'fornecedor@kianda.co.ao';
const NOVA = 'NovaSenha#2026Kx';

let enviados;
beforeEach(() => {
  enviados = [];
  jest.spyOn(notificationService, 'sendEmail').mockImplementation(async (to, subject, text, opts) => {
    enviados.push({ to, subject, text, opts });
  });
  // Os envios de aviso de bloqueio não podem sair a sério.
  jest.spyOn(notificationService, 'enviarEmailDireto').mockResolvedValue({});
});
afterEach(() => jest.restoreAllMocks());

async function repor(email, extra = {}) {
  const passwordHash = await authService.hashPassword(PASSWORD);
  await prisma.user.update({
    where: { email },
    data: {
      passwordHash, falhasSeguidas: 0, bloqueadoAte: null, ultimaFalhaEm: null, avisoBloqueioEm: null,
      totpSecret: null, totpEnabledAt: null, mfaMethod: null, ...extra,
    },
  });
}
afterAll(async () => {
  for (const e of [COMPRADOR, FINANCEIRO, FORNECEDOR]) await repor(e, { active: true });
  await prisma.$disconnect();
});

const entrar = (email, password = PASSWORD) => request(app).post('/api/auth/login').send({ email, password });
const tokenDoEmail = () => enviados[0]?.text.match(/\/recuperar\/([\w.-]+)/)?.[1];

describe('Email do login e da recuperação é normalizado', () => {
  test('maiúsculas e espaços nas pontas entram', async () => {
    const r = await entrar(`  ${COMPRADOR.replace('c', 'C')}  `);
    expect(r.status).toBe(200);
    expect(r.body.user.email).toBe(COMPRADOR);
  });

  test('a recuperação encontra a conta escrita com maiúsculas e espaços', async () => {
    const r = await request(app).post('/api/auth/forgot-password').send({ email: ` ${COMPRADOR.toUpperCase()} ` });
    expect(r.status).toBe(200);
    expect(enviados).toHaveLength(1);
    expect(enviados[0].to).toBe(COMPRADOR);
  });
});

describe('Estado da conta só é revelado a quem sabe a senha', () => {
  test('conta por aprovar: senha errada → 401 genérico; senha certa → 403 com o motivo', async () => {
    await prisma.user.update({ where: { email: FORNECEDOR }, data: { active: false } });
    const errada = await entrar(FORNECEDOR, 'SenhaErrada#1');
    expect(errada.status).toBe(401);
    expect(errada.body.error.message).toBe('Credenciais inválidas.');
    const certa = await entrar(FORNECEDOR);
    expect(certa.status).toBe(403);
    expect(certa.body.error.message).toMatch(/aguarda aprovação/);
    await repor(FORNECEDOR, { active: true });
  });
});

describe('Redefinir a senha', () => {
  test('limpa o bloqueio por tentativas falhadas', async () => {
    for (let i = 0; i < bloqueio.LIMIAR; i += 1) await entrar(FINANCEIRO, 'Errada#123456');
    const bloqueada = await entrar(FINANCEIRO);
    expect(bloqueada.status).toBe(401);
    expect(bloqueada.body.error.message).toMatch(/bloqueada/);

    await request(app).post('/api/auth/forgot-password').send({ email: FINANCEIRO });
    const token = tokenDoEmail();
    expect(token).toBeTruthy();
    expect((await request(app).post('/api/auth/reset-password').send({ token, password: NOVA })).status).toBe(200);

    const depois = await entrar(FINANCEIRO, NOVA);
    expect(depois.status).toBe(200);
    await repor(FINANCEIRO);
  });

  test('o link é de uso único mesmo com dois pedidos em simultâneo', async () => {
    await request(app).post('/api/auth/forgot-password').send({ email: COMPRADOR });
    const token = tokenDoEmail();
    const [a, b] = await Promise.all([
      request(app).post('/api/auth/reset-password').send({ token, password: NOVA }),
      request(app).post('/api/auth/reset-password').send({ token, password: `${NOVA}2` }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
    await repor(COMPRADOR);
  });

  test('conta desativada entretanto: o link deixa de servir', async () => {
    await request(app).post('/api/auth/forgot-password').send({ email: COMPRADOR });
    const token = tokenDoEmail();
    await prisma.user.update({ where: { email: COMPRADOR }, data: { active: false } });
    const r = await request(app).post('/api/auth/reset-password').send({ token, password: NOVA });
    expect(r.status).toBe(401);
    await repor(COMPRADOR, { active: true });
  });
});

describe('Email de recuperação', () => {
  test('o nome vai escapado no HTML (sem injeção de marcação)', async () => {
    await prisma.user.update({ where: { email: COMPRADOR }, data: { name: '<img src=x onerror=alert(1)> & Cia' } });
    await request(app).post('/api/auth/forgot-password').send({ email: COMPRADOR });
    const { html } = enviados[0].opts;
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; Cia');
    await prisma.user.update({ where: { email: COMPRADOR }, data: { name: 'Ana Comprador' } });
  });

  test('em produção o link usa APP_URL e ignora o cabeçalho Host forjado', async () => {
    const antes = { p: config.isProduction, u: config.appUrl, apenasLog: config.email.apenasLog, m: config.email.missing };
    Object.assign(config, { isProduction: true, appUrl: 'https://kixima.net' });
    Object.assign(config.email, { apenasLog: false, missing: [] });
    try {
      await request(app).post('/api/auth/forgot-password').set('Host', 'atacante.example').send({ email: COMPRADOR });
      expect(enviados[0].text).toContain('https://kixima.net/recuperar/');
      expect(enviados[0].text).not.toContain('atacante.example');
    } finally {
      Object.assign(config, { isProduction: antes.p, appUrl: antes.u });
      Object.assign(config.email, { apenasLog: antes.apenasLog, missing: antes.m });
    }
  });

  test('em produção sem email configurado não se gera link (e a resposta continua igual)', async () => {
    const antes = { p: config.isProduction, apenasLog: config.email.apenasLog };
    Object.assign(config, { isProduction: true });
    config.email.apenasLog = true;
    try {
      const r = await request(app).post('/api/auth/forgot-password').send({ email: COMPRADOR });
      expect(r.status).toBe(200);
      expect(enviados).toHaveLength(0);
    } finally {
      config.isProduction = antes.p;
      config.email.apenasLog = antes.apenasLog;
    }
  });
});

describe('2FA no login', () => {
  async function ativar2fa(email) {
    const secret = totp.generateSecret();
    await prisma.user.update({ where: { email }, data: { totpSecret: secret, totpEnabledAt: new Date(), mfaMethod: 'TOTP' } });
    return secret;
  }

  test('código errado repetido bloqueia a conta; o certo, antes disso, entra e fica auditado', async () => {
    const secret = await ativar2fa(COMPRADOR);
    const passo1 = await entrar(COMPRADOR);
    expect(passo1.body.requires2fa).toBe(true);

    // O pedido do desafio fica auditado como tal (e não como sucesso).
    const pedido = await prisma.auditLog.findFirst({ where: { entityRef: COMPRADOR, action: 'LOGIN_2FA_PEDIDO' } });
    expect(pedido).toBeTruthy();

    const bom = await request(app).post('/api/auth/2fa/verify')
      .send({ challenge: passo1.body.challenge, code: totp.totp(secret) });
    expect(bom.status).toBe(200);
    const sucesso = await prisma.auditLog.findFirst({
      where: { entityRef: COMPRADOR, action: 'LOGIN_SUCESSO' }, orderBy: { createdAt: 'desc' },
    });
    expect(sucesso.actorId).toBeTruthy();

    // Agora, força bruta do código: bloqueia ao fim de LIMIAR falhas.
    for (let i = 0; i < bloqueio.LIMIAR; i += 1) {
      const r = await request(app).post('/api/auth/2fa/verify').send({ challenge: passo1.body.challenge, code: '000000' });
      expect(r.status).toBe(401);
    }
    const preso = await request(app).post('/api/auth/2fa/verify')
      .send({ challenge: passo1.body.challenge, code: totp.totp(secret) });
    expect(preso.status).toBe(401);
    expect(preso.body.error.message).toMatch(/bloqueada/);
    await repor(COMPRADOR);
  });
});
