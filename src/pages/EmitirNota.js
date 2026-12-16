import { useState } from 'react'

// Página pública de emissão de NFS-e (BRANCO CONSULTORIA). Protegida por PIN no servidor.
const URL_FN = process.env.REACT_APP_SUPABASE_URL + '/functions/v1/emitir-nfse'
const KEY = process.env.REACT_APP_SUPABASE_ANON_KEY

export function EmitirNota() {
  const [f, setF] = useState({ pin: '', cnpj: '', nome: '', comp: new Date().toISOString().slice(0, 10), valor: '', desc: '', ret: false, amb: 'homologacao' })
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = k => e => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value })

  async function emitir() {
    if (f.amb === 'producao' && !window.confirm('Isto emitirá uma NOTA FISCAL REAL. Continuar?')) return
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(URL_FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY, apikey: KEY },
        body: JSON.stringify({
          pin: f.pin, tomador_cnpj: f.cnpj, tomador_nome: f.nome.trim(), competencia: f.comp,
          valor: parseFloat(String(f.valor).replace(/\./g, '').replace(',', '.')),
          descricao: f.desc.trim(), ret_iss: f.ret, ambiente: f.amb,
        }),
      })
      const j = await r.json()
      setMsg(j.ok ? { ok: true, t: 'Nota emitida. Chave: ' + (j.chaveAcesso || '(ver no sistema)') } : { ok: false, t: j.erro || 'Erro ao emitir' })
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
      </div>
    </div>
  )
}
