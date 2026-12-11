import { useCallback, useRef, useState } from 'react'
import { addMonths, formatMonth, formatMonthDay, monthStart, todayISO } from '../../lib/dates'
import { formatCents } from '../../lib/money'
import { TopBar } from '../../components/TopBar'
import { ProgressRing } from '../../components/ProgressRing'
import { CategoryDot } from '../../components/CategoryDot'
import { SwipeToPay } from '../../components/SwipeToPay'
import { confetti } from '../../lib/confetti'
import { Toast, type ToastState } from '../../components/Toast'
import { useCountUp } from '../../lib/useCountUp'
import { supabase } from '../../lib/supabase'
import { MarkPaidDialog } from './MarkPaidDialog'
import { UnmarkDialog } from './UnmarkDialog'
import { BillDialog } from './BillDialog'
import { RecurringView } from './RecurringView'
import { billAccountId, useBoard, type Bill, type BoardData } from './useBoard'

const sum = (bills: Bill[]) => bills.reduce((t, b) => t + b.amount_cents, 0)

type View = 'month' | 'recurring'
type SortKey = 'name' | 'due' | 'account' | 'amount'
type Sort = { key: SortKey; desc: boolean }
type StatusFilter = 'all' | 'due' | 'paid'

export function BillsBoard() {
  const [view, setView] = useState<View>('month')
  const header = <TopBar title="Bills" />
  return (
    <main className="page">
      {header}
      <div className="segmented view-switch" role="group" aria-label="View">
        <button className={view === 'month' ? 'on' : undefined} aria-pressed={view === 'month'} onClick={() => setView('month')}>
          By month
        </button>
        <button
          className={view === 'recurring' ? 'on' : undefined}
          aria-pressed={view === 'recurring'}
          onClick={() => setView('recurring')}
        >
          Recurring
        </button>
      </div>
      {view === 'month' ? <MonthView /> : <RecurringView />}
    </main>
  )
}

function MonthView() {
  const [month, setMonth] = useState(() => monthStart(todayISO()))
  const { data, error, reload } = useBoard(month)
  const [paying, setPaying] = useState<Bill | null>(null)
  const [unpaying, setUnpaying] = useState<Bill | null>(null)
  const [editing, setEditing] = useState<Bill | null>(null)
  const [adding, setAdding] = useState(false)
  const [sort, setSort] = useState<Sort>({ key: 'due', desc: false })
  const [status, setStatus] = useState<StatusFilter>('all')
  // A bill that was just marked paid stays in place for a moment so its
  // check mark can draw before the list reloads.
  const [justPaid, setJustPaid] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const hideToast = useCallback(() => setToast(null), [])
  const toastId = useRef(0)

  const monthSwitch = (
    <div className="month-switch">
      <button className="secondary" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}>
        ‹
      </button>
      <span className="month-name">{formatMonth(month)}</span>
      <button className="secondary" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}>
        ›
      </button>
    </div>
  )

  if (error) {
    return (
      <>
        {monthSwitch}
        <p className="error">Couldn’t load your bills: {error}</p>
        <button onClick={reload}>Try again</button>
      </>
    )
  }
  if (!data || data.month !== month) {
    return (
      <div aria-busy="true">
        {monthSwitch}
        <div className="skeleton" style={{ height: 132, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 48, marginBottom: 20 }} />
        <div className="skeleton" style={{ height: 240, marginBottom: 8 }} />
        <span className="visually-hidden">Loading your bills</span>
      </div>
    )
  }

  const { today, bills } = data
  // Credit card payments are transfers: the bills charged to the card are
  // already counted, so counting the card payment too would double it.
  const transferCats = new Set(data.categories.filter((c) => c.kind === 'transfer').map((c) => c.id))
  const monthBills = bills.filter((b) => b.bill_month === month)
  const earlierUnpaid = bills.filter((b) => b.bill_month < month)
  const counted = monthBills.filter((b) => !transferCats.has(b.category_id ?? ''))
  const billsTotal = sum(counted)
  const paidTotal = sum(counted.filter((b) => b.status === 'paid'))

  const paid = (bill: Bill) => {
    setPaying(null)
    setJustPaid(bill.id)
    // Celebrate when this was the last unpaid bill of the month.
    const monthDone =
      bill.bill_month === month && !monthBills.some((b) => b.id !== bill.id && b.status === 'due')
    const message = monthDone
      ? `${bill.name} paid. That's every bill for ${formatMonth(month).split(' ')[0]}!`
      : `${bill.name} marked paid`
    if (monthDone) setTimeout(confetti, 350)
    setToast({ id: ++toastId.current, message, actionLabel: 'Undo', onAction: () => undo(bill) })
    setTimeout(async () => {
      await reload()
      setJustPaid(null)
    }, 750)
  }

  // Undo removes the payment the app just recorded, the same as
  // "Mark not paid" but without the confirm step.
  const undo = async (bill: Bill) => {
    if (!supabase) return
    const { error: rpcError } = await supabase.rpc('unmark_bill_paid', { p_bill_instance_id: bill.id })
    if (rpcError) setToast({ id: ++toastId.current, message: `Couldn’t undo: ${rpcError.message}` })
    reload()
  }

  const done = () => {
    setPaying(null)
    setUnpaying(null)
    setEditing(null)
    setAdding(false)
    reload()
  }

  const shown = monthBills.filter((b) => status === 'all' || b.status === status)
  const onCheck = (b: Bill) => (b.status === 'paid' ? setUnpaying(b) : setPaying(b))
  const tableProps = { data, sort, setSort, onCheck, onEdit: setEditing, justPaid }

  return (
    <>
      {monthSwitch}
      <MonthCard
        month={month}
        income={data.income}
        billsTotal={billsTotal}
        paidTotal={paidTotal}
        hasBills={counted.length > 0}
      />

      <div className="table-tools">
        <div className="segmented" role="group" aria-label="Show">
          {(
            [
              ['all', 'All'],
              ['due', 'Unpaid'],
              ['paid', 'Paid'],
            ] as const
          ).map(([value, label]) => (
            <button key={value} className={status === value ? 'on' : undefined} aria-pressed={status === value} onClick={() => setStatus(value)}>
              {label}
            </button>
          ))}
        </div>
        <button className="secondary" onClick={() => setAdding(true)}>
          + Add bill
        </button>
      </div>

      {earlierUnpaid.length > 0 && status !== 'paid' && (
        <BillTable title="Overdue from earlier months" tone="danger" bills={earlierUnpaid} groupByCategory={false} {...tableProps} />
      )}

      {monthBills.length === 0 ? (
        <p className="muted">No bills in {formatMonth(month)}.</p>
      ) : shown.length === 0 ? (
        <p className="muted">No {status === 'paid' ? 'paid' : 'unpaid'} bills in {formatMonth(month)}.</p>
      ) : (
        <BillTable bills={shown} groupByCategory {...tableProps} />
      )}

      {paying && (
        <MarkPaidDialog
          bill={paying}
          accounts={data.accounts}
          categories={data.categories}
          onClose={() => setPaying(null)}
          onSaved={() => paid(paying)}
        />
      )}
      {(editing || adding) && (
        <BillDialog
          bill={editing ?? undefined}
          today={today}
          accounts={data.accounts}
          categories={data.categories}
          paySchedules={data.paySchedules}
          onClose={() => (setEditing(null), setAdding(false))}
          onSaved={done}
        />
      )}
      {unpaying && <UnmarkDialog bill={unpaying} onClose={() => setUnpaying(null)} onSaved={done} />}
      <Toast toast={toast} onDone={hideToast} />
    </>
  )
}

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: 'name', label: 'Bill', className: 'col-name' },
  { key: 'due', label: 'Due', className: 'col-date' },
  { key: 'account', label: 'Account', className: 'col-account' },
  { key: 'amount', label: 'Amount', className: 'col-amount' },
]

type TableProps = {
  data: BoardData
  bills: Bill[]
  title?: string
  tone?: 'danger'
  groupByCategory: boolean
  sort: Sort
  setSort: (s: Sort) => void
  onCheck: (b: Bill) => void
  onEdit: (b: Bill) => void
  justPaid: string | null
}

function BillTable({ data, bills, title, tone, groupByCategory, sort, setSort, onCheck, onEdit, justPaid }: TableProps) {
  const accountName = (id: string | null) => data.allAccounts.find((a) => a.id === id)?.name ?? ''
  const sortValue = (b: Bill): string | number => {
    switch (sort.key) {
      case 'name':
        return b.name.toLowerCase()
      case 'due':
        return b.due_date
      case 'account':
        return accountName(billAccountId(b)).toLowerCase()
      case 'amount':
        return b.amount_cents
    }
  }
  const sorted = [...bills].sort((a, b) => {
    const x = sortValue(a)
    const y = sortValue(b)
    const c = x < y ? -1 : x > y ? 1 : a.due_date.localeCompare(b.due_date) || a.name.localeCompare(b.name)
    return sort.desc ? -c : c
  })

  const groups: { key: string; name: string | null; bills: Bill[] }[] = []
  if (groupByCategory) {
    const byCat = new Map<string, Bill[]>()
    for (const b of sorted) byCat.set(b.category_id ?? '', [...(byCat.get(b.category_id ?? '') ?? []), b])
    const name = (id: string) => data.categories.find((c) => c.id === id)?.name ?? 'No category'
    for (const [id, list] of [...byCat.entries()].sort(([a], [b]) => name(a).localeCompare(name(b))))
      groups.push({ key: id, name: name(id), bills: list })
  } else {
    groups.push({ key: 'all', name: null, bills: sorted })
  }

  return (
    <section className="section">
      {title && (
        <h2>
          <span className="section-title">
            <span className={tone === 'danger' ? 'danger-text' : undefined}>{title}</span>
            <span className="muted">{formatCents(sum(bills))}</span>
          </span>
        </h2>
      )}
      <div className="grid-table bill-table" role="table" aria-label={title ?? 'Bills'}>
        <div className="grid-head" role="row">
          <span className="col-check" role="columnheader">
            <span className="visually-hidden">Paid</span>
          </span>
          {COLUMNS.map((c) => (
            <span key={c.key} className={c.className} role="columnheader" aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
              <button className="sort" onClick={() => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : false })}>
                {c.label}
                {sort.key === c.key && <span aria-hidden="true">{sort.desc ? ' ↓' : ' ↑'}</span>}
              </button>
            </span>
          ))}
        </div>
        {groups.map((g) => (
          <div key={g.key} role="rowgroup">
            {g.name && (
              <div className="grid-group" role="row">
                <span role="cell">
                  <CategoryDot id={g.key || null} />
                  {g.name}
                </span>
                <span role="cell" className="col-amount">
                  {formatCents(sum(g.bills))}
                </span>
              </div>
            )}
            <ul className="grid-rows">
              {g.bills.map((b) => (
                <BillRow
                  key={b.id}
                  bill={b}
                  today={data.today}
                  account={accountName(billAccountId(b))}
                  onCheck={onCheck}
                  onEdit={onEdit}
                  leaving={b.id === justPaid}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}

type RowProps = {
  bill: Bill
  today: string
  account: string
  onCheck: (b: Bill) => void
  onEdit: (b: Bill) => void
  leaving: boolean
}

function BillRow({ bill, today, account, onCheck, onEdit, leaving }: RowProps) {
  const paid = bill.status === 'paid' || leaving
  const overdue = !paid && bill.due_date < today
  const statusText = paid
    ? bill.paid_date
      ? `Paid ${formatMonthDay(bill.paid_date)}`
      : 'Paid'
    : overdue
      ? 'Overdue'
      : bill.due_date === today
        ? 'Due today'
        : null
  return (
    <li className={['bill', 'swipeable', paid && 'paid', leaving && 'just-paid'].filter(Boolean).join(' ')} role="row">
      <SwipeToPay enabled={!paid} label="Pay" onSwipe={() => onCheck(bill)}>
        <span className="col-check" role="cell">
          <button
            className={['check', paid && 'checked', leaving && 'just-checked'].filter(Boolean).join(' ')}
            onClick={() => onCheck(bill)}
            disabled={leaving}
            aria-label={paid ? `Mark ${bill.name} as not paid` : `Mark ${bill.name} paid`}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </button>
        </span>
        {/* Tapping anywhere but the check opens the edit popup. */}
        <button className="grid-open" onClick={() => onEdit(bill)} aria-label={`Edit ${bill.name}`}>
          <span className="col-name" role="cell">
            <span className="bill-name">{bill.name}</span>
            <span className="small muted">
              <span className="account-inline">{account || 'No account'}</span>
              {statusText && (
                <span className={overdue ? 'danger-text status' : 'status'}>{statusText}</span>
              )}
            </span>
          </span>
          <span className={overdue ? 'col-date danger-text' : 'col-date'} role="cell">
            {formatMonthDay(bill.due_date)}
          </span>
          <span className="col-account muted" role="cell">
            {account || '—'}
          </span>
          <span className="col-amount bill-amount" role="cell">
            {formatCents(bill.amount_cents)}
          </span>
        </button>
      </SwipeToPay>
    </li>
  )
}

type MonthCardProps = {
  month: string
  income: number
  billsTotal: number
  paidTotal: number
  hasBills: boolean
}

// The blue card at the top: what's left of the month's pay after its bills,
// and a ring showing how much of the month's bills are paid.
function MonthCard({ month, income, billsTotal, paidTotal, hasBills }: MonthCardProps) {
  const left = useCountUp(income - billsTotal)
  const paid = useCountUp(paidTotal)
  const pct = billsTotal ? (paidTotal / billsTotal) * 100 : 0
  const name = formatMonth(month).split(' ')[0]
  return (
    <section className="hero" aria-label={`${name} summary`}>
      <div className="hero-row">
        <div className="hero-text">
          <p className="hero-label">{name} pay after bills</p>
          <p className="hero-amount">{formatCents(left)}</p>
          <p className="hero-label">
            {formatCents(income)} pay · {formatCents(billsTotal)} bills
          </p>
        </div>
        {hasBills && <ProgressRing pct={pct} label={`${Math.round(pct)}% of ${name} bills paid`} />}
      </div>
      {hasBills && (
        <p className="hero-month">
          {formatCents(paid)} of {formatCents(billsTotal)} paid · {formatCents(billsTotal - paidTotal)} still to pay
        </p>
      )}
    </section>
  )
}
