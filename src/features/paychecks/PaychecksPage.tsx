import { useState, type FormEvent } from 'react'
import { TopBar } from '../../components/TopBar'
import { addMonths, formatMonth, formatMonthDay, formatShortDate, monthStart, todayISO } from '../../lib/dates'
import { centsToInput, formatCents, parseDollarsToCents } from '../../lib/money'
import { supabase } from '../../lib/supabase'
import { usePaychecks, type Paycheck, type PaychecksData } from './usePaychecks'

const amountOf = (p: Paycheck) => p.actual_amount_cents ?? p.expected_amount_cents

export function PaychecksPage() {
  const [month, setMonth] = useState(() => monthStart(todayISO()))
  const { data, error, reload } = usePaychecks(month)
  const [editing, setEditing] = useState<Paycheck | null>(null)
  const header = <TopBar title="Paychecks" />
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
      <main className="page">
        {header}
        <p className="error">Couldn’t load your paychecks: {error}</p>
        <button onClick={reload}>Try again</button>
      </main>
    )
  }
  if (!data || data.month !== month) {
    return (
      <main className="page" aria-busy="true">
        {header}
        {monthSwitch}
        <div className="skeleton" style={{ height: 90, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 180 }} />
      </main>
    )
  }

  const total = data.paychecks.reduce((t, p) => t + amountOf(p), 0)
  const received = data.paychecks.filter((p) => p.received_on).reduce((t, p) => t + amountOf(p), 0)
  // One subtotal per person's schedule.
  const bySchedule = new Map<string, number>()
  for (const p of data.paychecks) bySchedule.set(p.pay_schedules.name, (bySchedule.get(p.pay_schedules.name) ?? 0) + amountOf(p))

  return (
    <main className="page">
      {header}
      {monthSwitch}

      <section className="card summary">
        <div className="month-line">
          <span>
            Pay <strong>{formatCents(total)}</strong>
          </span>
          <span>
            Received <strong className="ok">{formatCents(received)}</strong>
          </span>
        </div>
        <p className="small">
          {[...bySchedule.entries()].map(([name, cents]) => `${name} ${formatCents(cents)}`).join(' · ') ||
            'No pay this month yet.'}
        </p>
      </section>

      {data.paychecks.length > 0 && (
        <div className="grid-table pay-table" role="table" aria-label="Paychecks">
          <div className="grid-head" role="row">
            <span role="columnheader">Date</span>
            <span role="columnheader">Whose</span>
            <span role="columnheader">Status</span>
            <span role="columnheader" className="col-amount">
              Amount
            </span>
          </div>
          <ul className="grid-rows">
            {data.paychecks.map((p) => {
              const status = p.received_on
                ? `Received ${formatMonthDay(p.received_on)}`
                : p.pay_date < data.today
                  ? 'Not marked'
                  : 'Expected'
              return (
                <li key={p.id} className="bill" role="row">
                  <button className="grid-open" onClick={() => setEditing(p)} aria-label={`Edit pay on ${p.pay_date}`}>
                    <span className="col-date" role="cell">
                      {formatMonthDay(p.pay_date)}
                    </span>
                    <span className="col-account" role="cell">
                      {p.pay_schedules.name}
                    </span>
                    <span className={p.received_on ? 'small ok' : 'small muted'} role="cell">
                      {status}
                    </span>
                    <span className="col-amount bill-amount" role="cell">
                      {formatCents(amountOf(p))}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <AddPay data={data} onAdded={reload} />

      {editing && (
        <PayDialog
          paycheck={editing}
          manual={editing.pay_schedules.frequency === 'manual'}
          today={data.today}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            reload()
          }}
        />
      )}
    </main>
  )
}

// Pay that isn't on a schedule (Sylvia's) is added by hand.
function AddPay({ data, onAdded }: { data: PaychecksData; onAdded: () => void }) {
  const [date, setDate] = useState(data.today)
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!data.manualSchedule) return null
  const schedule = data.manualSchedule

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!supabase) return
    const cents = parseDollarsToCents(amount)
    if (cents === null || cents <= 0) return setError('Enter an amount, like 390 or 390.50.')
    setBusy(true)
    const { error: insError } = await supabase.from('paychecks').insert({
      pay_schedule_id: schedule.id,
      pay_date: date,
      expected_amount_cents: cents,
      actual_amount_cents: cents,
      received_on: date,
    })
    setBusy(false)
    if (insError) {
      return setError(insError.code === '23505' ? 'There’s already pay entered for that day. Tap it to change it.' : insError.message)
    }
    setAmount('')
    setError(null)
    onAdded()
  }

  return (
    <section className="section">
      <h2>Add {schedule.name}</h2>
      <form className="form card pool-form" onSubmit={add}>
        <div className="row-buttons">
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label>
            Amount
            <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Add pay'}
        </button>
      </form>
    </section>
  )
}

// Tap a check to record what actually came in, or remove hand-entered pay.
function PayDialog({
  paycheck: p,
  manual,
  today,
  onClose,
  onSaved,
}: {
  paycheck: Paycheck
  manual: boolean
  today: string
  onClose: () => void
  onSaved: () => void
}) {
  const [amount, setAmount] = useState(centsToInput(amountOf(p)))
  const [received, setReceived] = useState(Boolean(p.received_on))
  const [receivedOn, setReceivedOn] = useState(p.received_on ?? (p.pay_date <= today ? p.pay_date : today))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!supabase) return
    const cents = parseDollarsToCents(amount)
    if (cents === null) return setError('Enter an amount, like 1850.00.')
    setBusy(true)
    const { error: updError } = await supabase
      .from('paychecks')
      .update({
        actual_amount_cents: cents === p.expected_amount_cents && !manual ? null : cents,
        ...(manual ? { expected_amount_cents: cents } : {}),
        received_on: received ? receivedOn : null,
      })
      .eq('id', p.id)
    setBusy(false)
    if (updError) return setError(updError.message)
    onSaved()
  }

  async function remove() {
    if (!supabase) return
    setBusy(true)
    const { error: delError } = await supabase.from('paychecks').delete().eq('id', p.id)
    setBusy(false)
    if (delError) return setError(delError.message)
    onSaved()
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form
        className="sheet form"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={save}
      >
        <div>
          <h2 id="pay-title">
            {p.pay_schedules.name} · {formatShortDate(p.pay_date)}
          </h2>
          {!manual && <p className="muted small">Expected {formatCents(p.expected_amount_cents)}</p>}
        </div>
        <label>
          {manual ? 'Amount' : 'Amount received'}
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </label>
        <label className="check-label">
          <input type="checkbox" checked={received} onChange={(e) => setReceived(e.target.checked)} />
          Received
        </label>
        {received && (
          <label>
            Received on
            <input type="date" value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} required />
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row-buttons">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
        {manual && (
          <button type="button" className="link danger-text" onClick={remove} disabled={busy}>
            Remove this pay
          </button>
        )}
      </form>
    </div>
  )
}
