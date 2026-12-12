// API GT - GamesTec (Node + Postgres/Neon via DATABASE_URL; sem banco, usa arquivo local)
// Rodar: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const STATUS = ['aguardando','aprovado','em_servico','pronto','entregue','nao_fechou'];
let pool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  pool.query(`CREATE TABLE IF NOT EXISTS orcamentos (
    id SERIAL PRIMARY KEY, cliente TEXT NOT NULL, aparelho TEXT NOT NULL,
    servicos JSONB DEFAULT '[]', valor NUMERIC, prazo TEXT, origem TEXT DEFAULT 'site',
    status TEXT DEFAULT 'aguardando', resposta TEXT,
    criado_em TIMESTAMPTZ DEFAULT now(), respondido_em TIMESTAMPTZ)`)
    .then(() => console.log('Banco conectado e tabela pronta'))
    .catch(e => console.error('Erro no banco:', e.message));
}
const DB = path.join(__dirname, 'dados.json');
let local = { seq: 0, orcamentos: [] };
try { local = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
const salvarLocal = () => fs.writeFileSync(DB, JSON.stringify(local, null, 2));
const ref = id => 'GT-' + String(id).padStart(4, '0');
const formatar = o => ({ id: o.id, ref: ref(o.id), cliente: o.cliente, aparelho: o.aparelho,
  servicos: o.servicos || [], valor: o.valor == null ? null : Number(o.valor),
  prazo: o.prazo, origem: o.origem, status: o.status, resposta: o.resposta,
  criadoEm: o.criado_em || o.criadoEm, respondidoEm: o.respondido_em || o.respondidoEm });

function enviar(res, codigo, obj) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type' });
  res.end(JSON.stringify(obj));
}
const erro = (res, codigo, msg) => enviar(res, codigo, { erro: msg });

const servidor = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') return enviar(res, 204, {});
  const url = new URL(req.url, 'http://localhost');
  let corpo = '';
  req.on('data', c => corpo += c);
  req.on('end', async () => {
    let dados = {};
    if (corpo) { try { dados = JSON.parse(corpo); }
      catch { return erro(res, 400, 'JSON invalido'); } }
    try {
      if (req.method === 'GET' && url.pathname === '/health')
        return enviar(res, 200, { ok: true, servico: 'API GT', banco: !!pool });

      if (req.method === 'POST' && url.pathname === '/api/orcamentos') {
        if (!dados.cliente || !dados.aparelho)
          return erro(res, 400, 'cliente e aparelho sao obrigatorios');
        if (pool) {
          const r = await pool.query(
            `INSERT INTO orcamentos (cliente, aparelho, servicos, valor, prazo, origem)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [dados.cliente, dados.aparelho, JSON.stringify(dados.servicos || []),
             dados.valor ?? null, dados.prazo ?? null, dados.origem || 'site']);
          return enviar(res, 201, formatar(r.rows[0]));
        }
        const o = { id: ++local.seq, cliente: dados.cliente, aparelho: dados.aparelho,
          servicos: dados.servicos || [], valor: dados.valor ?? null,
          prazo: dados.prazo ?? null, origem: dados.origem || 'site',
          status: 'aguardando', resposta: null,
          criadoEm: new Date().toISOString(), respondidoEm: null };
        local.orcamentos.push(o); salvarLocal();
        return enviar(res, 201, formatar(o));
      }

      if (req.method === 'GET' && url.pathname === '/api/orcamentos') {
        if (pool) {
          const r = await pool.query('SELECT * FROM orcamentos ORDER BY id DESC');
          return enviar(res, 200, r.rows.map(formatar));
        }
        return enviar(res, 200, [...local.orcamentos].reverse().map(formatar));
      }

      let m = url.pathname.match(/^\/api\/orcamentos\/(\d+)\/resposta$/);
      if (req.method === 'POST' && m) {
        if (!['sim','nao'].includes(dados.resposta))
          return erro(res, 400, 'resposta deve ser "sim" ou "nao"');
        const status = dados.resposta === 'sim' ? 'aprovado' : 'nao_fechou';
        if (pool) {
          const r = await pool.query(
            `UPDATE orcamentos SET resposta=$1, status=$2, respondido_em=now()
             WHERE id=$3 RETURNING *`, [dados.resposta, status, m[1]]);
          if (!r.rows[0]) return erro(res, 404, 'orcamento nao encontrado');
          return enviar(res, 200, formatar(r.rows[0]));
        }
        const o = local.orcamentos.find(x => x.id == m[1]);
        if (!o) return erro(res, 404, 'orcamento nao encontrado');
        o.resposta = dados.resposta; o.status = status;
        o.respondidoEm = new Date().toISOString(); salvarLocal();
        return enviar(res, 200, formatar(o));
      }

      m = url.pathname.match(/^\/api\/orcamentos\/(\d+)\/status$/);
      if (req.method === 'PATCH' && m) {
        if (!STATUS.includes(dados.status))
          return erro(res, 400, 'status invalido: ' + STATUS.join(', '));
        if (pool) {
          const r = await pool.query(
            'UPDATE orcamentos SET status=$1 WHERE id=$2 RETURNING *',
            [dados.status, m[1]]);
          if (!r.rows[0]) return erro(res, 404, 'orcamento nao encontrado');
          return enviar(res, 200, formatar(r.rows[0]));
        }
        const o = local.orcamentos.find(x => x.id == m[1]);
        if (!o) return erro(res, 404, 'orcamento nao encontrado');
        o.status = dados.status; salvarLocal();
        return enviar(res, 200, formatar(o));
      }

      return erro(res, 404, 'rota nao encontrada');
    } catch (e) { return erro(res, 500, 'erro interno: ' + e.message); }
  });
});
const PORTA = process.env.PORT || 3000;
servidor.listen(PORTA, () => console.log('API GT rodando na porta ' + PORTA));
