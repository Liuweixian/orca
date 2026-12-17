/** The only RRULE parts the parser reads; anything else would be silently ignored. */
const SUPPORTED_RRULE_PARTS: ReadonlySet<string> = new Set(['FREQ', 'BYDAY', 'BYHOUR', 'BYMINUTE'])

// RRULE times are decimal digits; stored rules keep Number()'s wider reading (`0x10` runs at 16:00).
const NON_DECIMAL_RRULE_TIME = /^BY(?:HOUR|MINUTE)=(?!\d+$)/

/** A rule's parts, plus the first part the parser had to drop as unreadable or repeated. */
export function readRruleEntries(rrule: string): {
  entries: Map<string, string>
  ignoredPart: string | null
} {
  const entries = new Map<string, string>()
  let ignoredPart: string | null = null
  for (const part of rrule.split(';')) {
    if (!part) {
      continue
    }
    const [key, value, extra] = part.split('=')
    const upperKey = key?.toUpperCase()
    if (!upperKey || !value || extra !== undefined || NON_DECIMAL_RRULE_TIME.test(part)) {
      ignoredPart ??= part
    }
    if (upperKey && value) {
      // A repeated key overwrites the earlier one, so the earlier part is the one dropped.
      const earlier = entries.get(upperKey)
      if (earlier !== undefined) {
        ignoredPart ??= `${upperKey}=${earlier}`
      }
      entries.set(upperKey, value)
    }
  }
  return { entries, ignoredPart }
}

/**
 * The RRULE parts this parser cannot honor. Callers that must not silently change a user's intent
 * (an `INTERVAL=2` weekly rule would otherwise run weekly) reject the rule on these.
 *
 * Why the frequency matters: the parser only reads BYDAY for a weekly rule, so `FREQ=HOURLY;BYDAY=MO`
 * would otherwise run every hour instead of Mondays — exactly the silent reinterpretation this
 * check exists to prevent.
 */
export function unsupportedRruleParts(rrule: string): string[] {
  const { entries } = readRruleEntries(rrule)
  const freq = entries.get('FREQ')?.toUpperCase()
  return [...entries.keys()].filter(
    (key) => !SUPPORTED_RRULE_PARTS.has(key) || (key === 'BYDAY' && freq !== 'WEEKLY')
  )
}
