import { getRoutes, getProduct } from '../data/index'
import { priceOrder, type PricedOrder } from '../pricing/engine'

export interface CartLine { productId: string; qty: number }

export interface SettleRouteInput {
  routeId: string
  date: string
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

function round2(n: number): number {
  return Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100
}

export function settleRoute(input: SettleRouteInput): RouteSettlement {
  const { routeId, date, orders } = input

  const routes = getRoutes()
  const route = routes.find((r) => r.id === routeId)
  if (!route) throw new Error(`Unknown route: ${routeId}`)

  const stops = route.stops.map((s) => s.accountId)

  for (const o of orders) {
    if (!stops.includes(o.accountId)) throw new Error(`Account not on route: ${o.accountId}`)
  }

  const pricedOrders: PricedOrder[] = orders.map((o) => priceOrder({ lines: o.lines, accountId: o.accountId, date }))

  const allLines = pricedOrders.flatMap((po) => po.lines)

  const grossTotal = round2(allLines.reduce((s, l) => s + l.gross, 0))
  const lineDiscountTotal = round2(allLines.reduce((s, l) => s + l.discount, 0))
  const orderDiscountTotal = round2(pricedOrders.reduce((s, po) => s + po.orderLevel.discount, 0))
  const discountTotal = round2(lineDiscountTotal + orderDiscountTotal)
  const netTotal = round2(pricedOrders.reduce((s, po) => s + po.total, 0))

  // perCategory
  const perCatMap = new Map<string, number>()
  for (const l of allLines) {
    const prod = getProduct(l.productId)
    const cat = prod ? prod.category : 'unknown'
    perCatMap.set(cat, (perCatMap.get(cat) || 0) + l.net)
  }
  const perCategory: Record<string, number> = {}
  Array.from(perCatMap.keys()).sort().forEach((k) => {
    perCategory[k] = round2(perCatMap.get(k) || 0)
  })

  // promoUsage
  const promoMap = new Map<string, number>()
  for (const l of allLines) {
    if (l.appliedPromoId) promoMap.set(l.appliedPromoId, (promoMap.get(l.appliedPromoId) || 0) + 1)
  }
  for (const po of pricedOrders) {
    if (po.orderLevel.appliedPromoId) promoMap.set(po.orderLevel.appliedPromoId, (promoMap.get(po.orderLevel.appliedPromoId) || 0) + 1)
  }
  const promoUsage: Record<string, number> = {}
  Array.from(promoMap.keys()).sort().forEach((k) => (promoUsage[k] = promoMap.get(k) || 0))

  // commission marginal
  let remaining = netTotal
  let commission = 0
  const tiers: Array<{ cap: number; rate: number }> = [ { cap: 200, rate: 0.02 }, { cap: 500, rate: 0.05 }, { cap: Infinity, rate: 0.08 } ]
  let lower = 0
  for (const t of tiers) {
    const upper = t.cap
    const portion = Math.max(0, Math.min(remaining, upper - lower))
    commission += portion * t.rate
    lower = upper
    remaining = Math.max(0, remaining - portion)
  }
  commission = round2(commission)

  // stops visited/missed
  const seen = new Set<string>()
  const stopsVisited: string[] = []
  const stopsMissed: string[] = []
  const ordersByAccount = new Map<string, number>()
  for (const o of orders) ordersByAccount.set(o.accountId, (ordersByAccount.get(o.accountId) || 0) + 1)

  for (const acc of route.stops) {
    const id = acc.accountId
    if (seen.has(id)) continue
    seen.add(id)
    if ((ordersByAccount.get(id) || 0) > 0) stopsVisited.push(id)
    else stopsMissed.push(id)
  }

  return {
    routeId,
    date,
    grossTotal,
    lineDiscountTotal,
    orderDiscountTotal,
    discountTotal,
    netTotal,
    perCategory,
    promoUsage,
    commission,
    stopsVisited,
    stopsMissed,
  }
}
