# Step 3: Bullet Points (5) & Backend Search Terms

## Language Style: Natural Professional
- Buyer perspective (`you/your`), short sentences (`<= 25` words), active voice (`>= 80%`), parameter → felt benefit (`90min runtime — enough for 3 weeks of regular use`).
- **Never** use `!`, slang, promotional hype (`best`, `perfect`, `#1`), medical claims, or EPA G2 terms (pay special attention to BP5 safety/warranty phrasing).

## Bullet Structure & Length (Tier-2 Personal SOP)
- **Subheading**: `<= 5` words, Title Case, followed by `: ` (colon + space).
- **Body**: Sentence case, **no trailing punctuation** at the end of a bullet, do **not** start sentences with `This`.
- **Length**: `280–350` characters per bullet (excluding Markdown bold markers), with `max - min <= 50` chars across all 5 bullets.
- **Content Standard**: Each bullet answers a consumer question (from Alexa Q&A when provided), contains `>= 1` quantified spec + buyer benefit, and `>= 1` concrete usage scenario.
  - BP1–BP3: Exclusive advantages / differentiated opportunities + high-frequency Q4 hesitation resolution.
  - BP4: Essential table-stakes functionality.
  - BP5: Brand trust/after-sales (if Q5 concerns) OR multi-scenario summary (if Q3 rich) OR pre-purchase fit guidance (if mispurchase complaints).

## Keyword Assignment (When Designated Keywords Provided)
- Assign the 10 designated bullet keywords (2 per bullet, no duplicates across Title/Highlights/Bullets) by semantic fit + search volume (higher volume earlier).
- Embed verbatim (100% original form, bolded in analysis output; plain text or clean formatting in `draft.json`) using **5 distinct integration techniques** across the 5 bullets (modifier transition, definite article, possessive, relative clause, scenario intro).

## Backend Search Terms
- Tier-1 Official US check: `<= 250` UTF-8 bytes, space-separated, no punctuation, no ASINs, no third-party brands, no EPA G2 terms.
- Tier-2 Personal SOP: lowercase only, no standalone prepositions/articles/conjunctions, no duplicate roots on a line (or 5-line thematic format if `searchTerms.mode === "five_line_thematic"` in `personal-preferences.json`).
- **Verify exact lengths & bytes via `compliance_rules_check`.**
