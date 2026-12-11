import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { addMonths, monthEnd, monthStart, todayISO } from '../../lib/dates'
import type { Tables } from '../../types/database'

export type Paycheck = Pick<
  Tables<'paychecks'>,
  'id' | 'pay_date' | 'expected_amount_cents' | 'actual_amount_cents' | 'received_on' | 'notes' | 'pay_schedule_id'
> & { pay_schedules: Pick<Tables<'pay_schedules'>, 'name' | 'frequency'> }

export type PaychecksData = {
  today: string
  month: string
  paychecks: Paycheck[]
  /** The manual schedule pay is entered under by hand (Sylvia's). */
  manualSchedule: Pick<Tables<'pay_schedules'>, 'id' | 'name'> | null
}

/** Every paycheck in one month, for everyone. */
export function usePaychecks(month: string) {
  const [data, setData] = useState<PaychecksData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!supabase) return
    const today = todayISO()
    try {
      // Scheduled paychecks exist through next month (further if you look ahead).
      const fill = new Set([monthStart(today), addMonths(today, 1)])
      if (month > addMonths(today, 1)) fill.add(month)
      for (const m of fill) {
        const { error: genError } = await supabase.rpc('generate_month', { p_month: m })
        if (genError) throw genError
      }

      const [paychecks, schedules] = await Promise.all([
        supabase
          .from('paychecks')
          .select(
            'id, pay_date, expected_amount_cents, actual_amount_cents, received_on, notes, pay_schedule_id, pay_schedules!inner(name, frequency)',
          )
          .gte('pay_date', month)
          .lte('pay_date', monthEnd(month))
          .order('pay_date'),
        supabase.from('pay_schedules').select('id, name, frequency').eq('is_active', true),
      ])
      for (const r of [paychecks, schedules]) if (r.error) throw r.error

      setData({
        today,
        month,
        paychecks: (paychecks.data ?? []) as unknown as Paycheck[],
        manualSchedule: (schedules.data ?? []).find((s) => s.frequency === 'manual') ?? null,
      })
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong loading your paychecks.')
    }
  }, [month])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    load()
  }, [load])

  return { data, error, reload: load }
}
