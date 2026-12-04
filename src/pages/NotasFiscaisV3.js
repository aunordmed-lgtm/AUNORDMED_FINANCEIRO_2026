// Notas fiscais v3 — lista focada no que está em aberto.
// Visões: A receber · A repassar · Conferência (até o dia 15) · Concluídas · Todas.
// O prazo de recebimento vem da Ficha do tomador (prazo_dias + base_prazo); o vencimento
// gravado na nota sempre tem prioridade. Mudança de etapa/status, edição, exclusão,
// comprovante e aviso por WhatsApp reaproveitam as funções que já existem em Notas.js.
import { useState, useEffect, useMemo, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { registrarAuditoria, emailLogado } from '../lib/auditoria'
import { brl } from '../lib/helpers'
import './NotasFiscaisV3.css'
import * as XLSX from 'xlsx'

const DIAS_ALERTA = 5
const DIA_LIMITE_CONFERENCIA = 15
const LIMITE_LINHAS = 150
const DAY = 864e5
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

const ETAPAS = {
  emitida: { label: 'Em aberto', tone: 'danger' },
  aguardando_aprovacao: { label: 'Aguardando aprovação', tone: 'info' },
  em_cobranca: { label: 'Em cobrança', tone: 'warn' },
  em_divergencia: { label: 'Divergência', tone: 'danger' },
  recebida: { label: 'Recebida', tone: 'success' },
  repassada: { label: 'Repassada ao médico', tone: 'brand' },
  encerrada: { label: 'Encerrada', tone: 'muted' },
}
const BASES = { emissao: 'da emissão', aceite: 'do aceite/aprovação', recebimento: 'do recebimento da nota pelo tomador' }
const BASES_CURTO = { emissao: 'emissão', aceite: 'aceite', recebimento: 'protocolo' }

/* ---------- utilitários ---------- */
const toDate = (v) => {
  if (!v) return null
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3])
  const d = new Date(v)
  return isNaN(d) ? null : d
}
const sod = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const diffDays = (a, b) => Math.round((sod(a) - sod(b)) / DAY)
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const ymKey = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : null)
const keyLabel = (k) => (k && /^\d{4}-\d{2}/.test(k) ? `${MESES[+k.slice(5, 7) - 1]}/${k.slice(0, 4)}` : '—')
const dm = (d) => (d ? d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '—')
const dmy = (d) => (d ? d.toLocaleDateString('pt-BR') : '—')
const digitos = (s) => String(s || '').replace(/\D/g, '')
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const chaveNome = (s) => semAcento(s).replace(/[^a-z0-9]/g, '')
const brlCurto = (v) => {
  const n = Number(v) || 0
  if (Math.abs(n) >= 1e6) return 'R$ ' + (n / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' mi'
  if (Math.abs(n) >= 1e5) return 'R$ ' + (n / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 0 }) + ' mil'
  return brl(n)
}
const nfCurta = (nf) => {
  const s = String(nf || '')
  if (s.length > 8 && /^\d+$/.test(s)) return String(Number(s.slice(-6)))
  return s || '—'
}

function etapaDe(n) {
  if (n.etapa && ETAPAS[n.etapa]) return n.etapa
  if (n.status === 'Paga ao médico') return 'repassada'
  if (n.status === 'Recebida') return 'recebida'
  return 'emitida'
}

function medicosDe(n) {
  if (Array.isArray(n.medicos_nota) && n.medicos_nota.length) return n.medicos_nota.map((m) => m.nome).filter(Boolean)
  if (n.nomes_medicos) return n.nomes_medicos.split(',').map((s) => s.trim()).filter(Boolean)
  return []
}

/* ---------- normalização + regras ---------- */
function normalizar(n, hoje, regra) {
  const etapa = etapaDe(n)
  const emissao = toDate(n.emissao)
  const rDias = regra && regra.prazo_dias != null && regra.prazo_dias !== '' ? Number(regra.prazo_dias) : null
  const rBase = rDias != null ? regra.base_prazo || 'emissao' : null
  const vencRegra = rDias != null && rBase === 'emissao' && emissao ? new Date(emissao.getTime() + rDias * DAY) : null
  const vencNota = toDate(n.data_vencimento)
  const venc = vencNota || vencRegra
  const vencOrigem = vencNota ? 'nota' : vencRegra ? 'regra' : null
  const pagaMedico = n.status === 'Paga ao médico' || etapa === 'repassada' || etapa === 'encerrada'
  const recebida = pagaMedico || n.status === 'Recebida' || etapa === 'recebida'
  const receb = toDate(n.data_recebimento)

  let prazo
  if (recebida) prazo = { k: 'recebida' }
  else if (!venc) prazo = { k: rDias != null ? 'aguarda_base' : 'sem_prazo' }
  else {
    const d = diffDays(venc, hoje)
    prazo = d < 0 ? { k: 'vencida', d } : d <= DIAS_ALERTA ? { k: 'breve', d } : { k: 'em_dia', d }
    if (emissao) {
      const total = Math.max(1, diffDays(venc, emissao))
      prazo.pct = Math.min(100, Math.max(0, (diffDays(hoje, emissao) / total) * 100))
    }
  }

  const bruto = Number(n.bruto) || 0
  const liquido = Number(n.recebido) || 0
  const esperado = n.valor_esperado_recebimento != null ? Number(n.valor_esperado_recebimento) : null
  return {
    raw: n, id: n.id, nf: n.nf || '', tomador: n.tomador || '—', cnpj: n.tomador_cnpj || '',
    medicos: medicosDe(n), comp: n.comp || null, emissao, venc, vencRegra, vencOrigem, receb, etapa,
    recebida, pagaMedico, bruto, liquido, esperado, realRecebido: n.valor_recebido_real != null ? Number(n.valor_recebido_real) : null,
    repasse: Number(n.total_repasse) || 0, margem: Number(n.margem) || 0,
    regra: rDias != null ? { dias: rDias, base: rBase } : null, temFicha: !!regra,
    prazo, conferida: !!n.conferida_em, conferidaEm: toDate(n.conferida_em), conferidaPor: n.conferida_por || '',
  }
}

// Checagens automáticas de conferência: o que o contador procuraria "no olho".
function checagens(x, duplicadas) {
  const out = []
  const add = (nivel, texto, curto) => out.push({ nivel, texto, curto })
  const c = digitos(x.cnpj)
  if (!c) add('warn', 'Tomador sem CNPJ/CPF na nota', 'Sem CNPJ')
  else if (c.length !== 14 && c.length !== 11) add('danger', `CNPJ/CPF do tomador inválido (${x.cnpj})`, 'CNPJ inválido')
  if (/Ã(?![OoEe])|�/.test(x.tomador)) add('warn', 'Nome do tomador com acentuação corrompida (ex.: "INFÃNCIA")', 'Nome c/ erro')
  if (!x.medicos.length) add('danger', 'Nenhum médico vinculado: repasse não calculado', 'Sem médico')
  if (!x.bruto) add('danger', 'Valor bruto zerado', 'Valor zerado')
  if (x.margem < 0) add('danger', `Margem negativa (${brl(x.margem)}): repasse maior que o líquido`, 'Prejuízo')
  if (!x.emissao) add('warn', 'Data de emissão não informada: prazo e conferência ficam imprecisos', 'Sem emissão')
  if (x.emissao && x.comp) {
    const dif = (x.emissao.getFullYear() * 12 + x.emissao.getMonth()) - (+x.comp.slice(0, 4) * 12 + +x.comp.slice(5, 7) - 1)
    if (dif < 0) add('danger', `Competência ${keyLabel(x.comp)} posterior à emissão (${dmy(x.emissao)})`, 'Competência futura')
    else if (dif > 2) add('warn', `Competência ${keyLabel(x.comp)} muito anterior à emissão (${dmy(x.emissao)})`, 'Competência antiga')
  } else if (!x.comp) add('warn', 'Competência não informada', 'Sem competência')
  if (duplicadas.has(x.id)) add('danger', 'Possível duplicidade: mesmo tomador, valor e competência em outra NF', 'Duplicidade?')
  if (x.realRecebido != null && x.esperado != null && Math.abs(x.realRecebido - x.esperado) > 0.01) {
    add('warn', `Recebido ${brl(x.realRecebido)} diferente do esperado ${brl(x.esperado)}`, 'Receb. ≠ esperado')
  }
  if (!x.recebida && !x.regra && !x.venc) add('warn', 'Tomador sem prazo de pagamento na ficha: vencimento não é monitorado', 'Sem regra')
  if (x.vencOrigem === 'nota' && x.vencRegra && Math.abs(diffDays(x.venc, x.vencRegra)) > 2) {
    add('warn', `Vencimento na nota (${dmy(x.venc)}) diferente da regra do tomador (${x.regra.dias} dias da emissão = ${dmy(x.vencRegra)})`, 'Venc. ≠ regra')
  }
  return out
}

/* ---------- peças visuais ---------- */
const IconSearch = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
)
function Pill({ tone = 'neutral', children, dot }) {
  return <span className={`nf3-pill ${tone}`}>{dot && <i className="nf3-dot" />}{children}</span>
}

function PrazoCell({ x, hoje }) {
  const p = x.prazo
  if (p.k === 'recebida') {
    if (x.pagaMedico) return <span className="nf3-mini">Recebida {x.receb ? dm(x.receb) : ''}</span>
    const d = x.receb ? diffDays(hoje, x.receb) : null
    return (
      <div className="nf3-prazo">
        <Pill tone={d != null && d > 3 ? 'warn' : 'success'} dot>Recebida{d != null ? ` há ${d}d` : ''}</Pill>
        <div className="nf3-mini" style={{ marginTop: 3 }}>repassar ao médico</div>
      </div>
    )
  }
  if (p.k === 'sem_prazo') {
    return <div className="nf3-prazo"><Pill tone="muted">Sem regra de prazo</Pill><div className="nf3-mini" style={{ marginTop: 3 }}>cadastre na ficha do tomador</div></div>
  }
  if (p.k === 'aguarda_base') {
    return <div className="nf3-prazo"><Pill tone="info" dot>Aguarda {BASES_CURTO[x.regra.base]}</Pill><div className="nf3-mini" style={{ marginTop: 3 }}>vence {x.regra.dias}d após o {BASES_CURTO[x.regra.base]}</div></div>
  }
  const map = {
    vencida: { tone: 'danger', txt: `Vencida há ${-p.d}d`, cor: 'var(--nf3-danger)' },
    breve: { tone: 'warn', txt: p.d === 0 ? 'Vence hoje' : `Vence em ${p.d}d`, cor: '#f79009' },
    em_dia: { tone: 'success', txt: `Em ${p.d} dias`, cor: 'var(--nf3-brand)' },
  }[p.k]
  return (
    <div className="nf3-prazo">
      <div className="nf3-prazo-top">
        <Pill tone={map.tone} dot>{map.txt}</Pill>
        <span className="nf3-mini" title={x.vencOrigem === 'regra' ? `Calculado: ${x.regra.dias} dias ${BASES[x.regra.base]}` : 'Vencimento informado na nota'}>{dm(x.venc)}</span>
      </div>
      {p.pct != null && <div className="nf3-prazo-bar"><i style={{ width: `${p.k === 'vencida' ? 100 : p.pct}%`, background: map.cor }} /></div>}
    </div>
  )
}

function Flags({ list, conferida }) {
  if (conferida) return <span className="nf3-flag ok">✓ Conferida</span>
  if (!list.length) return <span className="nf3-flag ok">Sem apontamentos</span>
  return (
    <div className="nf3-flags">
      {list.slice(0, 3).map((c, i) => <span key={i} className={`nf3-flag ${c.nivel === 'danger' ? 'danger' : ''}`} title={c.texto}>{c.curto}</span>)}
      {list.length > 3 && <span className="nf3-flag" title={list.slice(3).map((c) => c.texto).join('\n')}>+{list.length - 3}</span>}
    </div>
  )
}

/* ---------- dois painéis (estilo planilha) ---------- */
function statusNota(x) {
if (x.recebida) return { label: 'Recebida', tone: 'success' }
return ETAPAS[x.etapa] || ETAPAS.emitida
}

function SituacaoCell({ x }) {
const p = x.prazo
if (p.k === 'recebida') return <span className="nf3-sit ok">✓ Recebida{x.receb ? ` ${dm(x.receb)}` : ''}</span>
if (p.k === 'sem_prazo') return <span className="nf3-sit muted" title="Cadastre o prazo na ficha do tomador">Sem regra de prazo</span>
if (p.k === 'aguarda_base') return <span className="nf3-sit info">Aguarda {BASES_CURTO[x.regra.base]}</span>
if (p.k === 'vencida') return <span className="nf3-sit danger">Vencida há {-p.d} dia{p.d === -1 ? '' : 's'}</span>
const txt = p.d === 0 ? 'Vence hoje' : p.d === 1 ? 'Vence amanhã' : `Vence em ${p.d} dias`
return <span className="nf3-sit warn">{txt}</span>
}

function situacaoTexto(x) {
const p = x.prazo
if (p.k === 'recebida') return 'Recebida' + (x.receb ? ` ${dmy(x.receb)}` : '')
if (p.k === 'sem_prazo') return 'Sem regra de prazo'
if (p.k === 'aguarda_base') return `Aguarda ${BASES_CURTO[x.regra.base]}`
if (p.k === 'vencida') return `Vencida há ${-p.d} dia${p.d === -1 ? '' : 's'}`
return p.d === 0 ? 'Vence hoje' : p.d === 1 ? 'Vence amanhã' : `Vence em ${p.d} dias`
}

const CSS_PAINEIS = `
.nf3-paineis{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:12px;padding:12px}
@media(max-width:1200px){.nf3-paineis{grid-template-columns:1fr}}
.nf3-painel-tab{border:1px solid #e4e7ec;border-radius:10px;overflow-x:auto;background:#fff}
.nf3-painel-tit{padding:8px 12px;font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#14532d;background:#f0fdf4;border-bottom:1px solid #e4e7ec}
.nf3-tab2{width:100%}
.nf3-tab2 thead th{height:40px;box-sizing:border-box;white-space:nowrap;vertical-align:middle}
.nf3-tab2 tbody td{height:56px;box-sizing:border-box;padding-top:6px;padding-bottom:6px;vertical-align:middle;white-space:nowrap}
.nf3-tab2 .nf3-tom{max-width:230px;overflow:hidden;text-overflow:ellipsis}
.nf3-tab2 .c{text-align:center}
.nf3-sit{display:inline-block;min-width:128px;text-align:center;padding:3px 10px;border-radius:6px;font-size:12px;font-weight:700}
.nf3-sit.ok{color:#15803d}
.nf3-sit.danger{background:#fecaca;color:#b91c1c}
.nf3-sit.warn{background:#fde68a;color:#92400e}
.nf3-sit.info{background:#dbeafe;color:#1d4ed8}
.nf3-sit.muted{background:#f2f4f7;color:#667085;font-weight:600}
.nf3-venc-red{color:#dc2626;font-weight:700}
.nf3-rep{border:0;min-width:84px;padding:3px 10px;border-radius:6px;font-size:12px;font-weight:700;font-family:inherit;cursor:pointer}
.nf3-rep.pago{background:#ccfbf1;color:#0f766e}
.nf3-rep.pend{background:#fbcfe8;color:#be185d}
.nf3-kpis.nf3-kpis5{grid-template-columns:repeat(5,minmax(0,1fr))}
@media(max-width:1150px){.nf3-kpis.nf3-kpis5{grid-template-columns:repeat(2,minmax(0,1fr))}}
.nf3 .nf3-kpi{border-radius:14px;padding:16px 18px 14px;overflow:hidden;border-color:#eaecf0}
.nf3 .nf3-kpi::after{content:'';position:absolute;left:0;right:0;top:0;height:3px;background:#12b76a;opacity:.9}
.nf3 .nf3-kpi.danger::after{background:#f04438}
.nf3 .nf3-kpi.warn::after{background:#f79009}
.nf3 .nf3-kpi.roxo::after{background:#7a5af8}
.nf3 .nf3-kpi.roxo .nf3-kpi-val{color:#6941c6}
.nf3 .nf3-kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:650;color:#667085}
.nf3 .nf3-kpi-val{font-size:24px;font-variant-numeric:tabular-nums}
.nf3-filtro-ativo{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px;font-size:12.5px;color:#475467}
.nf3-filtro-ativo b{background:#ecfdf3;color:#067647;border:1px solid #abefc6;border-radius:999px;padding:3px 10px;font-weight:600}
.nf3-export{display:inline-flex;gap:6px}
.nf3-painel-tab{border-color:#eaecf0;border-radius:14px;box-shadow:0 1px 2px rgba(16,24,40,.05)}
.nf3-painel-tit{background:#fff;color:#344054;display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #f2f4f7}
.nf3-painel-tit::before{content:'';width:8px;height:8px;border-radius:50%;background:#12b76a}
.nf3-paineis>.nf3-painel-tab:nth-child(2) .nf3-painel-tit::before{background:#7a5af8}
.nf3-tab2 thead th{background:#f9fafb;color:#667085;font-size:11px;text-transform:uppercase;letter-spacing:.05em;font-weight:600;border-bottom:1px solid #eaecf0}
.nf3-tab2 tbody td{border-bottom:1px solid #f2f4f7}
.nf3-tab2 th,.nf3-tab2 td{padding-left:10px;padding-right:10px}
.nf3-tab2 tbody tr:last-child td{border-bottom:0}
.nf3-tab2 .nf3-val{font-variant-numeric:tabular-nums}
.nf3-sit,.nf3-rep{border-radius:999px}
.nf3-sit.ok{background:#ecfdf3;color:#067647}
.nf3-sit.danger{background:#fef3f2;color:#b42318;box-shadow:inset 0 0 0 1px #fecdca}
.nf3-sit.warn{background:#fffaeb;color:#b54708;box-shadow:inset 0 0 0 1px #fedf89}
.nf3-sit.info{background:#eff8ff;color:#175cd3}
.nf3-rep.pago{background:#f0fdf9;color:#107569;box-shadow:inset 0 0 0 1px #99f6e0}
.nf3-rep.pend{background:#fdf2fa;color:#c11574;box-shadow:inset 0 0 0 1px #fcceee}
`

/* ---------- gaveta de detalhes ---------- */
function Drawer({ x, checks, onClose, onPatch, onMudarEtapa, onEditar, onExcluir, onComprovante, onAvisar, onAbrirTomadores }) {
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  const e = ETAPAS[x.etapa]
  return (
    <>
      <div className="nf3-overlay" onClick={onClose} />
      <aside className="nf3-drawer" role="dialog" aria-label={`Nota ${x.nf}`}>
        <div className="nf3-dhead">
          <div className="nf3-dhead-top">
            <div>
              <div className="nf3-mini">Nota fiscal</div>
              <div className="nf3-dtitle">{x.nf || '—'}</div>
            </div>
            <Pill tone={e.tone} dot>{e.label}</Pill>
            <button className="nf3-x" onClick={onClose} aria-label="Fechar">×</button>
          </div>
          <div style={{ marginTop: 10, fontWeight: 550 }}>{x.tomador}</div>
          <div className="nf3-mini">{x.cnpj || 'CNPJ não informado'} · Competência {keyLabel(x.comp)}</div>
        </div>

        <div className="nf3-dbody">
          <section>
            <div className="nf3-sec-title">Etapa</div>
            <select className="nf3-select" style={{ maxWidth: '100%', width: '100%' }} value={x.etapa} onChange={(ev) => onMudarEtapa(x.raw, ev.target.value)}>
              {Object.entries(ETAPAS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </section>

          <section>
            <div className="nf3-sec-title">Prazos</div>
            <div className="nf3-grid">
              <div className="nf3-cell"><small>Emissão</small><b>{dmy(x.emissao)}</b></div>
              <div className="nf3-cell" style={x.prazo.k === 'vencida' ? { borderColor: '#f8c6c1', background: 'var(--nf3-danger-soft)' } : null}>
                <small>Vencimento {x.vencOrigem === 'regra' ? '· calculado' : x.vencOrigem === 'nota' ? '· na nota' : ''}</small>
                <input type="date" value={x.venc ? isoDate(x.venc) : ''} onChange={(ev) => onPatch(x, { data_vencimento: ev.target.value || null }, 'Vencimento atualizado')} />
              </div>
              <div className="nf3-cell"><small>Recebimento</small><b>{dmy(x.receb)}</b></div>
            </div>
            <div className="nf3-regra">
              {x.regra
                ? <span><b>Regra do tomador:</b> {x.regra.dias} dias {BASES[x.regra.base]}{x.vencRegra ? ` → ${dmy(x.vencRegra)}` : ''}</span>
                : <span><b>Tomador sem prazo na ficha.</b> Defina o vencimento acima ou cadastre a regra em Tomadores.</span>}
              {onAbrirTomadores && <button className="nf3-btn sm ghost" onClick={onAbrirTomadores}>{x.regra ? 'Ver tomadores' : 'Cadastrar prazo'}</button>}
            </div>
            {x.prazo.k === 'aguarda_base' && (
              <label className="nf3-regra nf3-regra-info">
                <span>Data do {BASES_CURTO[x.regra.base]} pelo tomador:</span>
                <input type="date" className="nf3-select" style={{ maxWidth: 170 }} onChange={(ev) => {
                  const d = toDate(ev.target.value)
                  if (d) onPatch(x, { data_vencimento: isoDate(new Date(d.getTime() + x.regra.dias * DAY)) }, 'Vencimento calculado')
                }} />
              </label>
            )}
          </section>

          <section>
            <div className="nf3-sec-title">Valores</div>
            <div className="nf3-grid">
              <div className="nf3-cell"><small>Bruto</small><b>{brl(x.bruto)}</b></div>
              <div className="nf3-cell"><small>Líquido (após impostos)</small><b>{brl(x.liquido)}</b></div>
              <div className="nf3-cell"><small>A receber do tomador</small><b>{brl(x.esperado != null ? x.esperado : x.bruto)}</b></div>
              <div className="nf3-cell"><small>Repasse médico</small><b>{brl(x.repasse)}</b></div>
              <div className="nf3-cell"><small>Margem</small><b style={{ color: x.margem < 0 ? 'var(--nf3-danger)' : 'var(--nf3-ok)' }}>{brl(x.margem)}</b></div>
              <div className="nf3-cell"><small>Recebido de fato</small><b>{x.realRecebido != null ? brl(x.realRecebido) : '—'}</b></div>
            </div>
          </section>

          <section>
            <div className="nf3-sec-title">
              Conferência {x.conferida && <span style={{ marginLeft: 8 }}><Pill tone="success">Conferida {x.conferidaEm ? dm(x.conferidaEm) : ''}{x.conferidaPor ? ` · ${x.conferidaPor.split('@')[0]}` : ''}</Pill></span>}
            </div>
            <div className="nf3-checks">
              {checks.length === 0 && (
                <div className="nf3-check"><span className="nf3-check-ico ok">✓</span><div>Nenhum apontamento automático. Confira descrição e retenções no PDF antes de marcar.</div></div>
              )}
              {checks.map((c, i) => (
                <div key={i} className="nf3-check"><span className={`nf3-check-ico ${c.nivel}`}>!</span><div>{c.texto}</div></div>
              ))}
            </div>
          </section>

          <section>
            <div className="nf3-sec-title">Médico(s)</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {x.medicos.length ? x.medicos.map((m) => <Pill key={m} tone="brand">{m}</Pill>) : <span className="nf3-mini">Nenhum vinculado</span>}
            </div>
          </section>

          {x.raw.obs && (
            <section>
              <div className="nf3-sec-title">Observações</div>
              <div style={{ whiteSpace: 'pre-wrap', color: 'var(--nf3-text-2)' }}>{x.raw.obs}</div>
            </section>
          )}
        </div>

        <div className="nf3-dfoot">
          {x.conferida
            ? <button className="nf3-btn" onClick={() => onPatch(x, { conferida_em: null, conferida_por: null }, 'Conferência desfeita')}>Desfazer conferência</button>
            : <button className="nf3-btn primary" onClick={() => onPatch(x, 'conferir', 'Nota marcada como conferida')}>✓ Marcar como conferida</button>}
          {x.etapa !== 'em_divergencia' && !x.recebida && (
            <button className="nf3-btn" onClick={() => onMudarEtapa(x.raw, 'em_divergencia')}>Apontar erro</button>
          )}
          <span style={{ flex: 1 }} />
          <button className="nf3-btn ghost" title="Gerar comprovante para os médicos" onClick={() => onComprovante(x.raw)}>🧾</button>
          <button className="nf3-btn ghost" title="Avisar médico(s) por WhatsApp que a NF foi emitida" onClick={() => onAvisar(x.raw)}>📨</button>
          <button className="nf3-btn ghost" onClick={() => onEditar(x.raw)}>Editar</button>
          <button className="nf3-btn ghost danger" onClick={() => onExcluir(x.raw.id)}>Excluir</button>
        </div>
      </aside>
    </>
  )
}

/* ---------- tela ---------- */
export function NotasFiscaisV3({ notas, tomadores = [], onRefresh, onMudarEtapa, onEditar, onExcluir, onComprovante, onAvisar, onAbrirTomadores }) {
  const [hoje] = useState(() => sod(new Date()))
  const [local, setLocal] = useState({})
  const [view, setView] = useState('receber')
  const [chip, setChip] = useState('todas')
  const [busca, setBusca] = useState('')
  const [tomador, setTomador] = useState('')
  const [medico, setMedico] = useState('')
  const [confMes, setConfMes] = useState('alvo')
  const [confFiltro, setConfFiltro] = useState('pendentes')
  const [sort, setSort] = useState({ k: 'prazo', dir: 1 })
  const [sel, setSel] = useState(() => new Set())
  const [abertaId, setAbertaId] = useState(null)
  const [limite, setLimite] = useState(LIMITE_LINHAS)
  const [toast, setToast] = useState(null)
  const toastT = useRef()

  // Alterações otimistas são descartadas quando os dados chegam atualizados do banco
  useEffect(() => { setLocal({}) }, [notas])
  useEffect(() => () => clearTimeout(toastT.current), [])
  const avisar = (msg) => {
    setToast(msg)
    clearTimeout(toastT.current)
    toastT.current = setTimeout(() => setToast(null), 2600)
  }

  // Regra de prazo por tomador: casa pelo CNPJ e, se não houver, pelo nome
  const regraDe = useMemo(() => {
    const porCnpj = new Map()
    const porNome = new Map()
    tomadores.forEach((t) => {
      const c = digitos(t.cnpj)
      if (c && (!porCnpj.has(c) || t.prazo_dias != null)) porCnpj.set(c, t)
      const k = chaveNome(t.nome)
      if (k && (!porNome.has(k) || t.prazo_dias != null)) porNome.set(k, t)
    })
    return (n) => {
      const a = porCnpj.get(digitos(n.tomador_cnpj))
      const b = porNome.get(chaveNome(n.tomador))
      if (a && a.prazo_dias != null) return a
      if (b && b.prazo_dias != null) return b
      return a || b || null
    }
  }, [tomadores])

  const lista0 = useMemo(
    () => notas.map((n) => normalizar(local[n.id] ? { ...n, ...local[n.id] } : n, hoje, regraDe(n))),
    [notas, local, hoje, regraDe]
  )
// O painel (balões e contagens das abas) segue os filtros de tomador, médico e busca
const passaFiltros = useMemo(() => {
const q = semAcento(busca.trim())
return (x) => {
if (tomador && x.tomador !== tomador) return false
if (medico && !x.medicos.includes(medico)) return false
if (q && !semAcento(`${x.nf} ${x.tomador} ${x.medicos.join(' ')} ${x.cnpj}`).includes(q)) return false
return true
}
}, [busca, tomador, medico])
const listaF = useMemo(() => lista0.filter(passaFiltros), [lista0, passaFiltros])


  const duplicadas = useMemo(() => {
    const g = new Map()
    const dup = new Set()
    lista0.forEach((x) => {
      const k = `${chaveNome(x.tomador)}|${x.bruto.toFixed(2)}|${x.comp}`
      if (!g.has(k)) g.set(k, [])
      g.get(k).push(x.id)
    })
    g.forEach((ids) => { if (ids.length > 1) ids.forEach((id) => dup.add(id)) })
    return dup
  }, [lista0])
  const checksPorId = useMemo(() => {
    const m = new Map()
    lista0.forEach((x) => m.set(x.id, checagens(x, duplicadas)))
    return m
  }, [lista0, duplicadas])

  const jan = useMemo(() => {
    const alvo = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1)
    const lim = new Date(hoje.getFullYear(), hoje.getMonth(), DIA_LIMITE_CONFERENCIA)
    return { alvoKey: ymKey(alvo), atualKey: ymKey(hoje), limite: lim, dias: diffDays(lim, hoje) }
  }, [hoje])

  const grupos = useMemo(() => {
    const mesDaNota = (x) => ymKey(x.emissao) || x.comp
    const aReceber = listaF.filter((x) => !x.recebida && x.etapa !== 'encerrada')
    return {
      aReceber,
      aRepassar: listaF.filter((x) => x.recebida && !x.pagaMedico),
      concluidas: listaF.filter((x) => x.pagaMedico),
      confAlvo: listaF.filter((x) => mesDaNota(x) === jan.alvoKey),
      confAtual: listaF.filter((x) => mesDaNota(x) === jan.atualKey),
      vencidas: aReceber.filter((x) => x.prazo.k === 'vencida'),
      breve: aReceber.filter((x) => x.prazo.k === 'breve'),
      semPrazo: aReceber.filter((x) => x.prazo.k === 'sem_prazo'),
      aguardando: aReceber.filter((x) => x.prazo.k === 'aguarda_base'),
      diverg: aReceber.filter((x) => x.etapa === 'em_divergencia'),
    }
  }, [listaF, jan])
  const { aReceber, aRepassar, concluidas, confAlvo, confAtual, vencidas, breve, semPrazo, aguardando, diverg } = grupos
  const confPend = confAlvo.filter((x) => !x.conferida)
  const confPendAtual = confAtual.filter((x) => !x.conferida)
  const tomSemRegra = new Set(semPrazo.map((x) => x.tomador)).size
  const soma = (arr, k = 'bruto') => arr.reduce((s, x) => s + x[k], 0)

  const opcoesTomador = useMemo(() => [...new Set(lista0.map((x) => x.tomador))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [lista0])
  const opcoesMedico = useMemo(() => [...new Set(lista0.flatMap((x) => x.medicos))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [lista0])

  const base = view === 'receber' ? aReceber
    : view === 'repassar' ? aRepassar
      : view === 'conferencia' ? (confMes === 'alvo' ? confAlvo : confAtual)
        : view === 'concluidas' ? concluidas : listaF

  const lista = useMemo(() => {
    const q = semAcento(busca.trim())
    const l = base.filter((x) => {
      if (view === 'receber' && chip !== 'todas') {
        if (chip === 'vencidas' && x.prazo.k !== 'vencida') return false
        if (chip === 'breve' && x.prazo.k !== 'breve') return false
        if (chip === 'aguarda' && x.prazo.k !== 'aguarda_base') return false
        if (chip === 'sem_prazo' && x.prazo.k !== 'sem_prazo') return false
        if (chip === 'divergencia' && x.etapa !== 'em_divergencia') return false
      }
      if (view === 'conferencia') {
        const c = checksPorId.get(x.id) || []
        if (confFiltro === 'pendentes' && x.conferida) return false
        if (confFiltro === 'problemas' && (x.conferida || !c.length)) return false
        if (confFiltro === 'conferidas' && !x.conferida) return false
      }
      if (tomador && x.tomador !== tomador) return false
      if (medico && !x.medicos.includes(medico)) return false
      if (q && !semAcento(`${x.nf} ${x.tomador} ${x.medicos.join(' ')} ${x.cnpj}`).includes(q)) return false
      return true
    })
    const rank = { vencida: 0, breve: 1, em_dia: 2, aguarda_base: 3, sem_prazo: 4, recebida: 5 }
    const val = (x) => {
      switch (sort.k) {
        case 'prazo':
          if (view === 'conferencia') return -((checksPorId.get(x.id) || []).length)
          if (x.prazo.k === 'recebida') return 5e6 + (x.receb ? x.receb.getTime() / DAY : 0)
          return rank[x.prazo.k] * 1e6 + (x.prazo.d || 0)
        case 'comp': return x.comp || ''
case 'nf': return Number(digitos(x.nf)) || 0
        case 'tomador': return semAcento(x.tomador)
        case 'medico': return semAcento(x.medicos[0])
        case 'valor': return x.bruto
        case 'emissao': return x.emissao ? x.emissao.getTime() : 0
        case 'etapa': return Object.keys(ETAPAS).indexOf(x.etapa)
        default: return 0
      }
    }
    return l.sort((a, b) => {
      const va = val(a)
      const vb = val(b)
      return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir
    })
  }, [base, busca, chip, tomador, medico, view, confFiltro, sort, checksPorId])

  useEffect(() => { setSel(new Set()); setLimite(LIMITE_LINHAS) }, [view, chip, busca, tomador, medico, confMes, confFiltro])

  /* ---------- ações ---------- */
  const SQL_AVISO = 'Rode o SQL_CONFERENCIA_NOTAS.sql no Supabase (cria as colunas de conferência).'
  const montarPatch = async (p) => (p === 'conferir' ? { conferida_em: new Date().toISOString(), conferida_por: await emailLogado() } : p)

  const patch = async (x, p, msg) => {
    const dados = await montarPatch(p)
    setLocal((l) => ({ ...l, [x.id]: { ...(l[x.id] || {}), ...dados } }))
    const { error } = await supabase.from('notas_fiscais').update(dados).eq('id', x.id)
    if (error) {
      setLocal((l) => { const c = { ...l }; delete c[x.id]; return c })
      avisar('Erro ao salvar: ' + (/conferida/.test(error.message) ? SQL_AVISO : error.message))
      return
    }
    registrarAuditoria(dados.conferida_em ? 'nota_conferida' : 'nota_editada', x.id, { nf: x.nf, ...dados })
    avisar(msg || 'Nota atualizada')
    onRefresh()
  }

  const patchLote = async (p, msg) => {
    const ids = [...sel]
    const dados = await montarPatch(p)
    setLocal((l) => { const c = { ...l }; ids.forEach((id) => { c[id] = { ...(c[id] || {}), ...dados } }); return c })
    const { error } = await supabase.from('notas_fiscais').update(dados).in('id', ids)
    if (error) {
      setLocal({})
      avisar('Erro ao salvar: ' + (/conferida/.test(error.message) ? SQL_AVISO : error.message))
      return
    }
    setSel(new Set())
    avisar(msg.replace('{n}', ids.length))
    onRefresh()
  }

  const loteVenc = () => {
    const v = window.prompt('Vencimento para as notas selecionadas (dd/mm/aaaa):')
    const m = String(v || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
    if (!m) return
    patchLote({ data_vencimento: `${m[3]}-${m[2]}-${m[1]}` }, 'Vencimento definido em {n} nota(s)')
  }

  const loteEtapa = async (etapa, msg) => {
    const alvo = lista0.filter((x) => sel.has(x.id))
    for (const x of alvo) {
      // sequencial: cada troca de status pode sincronizar o extrato
      // eslint-disable-next-line no-await-in-loop
      await onMudarEtapa(x.raw, etapa)
    }
    setSel(new Set())
    avisar(msg.replace('{n}', alvo.length))
  }

  const alternarRepasse = async (x) => {
if (!x.recebida) { avisar('Esta nota ainda não foi recebida do tomador'); return }
const marcar = !x.pagaMedico
const ok = window.confirm(marcar ? `Marcar a NF ${nfCurta(x.nf)} como paga ao médico?` : `Desfazer o pagamento ao médico da NF ${nfCurta(x.nf)}?`)
if (!ok) return
await supabase.from('notas_fiscais').update({ data_pagamento: marcar ? isoDate(new Date()) : null }).eq('id', x.id)
await onMudarEtapa(x.raw, marcar ? 'repassada' : 'recebida')
avisar(marcar ? 'Repasse marcado como pago' : 'Repasse voltou para pendente')
}
/* ---------- filtros ativos + exportação (Excel / PDF) ---------- */
const NOMES_VIEW = { receber: 'Em aberto', repassar: 'A repassar', conferencia: 'Conferência', concluidas: 'Concluídas', todas: 'Todas' }
const NOMES_CHIP = { vencidas: 'Vencidas', breve: `Vencem em até ${DIAS_ALERTA} dias`, aguarda: 'Aguardando aceite', sem_prazo: 'Sem regra', divergencia: 'Divergência' }
const filtrosPainel = [tomador && `Tomador: ${tomador}`, medico && `Médico: ${medico}`, busca.trim() && `Busca: "${busca.trim()}"`].filter(Boolean)
const filtrosExport = [...filtrosPainel, view === 'receber' && chip !== 'todas' && NOMES_CHIP[chip]].filter(Boolean)
const limparFiltros = () => { setBusca(''); setTomador(''); setMedico('') }
const aReceberDe = (x) => (x.esperado != null ? x.esperado : x.bruto)
const pagoEmDe = (x) => toDate(x.raw.data_pagamento) || (x.etapa === 'repassada' ? toDate(x.raw.etapa_atualizada_em) : null)
const nomeArquivo = (ext) => `Notas_${semAcento(NOMES_VIEW[view]).replace(/\s+/g, '_')}_${isoDate(hoje)}.${ext}`

const exportarExcel = () => {
if (!lista.length) return
const cab = ['Competência', 'NF', 'Tomador', 'CNPJ/CPF', 'Médico(s)', 'Emissão', 'Bruto', 'Líquido', 'A receber', 'Status da nota', 'Prazo de recebimento', 'Situação da cobrança', 'Repasse médico', 'Status do repasse', 'Pago ao médico em']
const linhas = lista.map((x) => {
const pg = x.pagaMedico ? pagoEmDe(x) : null
return [keyLabel(x.comp), x.nf, x.tomador, x.cnpj, x.medicos.join(', '), x.emissao ? dmy(x.emissao) : '', x.bruto, x.liquido, aReceberDe(x), statusNota(x).label, x.venc ? dmy(x.venc) : '', situacaoTexto(x), x.repasse, x.pagaMedico ? 'Pago' : 'Pendente', pg ? dmy(pg) : '']
})
const total = ['TOTAL', `${lista.length} nota(s)`, '', '', '', '', soma(lista), soma(lista, 'liquido'), lista.reduce((s, x) => s + aReceberDe(x), 0), '', '', '', soma(lista, 'repasse'), '', '']
const info = [[`Notas fiscais — ${NOMES_VIEW[view]}`], [`Gerado em ${dmy(new Date())}${filtrosExport.length ? ' · ' + filtrosExport.join(' · ') : ''}`], []]
const ws = XLSX.utils.aoa_to_sheet([...info, cab, ...linhas, total])
const r0 = info.length
for (let r = r0 + 1; r <= r0 + linhas.length + 1; r++) {
[6, 7, 8, 12].forEach((c) => {
const cel = ws[XLSX.utils.encode_cell({ r, c })]
if (cel && typeof cel.v === 'number') cel.z = '"R$" #,##0.00'
})
}
ws['!cols'] = [11, 16, 42, 20, 32, 12, 14, 14, 14, 16, 14, 22, 15, 15, 15].map((w) => ({ wch: w }))
ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: r0, c: 0 }, e: { r: r0 + linhas.length, c: cab.length - 1 } }) }
const wb = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(wb, ws, NOMES_VIEW[view])
XLSX.writeFile(wb, nomeArquivo('xlsx'))
avisar('Excel gerado')
}

const exportarPDF = () => {
if (!lista.length) return
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const venc = lista.filter((x) => x.prazo.k === 'vencida')
const resumo = [
['Notas', String(lista.length)],
['Faturado (bruto)', brl(soma(lista))],
['A receber', brl(lista.reduce((s, x) => s + aReceberDe(x), 0))],
['Vencidas', `${venc.length} · ${brl(soma(venc))}`],
['Repasse médico', brl(soma(lista, 'repasse'))],
]
const cls = (x) => (x.prazo.k === 'vencida' ? 'v' : x.prazo.k === 'recebida' ? 'ok' : x.prazo.k === 'sem_prazo' ? 'm' : 'a')
const linhas = lista.map((x) => {
const pg = x.pagaMedico ? pagoEmDe(x) : null
const st = statusNota(x)
return `<tr><td>${esc(keyLabel(x.comp))}</td><td>${esc(nfCurta(x.nf))}</td><td class="tom">${esc(x.tomador)}<small>${esc(x.medicos.join(', ') || 'sem médico')}</small></td><td>${esc(x.emissao ? dmy(x.emissao) : '—')}</td><td class="r">${esc(brl(x.bruto))}</td><td><span class="p ${x.recebida ? 'ok' : 'v'}">${esc(st.label)}</span></td><td class="${x.prazo.k === 'vencida' ? 'red' : ''}">${esc(x.venc ? dmy(x.venc) : '—')}</td><td><span class="p ${cls(x)}">${esc(situacaoTexto(x))}</span></td><td class="r">${esc(brl(x.repasse))}</td><td><span class="p ${x.pagaMedico ? 'pg' : 'pd'}">${x.pagaMedico ? 'Pago' : 'Pendente'}</span></td><td>${esc(pg ? dmy(pg) : '')}</td></tr>`
}).join('')
const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(nomeArquivo('pdf'))}</title><style>
@page{size:A4 landscape;margin:10mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font-family:Inter,'Segoe UI',Arial,sans-serif;color:#101828;font-size:9.5px;margin:0}
h1{font-size:17px;margin:0;letter-spacing:-.01em}.sub{color:#667085;margin:3px 0 12px;font-size:10px}
.kpis{display:flex;gap:8px;margin-bottom:12px}.kpi{flex:1;border:1px solid #eaecf0;border-radius:8px;padding:7px 10px}
.kpi span{display:block;font-size:8px;text-transform:uppercase;letter-spacing:.06em;color:#667085;font-weight:600}.kpi b{font-size:13px}
table{width:100%;border-collapse:collapse}th{background:#f9fafb;color:#475467;font-size:8px;text-transform:uppercase;letter-spacing:.04em;text-align:left;padding:6px;border-bottom:1px solid #eaecf0}
td{padding:5px 6px;border-bottom:1px solid #f2f4f7;vertical-align:middle;white-space:nowrap}tr{page-break-inside:avoid}
.r{text-align:right;font-variant-numeric:tabular-nums}.tom{white-space:normal;max-width:220px}.tom small{display:block;color:#667085;font-size:8px}
.red{color:#d92d20;font-weight:700}.p{display:inline-block;padding:2px 8px;border-radius:99px;font-weight:600;font-size:8.5px}
.p.ok{background:#ecfdf3;color:#067647}.p.v{background:#fef3f2;color:#b42318}.p.a{background:#fffaeb;color:#b54708}.p.m{background:#f2f4f7;color:#475467}
.p.pg{background:#f0fdf9;color:#107569}.p.pd{background:#fdf2fa;color:#c11574}
tfoot td{font-weight:700;border-top:1px solid #d0d5dd;border-bottom:0}
</style></head><body>
<h1>Notas fiscais — ${esc(NOMES_VIEW[view])}</h1>
<div class="sub">AunordMED Financeiro · gerado em ${esc(dmy(new Date()))}${filtrosExport.length ? ' · ' + esc(filtrosExport.join(' · ')) : ''}</div>
<div class="kpis">${resumo.map(([k, v]) => `<div class="kpi"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>
<table><thead><tr><th>Comp.</th><th>NF</th><th>Tomador / médico</th><th>Emissão</th><th class="r">Bruto</th><th>Status da nota</th><th>Prazo receb.</th><th>Situação da cobrança</th><th class="r">Repasse médico</th><th>Status repasse</th><th>Pago ao médico em</th></tr></thead>
<tbody>${linhas}</tbody>
<tfoot><tr><td colspan="4">${lista.length} nota(s)</td><td class="r">${esc(brl(soma(lista)))}</td><td colspan="3"></td><td class="r">${esc(brl(soma(lista, 'repasse')))}</td><td colspan="2"></td></tr></tfoot></table>
</body></html>`
const w = window.open('', '_blank')
if (!w) { avisar('Permita pop-ups deste site para gerar o PDF'); return }
w.document.open()
w.document.write(html)
w.document.close()
w.focus()
setTimeout(() => w.print(), 400)
}


const irPara = (v, c = 'todas') => { setView(v); setChip(c) }
  const ordenar = (k) => setSort((s) => (s.k === k ? { k, dir: -s.dir } : { k, dir: 1 }))
  const aberta = abertaId != null ? lista0.find((x) => x.id === abertaId) : null
  const visiveis = lista.slice(0, limite)
  const todosSel = visiveis.length > 0 && visiveis.every((x) => sel.has(x.id))
  const toggleTodos = () => setSel(todosSel ? new Set() : new Set(visiveis.map((x) => x.id)))
  const toggle = (id) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const confPct = confAlvo.length ? Math.round(((confAlvo.length - confPend.length) / confAlvo.length) * 100) : 100

  /* ---------- aviso do dia 15 ---------- */
  let banner = null
  if (jan.dias >= 0 && confPend.length) {
    banner = (
      <div className={`nf3-banner ${jan.dias <= 3 ? 'danger' : 'warn'}`}>
        <div className="nf3-banner-ico">{jan.dias}d</div>
        <div><b>{confPend.length} nota(s) de {keyLabel(jan.alvoKey)} ainda não conferida(s).</b> Prazo para identificar emissão errada (cancelar/substituir) até <b>{dm(jan.limite)}</b>{jan.dias === 0 ? ': é hoje.' : `: faltam ${jan.dias} dia(s).`}</div>
        <button className="nf3-btn sm" onClick={() => { irPara('conferencia'); setConfMes('alvo'); setConfFiltro('pendentes') }}>Conferir agora →</button>
      </div>
    )
  } else if (jan.dias < 0 && confPendAtual.length) {
    banner = (
      <div className="nf3-banner warn">
        <div className="nf3-banner-ico">!</div>
        <div><b>{confPendAtual.length} nota(s) de {keyLabel(jan.atualKey)} sem conferência.</b> Adiante agora para não acumular até o dia {DIA_LIMITE_CONFERENCIA} do próximo mês.</div>
        <button className="nf3-btn sm" onClick={() => { irPara('conferencia'); setConfMes('atual') }}>Conferir →</button>
      </div>
    )
  } else if (jan.dias >= 0 && confAlvo.length) {
    banner = <div className="nf3-banner ok"><div className="nf3-banner-ico">✓</div><div><b>Conferência de {keyLabel(jan.alvoKey)} concluída.</b> As {confAlvo.length} notas foram revisadas dentro do prazo.</div></div>
  }

  const Th = ({ k, children, r, cls = '' }) => (
    <th className={`sort ${r ? 'r' : ''} ${cls}`} onClick={() => ordenar(k)}>
      {children}{sort.k === k ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}
    </th>
  )

  return (
    <div className="nf3">
      {banner}

      {filtrosPainel.length > 0 && (
<div className="nf3-filtro-ativo">
<span>Painel filtrado por</span>
{filtrosPainel.map((f) => <b key={f}>{f}</b>)}
<button className="nf3-btn sm ghost" onClick={limparFiltros}>Limpar filtros ×</button>
</div>
)}
<div className="nf3-kpis nf3-kpis5">
        <button className={`nf3-kpi ${view === 'receber' && chip === 'todas' ? 'active' : ''}`} onClick={() => irPara('receber')}>
          <div className="nf3-kpi-label"><i className="nf3-dot" style={{ background: 'var(--nf3-info)' }} />A receber</div>
          <div className="nf3-kpi-val">{brlCurto(soma(aReceber))}</div>
          <div className="nf3-kpi-foot">{aReceber.length} nota(s) em aberto{semPrazo.length ? ` · ${semPrazo.length} sem regra de prazo` : ''}</div>
        </button>
        <button className={`nf3-kpi danger ${view === 'receber' && chip === 'vencidas' ? 'active' : ''}`} onClick={() => irPara('receber', 'vencidas')}>
          <div className="nf3-kpi-label"><i className="nf3-dot" style={{ background: 'var(--nf3-danger)' }} />Vencidas</div>
          <div className="nf3-kpi-val">{brlCurto(soma(vencidas))}</div>
          <div className="nf3-kpi-foot">{vencidas.length} nota(s) · cobrar tomador</div>
        </button>
        <button className={`nf3-kpi warn ${view === 'receber' && chip === 'breve' ? 'active' : ''}`} onClick={() => irPara('receber', 'breve')}>
          <div className="nf3-kpi-label"><i className="nf3-dot" style={{ background: '#f79009' }} />Vencem em até {DIAS_ALERTA} dias</div>
          <div className="nf3-kpi-val">{brlCurto(soma(breve))}</div>
          <div className="nf3-kpi-foot">{breve.length} nota(s)</div>
        </button>
        <button className={`nf3-kpi ${view === 'conferencia' ? 'active' : ''}`} onClick={() => { irPara('conferencia'); setConfMes('alvo') }}>
          <div className="nf3-kpi-label"><i className="nf3-dot" style={{ background: 'var(--nf3-brand)' }} />Conferência {keyLabel(jan.alvoKey)}</div>
          <div className="nf3-kpi-val">{confAlvo.length - confPend.length}<span className="nf3-kpi-de"> / {confAlvo.length}</span></div>
          <div className="nf3-kpi-foot">{jan.dias >= 0 ? `prazo ${dm(jan.limite)} · faltam ${jan.dias}d` : `prazo encerrado em ${dm(jan.limite)}`}</div>
          <div className="nf3-bar"><i style={{ width: `${confPct}%` }} /></div>
        </button>
<button className={`nf3-kpi roxo ${view === 'repassar' ? 'active' : ''}`} onClick={() => irPara('repassar')}>
<div className="nf3-kpi-label"><i className="nf3-dot" style={{ background: '#7a5af8' }} />A repassar aos médicos</div>
<div className="nf3-kpi-val">{brlCurto(soma(aRepassar, 'repasse'))}</div>
<div className="nf3-kpi-foot">{aRepassar.length} nota(s) recebida(s) · repasse pendente</div>
</button>
      </div>

      <div className="nf3-panel">
        <div className="nf3-views" role="tablist">
          {[
            ['receber', 'A receber', aReceber.length, vencidas.length > 0],
            ['repassar', 'A repassar', aRepassar.length, false],
            ['conferencia', 'Conferência', confPend.length, jan.dias >= 0 && jan.dias <= 3 && confPend.length > 0],
            ['concluidas', 'Concluídas', concluidas.length, false],
            ['todas', 'Todas', listaF.length, false],
          ].map(([k, l, c, alerta]) => (
            <button key={k} className={view === k ? 'on' : ''} onClick={() => {
              setView(k)
              setChip('todas')
              const hist = k === 'concluidas' || k === 'todas'
              setSort({ k: hist ? 'emissao' : 'prazo', dir: hist ? -1 : 1 })
            }}>
              {l}<span className={`nf3-count ${alerta ? 'alert' : ''}`}>{c}</span>
            </button>
          ))}
        </div>

        <div className="nf3-toolbar">
          <div className="nf3-search">
            <IconSearch />
            <input placeholder="Buscar NF, tomador, médico ou CNPJ" value={busca} onChange={(e) => setBusca(e.target.value)} />
          </div>
          {view === 'receber' && [
            ['todas', 'Todas', null],
            ['vencidas', 'Vencidas', vencidas.length],
            ['breve', `≤ ${DIAS_ALERTA} dias`, breve.length],
            ['aguarda', 'Aguardando aceite', aguardando.length],
            ['sem_prazo', 'Sem regra', semPrazo.length],
            ['divergencia', 'Divergência', diverg.length],
          ].map(([k, l, c]) => (
            <button key={k} className={`nf3-chip ${chip === k ? 'on' : ''}`} onClick={() => setChip(k)}>{l}{c != null && <span>{c}</span>}</button>
          ))}
          {view === 'conferencia' && (
            <>
              <div className="nf3-seg">
                <button className={confMes === 'alvo' ? 'on' : ''} onClick={() => setConfMes('alvo')}>Emitidas em {keyLabel(jan.alvoKey)}</button>
                <button className={confMes === 'atual' ? 'on' : ''} onClick={() => setConfMes('atual')}>{keyLabel(jan.atualKey)} (adiantar)</button>
              </div>
              {[['pendentes', 'Pendentes'], ['problemas', 'Com apontamento'], ['conferidas', 'Conferidas'], ['todas', 'Todas']].map(([k, l]) => (
                <button key={k} className={`nf3-chip ${confFiltro === k ? 'on' : ''}`} onClick={() => setConfFiltro(k)}>{l}</button>
              ))}
            </>
          )}
          <span style={{ flex: 1 }} />
          <select className="nf3-select" value={tomador} onChange={(e) => setTomador(e.target.value)}>
            <option value="">Todos tomadores</option>
            {opcoesTomador.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select className="nf3-select" value={medico} onChange={(e) => setMedico(e.target.value)}>
            <option value="">Todos médicos</option>
            {opcoesMedico.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
<div className="nf3-export">
<button className="nf3-btn sm" disabled={!lista.length} onClick={exportarExcel} title={`Baixar em Excel a lista "${NOMES_VIEW[view]}" com os filtros atuais`}>⬇ Excel</button>
<button className="nf3-btn sm" disabled={!lista.length} onClick={exportarPDF} title={`Gerar PDF da lista "${NOMES_VIEW[view]}" com os filtros atuais`}>⬇ PDF</button>
</div>
        </div>

        {view === 'receber' && chip === 'sem_prazo' && tomSemRegra > 0 && (
          <div className="nf3-regra" style={{ margin: '10px 12px 0' }}>
            <span><b>{tomSemRegra} tomador(es) destas notas sem prazo de pagamento na ficha.</b> Cadastre uma vez em Tomadores e o vencimento de todas as notas dele passa a ser calculado sozinho.</span>
            {onAbrirTomadores && <button className="nf3-btn sm" onClick={onAbrirTomadores}>Abrir Tomadores →</button>}
          </div>
        )}

        {sel.size > 0 && (
          <div className="nf3-bulk">
            <b>{sel.size} selecionada(s)</b>
            <span style={{ flex: 1 }} />
            <button className="nf3-btn sm" onClick={() => patchLote('conferir', '{n} nota(s) conferida(s)')}>✓ Marcar conferidas</button>
            {view === 'receber' && <button className="nf3-btn sm" onClick={loteVenc}>Definir vencimento</button>}
            {view === 'receber' && <button className="nf3-btn sm" onClick={() => loteEtapa('em_cobranca', '{n} nota(s) em cobrança')}>Mover p/ cobrança</button>}
            {view === 'repassar' && <button className="nf3-btn sm" onClick={() => loteEtapa('repassada', '{n} nota(s) repassada(s)')}>Marcar repassadas</button>}
            <button className="nf3-btn sm" onClick={() => setSel(new Set())}>Limpar</button>
          </div>
        )}

        <div className="nf3-table-wrap">
          <style>{CSS_PAINEIS}</style>
<div className="nf3-paineis">
<div className="nf3-painel-tab">
<div className="nf3-painel-tit">Notas emitidas</div>
<table className="nf3-table nf3-tab2">
<thead>
<tr>
<th style={{ width: 36 }}><input type="checkbox" className="nf3-cb" checked={todosSel} onChange={toggleTodos} aria-label="Selecionar todas" /></th>
<Th k="comp">Competência</Th>
<Th k="nf">NF</Th>
<Th k="tomador">Tomador</Th>
<Th k="emissao">Emissão</Th>
<Th k="valor" r>Bruto</Th>
<Th k="etapa">Status da nota</Th>
</tr>
</thead>
<tbody>
{visiveis.map((x) => {
const st = statusNota(x)
const rowCls = view === 'receber' ? (x.prazo.k === 'vencida' ? 'row-vencida' : x.prazo.k === 'breve' ? 'row-breve' : '') : ''
return (
<tr key={x.id} className={`${rowCls} ${sel.has(x.id) ? 'sel' : ''}`} onClick={() => setAbertaId(x.id)}>
<td onClick={(ev) => ev.stopPropagation()}><input type="checkbox" className="nf3-cb" checked={sel.has(x.id)} onChange={() => toggle(x.id)} aria-label={`Selecionar NF ${x.nf}`} /></td>
<td>{keyLabel(x.comp)}</td>
<td><div className="nf3-nf" title={x.nf}>{nfCurta(x.nf)}</div></td>
<td>
<div className="nf3-tom" title={x.tomador}>{x.tomador}</div>
<div className="nf3-mini" title={x.medicos.join(', ')}>{x.medicos[0] || 'sem médico'}{x.medicos.length > 1 ? ` +${x.medicos.length - 1}` : ''}</div>
</td>
<td>{dmy(x.emissao)}</td>
<td className="r"><div className="nf3-val">{brl(x.bruto)}</div></td>
<td><Pill tone={st.tone}>{st.label}</Pill></td>
</tr>
)
})}
</tbody>
{lista.length > 0 && (
<tfoot className="nf3-tfoot">
<tr>
<td />
<td colSpan={4}>{lista.length} nota(s)</td>
<td className="r">{brl(soma(lista))}</td>
<td />
</tr>
</tfoot>
)}
</table>
</div>

<div className="nf3-painel-tab">
<div className="nf3-painel-tit">Cobrança e repasse</div>
<table className="nf3-table nf3-tab2">
<thead>
<tr>
<Th k="prazo">{view === 'conferencia' ? 'Checagem automática' : 'Prazo de recebimento'}</Th>
<th>Situação da cobrança</th>
<th className="r">Repasse médico</th>
<th className="c">Status do repasse</th>
<th className="c">Pago ao médico em</th>
</tr>
</thead>
<tbody>
{visiveis.map((x) => {
const rowCls = view === 'receber' ? (x.prazo.k === 'vencida' ? 'row-vencida' : x.prazo.k === 'breve' ? 'row-breve' : '') : ''
const pagoEm = toDate(x.raw.data_pagamento)
const pagoAprox = !pagoEm && x.etapa === 'repassada' ? toDate(x.raw.etapa_atualizada_em) : null
return (
<tr key={x.id} className={`${rowCls} ${sel.has(x.id) ? 'sel' : ''}`} onClick={() => setAbertaId(x.id)}>
<td>
{view === 'conferencia'
? <Flags list={checksPorId.get(x.id) || []} conferida={x.conferida} />
: <span className={x.prazo.k === 'vencida' ? 'nf3-venc-red' : 'nf3-mini'} title={x.vencOrigem === 'regra' ? `Calculado: ${x.regra.dias} dias ${BASES[x.regra.base]}` : x.vencOrigem === 'nota' ? 'Vencimento informado na nota' : 'Sem vencimento'}>{x.venc ? dmy(x.venc) : '—'}</span>}
</td>
<td><SituacaoCell x={x} /></td>
<td className="r">{brl(x.repasse)}</td>
<td className="c" onClick={(ev) => ev.stopPropagation()}>
<button type="button" className={`nf3-rep ${x.pagaMedico ? 'pago' : 'pend'}`} title={x.recebida ? 'Clique para alterar' : 'Aguardando recebimento do tomador'} onClick={() => alternarRepasse(x)}>
{x.pagaMedico ? 'Pago' : 'Pendente'}
</button>
</td>
<td className="c">{x.pagaMedico && pagoEm ? dmy(pagoEm) : x.pagaMedico && pagoAprox ? <span className="nf3-mini" title="Data em que a nota foi marcada como repassada (sem data de pagamento registrada)">{dmy(pagoAprox)}</span> : ''}</td>
</tr>
)
})}
</tbody>
{lista.length > 0 && (
<tfoot className="nf3-tfoot">
<tr>
<td colSpan={2} className="nf3-mini">líquido {brl(soma(lista, 'liquido'))}</td>
<td className="r">{brl(soma(lista, 'repasse'))}</td>
<td colSpan={2} />
</tr>
</tfoot>
)}
</table>
</div>
</div>

          {lista.length === 0 && (
            <div className="nf3-empty">
              <b>{view === 'conferencia' && confFiltro === 'pendentes' ? 'Tudo conferido ✓' : 'Nenhuma nota aqui'}</b>
              {busca || tomador || medico ? 'Ajuste a busca ou os filtros.' : 'Nada pendente nesta visão.'}
            </div>
          )}
          {lista.length > limite && (
            <button className="nf3-more" onClick={() => setLimite((l) => l + LIMITE_LINHAS)}>
              Mostrar mais {Math.min(LIMITE_LINHAS, lista.length - limite)} de {lista.length - limite} restantes
            </button>
          )}
        </div>
      </div>

      {aberta && (
        <Drawer x={aberta} checks={checksPorId.get(aberta.id) || []} onClose={() => setAbertaId(null)}
          onPatch={patch} onMudarEtapa={onMudarEtapa} onEditar={onEditar} onExcluir={onExcluir}
          onComprovante={onComprovante} onAvisar={onAvisar} onAbrirTomadores={onAbrirTomadores} />
      )}
      {toast && <div className="nf3-toast">{toast}</div>}
    </div>
  )
}
