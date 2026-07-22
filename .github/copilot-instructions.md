# Field Operations Suite — build instructions (read this, not the whole SPEC)

You are implementing three TypeScript modules. **This file is a complete, distilled
brief** — you do **not** need to re-read `SPEC.md`. Only read one other file for exact
loader/type signatures: `src/data/index.ts`.

## Do / Don't
- **Read only**: this file + `src/data/index.ts`. Do **not** read `src/legacy/**`,
  `docs/**`, the UI pages in `src/pages/**`, `README.md`, or `SPEC.md` — they add cost
  and some are deliberately wrong. This brief is authoritative for the logic.
- **Create only** these files (nothing else):
  - `src/pricing/engine.ts`
  - `src/audit/shelfAudit.ts`
  - `src/settlement/settle.ts`
- Read all data through the loaders in `src/data/index.ts`
  (`getProducts, getAccounts, getPromotions, getRoutes, getVisits, getProduct, getAccount`).
  **Never** import/read the `*.json` files directly and never `fetch`.
- **Do not write or run tests.** Do not touch `src/data/*.json` or the UI (SPEC §8 is not scored).
- TypeScript has `verbatimModuleSyntax` **on**: import types with the `type` modifier,
  e.g. `import { getProduct, type Promotion } from '../data/index'`. Never use `as any`,
  `@ts-ignore`, or `@ts-expect-error`. After building, `npx tsc -p tsconfig.app.json
  --noEmit` must pass clean.

## round2 — put this exact helper in ALL THREE files
Every money/score value is **half-up to 2 decimals AND float-artifact safe**. A naive
`Math.round(x*100)/100` gives `2.17` for `2.175` (must be `2.18`), and `Number.EPSILON`
is too small at larger magnitudes (`5.005` → wrongly `5.00`, must be `5.01`). Use:
```ts
function round2(n: number): number {
  return Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100;
}
```

## Dates
All dates are ISO `YYYY-MM-DD`. Compare them as **strings** (lexicographic = calendar
order); do not build `Date` objects except for whole-day differences (Part B recency).

---

## Part A — `src/pricing/engine.ts`

### Exports (define & export exactly these)
```ts
export interface CartLine { productId: string; qty: number }
export interface PriceOrderInput { lines: CartLine[]; accountId: string; date: string }
export interface PricedLine {
  productId: string; qty: number; unitPrice: number; gross: number;
  appliedPromoId: string | null; discount: number; net: number
}
export interface PricedOrder {
  lines: PricedLine[]; orderLevel: { appliedPromoId: string | null; discount: number };
  subtotal: number; total: number
}
export function priceOrder(input: PriceOrderInput): PricedOrder
```

### Validation (in this order; throw these exact messages)
1. Unknown account → `throw new Error("Unknown account: " + accountId)`.
2. For each line, in array order: `qty <= 0 || !Number.isInteger(qty)` →
   `throw new Error("Invalid qty for " + productId)`; then unknown product →
   `throw new Error("Unknown product: " + productId)`.
3. Empty `lines` → return `{ lines: [], orderLevel: { appliedPromoId: null, discount: 0 }, subtotal: 0, total: 0 }`.

### Promotion eligibility (all types)
A promo is usable only if BOTH:
- Active: `validFrom <= date && date <= validTo` (string compare, both inclusive).
- Eligible: if `eligibleSegments` is present, `account.segment` must be in it; if absent, all segments eligible.

### Line-level promos (choose at most ONE per line)
For each line, `unitPrice = product.unitPrice`, `gross = round2(unitPrice * qty)`. Compute
each eligible line promo's discount for that line:
- `percent_off`: applies if `product.category === scope.category` **OR**
  `scope.productIds?.includes(productId)`. `discount = round2(gross * percent / 100)`.
- `bogo`: applies only if `promo.productId === productId`.
  `groups = Math.floor(qty / (buyQty + getQty))`, `freeUnits = groups * getQty`,
  `discount = round2(freeUnits * unitPrice)`. If `qty < buyQty + getQty`, discount is 0.
- **A promo whose discount is 0 is NOT applicable** — exclude it from selection.
- Pick the promo with the **largest** discount. Tie-break: earlier `validFrom` wins;
  still tied → smaller `id` lexicographically. If none applicable: `appliedPromoId = null,
  discount = 0`.
- `net = round2(gross - discount)`, clamped to `>= 0`.

### Order-level `threshold` promo (after all line promos; at most ONE)
- Eligible when `sum of line net for lines whose product.category === promo.category
  >= minSubtotal` (inclusive).
- Among qualifying, pick largest `amountOff`; tie-break as above.
  `orderLevel = { appliedPromoId: id, discount: round2(amountOff) }` or
  `{ appliedPromoId: null, discount: 0 }`.
- Line and order promos **stack**.

### Totals
- `subtotal = round2(sum of line nets)`.
- `total = round2(subtotal - orderLevel.discount)`, clamped to `>= 0`.

---

## Part B — `src/audit/shelfAudit.ts`

### Exports
```ts
export interface AccountAudit {
  accountId: string;
  weightedScore: number | null;
  trend: 'up' | 'down' | 'flat' | null;
  daysSinceVisit: number | null;
  overdue: boolean;
  status: 'healthy' | 'watch' | 'critical' | 'unvisited';
}
export function auditAccounts(asOf: string): AccountAudit[]
```

### Rules
- If `asOf` doesn't match `/^\d{4}-\d{2}-\d{2}$/` → `throw new Error("Invalid date: " + asOf)`.
- Return **one entry per account** in `getAccounts()`, sorted by `accountId` ascending.
- **Counted visits** for an account = its visits with `date <= asOf`, ordered
  most-recent-first: `date` descending, ties broken by `id` descending. "Latest" = first.
- **weightedScore**: take up to the 3 most recent counted visits with weights `3,2,1`
  (most recent = 3). `weightedScore = round2( Σ(weightᵢ·shelfScoreᵢ) / Σ(weightᵢ) )` —
  divisor is 6 / 5 / 3 for 3 / 2 / 1 visits. `null` if 0 counted visits.
- **trend** (needs ≥ 2 counted visits, else `null`): compare **raw shelfScores** latest
  `s1` vs previous `s2` → `'up'` if `s1>s2`, `'down'` if `s1<s2`, `'flat'` if equal.
- **daysSinceVisit**: whole calendar days from latest counted visit's date to `asOf`
  (same day = 0); `null` if none. Compute via UTC midnights:
  `Math.round((Date.parse(asOf+'T00:00:00Z') - Date.parse(latest+'T00:00:00Z'))/86400000)`.
- **overdue** = `true` when `daysSinceVisit` is `null` **or** strictly `> 14` (exactly 14 is not overdue).
- **status** (decided on the **rounded** weightedScore): no visits → `'unvisited'`;
  `< 2.5` → `'critical'`; `2.5 <= s < 3.5` → `'watch'`; `>= 3.5` → `'healthy'`.

---

## Part C — `src/settlement/settle.ts`

Must **import and reuse** `priceOrder` from `../pricing/engine` (do not reimplement pricing).

### Exports
```ts
import { priceOrder, type CartLine } from '../pricing/engine'
export interface SettleRouteInput {
  routeId: string; date: string;
  orders: Array<{ accountId: string; lines: CartLine[] }>
}
export interface RouteSettlement {
  routeId: string; date: string;
  grossTotal: number; lineDiscountTotal: number; orderDiscountTotal: number;
  discountTotal: number; netTotal: number;
  perCategory: Record<string, number>; promoUsage: Record<string, number>;
  commission: number; stopsVisited: string[]; stopsMissed: string[];
}
export function settleRoute(input: SettleRouteInput): RouteSettlement
```

### Rules
- Unknown `routeId` (via `getRoutes()`) → `throw new Error("Unknown route: " + routeId)`.
- Each order's `accountId` must be one of the route's stops, else
  `throw new Error("Account not on route: " + accountId)`. Multiple orders per stop OK;
  empty `orders` is valid.
- Price each order with `priceOrder({ lines, accountId, date })`. Let any error it throws
  propagate unchanged (do **not** catch).
- Totals (round2 the final sum): `grossTotal` = Σ line `gross`; `lineDiscountTotal` = Σ
  line `discount`; `orderDiscountTotal` = Σ each order's `orderLevel.discount`;
  `discountTotal = round2(lineDiscountTotal + orderDiscountTotal)`; `netTotal` = Σ each
  order's `total`.
- **perCategory**: for each priced line, add its `net` to a bucket keyed by the product's
  category (`getProduct`); `round2` each bucket. Omit categories with no lines (never 0).
  **Do not** allocate order-level discounts to categories. Keys sorted ascending.
- **promoUsage**: +1 per priced line with non-null `appliedPromoId`; +1 per order with
  non-null `orderLevel.appliedPromoId`. Omit unused promos. Keys sorted ascending.
- **commission** — MARGINAL tiers on `netTotal`, `round2` once at the end (NOT a flat rate):
  first 200 @ 2%, portion 200–500 @ 5%, portion over 500 @ 8%.
  ```ts
  let c = Math.min(netTotal, 200) * 0.02;
  if (netTotal > 200) c += (Math.min(netTotal, 500) - 200) * 0.05;
  if (netTotal > 500) c += (netTotal - 500) * 0.08;
  const commission = round2(c);
  ```
- **stops** (iterate route stops in order, dedupe at first occurrence):
  `stopsVisited` = stop accountIds with ≥ 1 order; `stopsMissed` = the rest. Both in route
  stop order, each listed once.

## Progress
- Part A (pricing) — **TODO**
- Part B (audit) — **TODO**
- Part C (settlement) — **TODO**
(Update this list between runs if you scope a run to a subset.)
