import { useState } from 'react'
import { Link } from 'react-router'
import { TopBar } from '../../components/TopBar'
import { CategoryDot } from '../../components/CategoryDot'
import { addMonths, formatMonth, formatShortDate, monthStart, todayISO } from '../../lib/dates'
import { formatCents } from '../../lib/money'
import { TransactionDialog } from './TransactionDialog'
import { useMatches } from '../matching/useMatches'
import { isTransfer, useTransactions, type Txn, type TransactionsData } from './useTransactions'

const ALL = ''
const NO_CATEGORY = 'none'

export function TransactionsPage() {
  const [month, setMonth] = useState(() => monthStart(todayISO()))
  const [accountFilter, setAccountFilter] = useState(ALL)
  const [categoryFilter, setCategoryFilter] = useState(ALL)
  const [editing, setEditing] = useState<Txn | 'new' | null>(null)
  const { data, error, reload } = useTransactions(month)
  const { suggestions } = useMatches()
  const header = <TopBar title="Transactions" />

  if (error) {
    return (
      <main className="page">
        {header}
        <p className="error">Couldn’t load your transactions: {error}</p>
        <button onClick={reload}>Try again</button>
      </main>
    )
  }
  if (!data) {
    return (
      <main className="page">
        {header}
        <p className="muted">Loading…</p>
      </main>
    )
  }

  const shown = data.transactions.filter(
    (t) =>
      (accountFilter === ALL || t.account_id === accountFilter) &&
      (categoryFilter === ALL ||
        (categoryFilter === NO_CATEGORY ? t.category_id === null : t.category_id === categoryFilter)),
  )
  // Spending totals leave out card payments and other transfers, so paying
  // the Savor card from Arvest isn't counted as spending twice.
  const counted = shown.filter((t) => !isTransfer(t, data.categories))
  const spent = -counted.filter((t) => t.amount_cents < 0).reduce((s, t) => s + t.amount_cents, 0)
  const received = counted.filter((t) => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0)
  const byDate = groupByDate(shown)

  function saved() {
    setEditing(null)
    reload()
  }

  return (
    <main className="page">
      {header}

      {suggestions && suggestions.length > 0 && (
        <Link className="match-banner" to="/import">
          {suggestions.length} possible match{suggestions.length === 1 ? '' : 'es'} to review. Until then some money may
          be counted twice. Review →
        </Link>
      )}

      <div className="month-switch">
        <button className="secondary" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}>
          ‹
        </button>
        <span className="month-name">{formatMonth(month)}</span>
        <button className="secondary" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}>
          ›
        </button>
      </div>

      <div className="filters">
        <select aria-label="Account" value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
          <option value={ALL}>All accounts</option>
          {data.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select aria-label="Category" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value={ALL}>All categories</option>
          {data.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value={NO_CATEGORY}>No category</option>
        </select>
      </div>

      <div className="summary">
        <div className="month-line">
          <span>
            Spent <strong>{formatCents(spent)}</strong>
          </span>
          <span>
            In <strong className="ok">{formatCents(received)}</strong>
          </span>
        </div>
        <p className="small">Card payments and transfers aren’t counted.</p>
      </div>

      <div className="row-buttons add-row">
        <button onClick={() => setEditing('new')} disabled={data.accounts.length === 0}>
          + Add transaction
        </button>
        <Link className="button-like secondary" to="/import">
          Import CSV
        </Link>
      </div>

      {byDate.length === 0 && <p className="muted">No transactions in {formatMonth(month)} yet.</p>}
      {byDate.map(([date, txns]) => (
        <section key={date} className="section">
          <h2>{formatShortDate(date)}</h2>
          <ul className="bills">
            {txns.map((t) => (
              <TxnRow key={t.id} txn={t} data={data} onOpen={() => setEditing(t)} />
            ))}
          </ul>
        </section>
      ))}

      <p className="small">
        <Link to="/rules">Payee rules</Link> decide the payee name and category for imported transactions.{' '}
        <Link to="/categories">Manage categories</Link> · <Link to="/accounts">Accounts and balances</Link>
      </p>

      {editing && (
        <TransactionDialog
          txn={editing === 'new' ? null : editing}
          accounts={data.accounts}
          categories={data.categories}
          defaultAccountId={accountFilter || undefined}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
    </main>
  )
}

function groupByDate(txns: Txn[]): [string, Txn[]][] {
  const groups = new Map<string, Txn[]>()
  for (const t of txns) groups.set(t.txn_date, [...(groups.get(t.txn_date) ?? []), t])
  return [...groups.entries()]
}

function TxnRow({ txn: t, data, onOpen }: { txn: Txn; data: TransactionsData; onOpen: () => void }) {
  const account = data.accounts.find((a) => a.id === t.account_id)?.name ?? 'Unknown account'
  const category = data.categories.find((c) => c.id === t.category_id)?.name ?? 'No category'
  const tags = [category, account]
  if (t.source === 'bill_payment') tags.push('bill paid')
  else if (isTransfer(t, data.categories)) tags.push('transfer')
  return (
    <li className="bill">
      <button className="txn-open" onClick={onOpen} aria-label={`Edit ${t.payee ?? 'transaction'}`}>
        <div className="bill-main">
          <span className="bill-name">
            <CategoryDot id={t.category_id} />
            {t.payee || 'No payee'}
          </span>
          <span className="muted small">{tags.join(' · ')}</span>
        </div>
        <span className={t.amount_cents > 0 ? 'bill-amount ok' : 'bill-amount'}>
          {t.amount_cents > 0 ? '+' : ''}
          {formatCents(t.amount_cents)}
        </span>
      </button>
    </li>
  )
}
