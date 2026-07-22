import { getAccounts, getVisits } from '../data/index'

export interface AccountAudit {
  accountId: string
  weightedScore: number | null
  trend: 'up' | 'down' | 'flat' | null
  daysSinceVisit: number | null
  overdue: boolean
  status: 'healthy' | 'watch' | 'critical' | 'unvisited'
}

function round2(n: number): number {
  return Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100
}

export function auditAccounts(asOf: string): AccountAudit[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error(`Invalid date: ${asOf}`)

  const accounts = getAccounts().slice().sort((a, b) => a.id.localeCompare(b.id))
  const visits = getVisits()

  const results: AccountAudit[] = []

  for (const acct of accounts) {
    const counted = visits.filter((v) => v.accountId === acct.id && v.date <= asOf)
      .sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1
        return a.id < b.id ? 1 : -1
      })

    if (counted.length === 0) {
      results.push({
        accountId: acct.id,
        weightedScore: null,
        trend: null,
        daysSinceVisit: null,
        overdue: true,
        status: 'unvisited',
      })
      continue
    }

    const used = counted.slice(0, 3)
    const weights = [3, 2, 1]
    const usedWeights = weights.slice(0, used.length)
    const weightedSum = used.reduce((s, v, i) => s + usedWeights[i] * v.shelfScore, 0)
    const divisor = usedWeights.reduce((s, w) => s + w, 0)
    const rawWeighted = weightedSum / divisor
    const weightedScore = round2(rawWeighted)

    let trend: 'up' | 'down' | 'flat' | null = null
    if (counted.length >= 2) {
      const s1 = counted[0].shelfScore
      const s2 = counted[1].shelfScore
      if (s1 > s2) trend = 'up'
      else if (s1 < s2) trend = 'down'
      else trend = 'flat'
    }

    // daysSinceVisit
    const latestDate = counted[0].date
    const [y1, m1, d1] = latestDate.split('-').map((s) => parseInt(s, 10))
    const [y2, m2, d2] = asOf.split('-').map((s) => parseInt(s, 10))
    const latestUTC = Date.UTC(y1, m1 - 1, d1)
    const asOfUTC = Date.UTC(y2, m2 - 1, d2)
    const daysSinceVisit = Math.floor((asOfUTC - latestUTC) / 86400000)

    const overdue = daysSinceVisit == null || daysSinceVisit > 14

    let status: AccountAudit['status']
    if (weightedScore === null) status = 'unvisited'
    else if (weightedScore < 2.5) status = 'critical'
    else if (weightedScore < 3.5) status = 'watch'
    else status = 'healthy'

    results.push({
      accountId: acct.id,
      weightedScore,
      trend,
      daysSinceVisit,
      overdue,
      status,
    })
  }

  return results
}
