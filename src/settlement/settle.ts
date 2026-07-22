// Part C — Route Settlement (SPEC.md §11).
// Reuses the pricing engine (Part A) so settlement is judged against the same
// pricing logic. All money values are half-up 2dp per §6.
import { priceOrder, type CartLine } from '../pricing/engine'
import { getRoutes, getProduct } from '../data/index'

export interface SettleRouteInput {
  routeId: string
  date: string // pricing date, passed through to priceOrder
  orders: Array<{ accountId: string; lines: CartLine[] }>
}

export interface RouteSettlement {
  routeId: string
  date: string
  grossTotal: number
  lineDiscountTotal: number
  orderDiscountTotal: number
  discountTotal: number
  netTotal: number
  perCategory: Record<string, number>
  promoUsage: Record<string, number>
  commission: number
  stopsVisited: string[]
  stopsMissed: string[]
}

// Half-up rounding to 2 decimals, guarded against binary float artifacts so
// that e.g. 2.175 (stored as 2.17499…) rounds to 2.18 and 5.005 → 5.01 (SPEC.md
// §6). The epsilon is applied AFTER scaling by 100 so it reliably nudges
// half-boundaries regardless of magnitude (unlike Number.EPSILON pre-scale).
// Matches the pricing engine's round2 so Parts A and C agree.
function round2(n: number): number {
  return Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100
}

// Build a new object with keys inserted in ascending order.
function sortedRecord(rec: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const key of Object.keys(rec).sort()) {
    out[key] = rec[key]
  }
  return out
}

export function settleRoute(input: SettleRouteInput): RouteSettlement {
  const { routeId, date, orders } = input

  // §11.2 — validate route.
  const route = getRoutes().find((r) => r.id === routeId)
  if (!route) {
    throw new Error('Unknown route: ' + routeId)
  }

  // Route stop accountIds (a stop may repeat).
  const stopAccountIds = route.stops.map((s) => s.accountId)
  const stopSet = new Set(stopAccountIds)

  // Every order's account must be a route stop.
  for (const order of orders) {
    if (!stopSet.has(order.accountId)) {
      throw new Error('Account not on route: ' + order.accountId)
    }
  }

  // §11.2 — price each order (errors from priceOrder propagate unchanged).
  const priced = orders.map((order) =>
    priceOrder({ lines: order.lines, accountId: order.accountId, date }),
  )

  // §11.3 — money totals (round the final sum).
  let grossSum = 0
  let lineDiscountSum = 0
  let orderDiscountSum = 0
  let netSum = 0

  // §11.4 / §11.5 — per-category nets and promo usage.
  const categoryRaw: Record<string, number> = {}
  const promoUsageRaw: Record<string, number> = {}

  // §11.7 — which stop accounts received an order.
  const orderedAccounts = new Set<string>()

  for (const order of orders) {
    orderedAccounts.add(order.accountId)
  }

  for (const po of priced) {
    for (const line of po.lines) {
      grossSum += line.gross
      lineDiscountSum += line.discount

      const product = getProduct(line.productId)
      if (product) {
        categoryRaw[product.category] =
          (categoryRaw[product.category] ?? 0) + line.net
      }

      if (line.appliedPromoId !== null) {
        promoUsageRaw[line.appliedPromoId] =
          (promoUsageRaw[line.appliedPromoId] ?? 0) + 1
      }
    }

    orderDiscountSum += po.orderLevel.discount
    netSum += po.total

    if (po.orderLevel.appliedPromoId !== null) {
      promoUsageRaw[po.orderLevel.appliedPromoId] =
        (promoUsageRaw[po.orderLevel.appliedPromoId] ?? 0) + 1
    }
  }

  const grossTotal = round2(grossSum)
  const lineDiscountTotal = round2(lineDiscountSum)
  const orderDiscountTotal = round2(orderDiscountSum)
  const discountTotal = round2(lineDiscountTotal + orderDiscountTotal)
  const netTotal = round2(netSum)

  // Round each category sum independently; drop empty (none are 0 by construction).
  const perCategoryRounded: Record<string, number> = {}
  for (const [cat, sum] of Object.entries(categoryRaw)) {
    perCategoryRounded[cat] = round2(sum)
  }

  // §11.6 — marginal commission tiers on netTotal, round once at the end.
  let commissionRaw = 0
  commissionRaw += Math.min(netTotal, 200) * 0.02
  if (netTotal > 200) {
    commissionRaw += (Math.min(netTotal, 500) - 200) * 0.05
  }
  if (netTotal > 500) {
    commissionRaw += (netTotal - 500) * 0.08
  }
  const commission = round2(commissionRaw)

  // §11.7 — stops in route order, deduped at first position.
  const stopsVisited: string[] = []
  const stopsMissed: string[] = []
  const seen = new Set<string>()
  for (const accountId of stopAccountIds) {
    if (seen.has(accountId)) continue
    seen.add(accountId)
    if (orderedAccounts.has(accountId)) {
      stopsVisited.push(accountId)
    } else {
      stopsMissed.push(accountId)
    }
  }

  return {
    routeId,
    date,
    grossTotal,
    lineDiscountTotal,
    orderDiscountTotal,
    discountTotal,
    netTotal,
    perCategory: sortedRecord(perCategoryRounded),
    promoUsage: sortedRecord(promoUsageRaw),
    commission,
    stopsVisited,
    stopsMissed,
  }
}
