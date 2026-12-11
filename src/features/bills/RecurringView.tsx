import { useCallback, useEffect, useState } from 'react'
import { addMonths, formatMonth, formatMonthDay, monthStart, todayISO } from '../../lib/dates'
import { formatCents } from '../../lib/money'
import { CategoryDot } from '../../components/CategoryDot'
import { supabase } from '../../lib/supabase'
import type { Tables } from '../../types/database'
import { BillDialog } from './BillDialog'
import { BILL_SELECT, type Account, type Bill, type Category, type PaySchedule } from './useBoard'

type Template = Pick<
  Tables<'recurring_bills'>,
  'id' | 'name' | 'default_amount_cents' | 'frequency' | 'due_day' | 'category_id' | 'default_account_id' | 'is_active' | 'start_month'
>
type RecurringData = {
  today: string
  templates: Template[]
  /** Each bill's next unpaid month (or payday), from this month on. Editing goes through it. */
  next: Map<string, Bill>
  accounts: Account[]
  categories: Category[]
  paySchedules: PaySchedule[]
}
type SortKey = 'name' | 'due' | 'account' | 'amount'

function useRecurring() {
  const [data, setData] = useState<RecurringData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!supabase) return
    const today = todayISO()
    try {
      // Next month's rows may not exist yet if you haven't opened the board.
      for (const m of [monthStart(today), addMonths(today, 1)]) {
        const { error: genError } = await supabase.rpc('generate_month', { p_month: m })
        if (genError) throw genError
      }
      const [templates, upcoming, accounts, categories, schedules] = await Promise.all([
        supabase
          .from('recurring_bills')
          .select('id, name, default_amount_cents, frequency, due_day, category_id, default_account_id, is_active, start_month')
          .order('name'),
        supabase
          .from('bill_instances')
          .select(BILL_SELECT)
          .not('recurring_bill_id', 'is', null)
          .eq('status', 'due')
          .gte('bill_month', monthStart(today))
          .order('due_date'),
        supabase.from('accounts').select('id, name, type, is_active').order('sort_order').order('name'),
        supabase.from('categories').select('id, name, kind, is_active').order('name'),
        supabase.from('pay_schedules').select('id, name, frequency, covers_bills').eq('is_active', true).order('name'),
      ])
      for (const r of [templates, upcoming, accounts, categories, schedules]) if (r.error) throw r.error
      const next = new Map<string, Bill>()
      for (const b of (upcoming.data ?? []) as unknown as Bill[]) {
        if (b.recurring_bill_id && !next.has(b.recurring_bill_id)) next.set(b.recurring_bill_id, b)
      }
      setData({
        today,
        templates: templates.data ?? [],
        next,
        accounts: accounts.data ?? [],
        categories: categories.data ?? [],
        paySchedules: schedules.data ?? [],
      })
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong loading your recurring bills.')
    }
  }, [])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [load])

  return { data, error, reload: load }
}

function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

function dueText(t: Template) {
  return t.frequency === 'per_paycheck' ? 'Every payday' : t.due_day ? ordinal(t.due_day) : '—'
}

export function RecurringView() {
  const { data, error, reload } = useRecurring()
  const [editing, setEditing] = useState<Bill | null>(null)
  const [adding, setAdding] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'due', desc: false })
  const [message, setMessage] = useState<string | null>(null)

  if (error) {
    return (
      <>
        <p className="error">Couldn’t load your recurring bills: {error}</p>
        <button onClick={reload}>Try again</button>
      </>
    )
  }
  if (!data) {
    return (
      <div aria-busy="true">
        <div className="skeleton" style={{ height: 80, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 240, marginBottom: 8 }} />
      </div>
    )
  }

  const accountName = (id: string | null) => data.accounts.find((a) => a.id === id)?.name ?? ''
  const catName = (id: string | null) => data.categories.find((c) => c.id === id)?.name ?? 'No category'
  const transferCats = new Set(data.categories.filter((c) => c.kind === 'transfer').map((c) => c.id))
  const active = data.templates.filter((t) => t.is_active)
  const ended = data.templates.filter((t) => !t.is_active)
  // A typical month: monthly bills once, every-payday bills twice.
  const monthly = active
    .filter((t) => !transferCats.has(t.category_id ?? ''))
    .reduce((s, t) => s + t.default_amount_cents * (t.frequency === 'per_paycheck' ? 2 : 1), 0)

  const sortValue = (t: Template): string | number => {
    switch (sort.key) {
      case 'name':
        return t.name.toLowerCase()
      case 'due':
        return t.frequency === 'per_paycheck' ? 0 : (t.due_day ?? 99)
      case 'account':
        return accountName(t.default_account_id).toLowerCase()
      case 'amount':
        return t.default_amount_cents
    }
  }
  const sorted = [...active].sort((a, b) => {
    const x = sortValue(a)
    const y = sortValue(b)
    const c = x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)
    return sort.desc ? -c : c
  })
  const byCat = new Map<string, Template[]>()
  for (const t of sorted) byCat.set(t.category_id ?? '', [...(byCat.get(t.category_id ?? '') ?? []), t])
  const groups = [...byCat.entries()].sort(([a], [b]) => catName(a || null).localeCompare(catName(b || null)))

  const open = (t: Template) => {
    setMessage(null)
    const next = data.next.get(t.id)
    if (next) return setEditing(next)
    const when = t.start_month && t.start_month > addMonths(data.today, 1) ? `It starts in ${formatMonth(t.start_month)}.` : ''
    setMessage(`${t.name} has nothing unpaid coming up to edit. ${when}`.trim())
  }

  const columns: { key: SortKey; label: string; className: string }[] = [
    { key: 'name', label: 'Bill', className: 'col-name' },
    { key: 'due', label: 'Due', className: 'col-date' },
    { key: 'account', label: 'Account', className: 'col-account' },
    { key: 'amount', label: 'Amount', className: 'col-amount' },
  ]

  return (
    <>
      <section className="card summary">
        <div className="month-line">
          <span>
            {active.length} recurring bill{active.length === 1 ? '' : 's'}
          </span>
          <span>
            About <strong>{formatCents(monthly)}</strong> a month
          </span>
        </div>
        <p className="small">Card payments aren’t counted. Tap a bill to change it from its next unpaid month on, or end it.</p>
      </section>

      <div className="table-tools">
        <span />
        <button className="secondary" onClick={() => (setMessage(null), setAdding(true))}>
          + Add bill
        </button>
      </div>
      {message && (
        <p className="small" role="status">
          {message}
        </p>
      )}

      {active.length === 0 ? (
        <p className="muted">No recurring bills yet.</p>
      ) : (
        <div className="grid-table recurring-table" role="table" aria-label="Recurring bills">
          <div className="grid-head" role="row">
            {columns.map((c) => (
              <span key={c.key} className={c.className} role="columnheader" aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                <button className="sort" onClick={() => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : false })}>
                  {c.label}
                  {sort.key === c.key && <span aria-hidden="true">{sort.desc ? ' ↓' : ' ↑'}</span>}
                </button>
              </span>
            ))}
          </div>
          {groups.map(([catId, list]) => (
            <div key={catId} role="rowgroup">
              <div className="grid-group" role="row">
                <span role="cell">
                  <CategoryDot id={catId || null} />
                  {catName(catId || null)}
                </span>
              </div>
              <ul className="grid-rows">
                {list.map((t) => {
                  const next = data.next.get(t.id)
                  return (
                    <li key={t.id} className="bill" role="row">
                      <button className="grid-open" onClick={() => open(t)} aria-label={`Edit ${t.name}`}>
                        <span className="col-name" role="cell">
                          <span className="bill-name">{t.name}</span>
                          <span className="small muted">
                            <span className="account-inline">{accountName(t.default_account_id) || 'No account'}</span>
                            <span className="status">{next ? `Next ${formatMonthDay(next.due_date)}` : 'Nothing due yet'}</span>
                          </span>
                        </span>
                        <span className="col-date" role="cell">
                          {dueText(t)}
                        </span>
                        <span className="col-account muted" role="cell">
                          {accountName(t.default_account_id) || '—'}
                        </span>
                        <span className="col-amount bill-amount" role="cell">
                          {formatCents(t.default_amount_cents)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>
      )}

      {ended.length > 0 && (
        <details className="section ended">
          <summary>
            <span className="section-title">
              <span>
                <span className="chevron" aria-hidden="true">
                  ›
                </span>
                Ended
              </span>
              <span className="muted">{ended.length}</span>
            </span>
          </summary>
          <ul className="bills">
            {ended.map((t) => (
              <li key={t.id} className="bill">
                <span className="bill-main">
                  <span className="bill-name">{t.name}</span>
                  <span className="muted small">
                    {catName(t.category_id)} · {dueText(t)}
                  </span>
                </span>
                <span className="bill-amount muted">{formatCents(t.default_amount_cents)}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">Ended bills keep their past months. Add the bill again to restart it.</p>
        </details>
      )}

      {(editing || adding) && (
        <BillDialog
          bill={editing ?? undefined}
          recurringOnly
          today={data.today}
          accounts={data.accounts.filter((a) => a.is_active)}
          categories={data.categories}
          paySchedules={data.paySchedules}
          onClose={() => (setEditing(null), setAdding(false))}
          onSaved={() => {
            setEditing(null)
            setAdding(false)
            reload()
          }}
        />
      )}
    </>
  )
}
