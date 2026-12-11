import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { addMonths, monthEnd, monthStart, todayISO } from '../../lib/dates'
import type { Tables } from '../../types/database'

export type Bill = Tables<'bill_instances'> & {
  recurring_bills: Pick<
    Tables<'recurring_bills'>,
    | 'last_account_id'
    | 'default_account_id'
    | 'due_day'
    | 'frequency'
    | 'transfer_to_account_id'
    | 'is_variable'
    | 'pay_from'
  > | null
  /**
   * The payment the app recorded when the bill was marked paid. A bill has at
   * most one (transactions.bill_instance_id is unique), so the API returns a
   * single object or null, not a list.
   */
  transactions: Pick<Tables<'transactions'>, 'account_id' | 'amount_cents'> | null
}
export type Account = Pick<Tables<'accounts'>, 'id' | 'name' | 'type' | 'is_active'>
export type Category = Pick<Tables<'categories'>, 'id' | 'name' | 'kind' | 'is_active'>
export type PaySchedule = Pick<Tables<'pay_schedules'>, 'id' | 'name' | 'frequency' | 'covers_bills'>

export type BoardData = {
  today: string
  month: string
  /** The month's bills, plus (when looking at this month) older ones still unpaid. */
  bills: Bill[]
  /** Every account, hidden ones too, so old bills can still name theirs. */
  allAccounts: Account[]
  /** Accounts you can pick when paying or editing a bill. */
  accounts: Account[]
  categories: Category[]
  paySchedules: PaySchedule[]
  /** Everyone's pay this month: the actual amount once it's in, otherwise the expected one. */
  income: number
}

export const BILL_SELECT =
  '*, recurring_bills(last_account_id, default_account_id, due_day, frequency, transfer_to_account_id, is_variable, pay_from), transactions!transactions_bill_instance_id_fkey(account_id, amount_cents)'

export function useBoard(month: string) {
  const [data, setData] = useState<BoardData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!supabase) return
    const today = todayISO()
    const thisMonth = monthStart(today)
    const nextMonth = addMonths(today, 1)
    try {
      // Make sure this month's and next month's bills exist, and the month
      // you're looking at if it's further ahead. Past months are left as
      // they were. Safe to repeat: it only adds what's missing.
      const fill = new Set([thisMonth, nextMonth])
      if (month > nextMonth) fill.add(month)
      for (const m of fill) {
        const { error: genError } = await supabase.rpc('generate_month', { p_month: m })
        if (genError) throw genError
      }

      let billsQuery = supabase.from('bill_instances').select(BILL_SELECT).neq('status', 'skipped')
      billsQuery =
        month === thisMonth
          ? billsQuery.or(`bill_month.eq.${month},and(status.eq.due,due_date.lt.${month})`)
          : billsQuery.eq('bill_month', month)

      const [bills, accounts, categories, schedules, pay] = await Promise.all([
        billsQuery.order('due_date').order('name'),
        supabase.from('accounts').select('id, name, type, is_active').order('sort_order').order('name'),
        supabase.from('categories').select('id, name, kind, is_active').order('name'),
        supabase.from('pay_schedules').select('id, name, frequency, covers_bills').eq('is_active', true).order('name'),
        supabase
          .from('paychecks')
          .select('expected_amount_cents, actual_amount_cents')
          .gte('pay_date', month)
          .lte('pay_date', monthEnd(month)),
      ])
      for (const r of [bills, accounts, categories, schedules, pay]) if (r.error) throw r.error

      const allAccounts = accounts.data ?? []
      setData({
        today,
        month,
        bills: (bills.data ?? []) as unknown as Bill[],
        allAccounts,
        accounts: allAccounts.filter((a) => a.is_active),
        categories: categories.data ?? [],
        paySchedules: schedules.data ?? [],
        income: (pay.data ?? []).reduce((t, p) => t + (p.actual_amount_cents ?? p.expected_amount_cents), 0),
      })
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong loading your bills.')
    }
  }, [month])

  useEffect(() => {
    // Loading from the server on mount is exactly what an effect is for.
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [load])

  return { data, error, reload: load }
}

/** The account a bill was paid from, or the one it's usually paid from. */
export function billAccountId(b: Bill): string | null {
  // Guard against either shape, in case the unique index ever changes.
  const t = b.transactions as unknown
  const payment = (Array.isArray(t) ? t[0] : t) as Bill['transactions']
  return payment?.account_id ?? b.recurring_bills?.default_account_id ?? null
}
