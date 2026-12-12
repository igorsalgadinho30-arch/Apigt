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
    criado_em TIMESTAMPTZ DEFAULT now(), respondido_em TIMESTAMPTZ, ref TEXT UNIQUE, obs TEXT)`)
    .then(() => pool.query('ALTER TABLE orcamentos ADD COLUMN IF NOT EXISTS ref TEXT UNIQUE'))
    .then(() => pool.query('ALTER TABLE orcamentos ADD COLUMN IF NOT EXISTS obs TEXT'))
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
  prazo: o.prazo, origem: o.origem, obs: o.obs || null, status: o.status, resposta: o.resposta,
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
            `INSERT INTO orcamentos (cliente, aparelho, servicos, valor, prazo, origem, obs)
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [dados.cliente, dados.aparelho, JSON.stringify(dados.servicos || []),
             dados.valor ?? null, dados.prazo ?? null, dados.origem || 'site', dados.obs ?? null]);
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


      const editar = url.pathname.match(/^\/api\/orcamentos\/(\d+)$/);
      if (req.method === 'PATCH' && editar && pool) {
        const r = await pool.query(
          `UPDATE orcamentos SET cliente=COALESCE($2,cliente), aparelho=COALESCE($3,aparelho),
           servicos=COALESCE($4,servicos), valor=$5, prazo=$6, origem=COALESCE($7,origem), obs=$8
           WHERE id=$1 RETURNING *`,
          [editar[1], dados.cliente ?? null, dados.aparelho ?? null,
           dados.servicos ? JSON.stringify(dados.servicos) : null,
           dados.valor ?? null, dados.prazo ?? null, dados.origem ?? null, dados.obs ?? null]);
        if (!r.rows.length) return erro(res, 404, 'orcamento nao encontrado');
        return enviar(res, 200, formatar(r.rows[0]));
      }

      const excluir = url.pathname.match(/^\/api\/orcamentos\/(\d+)$/);
      if (req.method === 'DELETE' && excluir && pool) {
        await pool.query('DELETE FROM orcamentos WHERE id = $1', [excluir[1]]);
        return enviar(res, 200, { ok: true });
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
<style>body{margin:0;font-family:system-ui,sans-serif;color:#eaf6ff;background:radial-gradient(900px 500px at 80% -10%,#0e3a5f 0%,transparent 60%),radial-gradient(700px 420px at -10% 20%,#0a2c4a 0%,transparent 55%),#050f1c}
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
      if (req.method === 'GET' && url.pathname === '/gt.png') {
        const fs2 = require('fs'); const path2 = require('path');
        const arq = path2.join(__dirname, 'gt.png');
        if (fs2.existsSync(arq)) { res.writeHead(200, {'Content-Type':'image/png'}); return res.end(fs2.readFileSync(arq)); }
        return erro(res, 404, 'mascote nao encontrado');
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
<style>body{margin:0;font-family:system-ui,sans-serif;color:#eaf6ff;background:radial-gradient(900px 500px at 80% -10%,#0e3a5f 0%,transparent 60%),radial-gradient(700px 420px at -10% 20%,#0a2c4a 0%,transparent 55%),#050f1c}
main{max-width:560px;margin:0 auto;padding:18px 16px 110px}
.topo{display:flex;align-items:center;gap:12px}.topo img{width:64px;height:64px;border-radius:16px;box-shadow:0 0 22px #38e1ff55}
h1{font-size:30px;margin:0;letter-spacing:.5px}.sub{color:#9fb6c9;font-size:13px}
.placar{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin:16px 0}
.placar div{background:#102a47;border:1px solid #1b4d78;border-radius:18px;padding:14px 8px;text-align:center}
.placar b{font-size:24px;color:#38e1ff;display:block}.placar span{font-size:12px;color:#9fb6c9}
.meta{background:#0b1e33;border:1px solid #164e7a;border-radius:14px;padding:14px;margin-bottom:16px}
.barra{height:12px;background:#123a5c;border-radius:999px;overflow:hidden;margin-top:8px}
.barra i{display:block;height:100%;background:linear-gradient(90deg,#0ea5e9,#38e1ff)}
.card{background:linear-gradient(160deg,#0d2440,#081a2e);border:1px solid #1b4d78;border-radius:22px;padding:18px;margin:14px 0;box-shadow:0 10px 30px #0007,inset 0 1px 0 #ffffff14}
.badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:13px;font-weight:700}
.aprovado,.em_servico{background:#14532d;color:#86efac}.nao_fechou{background:#450a0a;color:#fca5a5}
.aguardando{background:#3a2f0a;color:#fde68a}.pronto{background:#3b0764;color:#d8b4fe}
.entregue{background:#1e3a5f;color:#93c5fd}
button{padding:12px;border:0;border-radius:14px;background:#0ea5e9;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
.grande{width:100%;padding:16px;font-size:17px}
input,select{width:100%;box-sizing:border-box;padding:14px;margin:6px 0 12px;border-radius:14px;border:1px solid #1b4d78;background:#071627;color:#eaf6ff;font-size:16px}
label{font-size:14px;color:#9fb6c9}small{color:#9fb6c9}
.servicos{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0 12px}
.servicos label{display:flex;gap:8px;align-items:center;background:#071627;border:1px solid #1b4d78;border-radius:999px;padding:12px 14px;color:#cfe6f7;cursor:pointer;transition:all .15s}
.servicos label:has(input:checked){background:#0ea5e9;border-color:#38e1ff;color:#04263b;font-weight:700}
.servicos input{accent-color:#04263b}
.servicos input{width:auto;margin:0}
.filtros{display:flex;gap:8px;overflow-x:auto;margin:14px 0;padding-bottom:4px}
.filtros button{background:#102a47;border:1px solid #1b4d78;white-space:nowrap;font-size:13px;padding:10px 16px;border-radius:999px}
.filtros button.ativo{background:#0ea5e9}
.acoes{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.acoes button{background:#14365a;border:1px solid #1f5585;font-size:13px;padding:10px 13px;border-radius:999px}
#form{display:none}
#gt{position:fixed;right:16px;bottom:16px;width:64px;height:64px;border-radius:50%;border:3px solid #38e1ff;background:#0b1e33;overflow:hidden;box-shadow:0 0 18px #0ea5e988;cursor:pointer}
#gt img{width:100%;height:100%;object-fit:cover}
#gt::after{content:'';position:absolute;right:2px;bottom:2px;width:14px;height:14px;border-radius:50%;background:#22c55e;border:2px solid #06121f}
#balao{position:fixed;right:16px;bottom:92px;background:#fff;color:#123;border-radius:14px;padding:12px 14px;max-width:240px;font-size:14px;box-shadow:0 8px 24px #0008}
#balao button{background:none;color:#123;padding:0 0 0 8px;font-size:16px}
.contatos{text-align:center;color:#9fb6c9;font-size:13px;margin-top:24px;line-height:1.9}
.contatos a{color:#38e1ff;text-decoration:none}</style></head><body><main>
<div class="topo"><img src="/icon.png" alt="GT"><div>
<h1>APP GT</h1><div class="sub">Orçamentos e serviços da GamesTec</div></div></div>
<div class="card">
<div style="display:flex;gap:8px;flex-wrap:wrap">
<a href="https://www.instagram.com/gamestecoficial/" style="flex:1;text-align:center;background:#123a5c;color:#eaf6ff;padding:14px;border-radius:12px;text-decoration:none;font-weight:700">@gamestecoficial</a>
<a href="tel:+5521979610292" style="flex:1;text-align:center;background:#123a5c;color:#eaf6ff;padding:14px;border-radius:12px;text-decoration:none;font-weight:700">(21) 97961-0292</a>
<a href="https://wa.me/5521979610292" style="background:#22c55e;color:#06281a;padding:14px 18px;border-radius:12px;text-decoration:none;font-weight:800">WhatsApp</a></div>
<div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:10px">
<div><b>Endereço:</b> <span style="color:#9fb6c9">Estrada São Bento, 293, L1, Hawaii, Araruama/RJ</span></div>
<a href="https://www.google.com/maps/search/?api=1&query=Estrada+S%C3%A3o+Bento+293+L1+Hawaii+Araruama+RJ" style="border:1px solid #38e1ff;color:#38e1ff;padding:12px 16px;border-radius:12px;text-decoration:none;font-weight:700;white-space:nowrap">Ver no mapa</a></div></div>
<div class="card">
<div style="display:flex;justify-content:space-between;color:#9fb6c9"><span id="pSemana"></span><span>Meta: 10 serviços</span></div>
<div style="margin:10px 0"><b id="pFechados" style="font-size:56px;color:#38e1ff">-</b>
<span style="font-size:26px;color:#9fb6c9"> / 10 serviços fechados</span></div>
<div id="pSegmentos" style="display:flex;gap:6px"></div>
<p id="pFaltam" style="color:#9fb6c9"></p>
<div class="placar" style="margin:0">
<div><span>Orçamentos</span><b id="pOrc2">-</b></div>
<div><span>Conversão</span><b id="pConv">-</b></div>
<div><span>Aguardando resposta</span><b id="pAguard2" style="color:#fde68a">-</b></div></div>
<p style="color:#9fb6c9">De onde vieram: <span id="pOrigem"></span></p>
<p style="color:#9fb6c9">Valores informados nos serviços fechados:<br>
<b id="pValores" style="color:#eaf6ff;font-size:20px"></b></p></div>
<div class="placar" style="display:none">
<div><b id="pServicos">-</b><span>serviços na semana</span></div>
<div><b id="pOrcamentos">-</b><span>orçamentos</span></div>
<div><b id="pAguardando">-</b><span>aguardando</span></div></div>

<button class="grande" style="background:linear-gradient(90deg,#22d3ee,#38e1ff);color:#04263b" onclick="novo()">+ Novo orçamento</button>
<div id="form" class="card">
<label>Cliente</label><input id="cliente" placeholder="Nome do cliente">
<label>Aparelho</label><select id="aparelho">
<option>Console PS5</option><option>Controle PS5</option><option>Console PS4</option><option>Controle PS4</option>
<option>Console Xbox Series</option><option>Console Xbox One</option><option>Controle Xbox</option>
<option>Console Switch</option><option>Controle Switch</option><option>Outro</option></select>
<label>Serviços</label><div class="servicos" id="servicos"></div>
<label>Outro serviço</label><input id="outro" placeholder="Se não estiver na lista">
<label>Valor (R$)</label><input id="valor" inputmode="decimal" placeholder="Ex.: 450">
<label>Prazo</label><input id="prazo" placeholder="Ex.: 2 dias">
<label>Origem</label><select id="origem">
<option value="whatsapp">WhatsApp</option><option value="instagram">Instagram</option>
<option value="site">Site</option><option value="indicacao">Indicação</option><option value="loja">Loja</option></select>
<label>Observação</label><input id="obs" placeholder="Algo importante sobre o serviço">
<button class="grande" onclick="criar()">Registrar e compartilhar</button>
<button class="grande" style="background:#123a5c;margin-top:8px" onclick="limpar();document.getElementById('form').style.display='none'">Cancelar</button>
</div>
<div class="filtros" id="filtros"></div>
<div id="lista"><p>Carregando...</p></div>
<div class="contatos">📷 <a href="https://www.instagram.com/gamestecoficial/">@gamestecoficial</a><br>
📞 <a href="https://wa.me/5521979610292">(21) 97961-0292</a><br>
📍 Estrada São Bento, 293, L1, Hawaii, Araruama/RJ</div>
</main>
<div id="balao">Oi, eu sou o GT! Como posso ajudar?<button onclick="document.getElementById('balao').style.display='none'">×</button></div>
<div id="gt" onclick="ajuda()"><img src="/gt.png" alt="GT"></div>
<script>
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
const SERVICOS = ['Limpeza completa','Troca de pasta térmica','Troca de metal líquido','Analógicos TMR','Analógicos Hall Effect','Drift','Botões','Gatilhos','Bateria','Carcaça','Conector de carga','Fonte','Cooler','Não liga','Superaquecimento / barulho','Diagnóstico'];
const STATUS = ['aguardando','aprovado','em_servico','pronto','entregue','nao_fechou'];
const ROTULO = { aguardando:'Aguardando', aprovado:'Aprovado', em_servico:'Em serviço', pronto:'Pronto', entregue:'Entregue', nao_fechou:'Não fechou' };
let filtro = 'todos', dados = [];
document.getElementById('servicos').innerHTML = SERVICOS.map(s =>
  '<label><input type="checkbox" value="' + s + '">' + s + '</label>').join('');
function ajuda() { alert('GT ajuda:\\n1. Toque em + Novo orçamento e marque aparelho e serviços.\\n2. Compartilhe o link com o cliente.\\n3. Ele aperta Sim ou Não e a resposta aparece aqui.'); }
async function criar() {
  const marcados = [...document.querySelectorAll('#servicos input:checked')].map(i => i.value);
  if (outro.value) marcados.push(outro.value);
  const corpo = { cliente: cliente.value, aparelho: aparelho.value, servicos: marcados,
    valor: valor.value ? Number(valor.value.replace(',','.')) : null, prazo: prazo.value, origem: origem.value, obs: obs.value };
  const url2 = editandoId ? '/api/orcamentos/' + editandoId : '/api/orcamentos';
  const r = await fetch(url2, { method: editandoId ? 'PATCH' : 'POST',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify(corpo) });
  const o = await r.json();
  if (!r.ok) { alert(o.erro || 'Erro ao salvar'); return; }
  const eraEdicao = !!editandoId;
  limpar();
  document.getElementById('form').style.display = 'none';
  if (!eraEdicao) compartilhar(o);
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
let editandoId = null;
function limpar() {
  editandoId = null;
  cliente.value = ''; aparelho.selectedIndex = 0; outro.value = '';
  valor.value = ''; prazo.value = ''; origem.selectedIndex = 0; obs.value = '';
  document.querySelectorAll('#servicos input').forEach(i => i.checked = false);
}
function novo() {
  limpar();
  document.getElementById('form').style.display = 'block';
  window.scrollTo(0, 0);
}
function editar(o) {
  editandoId = o.id;
  cliente.value = o.cliente; aparelho.value = o.aparelho;
  document.querySelectorAll('#servicos input').forEach(i => i.checked = (o.servicos || []).includes(i.value));
  outro.value = (o.servicos || []).filter(s2 => !SERVICOS.includes(s2)).join(', ');
  valor.value = o.valor ?? ''; prazo.value = o.prazo || '';
  origem.value = o.origem || 'whatsapp'; obs.value = o.obs || '';
  document.getElementById('form').style.display = 'block';
  window.scrollTo(0, 0);
}
function copiar(o) { navigator.clipboard.writeText(linkCliente(o)); alert('Link copiado!'); }
async function excluir(id) {
  if (!confirm('Excluir este orçamento?')) return;
  await fetch('/api/orcamentos/' + id, { method: 'DELETE' }); carregar();
}
async function mudarStatus(id, status) {
  await fetch('/api/orcamentos/' + id + '/status', { method:'PATCH',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify({ status }) });
  carregar();
}
function filtrar(f) { filtro = f; render(); }
function render() {
  const semana = dados.filter(o => {
    const d = new Date(o.criadoEm), agora = new Date();
    const seg = new Date(agora); seg.setDate(agora.getDate() - ((agora.getDay() + 6) % 7)); seg.setHours(0,0,0,0);
    return d >= seg;
  });
  const fechados = semana.filter(o => ['aprovado','em_servico','pronto','entregue'].includes(o.status)).length;
  pServicos.textContent = fechados;
  pOrcamentos.textContent = semana.length;
  pAguardando.textContent = dados.filter(o => o.status === 'aguardando').length;
  const seg2 = new Date(); seg2.setDate(seg2.getDate() - ((seg2.getDay() + 6) % 7));
  const dom = new Date(seg2); dom.setDate(seg2.getDate() + 6);
  const fmt = d => String(d.getDate()).padStart(2,'0') + '/' + String(d.getMonth()+1).padStart(2,'0');
  pSemana.textContent = 'Esta semana · ' + fmt(seg2) + ' a ' + fmt(dom);
  pFechados.textContent = fechados;
  pSegmentos.innerHTML = Array.from({length:10}, (_,i) =>
    '<i style="flex:1;height:12px;border-radius:999px;background:' + (i < fechados ? '#38e1ff' : '#123a5c') + '"></i>').join('');
  pFaltam.textContent = fechados >= 10 ? 'Meta batida! 🎉' : 'Faltam ' + (10 - fechados) + ' serviços para bater a meta.';
  pOrc2.textContent = semana.length;
  pConv.textContent = semana.length ? Math.round(fechados / semana.length * 100) + '%' : '0%';
  pAguard2.textContent = dados.filter(o => o.status === 'aguardando').length;
  pOrigem.textContent = 'WhatsApp ' + semana.length;
  const total = semana.filter(o => ['aprovado','em_servico','pronto','entregue'].includes(o.status))
    .reduce((t,o) => t + (o.valor || 0), 0);
  pValores.textContent = total.toLocaleString('pt-BR', { style:'currency', currency:'BRL' });
  filtros.innerHTML = ['todos', ...STATUS].map(f =>
    '<button class="' + (filtro === f ? 'ativo' : '') + '" onclick="filtrar(\\'' + f + '\\')">' +
    (f === 'todos' ? 'Todos' : ROTULO[f]) + '</button>').join('');
  const visiveis = dados.filter(o => filtro === 'todos' || o.status === filtro).slice().reverse();
  const semanas = {};
  dados.forEach(o => { const d = new Date(o.criadoEm); const seg = new Date(d);
    seg.setDate(d.getDate() - ((d.getDay() + 6) % 7)); const chave = seg.toISOString().slice(0,10);
    semanas[chave] = semanas[chave] || { total:0, fechados:0 };
    semanas[chave].total++;
    if (['aprovado','em_servico','pronto','entregue'].includes(o.status)) semanas[chave].fechados++; });
  const historico = '<div class="card"><b>Histórico semanal</b>' +
    Object.keys(semanas).sort().reverse().map(k =>
      '<div style="display:flex;justify-content:space-between;color:#9fb6c9;margin-top:8px"><span>Semana de ' +
      k.split('-').reverse().slice(0,2).join('/') + '</span><span>' + semanas[k].fechados +
      ' fechados de ' + semanas[k].total + ' orçamentos</span></div>').join('') + '</div>';
  lista.innerHTML = visiveis.length ? visiveis.map(o =>
    '<div class="card"><b>' + o.cliente + '</b> <small>' + o.ref + '</small><br>' +
    o.aparelho + ' — ' + (o.servicos || []).join(', ') + '<br>' +
    (o.valor ? 'R$ ' + o.valor + ' ' : '') + (o.prazo ? '• ' + o.prazo + ' ' : '') +
    '<span class="badge ' + o.status + '">' + ROTULO[o.status] + '</span>' +
    (o.resposta === 'sim' ? '<div>✓ Cliente aprovou</div>' : o.resposta === 'nao' ? '<div>✗ Cliente não aprovou</div>' : '<div><small>Aguardando resposta do cliente</small></div>') +
    (o.obs ? '<div><small>' + o.obs + '</small></div>' : '') +
    '<div class="acoes"><button onclick=\\'compartilhar(' + JSON.stringify(o).replace(/'/g,'') + ')\\'>Compartilhar com o cliente</button>' +
    '<button onclick=\\'copiar(' + JSON.stringify(o).replace(/'/g,'') + ')\\'>Copiar link</button>' +
    '<button onclick=\\'window.open(linkCliente(' + JSON.stringify(o).replace(/'/g,'') + '))\\'>Ver como cliente</button>' +
    '<button onclick=\\'editar(' + JSON.stringify(o).replace(/'/g,'') + ')\\'>Editar</button>' +
    '<button onclick="excluir(' + o.id + ')">Excluir</button>' +
    STATUS.filter(st => st !== o.status).map(st =>
      '<button onclick="mudarStatus(' + o.id + ',\\'' + st + '\\')">' + ROTULO[st] + '</button>').join('') +
    '</div></div>').join('') + historico : '<p>Nenhum orçamento aqui ainda.</p>' + historico;
}
async function carregar() {
  try { const r = await fetch('/api/orcamentos'); dados = await r.json(); render(); }
  catch (e) { lista.innerHTML = '<p>Não consegui carregar. Tenta de novo.</p>'; }
}
carregar();
</script></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      const fotoSite = url.pathname.match(/^\/(foto-controle|foto-tmr|foto-placa)\.jpg$/);
      if (req.method === 'GET' && fotoSite) {
        const fs2 = require('fs'); const path2 = require('path');
        const arq = path2.join(__dirname, fotoSite[1] + '.jpg');
        if (fs2.existsSync(arq)) { res.writeHead(200, {'Content-Type':'image/jpeg'}); return res.end(fs2.readFileSync(arq)); }
        return erro(res, 404, 'foto nao encontrada');
      }
      if (req.method === 'GET' && (url.pathname === '/site' || url.pathname === '/')) {
        const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GamesTec — Peça seu orçamento</title>
<link rel="icon" href="/icon.png">
<style>body{margin:0;font-family:system-ui,sans-serif;color:#eaf6ff;background:radial-gradient(900px 500px at 80% -10%,#0e3a5f 0%,transparent 60%),radial-gradient(700px 420px at -10% 30%,#0a2c4a 0%,transparent 55%),#050f1c}
main{max-width:560px;margin:0 auto;padding:22px 16px 120px}
.topo{display:flex;align-items:center;gap:12px}.topo img{width:60px;height:60px;border-radius:14px;box-shadow:0 0 22px #38e1ff55}
h1{font-size:28px;margin:0;text-transform:uppercase;letter-spacing:.5px}.sub{color:#9fb6c9;font-size:14px}
h2{font-size:20px;margin:26px 0 10px;text-transform:uppercase}
.card{background:linear-gradient(160deg,#0d2440,#081a2e);border:1px solid #1b4d78;border-radius:22px;padding:18px;margin:14px 0;box-shadow:0 10px 30px #0007}
button{padding:14px;border:0;border-radius:14px;background:#0ea5e9;color:#fff;font-size:16px;font-weight:700;cursor:pointer}
.grande{width:100%;padding:17px;font-size:17px;background:linear-gradient(90deg,#22d3ee,#38e1ff);color:#04263b}
input,select{width:100%;box-sizing:border-box;padding:14px;margin:6px 0 12px;border-radius:14px;border:1px solid #1b4d78;background:#071627;color:#eaf6ff;font-size:16px}
label{font-size:14px;color:#9fb6c9}
.opcoes{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0 12px}
.opcoes label{display:flex;gap:8px;align-items:center;background:#071627;border:1px solid #1b4d78;border-radius:999px;padding:12px 14px;color:#cfe6f7;cursor:pointer}
.opcoes label:has(input:checked){background:#0ea5e9;border-color:#38e1ff;color:#04263b;font-weight:700}
.opcoes input{width:auto;margin:0;accent-color:#04263b}
.galeria{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}
.galeria figure{margin:0}.galeria img{width:100%;height:110px;object-fit:cover;border-radius:14px;border:1px solid #1b4d78}
.galeria figcaption{font-size:11px;color:#9fb6c9;text-align:center;margin-top:4px}
.avaliacao{color:#fde68a;font-weight:700}
.depo{border-top:1px solid #1b4d78;padding:12px 0}.depo:first-of-type{border-top:0}
.depo b{color:#38e1ff}.depo p{margin:4px 0;color:#cfe6f7}
.passo{display:flex;gap:12px;margin:12px 0}.passo i{flex:none;width:34px;height:34px;border-radius:50%;background:#0ea5e9;color:#04263b;font-weight:800;display:flex;align-items:center;justify-content:center;font-style:normal}
#gt{position:fixed;right:16px;bottom:16px;width:66px;height:66px;border-radius:50%;border:3px solid #38e1ff;background:#0b1e33;overflow:hidden;box-shadow:0 0 18px #0ea5e988;cursor:pointer;z-index:5}
#gt img{width:100%;height:100%;object-fit:cover}
#balao{position:fixed;right:16px;bottom:94px;background:#fff;color:#123;border-radius:14px;padding:12px 14px;max-width:240px;font-size:14px;box-shadow:0 8px 24px #0008;z-index:5}
#chat{display:none;position:fixed;right:16px;bottom:94px;width:min(330px,calc(100vw - 32px));background:#0b1e33;border:1px solid #1b4d78;border-radius:18px;padding:16px;box-shadow:0 12px 32px #000a;z-index:6}
#chat button{width:100%;margin-top:8px;background:#123a5c;font-size:14px;text-align:left}
.contatos{text-align:center;color:#9fb6c9;font-size:13px;margin-top:22px;line-height:1.9}
.contatos a{color:#38e1ff;text-decoration:none}</style></head><body><main>
<div class="topo"><img src="/icon.png" alt="GT"><div>
<h1>GamesTec</h1><div class="sub">Assistência técnica de video games — Araruama/RJ</div></div></div>
<div class="card"><b>Seu console ou controle com problema?</b>
<p style="color:#9fb6c9">Drift, superaquecimento, limpeza, analógicos Hall Effect e TMR. Peça o orçamento aqui embaixo: a gente recebe na hora e responde no seu WhatsApp. Valores a consultar.</p>
<p class="avaliacao">⭐ 4,9 no Google — 34 avaliações</p></div>
<h2>Peça seu orçamento</h2>
<div class="card">
<label>Seu nome</label><input id="nome" placeholder="Como podemos te chamar?">
<label>Seu WhatsApp</label><input id="fone" inputmode="tel" placeholder="(21) 99999-9999">
<label>Aparelho</label><select id="aparelho">
<option>Console PS5</option><option>Controle PS5</option><option>Console PS4</option><option>Controle PS4</option>
<option>Console Xbox Series</option><option>Console Xbox One</option><option>Controle Xbox</option>
<option>Console Switch</option><option>Controle Switch</option><option>Outro</option></select>
<label>Qual o problema?</label><div class="opcoes" id="problemas"></div>
<label>Algo mais?</label><input id="obs" placeholder="Conta pra gente (opcional)">
<button class="grande" onclick="enviar()">Enviar pedido</button>
<p id="msg" style="text-align:center"></p></div>
<h2>Por dentro da bancada</h2>
<div class="galeria">
<figure><img src="/foto-controle.jpg" alt="Controle PS5"><figcaption>Foto real da loja</figcaption></figure>
<figure><img src="/foto-tmr.jpg" alt="Analógico TMR verde"><figcaption>Foto real da loja</figcaption></figure>
<figure><img src="/foto-placa.jpg" alt="Placa com TMR"><figcaption>Foto real da loja</figcaption></figure></div>
<h2>Como funciona</h2>
<div class="card">
<div class="passo"><i>1</i><div><b>Você pede o orçamento</b><br><span style="color:#9fb6c9">Escolhe o aparelho e marca o problema aqui no site.</span></div></div>
<div class="passo"><i>2</i><div><b>A gente responde no WhatsApp</b><br><span style="color:#9fb6c9">Com o valor e o prazo, sem compromisso.</span></div></div>
<div class="passo"><i>3</i><div><b>Você traz o aparelho</b><br><span style="color:#9fb6c9">Estrada São Bento, 293, L1, Hawaii, Araruama/RJ.</span></div></div></div>
<h2>Quem já consertou, recomenda</h2>
<div class="card"><p class="avaliacao">⭐ 4,9 no Google — 34 avaliações</p>
<div class="depo"><b>Louise Sperduto</b><p>“Ótimo profissional, honesto e super educado. Pode confiar no trabalho dele!”</p></div>
<div class="depo"><b>Pedro Leite Vlad</b><p>“Muito bom lugar, o técnico é muito gente boa e bem transparente. Salvou meu 3ds e fez um ótimo serviço.”</p></div>
<div class="depo"><b>Miguel Viana</b><p>“Levei meu PS5 para a Gamestec e o atendimento foi excelente do início ao fim. Diagnóstico rápido, explicou claramente o problema e o conserto ficou perfeito.”</p></div>
<div class="depo"><b>Victor Nunes</b><p>“O serviço é de ótima qualidade e o preço é justo.”</p></div>
<div class="depo"><b>Ana Paula Santana Marques</b><p>“Excelente trabalho, muito eficiente no serviço e entrega no prazo combinado. Muito satisfeita.”</p></div></div>
<div class="contatos">📷 <a href="https://www.instagram.com/gamestecoficial/">@gamestecoficial</a><br>
📞 <a href="https://wa.me/5521979610292">(21) 97961-0292</a><br>
📍 Estrada São Bento, 293, L1, Hawaii, Araruama/RJ<br>
<a href="https://www.google.com/maps/search/?api=1&query=Estrada+S%C3%A3o+Bento+293+L1+Hawaii+Araruama+RJ">Ver no mapa</a></div>
</main>
<div id="balao">Oi, eu sou o GT! Como posso ajudar?</div>
<div id="chat"><b>GT · GamesTec</b> <span style="color:#86efac">● Online</span>
<p id="resposta" style="color:#cfe6f7">Toca numa dúvida que eu respondo:</p>
<button onclick="responder('Drift é quando o analógico mexe sozinho. A gente troca por Hall Effect ou TMR, sensor magnético sem contato, que não volta a dar drift.')">Meu controle está com drift</button>
<button onclick="responder('A limpeza completa inclui troca de pasta térmica ou metal líquido, conforme o aparelho. Valor a consultar no orçamento.')">Como é a limpeza?</button>
<button onclick="responder('Os valores são a consultar: monta o pedido aqui no site que a gente responde no seu WhatsApp com valor e prazo.')">Quanto custa?</button>
<button onclick="responder('Estamos na Estrada São Bento, 293, L1, Hawaii, Araruama/RJ.')">Onde fica a loja?</button>
<button style="background:#22c55e;color:#06281a;text-align:center" onclick="location.href='https://wa.me/5521979610292'">Chamar no WhatsApp</button></div>
<div id="gt" onclick="abrirChat()"><img src="/gt.png" alt="GT"></div>
<script>
const PROBLEMAS = ['Drift nos analógicos','Limpeza / manutenção','Esquentando / barulho','Não liga','Botões falhando','Bateria fraca','Não carrega','Fonte','Cooler','Carcaça quebrada','Outro problema'];
document.getElementById('problemas').innerHTML = PROBLEMAS.map(p =>
  '<label><input type="checkbox" value="' + p + '">' + p + '</label>').join('');
function abrirChat() {
  const c = document.getElementById('chat');
  c.style.display = c.style.display === 'block' ? 'none' : 'block';
  document.getElementById('balao').style.display = 'none';
}
function responder(t) { document.getElementById('resposta').textContent = t; }
async function enviar() {
  const marcados = [...document.querySelectorAll('#problemas input:checked')].map(i => i.value);
  if (!nome.value || !fone.value) { msg.textContent = 'Preenche seu nome e WhatsApp pra gente responder.'; return; }
  if (!marcados.length) { msg.textContent = 'Marca pelo menos um problema.'; return; }
  msg.textContent = 'Enviando...';
  try {
    const r = await fetch('/api/orcamentos', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ cliente: nome.value, aparelho: aparelho.value, servicos: marcados,
        origem: 'site', obs: 'WhatsApp do cliente: ' + fone.value + (obs.value ? ' — ' + obs.value : '') }) });
    if (!r.ok) throw new Error();
    msg.textContent = '✅ Pedido recebido! Abrindo o WhatsApp da GamesTec...';
    const texto = 'Olá! Sou ' + nome.value + ', pedi orçamento no site: ' + aparelho.value +
      ' — ' + marcados.join(', ') + '. Meu WhatsApp: ' + fone.value;
    setTimeout(() => { location.href = 'https://wa.me/5521979610292?text=' + encodeURIComponent(texto); }, 900);
  } catch (e) { msg.textContent = 'Não consegui enviar. Chama a gente no WhatsApp (21) 97961-0292.'; }
}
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
