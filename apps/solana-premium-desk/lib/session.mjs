// apps/solana-premium-desk/lib/session.mjs: which US equity session an instant falls in, and, on a closed day, the
// window of the last session before it.
//
// Self-contained market-session method (NYSE calendar from the exchange's
// published holidays), so the desk folder runs on its own. Pure: the New York clock comes from Intl.
//
// ⚠ THE CALENDAR ENDS. A date past the last covered year answers `unknown`, never `regular`.
// ⚠ THE ISSUER TRADES BEYOND THE EXCHANGE. Backed quotes xStocks 24/5 (pre, regular, post, overnight); this module
// says what the PRIMARY listing is doing, which is what a held share price means.

export const NYSE_CALENDAR = Object.freeze({
  years: [2026, 2027],
  holidays: Object.freeze({
    '2026-01-01': "New Year's Day", '2026-01-19': 'Martin Luther King Jr. Day', '2026-02-16': "Washington's Birthday",
    '2026-04-03': 'Good Friday', '2026-05-25': 'Memorial Day', '2026-06-19': 'Juneteenth', '2026-07-03': 'Independence Day (observed)',
    '2026-09-07': 'Labor Day', '2026-11-26': 'Thanksgiving Day', '2026-12-25': 'Christmas Day',
    '2027-01-01': "New Year's Day", '2027-01-18': 'Martin Luther King Jr. Day', '2027-02-15': "Washington's Birthday",
    '2027-03-26': 'Good Friday', '2027-05-31': 'Memorial Day', '2027-06-18': 'Juneteenth (observed)', '2027-07-05': 'Independence Day (observed)',
    '2027-09-06': 'Labor Day', '2027-11-25': 'Thanksgiving Day', '2027-12-24': 'Christmas Day (observed)',
  }),
  earlyCloses: Object.freeze({ '2026-11-27': 'Day after Thanksgiving', '2026-12-24': 'Christmas Eve', '2027-11-26': 'Day after Thanksgiving' }),
})

// The issuer's trading day runs from 20:00 New York the evening before to 20:00 New York (its overnight opens then).
export const DAY_BOUNDARY_MIN = 20 * 60
export const LAST_SESSION_END_TOLERANCE_S = 300

const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })

export function newYorkClock (ms) {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday, year: Number(p.year) }
}

/** 'trading' | 'early_close' | 'weekend' | 'holiday' | null (outside the calendar) for a New York date. */
export function dayKind (date, cal = NYSE_CALENDAR) {
  const ms = Date.parse(date + 'T12:00:00Z')
  if (!Number.isFinite(ms)) return null
  if (!cal.years.includes(Number(date.slice(0, 4)))) return null
  const wd = new Date(ms).getUTCDay()
  if (wd === 0 || wd === 6) return 'weekend'
  if (cal.holidays[date]) return 'holiday'
  return cal.earlyCloses[date] ? 'early_close' : 'trading'
}

/** { session: pre|regular|post|closed|unknown, reason } */
export function usEquitySession (ms, cal = NYSE_CALENDAR) {
  if (!Number.isFinite(ms)) return { session: 'unknown', reason: 'not_a_time' }
  const c = newYorkClock(ms)
  const kind = dayKind(c.date, cal)
  if (kind == null) return { session: 'unknown', reason: 'outside_calendar' }
  if (kind === 'weekend') return { session: 'closed', reason: 'weekend' }
  if (kind === 'holiday') return { session: 'closed', reason: 'holiday: ' + cal.holidays[c.date] }
  const close = kind === 'early_close' ? 13 * 60 : 16 * 60
  const postEnd = kind === 'early_close' ? 17 * 60 : 20 * 60
  const m = c.minutes
  if (m >= 4 * 60 && m < 9 * 60 + 30) return { session: 'pre', reason: 'pre_market' }
  if (m >= 9 * 60 + 30 && m < close) return { session: 'regular', reason: kind === 'early_close' ? 'regular_early_close' : 'regular' }
  if (m >= close && m < postEnd) return { session: 'post', reason: 'after_hours' }
  return { session: 'closed', reason: 'overnight' }
}

const prevDate = (d) => new Date(Date.parse(d + 'T12:00:00Z') - 86400e3).toISOString().slice(0, 10)
const nextDate = (d) => new Date(Date.parse(d + 'T12:00:00Z') + 86400e3).toISOString().slice(0, 10)

/**
 * When the desk prices live again: the next 04:00 New York (pre-market opens) on a trading day after `ms`, or null
 * when the calendar runs out. Used only to tell a reader of a closed board when to come back.
 */
export function nextSessionOpen (ms, cal = NYSE_CALENDAR) {
  if (!Number.isFinite(ms)) return null
  let d = newYorkClock(ms).date
  for (let k = 0; k < 14; k++, d = nextDate(d)) {
    const kind = dayKind(d, cal)
    if (kind == null) return null
    if (kind !== 'trading' && kind !== 'early_close') continue
    const open = etInstant(d, 4 * 60)
    if (open != null && open > ms) return open
  }
  return null
}

/** The instant of a New York wall date and minute, or null. */
export function etInstant (date, minutes) {
  const base = Date.parse(date + 'T00:00:00Z')
  for (const offH of [5, 4]) {
    const ms = base + (minutes + offH * 60) * 60e3
    const c = newYorkClock(ms)
    if (c.date === date && c.minutes === minutes) return ms
  }
  return null
}

/** The issuer trading day an instant belongs to: after 20:00 New York it is already the next date. */
export function issuerDayOf (ms) {
  const c = newYorkClock(ms)
  return c.minutes >= DAY_BOUNDARY_MIN ? nextDate(c.date) : c.date
}

/**
 * On a weekend or holiday, the window of the last issuer session before `ms`: { start_ms, end_ms, session_date }.
 * Otherwise { reason }: 'closed_on_a_trading_day' (no carry: the issuer should be quoting) or 'calendar_unknown'.
 */
export function lastSessionWindow (ms, cal = NYSE_CALENDAR) {
  const today = issuerDayOf(ms)
  const kind = dayKind(today, cal)
  if (kind == null) return { reason: 'calendar_unknown' }
  if (kind === 'trading' || kind === 'early_close') return { reason: 'closed_on_a_trading_day' }
  let d = today
  for (let k = 0; k < 14; k++) {
    d = prevDate(d)
    const kd = dayKind(d, cal)
    if (kd == null) return { reason: 'calendar_unknown' }
    if (kd === 'trading' || kd === 'early_close') {
      return { session_date: d, start_ms: etInstant(prevDate(d), DAY_BOUNDARY_MIN), end_ms: etInstant(d, DAY_BOUNDARY_MIN) + LAST_SESSION_END_TOLERANCE_S * 1000 }
    }
  }
  return { reason: 'calendar_unknown' }
}
