import { NavLink, useNavigate } from 'react-router-dom'
import { supabase, empresaAtual } from '../lib/supabase'
import { EMPRESAS, trocarEmpresa, formatCNPJ } from '../lib/empresas'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from './Toast'

const navItems = [
  { section: 'Visão geral' },
  { path: '/', icon: '📊', label: 'Dashboard' },
  { path: '/governanca', icon: '🏛️', label: 'Painel de Governança' },
  { section: 'Notas & faturamento' },
  { path: '/notas', icon: '📄', label: 'Notas fiscais', badge: 'nf', badgeColor: 'ok' },
  { path: '/situacao', icon: '🧭', label: 'Situação das NFS' },
  { path: '/importacao', icon: '📥', label: 'Importar NFs' },
  { path: '/conferencia-pdf', icon: '📋', label: 'Conferência PDF' },
  { path: '/gargalos', icon: '⚠️', label: 'Gargalos & Prejuízo', badge: 'gargalo', badgeColor: 'orange' },
  { path: '/excecoes', icon: '🚩', label: 'Exceções de recebimento', badge: 'excecoes', badgeColor: 'orange' },
  { path: '/solicitacoes', icon: '📨', label: 'Solicitações', badge: 'solic', badgeColor: 'orange' },
  { path: '/comunicacao', icon: '📣', label: 'Central de Comunicação' },
  { path: '/emitir', icon: '🧾', label: 'Emitir NFS-e (Branco)' },
  { section: 'Financeiro' },
  { path: '/fluxo-caixa', icon: '💰', label: 'Fluxo de caixa' },
  { path: '/contas', icon: '📅', label: 'Contas', badge: 'contas', badgeColor: 'blue' },
  { path: '/adiantamentos', icon: '💵', label: 'Adiantamentos', badge: 'adt', badgeColor: 'orange' },
  { path: '/cashback', icon: '🎁', label: 'Cashback', badge: 'cb', badgeColor: 'purple' },
  { section: 'Fiscal' },
  { path: '/impostos', icon: '🧾', label: 'Impostos' },
  { path: '/dre', icon: '📑', label: 'DRE' },
  { section: 'Cadastros' },
  { path: '/medicos', icon: '👨‍⚕️', label: 'Médicos', badge: 'med', badgeColor: 'ok' },
  { path: '/tomadores', icon: '🏥', label: 'Tomadores' },
  { section: 'Relatórios' },
  { path: '/relatorio-gerencial', icon: '📋', label: 'Gerencial' },
  { path: '/comprovantes', icon: '🧾', label: 'Comprovantes', badge: 'comp', badgeColor: 'ok' },
  { path: '/relatorios', icon: '📈', label: 'Por médico' },
  { path: '/regime-caixa', icon: '💳', label: 'Regime de caixa' },
  { path: '/particularidades', icon: '📌', label: 'Particularidades' },
  { section: 'Sistema' },
  { path: '/documentos', icon: '📎', label: 'Documentos' },
  { path: '/configuracoes', icon: '⚙️', label: 'Configurações' },
]

export function Sidebar({ badges = {} }) {
  const { user } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()

  const handleLogout = async () => {
    await supabase.auth.signOut()
    toast('Sessão encerrada.')
    navigate('/login')
  }

  return (
    <div className="sidebar">
      <div className="sidebar-logo">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '4px 0' }}>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#fff', letterSpacing: '-0.5px', lineHeight: 1 }}>
            Aunord<span style={{ color: 'var(--g7)' }}>MED</span>
          </div>
          <div style={{ fontSize: 9, color: 'rgba(255,255,255,.3)', letterSpacing: '2px', marginTop: 4, textTransform: 'uppercase' }}>
            Financeiro
          </div>
          <select
            value={empresaAtual.id}
            onChange={e => { if (e.target.value !== empresaAtual.id) trocarEmpresa(e.target.value) }}
            title="Trocar de empresa"
            style={{ marginTop: 10, width: '100%', background: 'rgba(255,255,255,.08)', color: '#fff', border: '1px solid rgba(255,255,255,.18)', borderRadius: 6, padding: '6px 8px', fontSize: 12, fontWeight: 700, cursor: 'pointer', outline: 'none' }}>
            {EMPRESAS.map(e => (
              <option key={e.id} value={e.id} style={{ color: '#111' }}>{e.nome}</option>
            ))}
          </select>
          <div style={{ fontSize: 9.5, color: 'rgba(255,255,255,.45)', marginTop: 6, fontFamily: 'monospace', letterSpacing: '.3px' }}>
            CNPJ {formatCNPJ(empresaAtual.cnpj)}
          </div>
        </div>
      </div>
      <nav style={{ padding: '8px 8px', flex: 1, overflowY: 'auto' }}>
        {navItems.map((item, i) => {
          if (item.section) return <div key={i} className="nav-section">{item.section}</div>
          const temVencidas = item.path === '/notas' && (badges.vencidas || 0) > 0
          const count = temVencidas ? badges.vencidas : (badges[item.badge] || 0)
          const cor = temVencidas ? 'red' : item.badgeColor
          return (
            <NavLink key={item.path} to={item.path} end={item.path === '/'}
              className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
              <span className="nav-icon">{item.icon}</span>
              {item.label}
              {count > 0 && (
                <span className={`nav-badge ${cor || ''}`}
                  style={temVencidas ? { background: '#DC2626', color: '#fff' } : undefined}
                  title={temVencidas ? `${badges.vencidas} nota(s) com prazo vencido, sem baixa` : ''}>
                  {count}
                </span>
              )}
            </NavLink>
          )
        })}
      </nav>
      <div className="sidebar-bottom">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px' }}>
          <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--g5)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#fff', flexShrink: 0 }}>
            {user?.email?.[0]?.toUpperCase() || 'U'}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11, color: 'rgba(255,255,255,.45)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user?.email}</div>
          </div>
          <button onClick={handleLogout} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,.3)', fontSize: 16, padding: 2 }} title="Sair">⏻</button>
        </div>
        <div className="sidebar-ver">AunordMED Financeiro v2.0</div>
      </div>
    </div>
  )
}
