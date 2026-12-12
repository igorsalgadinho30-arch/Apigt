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
    criado_em TIMESTAMPTZ DEFAULT now(), respondido_em TIMESTAMPTZ, ref TEXT UNIQUE)`)
    .then(() => pool.query('ALTER TABLE orcamentos ADD COLUMN IF NOT EXISTS ref TEXT UNIQUE'))
    .then(() => console.log('Banco conectado e tabela pronta'))
    .catch(e => console.error('Erro no banco:', e.message));
}
const DB = path.join(__dirname, 'dados.json');
let local = { seq: 0, orcamentos: [] };
try { local = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
const salvarLocal = () => fs.writeFileSync(DB, JSON.stringify(local, null, 2));
const ref = id => 'GT-' + String(id).padStart(4, '0');
const formatar = o => ({ id: o.id, ref: o.ref || ref(o.id), cliente: o.cliente, aparelho: o.aparelho,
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


      // POST /api/resposta {ref, resposta, cliente, aparelho, servicos, valor, prazo}
      if (req.method === 'POST' && url.pathname === '/api/resposta') {
        if (!dados.ref || !['sim','nao'].includes(dados.resposta))
          return erro(res, 400, 'ref e resposta (sim/nao) sao obrigatorios');
        const status = dados.resposta === 'sim' ? 'aprovado' : 'nao_fechou';
        if (pool) {
          const r = await pool.query(
            `INSERT INTO orcamentos (ref, cliente, aparelho, servicos, valor, prazo, origem, status, resposta, respondido_em)
             VALUES ($1,$2,$3,$4,$5,$6,'link-cliente',$7,$8,now())
             ON CONFLICT (ref) DO UPDATE SET status=$7, resposta=$8, respondido_em=now()
             RETURNING *`,
            [dados.ref, dados.cliente || 'Cliente', dados.aparelho || '-',
             JSON.stringify(dados.servicos || []), dados.valor ?? null,
             dados.prazo ?? null, status, dados.resposta]);
          return enviar(res, 200, formatar(r.rows[0]));
        }
        return erro(res, 503, 'banco nao configurado');
      }

      // GET /orcamento?cliente=..&aparelho=..&servico=..&valor=..&prazo=..&ref=GT-0001
      if (req.method === 'GET' && url.pathname === '/orcamento') {
        const q = Object.fromEntries(url.searchParams);
        const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
        const servicos = (q.servico || '').split('|').filter(Boolean);
        const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Orçamento GamesTec</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#06121f;color:#eaf6ff}
main{max-width:480px;margin:0 auto;padding:24px 18px 120px}
.card{background:#0b1e33;border:1px solid #164e7a;border-radius:16px;padding:20px}
h1{font-size:22px} .valor{font-size:30px;font-weight:800;color:#38e1ff}
li{margin:6px 0} footer{position:fixed;left:0;right:0;bottom:0;background:#06121f;padding:14px 18px;border-top:1px solid #164e7a}
button{width:100%;padding:16px;border:0;border-radius:12px;font-size:17px;font-weight:700;margin-top:10px}
.sim{background:#16a34a;color:#fff}.nao{background:transparent;color:#9fb6c9;border:1px solid #33506b}
#ok{display:none;text-align:center;font-size:18px;padding:12px}</style></head><body><main>
<h1>🎮 Orçamento GamesTec</h1><div class="card">
<p>Olá, <b>${esc(q.cliente || 'cliente')}</b>!</p>
<p><b>Aparelho:</b> ${esc(q.aparelho || '-')}</p>
<ul>${servicos.map(s2 => '<li>' + esc(s2) + '</li>').join('')}</ul>
${q.valor ? '<p class="valor">R$ ' + esc(q.valor) + '</p>' : ''}
${q.prazo ? '<p><b>Prazo:</b> ' + esc(q.prazo) + '</p>' : ''}
${q.obs ? '<p>' + esc(q.obs) + '</p>' : ''}
<p style="color:#9fb6c9">GamesTec — Estrada São Bento, 293, L1, Hawaii, Araruama/RJ</p>
</div><div id="ok"></div></main>
<footer><div>Você aprova este orçamento?</div>
<button class="sim" onclick="responder('sim')">✓ Sim, aprovo</button>
<button class="nao" onclick="responder('nao')">✗ Não aprovo</button></footer>
<script>
const q = ${JSON.stringify(q)};
async function responder(r) {
  document.querySelector('footer').style.display = 'none';
  const ok = document.getElementById('ok'); ok.style.display = 'block';
  ok.textContent = 'Enviando...';
  try {
    await fetch('/api/resposta', { method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ ref: q.ref, resposta: r, cliente: q.cliente,
        aparelho: q.aparelho, servicos: (q.servico||'').split('|').filter(Boolean),
        valor: q.valor ? Number(String(q.valor).replace(',','.')) : null, prazo: q.prazo }) });
    if (r === 'sim') {
      ok.textContent = '✅ Aprovado! Abrindo o WhatsApp da GamesTec...';
      const msg = 'Olá! Aprovei o orçamento ' + (q.ref || '') + ' (' + (q.aparelho || '') + '). Pode seguir com o serviço!';
      setTimeout(() => { location.href = 'https://wa.me/5521979610292?text=' + encodeURIComponent(msg); }, 800);
    } else {
      ok.textContent = 'Registrado. Obrigado pelo retorno!';
    }
  } catch (e) { ok.textContent = 'Não consegui enviar. Chama a gente no WhatsApp (21) 97961-0292.'; }
}
</script></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }


      // PWA instalável: /app, /manifest.json, /icon.png, /sw.js
      if (req.method === 'GET' && url.pathname === '/manifest.json') {
        return enviar(res, 200, { name: 'APP GT — GamesTec', short_name: 'APP GT',
          start_url: '/app', display: 'standalone', background_color: '#06121f',
          theme_color: '#06121f',
          icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' }] });
      }
      if (req.method === 'GET' && url.pathname === '/icon.png') {
        const fs2 = require('fs'); const path2 = require('path');
        const arq = path2.join(__dirname, 'icon.png');
        if (fs2.existsSync(arq)) { res.writeHead(200, {'Content-Type':'image/png'}); return res.end(fs2.readFileSync(arq)); }
        return erro(res, 404, 'icone nao encontrado');
      }
      if (req.method === 'GET' && url.pathname === '/sw.js') {
        res.writeHead(200, {'Content-Type':'application/javascript'});
        return res.end("self.addEventListener('fetch', e => {});");
      }
      if (req.method === 'GET' && url.pathname === '/app') {
        const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>APP GT — GamesTec</title>
<link rel="manifest" href="/manifest.json">
<link rel="icon" href="/icon.png">
<meta name="theme-color" content="#06121f">
<style>body{margin:0;font-family:system-ui,sans-serif;background:#06121f;color:#eaf6ff}
main{max-width:560px;margin:0 auto;padding:20px 16px 60px}
h1{font-size:24px}.card{background:#0b1e33;border:1px solid #164e7a;border-radius:14px;padding:16px;margin:12px 0}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;font-weight:700}
.aprovado,.em_servico{background:#14532d;color:#86efac}.nao_fechou{background:#450a0a;color:#fca5a5}
.aguardando{background:#3a2f0a;color:#fde68a}.pronto{background:#3b0764;color:#d8b4fe}
.entregue{background:#1e3a5f;color:#93c5fd}
button{padding:12px;border:0;border-radius:12px;background:#0ea5e9;color:#fff;font-size:15px;font-weight:700}
.grande{width:100%;padding:16px;font-size:17px}
input,select{width:100%;box-sizing:border-box;padding:13px;margin:6px 0 12px;border-radius:10px;border:1px solid #164e7a;background:#081a2e;color:#eaf6ff;font-size:16px}
label{font-size:14px;color:#9fb6c9}small{color:#9fb6c9}
.acoes{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.acoes button{background:#123a5c;font-size:13px;padding:9px 12px}
#form{display:none}</style></head><body><main>
<h1>🎮 APP GT — Orçamentos</h1>
<button class="grande" onclick="document.getElementById('form').style.display='block'">+ Novo orçamento</button>
<div id="form" class="card">
<label>Cliente</label><input id="cliente" placeholder="Nome do cliente">
<label>Aparelho</label><select id="aparelho">
<option>PS5</option><option>PS4</option><option>Xbox Series</option><option>Xbox One</option>
<option>Switch</option><option>Controle PS5</option><option>Controle Xbox</option><option>Controle PS4</option><option>Outro</option></select>
<label>Serviço</label><input id="servico" placeholder="Ex.: Limpeza completa">
<label>Valor (R$)</label><input id="valor" inputmode="decimal" placeholder="Ex.: 450">
<label>Prazo</label><input id="prazo" placeholder="Ex.: 2 dias">
<button class="grande" onclick="criar()">Criar e gerar link do cliente</button>
</div>
<div id="lista"><p>Carregando...</p></div>
</main><script>
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
const STATUS = ['aguardando','aprovado','em_servico','pronto','entregue','nao_fechou'];
async function criar() {
  const corpo = { cliente: cliente.value, aparelho: aparelho.value,
    servicos: [servico.value].filter(Boolean),
    valor: valor.value ? Number(valor.value.replace(',','.')) : null, prazo: prazo.value };
  const r = await fetch('/api/orcamentos', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(corpo) });
  const o = await r.json();
  if (!r.ok) { alert(o.erro || 'Erro ao criar'); return; }
  compartilhar(o);
  document.getElementById('form').style.display = 'none';
  carregar();
}
function linkCliente(o) {
  const p = new URLSearchParams({ cliente:o.cliente, aparelho:o.aparelho,
    servico:(o.servicos||[]).join('|'), valor:o.valor ?? '', prazo:o.prazo || '', ref:o.ref });
  return location.origin + '/orcamento?' + p;
}
function compartilhar(o) {
  const texto = 'Olá, ' + o.cliente + '! Seu orçamento da GamesTec: ' + linkCliente(o);
  window.open('https://wa.me/?text=' + encodeURIComponent(texto), '_blank');
}
async function mudarStatus(id, status) {
  await fetch('/api/orcamentos/' + id + '/status', { method:'PATCH',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify({ status }) });
  carregar();
}
async function carregar() {
  const el = document.getElementById('lista');
  try {
    const r = await fetch('/api/orcamentos'); const dados = await r.json();
    if (!dados.length) { el.innerHTML = '<p>Nenhum orçamento ainda.</p>'; return; }
    el.innerHTML = dados.slice().reverse().map(o =>
      '<div class="card"><b>' + o.cliente + '</b> <small>' + o.ref + '</small><br>' +
      o.aparelho + ' — ' + (o.servicos || []).join(', ') + '<br>' +
      (o.valor ? 'R$ ' + o.valor + ' ' : '') +
      '<span class="badge ' + o.status + '">' + o.status.replace('_',' ') + '</span>' +
      '<div class="acoes"><button onclick=\'compartilhar(' + JSON.stringify(o).replace(/'/g,"") + ')\'>Compartilhar</button>' +
      STATUS.filter(st => st !== o.status).map(st =>
        '<button onclick="mudarStatus(' + o.id + ',\'' + st + '\')">' + st.replace('_',' ') + '</button>').join('') +
      '</div></div>').join('');
  } catch (e) { el.innerHTML = '<p>Não consegui carregar. Tenta de novo.</p>'; }
}
carregar();
</script></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      return erro(res, 404, 'rota nao encontrada');
    } catch (e) { return erro(res, 500, 'erro interno: ' + e.message); }
  });
});
const PORTA = process.env.PORT || 3000;
servidor.listen(PORTA, () => console.log('API GT rodando na porta ' + PORTA));
