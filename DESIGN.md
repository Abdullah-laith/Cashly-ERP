---
name: Cashly
description: A focused Arabic RTL retail operations system built for fast, confident daily work.
colors:
  navy-night: "#0B1120"
  navy-card: "#111C2E"
  navy-field: "#18263D"
  navy-border: "#263752"
  navy-border-strong: "#52698D"
  text-primary: "#F1F5F9"
  text-muted: "#94A3B8"
  orange-action: "#F97316"
  orange-brand: "#F47B20"
  emerald-success: "#10B981"
  rose-danger: "#F43F5E"
  sky-focus: "#38BDF8"
  amber-warning: "#F59E0B"
  paper: "#FFFFFF"
typography:
  display:
    fontFamily: "Cairo, Arial, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 800
    lineHeight: 1.25
  headline:
    fontFamily: "Cairo, Arial, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.35
  title:
    fontFamily: "Cairo, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 700
    lineHeight: 1.5
  body:
    fontFamily: "Cairo, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.75
  label:
    fontFamily: "Cairo, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 700
    lineHeight: 1.5
rounded:
  sm: "0.5rem"
  md: "0.75rem"
  lg: "1rem"
  xl: "1.25rem"
  pill: "9999px"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "0.75rem"
  lg: "1rem"
  xl: "1.5rem"
  section: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.orange-action}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "0.5rem 0.625rem"
    height: "2rem"
  button-outline:
    backgroundColor: "{colors.navy-field}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: "0.5rem 0.625rem"
    height: "2rem"
  input-default:
    backgroundColor: "{colors.navy-field}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.xl}"
    padding: "0.25rem 0.75rem"
    height: "2.5rem"
  card-default:
    backgroundColor: "{colors.navy-card}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.xl}"
    padding: "1rem"
  chip-success:
    backgroundColor: "rgba(16, 185, 129, 0.15)"
    textColor: "#A7F3D0"
    rounded: "{rounded.pill}"
    padding: "0.25rem 0.5rem"
---

# Design System: Cashly

## Overview

**Creative North Star: "The Digital Store Ledger"**

Cashly's incumbent visual system behaves like a digital store ledger: a dependable operating surface where the next action, the current state, and the numbers that matter remain easy to find. It is an Operate-mode interface, so clarity and speed outrank ornament. The dark navy workspace establishes focus, while orange makes actions legible and warm; emerald, rose, amber, and sky blue provide an explicit status language.

The system is practical and direct, confident and focused, lively and warm, and reassuringly readable. Rounded surfaces soften the operational density without making the interface playful. Arabic-first typography, right-to-left layout, strong borders, and compact controls support quick scanning during real store work. Depth is created by gently raised surfaces and tonal separation rather than dramatic decoration.

**Key Characteristics:**
- Arabic-first, RTL, operationally dense, and scan-friendly.
- Deep navy workspace with warm orange action emphasis.
- Rounded cards, fields, and controls with clear borders.
- Explicit semantic colors for success, danger, warning, and focus.
- Light motion and restrained elevation for state feedback.

## Colors

The palette is a high-contrast navy foundation warmed by orange action signals and clarified by restrained semantic accents.

### Primary
- **Cashly Orange Action** (`#F97316`): Primary actions, selected period tabs, active controls, and the brand mark.
- **Cashly Orange Brand** (`#F47B20`): Brand emphasis and warm accent moments where the implementation uses the softer orange value.

### Secondary
- **Operational Emerald** (`#10B981`): Successful states, active subscription, positive payment status, and selected navigation states where applicable.
- **Signal Sky** (`#38BDF8`): Focus rings, informational icon treatments, and chart interaction emphasis.

### Tertiary
- **Caution Amber** (`#F59E0B`): Low-stock and attention states.
- **Danger Rose** (`#F43F5E`): Destructive, overdue, returned, and offline/error states.

### Neutral
- **Night Workspace** (`#0B1120`): Global page and dashboard background; the quietest dark layer.
- **Card Navy** (`#111C2E`): Cards, topbar, popovers, and primary containers.
- **Field Navy** (`#18263D`): Inputs, table headers, secondary surfaces, and elevated sub-panels.
- **Structural Border** (`#263752`): Card and navigation borders that define structure without becoming decoration.
- **Strong Field Border** (`#52698D`): Input and outline-control borders that need stronger affordance.
- **Primary Text** (`#F1F5F9`): Headings and essential values.
- **Muted Text** (`#94A3B8`): Supporting copy, metadata, and quiet navigation labels.
- **Paper** (`#FFFFFF`): Text placed directly on saturated action colors and print output.

### Named Rules
**The Ledger Contrast Rule.** Keep the navy layers visibly distinct: workspace, card, and field surfaces must not collapse into one undifferentiated dark block.

**The Warm Action Rule.** Reserve orange for action, brand, and attention. Do not use it as a blanket background for every interactive element.

## Typography

**Display Font:** Cairo (with Arial, sans-serif fallback)
**Body Font:** Cairo (with Arial, sans-serif fallback)
**Label/Mono Font:** Cairo for labels; no distinct mono face is established.

**Character:** Cairo gives the Arabic-first interface a clear, compact rhythm with enough weight for dense operational surfaces. Strong weights clarify hierarchy, while comfortable line-height preserves readability in Arabic copy.

### Hierarchy
- **Display** (800, `2.25rem`, `1.25`): Major page or auth-showcase headlines; use sparingly.
- **Headline** (700, `1.5rem`, `1.35`): Page titles and prominent section headings.
- **Title** (700, `1rem`, `1.5`): Card titles, table headings, and key labels.
- **Body** (400, `0.875rem`, `1.75`): Main interface copy, table content, and helper text.
- **Label** (700, `0.75rem`, `1.5`): Status labels, metadata, subscription state, and compact supporting UI.

### Named Rules
**The Arabic Rhythm Rule.** Keep Arabic text in Cairo and preserve generous line-height in body copy; do not compress Arabic labels to the rhythm of Latin-only UI.

## Layout

The dashboard uses a persistent RTL shell with a fixed-width navigation rail and a flexible workspace: approximately `16rem` for the desktop sidebar and a `4rem` topbar. The main dashboard area fills the remaining width and uses `1.5rem` page padding on desktop, reducing to `1rem` on smaller screens.

The system favors full-width operational content over narrow marketing containers. Cards and tables align to the workspace edge, while page-level groups use flex and grid layouts with compact gaps (`0.5rem` to `1rem`). At widths below `768px`, the sidebar becomes a slide-in mobile drawer, the topbar exposes a menu control, and dense tables collapse into more compact row layouts. Reduced-motion preferences are respected globally.

## Elevation & Depth

Cashly uses a hybrid of tonal layering and light elevation. The navy workspace, card navy, and field navy create most of the depth; small shadows reinforce cards, topbar, popovers, and actionable surfaces without turning the interface into a floating-glass composition.

### Shadow Vocabulary
- **Card lift** (`0 2px 12px -3px rgba(0, 0, 0, 0.3)`): Default card separation from the workspace.
- **Topbar ambient** (`0 8px 24px rgba(0, 0, 0, 0.18)`): Keeps the sticky topbar distinct while remaining quiet.
- **Popover lift** (`0 20px 45px rgba(0, 0, 0, 0.35)`): Stronger separation for menus and transient overlays.
- **Action glow** (`0 8px 24px rgba(249, 115, 22, 0.2)`): Subtle emphasis on the primary button.

### Named Rules
**The Light-Raise Rule.** Surfaces should feel gently raised, not glossy or detached; let tonal separation do most of the work and use shadows to clarify state.

## Shapes

The form language is gently rounded and consistent. Controls commonly use `0.75rem` to `1rem` radii, cards use `1rem` to `1.25rem`, and statuses use pill geometry. Borders are visible and structural, especially on dark surfaces where a border is often more legible than a shadow. Inputs use the larger `1.25rem` radius, while compact tabs and period controls use `0.5rem` to `0.75rem`.

Clipping is restrained: cards hide overflow for clean image and footer edges, popovers use rounded outer shells, and status fills remain contained inside rounded progress tracks. Avoid sharp square corners unless the content is print-oriented or tabular by nature.

## Components

### Buttons

Buttons are compact, confident controls with a clear orange primary and navy secondary family.
- **Shape:** Gently rounded (`0.75rem` / `12px`); compact default height `2rem`.
- **Primary:** Orange action background (`#F97316`), white text, subtle orange shadow, and semibold Cairo.
- **Hover / Focus:** Preserve the orange family on hover; use an orange border and soft orange focus ring (`2px`, `rgba(249,115,22,0.2)`).
- **Secondary / Ghost / Tertiary:** Field navy or transparent navy controls with structural borders; hover shifts toward a lighter navy and orange edge.
- **Destructive:** Rose-tinted background and rose text, reserved for irreversible or high-risk actions.

### Chips

Chips communicate status rather than decorate.
- **Style:** Pill shape (`9999px`), low-opacity semantic fill, and a high-contrast semantic text color.
- **State:** Emerald for positive/active, amber for attention, rose for danger/returned, and orange for trial or brand state.

### Cards / Containers

Cards are the primary organizing surface for dashboard work.
- **Corner Style:** Softly rounded (`1rem` / `16px`, with some `1.25rem` / `20px` shells).
- **Background:** Card navy (`#111C2E`) against night workspace (`#0B1120`).
- **Shadow Strategy:** Default card lift only; borders and tonal contrast remain primary.
- **Border:** Structural navy border (`#263752`) or a stronger light border where the specific surface requires it.
- **Internal Padding:** Usually `1rem`, with compact cards stepping down to `0.75rem`.

### Inputs / Fields

Inputs are sturdy, high-contrast work fields.
- **Style:** Field navy (`#18263D`), strong border (`#52698D`), `1.25rem` radius, `2.5rem` height, and right-aligned Arabic text where appropriate.
- **Focus:** Orange border plus a subtle orange ring (`2px`, `rgba(249,115,22,0.2)`).
- **Error / Disabled:** Rose border and ring for invalid fields; disabled fields darken to card navy and reduce opacity.

### Navigation

The navigation is an RTL, icon-led rail with collapsible groups.
- **Style:** `16rem` desktop rail, compact stacked links, Lucide icons with orange-tinted icon treatments, and Cairo labels.
- **Default / Hover:** Muted slate labels on transparent navy; hover adds card navy and a structural border.
- **Active:** Emerald-tinted background and text with an inset emerald marker; active sub-links use a quieter emerald treatment.
- **Mobile:** The rail becomes a right-side slide-in drawer below `768px`, with a backdrop and explicit close control.

### Period Navigator

The period navigator is a signature operational control for filtering reports and sales.
- **Style:** Card navy shell, field-navy segmented tabs, rounded tab controls, and compact date/month controls.
- **Selected:** Orange fill with white text; unselected options remain muted and gain an orange-tinted hover state.
- **Behavior:** Supports daily, monthly, custom, and all-period modes with directional RTL navigation.

## Do's and Don'ts

### Do:
- **Do** preserve Arabic RTL as the primary reading and interaction direction.
- **Do** use the navy tonal ladder to separate workspace, card, and field surfaces.
- **Do** reserve orange for primary action, brand emphasis, and focused attention.
- **Do** use emerald, rose, amber, and sky as explicit semantic signals, not decoration.
- **Do** keep borders visible enough to support scanning on dark surfaces.
- **Do** maintain visible focus rings and honor reduced-motion preferences.
- **Do** keep controls compact and task-oriented for daily store operations.

### Don't:
- **Don't** introduce a bright white dashboard canvas that removes the incumbent navy workspace hierarchy.
- **Don't** use orange as the background of every control or every card.
- **Don't** turn the system into glossy glassmorphism; depth is light and functional.
- **Don't** replace Cairo with a Latin-first font for Arabic product surfaces.
- **Don't** use rounded shapes without a semantic purpose; pills are for statuses and compact tags.
- **Don't** hide critical information behind low-contrast slate-on-navy text.
