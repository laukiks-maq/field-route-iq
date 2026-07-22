import {
  getProduct,
  getAccount,
  getPromotions,
  type Promotion,
  type PercentOffPromotion,
  type BogoPromotion,
  type ThresholdPromotion
} from '../data/index';

export interface CartLine {
  productId: string;
  qty: number;
}

export interface PriceOrderInput {
  lines: CartLine[];
  accountId: string;
  date: string;
}

export interface PricedLine {
  productId: string;
  qty: number;
  unitPrice: number;
  gross: number;
  appliedPromoId: string | null;
  discount: number;
  net: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  orderLevel: {
    appliedPromoId: string | null;
    discount: number;
  };
  subtotal: number;
  total: number;
}

function round2(n: number): number {
  return Math.round((n * 100) + (n >= 0 ? 1e-6 : -1e-6)) / 100;
}

function tieBreakPromotions<T extends Promotion>(a: T, b: T): number {
  if (a.validFrom !== b.validFrom) {
    return a.validFrom < b.validFrom ? -1 : 1;
  }
  return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
}

export function priceOrder(input: PriceOrderInput): PricedOrder {
  const account = getAccount(input.accountId);
  if (!account) {
    throw new Error("Unknown account: " + input.accountId);
  }

  // Validate all lines
  for (const line of input.lines) {
    if (line.qty <= 0 || !Number.isInteger(line.qty)) {
      throw new Error("Invalid qty for " + line.productId);
    }
    const product = getProduct(line.productId);
    if (!product) {
      throw new Error("Unknown product: " + line.productId);
    }
  }

  if (input.lines.length === 0) {
    return {
      lines: [],
      orderLevel: { appliedPromoId: null, discount: 0 },
      subtotal: 0,
      total: 0
    };
  }

  const allPromotions = getPromotions();
  const activeEligiblePromos = allPromotions.filter(promo => {
    if (!(promo.validFrom <= input.date && input.date <= promo.validTo)) {
      return false;
    }
    if (promo.eligibleSegments !== undefined) {
      if (!promo.eligibleSegments.includes(account.segment)) {
        return false;
      }
    }
    return true;
  });

  const linePromos = activeEligiblePromos.filter(
    (p): p is PercentOffPromotion | BogoPromotion => p.type === 'percent_off' || p.type === 'bogo'
  );

  const pricedLines: PricedLine[] = [];

  for (const line of input.lines) {
    const product = getProduct(line.productId)!;
    const unitPrice = product.unitPrice;
    const qty = line.qty;
    const gross = round2(unitPrice * qty);

    let bestPromo: Promotion | null = null;
    let bestDiscount = -1; // so 0 doesn't get picked

    for (const promo of linePromos) {
      let discount = 0;
      if (promo.type === 'percent_off') {
        let applies = false;
        if (promo.scope.category === product.category) {
          applies = true;
        } else if (promo.scope.productIds && promo.scope.productIds.includes(product.id)) {
          applies = true;
        }
        if (applies) {
          discount = round2(gross * promo.percent / 100);
        }
      } else if (promo.type === 'bogo') {
        if (promo.productId === product.id) {
          const groups = Math.floor(qty / (promo.buyQty + promo.getQty));
          const freeUnits = groups * promo.getQty;
          discount = round2(freeUnits * unitPrice);
        }
      }

      if (discount > 0) {
        if (discount > bestDiscount) {
          bestDiscount = discount;
          bestPromo = promo;
        } else if (discount === bestDiscount) {
          if (bestPromo) {
            if (tieBreakPromotions(promo, bestPromo) < 0) {
              bestPromo = promo;
            }
          } else {
            bestPromo = promo;
          }
        }
      }
    }

    const appliedDiscount = bestPromo ? bestDiscount : 0;
    let net = round2(gross - appliedDiscount);
    if (net < 0) net = 0;

    pricedLines.push({
      productId: product.id,
      qty,
      unitPrice,
      gross,
      appliedPromoId: bestPromo ? bestPromo.id : null,
      discount: appliedDiscount,
      net
    });
  }

  const thresholdPromos = activeEligiblePromos.filter(
    (p): p is ThresholdPromotion => p.type === 'threshold'
  );

  let bestThresholdPromo: ThresholdPromotion | null = null;
  let bestOrderDiscount = -1;

  for (const promo of thresholdPromos) {
    let eligibleNetSum = 0;
    for (const pLine of pricedLines) {
      const prod = getProduct(pLine.productId)!;
      if (prod.category === promo.category) {
        eligibleNetSum += pLine.net;
      }
    }

    if (eligibleNetSum >= promo.minSubtotal) {
      const discount = round2(promo.amountOff);
      if (discount > 0) {
        if (discount > bestOrderDiscount) {
          bestOrderDiscount = discount;
          bestThresholdPromo = promo;
        } else if (discount === bestOrderDiscount) {
          if (bestThresholdPromo) {
            if (tieBreakPromotions(promo, bestThresholdPromo) < 0) {
              bestThresholdPromo = promo;
            }
          } else {
            bestThresholdPromo = promo;
          }
        }
      }
    }
  }

  const appliedOrderDiscount = bestThresholdPromo ? bestOrderDiscount : 0;
  const appliedOrderPromoId = bestThresholdPromo ? bestThresholdPromo.id : null;

  let subtotal = 0;
  for (const pl of pricedLines) {
    subtotal += pl.net;
  }
  subtotal = round2(subtotal);

  let total = round2(subtotal - appliedOrderDiscount);
  if (total < 0) total = 0;

  return {
    lines: pricedLines,
    orderLevel: {
      appliedPromoId: appliedOrderPromoId,
      discount: appliedOrderDiscount
    },
    subtotal,
    total
  };
}
