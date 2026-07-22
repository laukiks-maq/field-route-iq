import { getProduct, getAccount, getPromotions, type Promotion, type PercentOffPromotion, type BogoPromotion, type ThresholdPromotion } from '../data/index'

export interface CartLine { productId: string; qty: number }

export interface PriceOrderInput {
  lines: CartLine[]
  accountId: string
  date: string
}

export interface PricedLine {
  productId: string
  qty: number
  unitPrice: number
  gross: number
  appliedPromoId: string | null
  discount: number
  net: number
}

export interface PricedOrder {
  lines: PricedLine[]
  orderLevel: { appliedPromoId: string | null; discount: number }
  subtotal: number
  total: number
}

function round2(n: number): number {
  return Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100
}

export function priceOrder(input: PriceOrderInput): PricedOrder {
  const { lines, accountId, date } = input

  const account = getAccount(accountId)
  if (!account) throw new Error(`Unknown account: ${accountId}`)

  const promotions = getPromotions()

  const pricedLines: PricedLine[] = []

  for (const line of lines) {
    const { productId, qty } = line
    if (!Number.isInteger(qty) || qty <= 0) throw new Error(`Invalid qty for ${productId}`)

    const product = getProduct(productId)
    if (!product) throw new Error(`Unknown product: ${productId}`)

    const unitPrice = product.unitPrice
    const gross = round2(unitPrice * qty)

    // find applicable line-level promotions
    type Candidate = { promo: Promotion; discount: number }
    const candidates: Candidate[] = []

    for (const p of promotions) {
      // check active
      if (p.validFrom > date || p.validTo < date) continue
      // check eligibleSegments
      if (p.eligibleSegments && !p.eligibleSegments.includes(account.segment)) continue

      if (p.type === 'percent_off') {
        const per = p as PercentOffPromotion
        const scope = per.scope
        let match = false
        if (scope.category && scope.category === product.category) match = true
        if (scope.productIds && scope.productIds.includes(productId)) match = true
        if (!match) continue

        const discount = round2(gross * (per.percent / 100))
        if (discount <= 0) continue
        candidates.push({ promo: p, discount })
      } else if (p.type === 'bogo') {
        const b = p as BogoPromotion
        if (b.productId !== productId) continue
        const groupSize = b.buyQty + b.getQty
        const groups = Math.floor(qty / groupSize)
        const freeUnits = groups * b.getQty
        const discount = round2(freeUnits * unitPrice)
        if (discount <= 0) continue
        candidates.push({ promo: p, discount })
      }
    }

    let appliedPromoId: string | null = null
    let discount = 0

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        if (a.discount !== b.discount) return b.discount - a.discount
        // tie-break: earlier validFrom
        if (a.promo.validFrom !== b.promo.validFrom) return a.promo.validFrom < b.promo.validFrom ? -1 : 1
        return a.promo.id.localeCompare(b.promo.id)
      })
      const best = candidates[0]
      appliedPromoId = best.promo.id
      discount = round2(best.discount)
    }

    const net = Math.max(0, round2(gross - discount))

    pricedLines.push({ productId, qty, unitPrice, gross, appliedPromoId, discount, net })
  }

  // order-level threshold promos
  let orderAppliedPromoId: string | null = null
  let orderDiscount = 0

  const subtotal = round2(pricedLines.reduce((s, l) => s + l.net, 0))

  const thresholdCandidates: { promo: ThresholdPromotion; amountOff: number }[] = []
  for (const p of promotions) {
    if (p.type !== 'threshold') continue
    // active
    if (p.validFrom > date || p.validTo < date) continue
    if (p.eligibleSegments && !p.eligibleSegments.includes(account.segment)) continue
    const th = p as ThresholdPromotion
    const categorySum = round2(pricedLines.filter((l) => {
      const prod = getProduct(l.productId)
      return prod && prod.category === th.category
    }).reduce((s, l) => s + l.net, 0))
    if (categorySum >= th.minSubtotal) {
      thresholdCandidates.push({ promo: th, amountOff: th.amountOff })
    }
  }

  if (thresholdCandidates.length > 0) {
    thresholdCandidates.sort((a, b) => {
      if (a.amountOff !== b.amountOff) return b.amountOff - a.amountOff
      if (a.promo.validFrom !== b.promo.validFrom) return a.promo.validFrom < b.promo.validFrom ? -1 : 1
      return a.promo.id.localeCompare(b.promo.id)
    })
    const chosen = thresholdCandidates[0]
    orderAppliedPromoId = chosen.promo.id
    orderDiscount = round2(chosen.amountOff)
  }

  const total = Math.max(0, round2(subtotal - orderDiscount))

  return {
    lines: pricedLines,
    orderLevel: { appliedPromoId: orderAppliedPromoId, discount: orderDiscount },
    subtotal,
    total,
  }
}
