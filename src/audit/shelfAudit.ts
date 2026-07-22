import { getAccounts, getVisits } from '../data/index';

export interface AccountAudit {
  accountId: string;
  weightedScore: number | null;
  trend: 'up' | 'down' | 'flat' | null;
  daysSinceVisit: number | null;
  overdue: boolean;
  status: 'healthy' | 'watch' | 'critical' | 'unvisited';
}

// Half-up to 2 decimals, float-artifact safe (epsilon applied after scaling so
// half-boundaries round up regardless of magnitude). Matches the pricing engine.
function round2(n: number): number {
  return Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100;
}

export function auditAccounts(asOf: string): AccountAudit[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new Error("Invalid date: " + asOf);
  }

  const accounts = getAccounts();
  const visits = getVisits();

  // Create a copy to sort properly without mutating the global array
  const sortedAccounts = [...accounts].sort((a, b) => a.id.localeCompare(b.id));
  
  const results: AccountAudit[] = [];

  for (const account of sortedAccounts) {
    const countedVisits = visits.filter(v => v.accountId === account.id && v.date <= asOf);
    
    countedVisits.sort((a, b) => {
      if (a.date !== b.date) {
        return a.date > b.date ? -1 : 1;
      }
      return a.id > b.id ? -1 : 1;
    });

    let weightedScore: number | null = null;
    if (countedVisits.length > 0) {
      const topVisits = countedVisits.slice(0, 3);
      const weights = [3, 2, 1];
      let sumWeights = 0;
      let sumScores = 0;
      for (let i = 0; i < topVisits.length; i++) {
        sumWeights += weights[i];
        sumScores += weights[i] * topVisits[i].shelfScore;
      }
      weightedScore = round2(sumScores / sumWeights);
    }

    let trend: 'up' | 'down' | 'flat' | null = null;
    if (countedVisits.length >= 2) {
      const s1 = countedVisits[0].shelfScore;
      const s2 = countedVisits[1].shelfScore;
      if (s1 > s2) trend = 'up';
      else if (s1 < s2) trend = 'down';
      else trend = 'flat';
    }

    let daysSinceVisit: number | null = null;
    let overdue: boolean = true;
    if (countedVisits.length > 0) {
      const latestDate = countedVisits[0].date;
      daysSinceVisit = Math.round((Date.parse(asOf + 'T00:00:00Z') - Date.parse(latestDate + 'T00:00:00Z')) / 86400000);
      overdue = daysSinceVisit > 14;
    }

    let status: 'healthy' | 'watch' | 'critical' | 'unvisited' = 'unvisited';
    if (weightedScore === null) {
      status = 'unvisited';
    } else if (weightedScore < 2.5) {
      status = 'critical';
    } else if (weightedScore < 3.5) {
      status = 'watch';
    } else {
      status = 'healthy';
    }

    results.push({
      accountId: account.id,
      weightedScore,
      trend,
      daysSinceVisit,
      overdue,
      status
    });
  }

  return results;
}
