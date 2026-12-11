import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { TopBar } from '../../components/TopBar'
import { formatMonthDay, todayISO } from '../../lib/dates'
import { centsToInput, formatCents, parseDollarsToCents } from '../../lib/money'
import { supabase } from '../../lib/supabase'
import type { Tables } from '../../types/database'

type Account = Tables<'account_balances'> & { card_numbers: string[] }
type AccountType = 'checking' | 'savings' | 'credit' | 'cash'
// What points at an account. Transactions block deleting; bills and pay
// schedules can be moved to another account before it's hidden.
type Usage = { transactions: number; bills: number; paySchedules: number; cardPayments: number }
type PageData = { accounts: Account[]; usage: Map<string, Usage> }

const TYPES: { type: AccountType; label: string }[] = [
  { type: 'checking', label: 'Checking' },
  { type: 'savings', label: 'Savings' },
  { type: 'credit', label: 'Credit card' },
  { type: 'cash', label: 'Cash' },
]
const typeLabel = (t: string) => TYPES.find((x) => x.type === t)?.label ?? t
const emptyUsage = (): Usage => ({ transactions: 0, bills: 0, paySchedules: 0, cardPayments: 0 })

function useAccounts() {
  const [data, setData] = useState<PageData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!supabase) return
    const [balances, accounts, txns, bills, schedules] = await Promise.all([
      supabase.from('account_balances').select('*').order('sort_order').order('name'),
      supabase.from('accounts').select('id, card_numbers'),
      supabase.from('transactions').select('account_id'),
      supabase.from('recurring_bills').select('default_account_id, transfer_to_account_id').eq('is_active', true),
      supabase.from('pay_schedules').select('deposit_account_id').eq('is_active', true),
    ])
    const failed = [balances, accounts, txns, bills, schedules].find((r) => r.error)
    if (failed?.error) return setError(failed.error.message)

    const usage = new Map<string, Usage>()
    const bump = (id: string | null, key: keyof Usage) => {
      if (!id) return
      const u = usage.get(id) ?? emptyUsage()
      u[key] += 1
      usage.set(id, u)
    }
    txns.data?.forEach((r) => bump(r.account_id, 'transactions'))
    bills.data?.forEach((r) => {
      bump(r.default_account_id, 'bills')
      bump(r.transfer_to_account_id, 'cardPayments')
    })
    schedules.data?.forEach((r) => bump(r.deposit_account_id, 'paySchedules'))

    const cards = new Map((accounts.data ?? []).map((a) => [a.id, a.card_numbers]))
    setData({
      accounts: (balances.data ?? []).map((a) => ({ ...a, card_numbers: cards.get(a.id) ?? [] })),
      usage,
    })
    setError(null)
  }, [])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [load])

  return { data, error, reload: load }
}

// A card's balance is negative when you owe on it; show that as "Owe $X".
function balanceLabel(a: Account): string {
  if (a.type === 'credit') {
    if (a.balance_cents < 0) return `Owe ${formatCents(-a.balance_cents)}`
    if (a.balance_cents > 0) return `${formatCents(a.balance_cents)} credit`
    return formatCents(0)
  }
  return formatCents(a.balance_cents)
}

export function AccountsPage() {
  const { data, error, reload } = useAccounts()
  const [editing, setEditing] = useState<Account | 'new' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const header = <TopBar title="Accounts" />

  if (error) {
    return (
      <main className="page">
        {header}
        <p className="error">Couldn’t load your accounts: {error}</p>
        <button onClick={reload}>Try again</button>
      </main>
    )
  }
  if (!data) {
    return (
      <main className="page" aria-busy="true">
        {header}
        <div className="skeleton" style={{ height: 110, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 68, marginBottom: 8 }} />
        <div className="skeleton" style={{ height: 68, marginBottom: 8 }} />
      </main>
    )
  }

  const active = data.accounts.filter((a) => a.is_active)
  const hidden = data.accounts.filter((a) => !a.is_active)
  const cash = active.filter((a) => a.type !== 'credit')
  const cards = active.filter((a) => a.type === 'credit')
  const cashTotal = cash.reduce((t, a) => t + a.balance_cents, 0)
  const owed = -cards.reduce((t, a) => t + a.balance_cents, 0)

  const row = (a: Account) => {
    const sub = [typeLabel(a.type)]
    if (a.card_numbers.length) sub.push(`•${a.card_numbers.join(' •')}`)
    sub.push(`since ${formatMonthDay(a.opening_balance_date)}`)
    return (
      <li key={a.id} className="bill">
        <button className="txn-open" onClick={() => (setMessage(null), setEditing(a))} aria-label={`Edit ${a.name}`}>
          <span className="bill-main">
            <span className="bill-name">{a.name}</span>
            <span className="muted small">{sub.join(' · ')}</span>
          </span>
          <span className={a.balance_cents < 0 ? 'bill-amount danger-text' : 'bill-amount'}>{balanceLabel(a)}</span>
        </button>
      </li>
    )
  }

  return (
    <main className="page">
      {header}

      <section className="card summary">
        <div className="month-line">
          <span>
            Cash <strong>{formatCents(cashTotal)}</strong>
          </span>
          <span>
            Cards owe <strong className={owed > 0 ? 'danger-text' : undefined}>{formatCents(owed)}</strong>
          </span>
        </div>
        <p className="small">
          Net {formatCents(cashTotal - owed)}. Each balance is its starting balance plus every transaction since.
        </p>
      </section>

      <button className="add-txn" onClick={() => (setMessage(null), setEditing('new'))}>
        + Add account
      </button>
      {message && (
        <p className="ok small" role="status">
          {message}
        </p>
      )}

      {cash.length > 0 && (
        <section className="section">
          <h2>Bank and cash</h2>
          <ul className="bills">{cash.map(row)}</ul>
        </section>
      )}
      {cards.length > 0 && (
        <section className="section">
          <h2>Credit cards</h2>
          <ul className="bills">{cards.map(row)}</ul>
        </section>
      )}
      {active.length === 0 && <p className="muted">No accounts yet. Add your checking account to get started.</p>}

      {hidden.length > 0 && (
        <details className="section">
          <summary>
            <span className="section-title">
              <span>
                <span className="chevron" aria-hidden="true">
                  ›
                </span>
                Hidden
              </span>
              <span className="muted">{hidden.length}</span>
            </span>
          </summary>
          <p className="muted small">
            Hidden accounts keep their transaction history but aren’t offered when you pay a bill or add a transaction.
          </p>
          <ul className="bills">{hidden.map(row)}</ul>
        </details>
      )}

      {editing && (
        <AccountDialog
          account={editing === 'new' ? null : editing}
          usage={editing === 'new' ? emptyUsage() : (data.usage.get(editing.id) ?? emptyUsage())}
          others={active.filter((a) => editing === 'new' || a.id !== editing.id)}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null)
            setMessage(msg)
            reload()
          }}
        />
      )}
    </main>
  )
}

function parseCards(text: string): string[] | null {
  const parts = text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.some((p) => !/^\d{4}$/.test(p))) return null
  return [...new Set(parts)]
}

function AccountDialog({
  account,
  usage,
  others,
  onClose,
  onSaved,
}: {
  account: Account | null
  usage: Usage
  others: Account[]
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const [name, setName] = useState(account?.name ?? '')
  const [type, setType] = useState<AccountType>((account?.type as AccountType) ?? 'checking')
  const [cards, setCards] = useState(account?.card_numbers.join(', ') ?? '')
  const isCard = type === 'credit'
  // Cards: you type what you owed (positive); it's stored negative.
  const opening = account ? (account.type === 'credit' ? -account.opening_balance_cents : account.opening_balance_cents) : 0
  const [amount, setAmount] = useState(centsToInput(Math.max(opening, 0)))
  const [date, setDate] = useState(account?.opening_balance_date ?? todayISO())
  const [mode, setMode] = useState<'edit' | 'hide' | 'delete'>('edit')
  const [moveTo, setMoveTo] = useState(others.find((a) => a.type !== 'credit')?.id ?? others[0]?.id ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const linked = usage.bills + usage.paySchedules
  const canDelete = !!account && usage.transactions === 0 && linked === 0 && usage.cardPayments === 0

  async function run(steps: (() => PromiseLike<{ error: { code?: string; message: string } | null }>)[], done: string) {
    setBusy(true)
    setError(null)
    for (const step of steps) {
      const { error: dbError } = await step()
      if (dbError) {
        setBusy(false)
        if (dbError.code === '23505') return setError('There’s already an account with that name. It may be hidden.')
        if (dbError.code === '23503') return setError('Something still uses this account, so it can’t be deleted. Hide it instead.')
        return setError(dbError.message)
      }
    }
    setBusy(false)
    onSaved(done)
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!supabase) return
    const db = supabase
    const clean = name.trim()
    if (!clean) return setError('Give the account a name.')
    const cardList = parseCards(cards)
    if (cardList === null) return setError('Enter the last 4 digits of each number, like 1234, 5678.')
    const cents = parseDollarsToCents(amount || '0')
    if (cents === null) return setError('Enter a balance, like 1250.00 (or 0).')
    const row = {
      name: clean,
      type,
      card_numbers: cardList,
      opening_balance_cents: isCard ? -cents : cents,
      opening_balance_date: date,
    }
    if (!account) return run([() => db.from('accounts').insert(row)], `Added ${clean}.`)
    return run([() => db.from('accounts').update(row).eq('id', account.id)], `Saved ${clean}.`)
  }

  function hide() {
    if (!supabase || !account) return
    const db = supabase
    const steps: (() => PromiseLike<{ error: { code?: string; message: string } | null }>)[] = []
    if (linked > 0) {
      if (!moveTo) return setError('Pick an account to move the bills and paychecks to.')
      steps.push(() => db.from('recurring_bills').update({ default_account_id: moveTo }).eq('default_account_id', account.id))
      steps.push(() => db.from('pay_schedules').update({ deposit_account_id: moveTo }).eq('deposit_account_id', account.id))
    }
    // The bill popup suggests the last account used; don't suggest a hidden one.
    steps.push(() => db.from('recurring_bills').update({ last_account_id: null }).eq('last_account_id', account.id))
    steps.push(() => db.from('accounts').update({ is_active: false }).eq('id', account.id))
    const moved = linked > 0 ? ` Its bills and paychecks now use ${others.find((a) => a.id === moveTo)?.name}.` : ''
    return run(steps, `Hid ${account.name}.${moved}`)
  }

  function unhide() {
    if (!supabase || !account) return
    const db = supabase
    return run([() => db.from('accounts').update({ is_active: true }).eq('id', account.id)], `${account.name} is back.`)
  }

  function remove() {
    if (!supabase || !account) return
    const db = supabase
    return run([() => db.from('accounts').delete().eq('id', account.id)], `Deleted ${account.name}.`)
  }

  const usedBy = [
    usage.transactions && `${usage.transactions} transaction${usage.transactions === 1 ? '' : 's'}`,
    usage.bills && `${usage.bills} bill${usage.bills === 1 ? '' : 's'}`,
    usage.paySchedules && 'paychecks',
    usage.cardPayments && 'a card payment bill',
  ].filter(Boolean)

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form
        className="sheet form"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={onSubmit}
      >
        <div>
          <h2 id="account-title">{account ? `Edit ${account.name}` : 'Add an account'}</h2>
          {account && <p className="muted small">{usedBy.length ? `Used by ${usedBy.join(', ')}` : 'Not used yet'}</p>}
        </div>

        {mode === 'edit' && (
          <>
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus={!account} />
            </label>
            <div className="segmented" role="group" aria-label="Type">
              {TYPES.map((t) => (
                <button
                  key={t.type}
                  type="button"
                  className={type === t.type ? 'on' : undefined}
                  aria-pressed={type === t.type}
                  onClick={() => setType(t.type)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <label>
              {isCard ? 'Card last 4s' : 'Account number last 4'}
              <input
                inputMode="numeric"
                value={cards}
                onChange={(e) => setCards(e.target.value)}
                placeholder="1234, 5678"
              />
              <span className="muted small field-help">
                {isCard
                  ? 'Imports use these to tell which card a charge was on. Add every card on the account.'
                  : 'Imports use this to pick the account by itself.'}
              </span>
            </label>
            <label>
              {isCard ? 'Amount owed at start' : 'Starting balance'}
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <label>
              As of
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
              <span className="muted small field-help">Transactions before this date don’t count toward the balance.</span>
            </label>
          </>
        )}

        {mode === 'hide' && account && (
          <>
            <p className="small">
              Hide {account.name}? Its transactions stay, but it won’t be offered when you pay a bill or add a
              transaction.
            </p>
            {linked > 0 && (
              <label>
                Move its {[usage.bills && 'bills', usage.paySchedules && 'paychecks'].filter(Boolean).join(' and ')} to
                <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} required>
                  {others.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {usage.cardPayments > 0 && (
              <p className="warn small">A card payment bill still pays this card. End that bill on the Bills page.</p>
            )}
          </>
        )}

        {mode === 'delete' && account && <p className="warn small">Delete {account.name}? This can’t be undone.</p>}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {mode === 'edit' ? (
          <>
            <div className="row-buttons">
              <button type="button" className="secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" disabled={busy}>
                {busy ? 'Saving…' : account ? 'Save' : 'Add account'}
              </button>
            </div>
            {account &&
              (account.is_active ? (
                <button type="button" className="link" onClick={() => setMode('hide')} disabled={busy}>
                  Hide account
                </button>
              ) : (
                <button type="button" className="link" onClick={unhide} disabled={busy}>
                  Show account again
                </button>
              ))}
            {account &&
              (canDelete ? (
                <button type="button" className="link danger-text" onClick={() => setMode('delete')}>
                  Delete account
                </button>
              ) : (
                <p className="muted small">It has transactions or bills, so it can be hidden but not deleted.</p>
              ))}
          </>
        ) : (
          <div className="row-buttons">
            <button type="button" className="secondary" onClick={() => (setError(null), setMode('edit'))}>
              Back
            </button>
            <button
              type="button"
              className="danger"
              onClick={mode === 'hide' ? hide : remove}
              disabled={busy || (mode === 'hide' && linked > 0 && !moveTo)}
            >
              {busy ? 'Working…' : mode === 'hide' ? 'Hide' : 'Delete'}
            </button>
          </div>
        )}
      </form>
    </div>
  )
}
