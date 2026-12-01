⚠️ DEGRADED: single-context (user requested direct main-session critique; no delegated assessment agents)

# Dashboard Critique — Cashly

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|-----------|---:|---|
| 1 | Visibility of System Status | 2/4 | Loading and error states exist, but refresh success is silent, the live badge overstates freshness, and loading is not announced at the dashboard container level. |
| 2 | Match Between System and Real World | 3/4 | Arabic retail terms, IQD, debts, cash/credit, invoices, and Baghdad dates fit the domain; several KPI labels compress distinct financial meanings. |
| 3 | User Control and Freedom | 3/4 | Period navigation, reset-to-today, Escape handling in topbar menus, and navigation exits are present; chart/payment selections lack consistent keyboard reset behavior. |
| 4 | Consistency and Standards | 2/4 | The shared design system is coherent in intent, but CSS and component tokens diverge: navy borders compete with bright slate overrides and semantic tones vary by surface. |
| 5 | Error Prevention | 2/4 | Date constraints help, but custom ranges have little visible validation guidance and dashboard actions provide no confirmation or recovery path. |
| 6 | Recognition Rather Than Recall | 3/4 | Labels and quick actions are visible; nested sidebar groups, chart modes, and hover-only payment details still require users to remember or discover hidden interaction rules. |
| 7 | Flexibility and Efficiency | 2/4 | Quick actions and period shortcuts help, but no keyboard accelerators, recent actions, favorites, or efficient power-user path is apparent. |
| 8 | Aesthetic and Minimalist Design | 2/4 | The product has a recognizable navy/orange identity, but KPI cards, four quick actions, period controls, chart controls, payment mix, and activity table compete above the fold. |
| 9 | Error Recovery | 2/4 | The alert is localized but exposes the raw Supabase message and offers no retry action or preserve-previous-data behavior. |
| 10 | Help and Documentation | 1/4 | Support exists through WhatsApp, but there is no contextual explanation for profit, cash, receivables, COGS, or the chart/payment interactions. |
| **Total** |  | **22/40** | **Acceptable; significant improvements needed before users are happy.** |

## Design Specificity Verdict

Cashly is moderately specific rather than category-interchangeable. Arabic RTL operation, IQD, Baghdad date handling, invoices, cash/credit payment language, debt visibility, printing, WhatsApp support, and permission-aware KPIs create a credible Iraqi retail operations identity.

The composition still follows a familiar SaaS dashboard template: KPI row, quick-action row, chart, donut, and recent-activity table. It does not yet make the owner's most urgent operating decision unmistakable. The dashboard should answer “what needs attention now?” before asking the owner to interpret several equally weighted analytics blocks.

### Deterministic scan

`impeccable detect --json app/dashboard/page.tsx` returned `[]` with exit code 0. No source detector findings were reported. This is evidence that the detector found no supported rule violations in the target markup; it does not certify hierarchy, semantics, or product strategy.

### Visual browser evidence

No authenticated preview tab was available in the direct run. The dashboard requires login; no reliable dashboard screenshot or overlay was produced. The review therefore uses source and component evidence, and does not claim a user-visible overlay.

## Overall Impression

The dashboard feels like a serious, localized store-operations surface with a strong dark ledger foundation and useful shortcuts. Its main weakness is prioritization: it presents a report before it presents an operating queue, so the owner must interpret several metrics before knowing what to do next.

## What's Working

1. **Product localization is strong.** Arabic RTL labels, IQD formatting, Baghdad timezone conversion, cash/credit terminology, debts, and invoice printing make the surface belong to Cashly's users.
2. **The quick-action vocabulary is practical.** “فاتورة بيع سريعة,” “سند قبض,” “مصروف يومي,” and “منتج جديد” map directly to store work and reduce navigation cost.
3. **The baseline state coverage is solid.** The page has skeleton loading, an actionable empty invoice state, a localized alert, reduced-motion handling, focus-visible styling, and permission-aware KPI visibility.

## Priority Issues

### [P1] No operational priority or “needs attention” queue

**Why it matters:** The owner sees four KPIs, four actions, a period selector, a chart, a payment donut, and a recent-activity table without a clear first decision. Low stock and unpaid debts are fetched in the topbar but are separated from the dashboard's main operating summary.

**Fix:** Add a compact “يحتاج انتباهك” block near the top, limited to the top one to three actionable signals: low stock, overdue debt, negative profit, or closing required. Each item should have severity, a short consequence, and a direct destination.

**Suggested command:** `/impeccable distill`

### [P1] KPI semantics combine incompatible scopes

**Why it matters:** “صافي الربح الفعلي,” “السيولة والديون,” and notes such as “رصيد كلي تراكمي” mix period-scoped values with cumulative balances. A manager can act on the wrong interpretation of cash, profit, or debt.

**Fix:** Make scope explicit in every KPI: “صافي الربح خلال الفترة,” “النقد الداخل خلال الفترة,” and “إجمالي الديون المستحقة.” Add short definitions for COGS, net sales, profit margin, and receivables. Ensure title composition does not repeat phrases such as “مبيعات مبيعات اليوم.”

**Suggested command:** `/impeccable clarify`

### [P1] Payment mix interaction is pointer-first

**Why it matters:** Donut paths and payment legend rows are clickable `div`/SVG interactions without a complete keyboard semantics model. Hover supplies important details, while touch and keyboard users need a stable way to select and clear a segment.

**Fix:** Convert payment legend rows into buttons with `aria-pressed`, keyboard activation, visible focus, and a clear selected state. Give donut segments a matching accessible control model, persist the selected summary, and include a text summary that does not depend on hover.

**Suggested command:** `/impeccable audit`

### [P2] Visual token drift weakens hierarchy

**Why it matters:** `DESIGN.md` defines a restrained navy border ladder, but `app/globals.css` applies bright `#E2E8F0` borders across dashboard cards, tables, and period controls. The result makes many surfaces look equally outlined and adds noise to the dark ledger system.

**Fix:** Restore the structural navy border ladder for cards, tables, period controls, and navigation. Use the stronger border only for fields and focus/active states. Keep orange for action and attention; reserve emerald for positive state.

**Suggested command:** `/impeccable colorize`

### [P2] Refresh/error feedback is incomplete

**Why it matters:** Data refetches on period changes and window focus, but the “مباشر” badge suggests realtime synchronization that the page does not implement. On failure, the raw Supabase error is displayed and there is no retry button or stale-data strategy.

**Fix:** Replace “مباشر” with “آخر تحديث” plus a timestamp unless realtime subscriptions are guaranteed. Add a refresh control with loading state. Show a user-facing error, preserve prior cached data when possible, and offer “إعادة المحاولة.”

**Suggested command:** `/impeccable harden`

## Cognitive Load Assessment

**Failed 5/8 checklist items — high cognitive load.**

- **Single focus — Fail:** Metrics, actions, filtering, chart mode, payment inspection, and invoice review compete at once.
- **Chunking — Fail:** Four KPIs, four actions, and five period modes appear before the main activity table.
- **Grouping — Pass:** KPI, quick action, analytics, and activity areas are visually grouped.
- **Visual hierarchy — Fail:** No single attention or next-action block leads the page.
- **One thing at a time — Fail:** Period, chart mode, payment selection, and invoice review remain simultaneously available.
- **Minimal choices — Fail:** The period navigator exposes five modes; the sidebar exposes roughly nine top-level destinations plus nested children.
- **Working memory — Pass:** KPI notes repeat supporting context.
- **Progressive disclosure — Fail:** Most analytics are visible immediately while explanations and operational follow-through are hidden or absent.

Visible decision points exceeding four options: period navigator (5), sidebar top-level destinations (~9), KPI cards (4), quick actions (4), and combined chart/payment controls.

## Emotional Journey

- **Entry:** Arabic heading and current date establish relevance.
- **Orientation:** KPI cards reassure, but equal visual weight forces the owner to choose what matters first.
- **Action selection:** Quick actions are the clearest confidence-building moment.
- **Investigation:** Chart and payment mix invite exploration, but hover-dependent details create uncertainty for touch and keyboard users.
- **High-stakes interpretation:** Profit, cash, debt, and cost values lack consistent scope definitions.
- **Completion:** Recent invoices and print actions provide a concrete endpoint, but refresh and print completion are quiet.
- **Peak-end risk:** The user may leave with a report-like impression without knowing which operational issue deserves attention.

## Persona Red Flags

**Alex — Impatient Power User:** No visible keyboard shortcuts for quick invoice, refresh, period switching, or jumping to attention items. Sidebar accordions add a navigation step. Chart inspection is faster with hover than keyboard, and there is no recent-action or favorite path.

**Sam — Accessibility-Dependent User:** Chart points have useful `tabIndex`, role, and labels, but payment legend rows and donut segments do not provide a complete keyboard/focus model. Loading has no clear dashboard-level `aria-busy` or status announcement. Color carries much of the payment/status distinction, and mobile hides time and payment method from activity rows.

**Owner/Manager — Cashly user:** The dashboard does not answer “what should I handle first?” Low stock and unpaid debt notices live in the topbar instead of the primary decision surface. Period metrics and cumulative debt are easy to conflate, which is risky for cash decisions.

## Minor Observations

- `periodLabel` can create repetitive title strings such as “مبيعات مبيعات اليوم.”
- The chart SVG keeps `aria-label="مخطط المبيعات اليومي"` even for monthly, yearly, custom, and all-period modes.
- `startForPeriod` appears unused.
- The payment donut uses a fallback total of `1` for zero-data rendering, which complicates the empty state.
- The topbar's “مباشر” label describes stronger freshness than the implemented mount/focus refetch behavior.
- The activity table hides time and payment method below `700px`, reducing mobile context.
- The dashboard root includes `text-[#0F172A]` while the dark surface relies on later overrides; this is a fragile color source.
- The print action is icon-only; the ARIA label is present but a visible tooltip would help touch/mouse users.

## Questions to Consider

- What is the one decision the owner should make within the first five seconds, and where is it represented?
- Should the dashboard lead with “يحتاج انتباهك” before analytics, or is the current report-first order intentional?
- Can every KPI title be understood without asking whether it is period-scoped, cumulative, cash-based, or accrual-like?
- Does “مباشر” describe a real data contract, or should it become “آخر تحديث”?

Run Notes: Direct main-session critique requested by the user. No code was modified. No authenticated browser preview or overlay was available. Detector scan completed with zero findings. Snapshot persistence was not completed after the user interrupted the prior delegated run.
