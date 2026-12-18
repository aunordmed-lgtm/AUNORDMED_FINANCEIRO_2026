import { useState } from 'react'

// Página pública de emissão de NFS-e (BRANCO CONSULTORIA). Protegida por PIN no servidor.
const URL_FN = process.env.REACT_APP_SUPABASE_URL + '/functions/v1/emitir-nfse'
const KEY = process.env.REACT_APP_SUPABASE_ANON_KEY

function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }
function brl(v) { return Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) }
function dataBr(d) { const p = String(d).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d }
function fmtCnpj(c) { const d = String(c).replace(/\D/g, ''); return d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : c }

// Abre uma folha de impressão (o navegador permite imprimir ou Salvar como PDF).
function imprimirNota(r) {
  const w = window.open('', '_blank')
  if (!w) { alert('Permita pop-ups neste site para imprimir.'); return }
  const real = r.amb === 'producao'
  const h = [
    '<!doctype html><html><head><meta charset="utf-8"><title>NFS-e ' + esc(r.chave) + '</title>',
    '<style>body{font-family:Arial,sans-serif;color:#111;margin:24px;max-width:780px}h1{font-size:18px;margin:0}h2{font-size:12px;text-transform:uppercase;border-bottom:1px solid #999;margin:16px 0 6px;padding-bottom:2px}p{margin:3px 0;font-size:13px}.k{word-break:break-all;font-family:monospace;font-size:13px}.aviso{border:2px solid #c0392b;color:#c0392b;padding:8px;margin:12px 0;font-weight:bold;text-align:center}.pe{font-size:11px;color:#555;margin-top:18px}.bt{margin:0 0 16px;padding:8px 14px;font-size:14px}@media print{.bt{display:none}}</style></head><body>',
    '<button class="bt" onclick="window.print()">Imprimir / Salvar PDF</button>',
    '<h1>NFS-e - Nota Fiscal de Serviços Eletrônica (comprovante de emissão)</h1>',
    real ? '' : '<div class="aviso">EMITIDA EM HOMOLOGAÇÃO - SEM VALIDADE FISCAL</div>',
    '<h2>Chave de acesso</h2><p class="k">' + esc(r.chave) + '</p><p>Emitida em: ' + esc(r.em) + '</p>',
    '<h2>Prestador</h2><p><b>BRANCO CONSULTORIA LTDA</b></p><p>CNPJ: 64.846.513/0001-09 - Recife/PE - Simples Nacional</p>',
    '<h2>Tomador</h2><p><b>' + esc(r.nome) + '</b></p><p>CNPJ: ' + esc(fmtCnpj(r.cnpj)) + '</p>',
    '<h2>Serviço</h2><p>Competência: ' + esc(dataBr(r.comp)) + '</p><p>' + esc(r.desc) + '</p>',
    '<h2>Valores</h2><p>Valor do serviço: <b>' + esc(brl(r.valor)) + '</b></p><p>ISS retido pelo tomador: ' + (r.ret ? 'Sim' : 'Não') + '</p>',
    real ? '<p class="pe">Confirme a autenticidade em https://www.nfse.gov.br/ConsultaPublica informando a chave de acesso acima. O PDF oficial (DANFSe) também pode ser baixado nesse portal.</p>' : '',
    '</body></html>',
  ].join('')
  w.document.open(); w.document.write(h); w.document.close(); w.focus()
  setTimeout(function () { try { w.print() } catch (e) { /* o botão da folha também imprime */ } }, 400)
}

export function EmitirNota() {
  const [f, setF] = useState({ pin: '', cnpj: '', nome: '', comp: new Date().toISOString().slice(0, 10), valor: '', desc: '', ret: false, amb: 'homologacao' })
  const [msg, setMsg] = useState(null)
  const [rec, setRec] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = k => e => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })

  async function emitir() {
    if (f.amb === 'producao' && !window.confirm('Isto emitirá uma NOTA FISCAL REAL. Continuar?')) return
    setBusy(true); setMsg(null); setRec(null)
    try {
      const valor = parseFloat(String(f.valor).replace(/\./g, '').replace(',', '.'))
      const r = await fetch(URL_FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY, apikey: KEY },
        body: JSON.stringify({
          pin: f.pin, tomador_cnpj: f.cnpj, tomador_nome: f.nome.trim(), competencia: f.comp,
          valor: valor,
          descricao: f.desc.trim(), ret_iss: f.ret, ambiente: f.amb,
        }),
      })
      const j = await r.json()
      setMsg(j.ok ? { ok: true, t: 'Nota emitida. Chave: ' + (j.chaveAcesso || '(ver no sistema)') } : { ok: false, t: j.erro || 'Erro ao emitir' })
      if (j.ok) setRec({ chave: j.chaveAcesso || '', cnpj: f.cnpj, nome: f.nome.trim(), comp: f.comp, valor: valor, desc: f.desc.trim(), ret: f.ret, amb: f.amb, em: new Date().toLocaleString('pt-BR') })
    } catch (e) { setMsg({ ok: false, t: e.message }) }
    setBusy(false)
  }

  const box = { maxWidth: 460, margin: '32px auto', background: '#fff', borderRadius: 14, padding: 24, boxShadow: '0 2px 12px #0001', fontFamily: 'system-ui,sans-serif', color: '#1a2433' }
  const inp = { width: '100%', boxSizing: 'border-box', padding: 10, border: '1px solid #cfd6de', borderRadius: 8, font: 'inherit' }
  const lab = { display: 'block', fontSize: 12, fontWeight: 600, margin: '12px 0 4px' }
  return (
    <div style={{ background: '#f4f6f8', minHeight: '100vh', padding: 16 }}>
      <div style={box}>
        <h1 style={{ fontSize: 20, margin: 0 }}>🧾 Emitir NFS-e</h1>
        <p style={{ color: '#667', fontSize: 13, margin: '4px 0 12px' }}>BRANCO CONSULTORIA LTDA • Simples Nacional</p>
        <label style={lab}>PIN de acesso</label><input style={inp} type="password" autoComplete="off" value={f.pin} onChange={set('pin')} />
        <label style={lab}>CNPJ do tomador</label><input style={inp} inputMode="numeric" placeholder="00.000.000/0000-00" value={f.cnpj} onChange={set('cnpj')} />
        <label style={lab}>Nome / razão social do tomador</label><input style={inp} value={f.nome} onChange={set('nome')} />
        <label style={lab}>Competência</label><input style={inp} type="date" value={f.comp} onChange={set('comp')} />
        <label style={lab}>Valor bruto (R$)</label><input style={inp} inputMode="decimal" placeholder="0,00" value={f.valor} onChange={set('valor')} />
        <label style={lab}>Descrição do serviço</label><textarea style={inp} rows={3} value={f.desc} onChange={set('desc')} />
        <label style={{ ...lab, display: 'flex', gap: 8, alignItems: 'center', fontWeight: 400 }}><input type="checkbox" checked={f.ret} onChange={set('ret')} /> ISS retido pelo tomador</label>
        <label style={lab}>Ambiente</label>
        <select style={inp} value={f.amb} onChange={set('amb')}><option value="homologacao">Homologação (teste)</option><option value="producao">Produção (nota real)</option></select>
        <button disabled={busy} onClick={emitir} style={{ width: '100%', marginTop: 18, padding: 12, border: 0, borderRadius: 8, background: '#0a7d4f', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>{busy ? 'Emitindo...' : 'Emitir nota'}</button>
        {msg && <div style={{ marginTop: 14, fontSize: 14, wordBreak: 'break-word', color: msg.ok ? '#0a7d4f' : '#c0392b' }}>{msg.ok ? '✅ ' : '❌ '}{msg.t}</div>}
        {rec && <button onClick={() => imprimirNota(rec)} style={{ width: '100%', marginTop: 12, padding: 12, border: '2px solid #0a7d4f', borderRadius: 8, background: '#fff', color: '#0a7d4f', fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>🖨️ Imprimir / Salvar PDF</button>}
      </div>
    </div>
  )
}
