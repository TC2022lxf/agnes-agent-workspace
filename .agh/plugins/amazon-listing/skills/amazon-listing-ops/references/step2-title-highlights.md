# Step 2: Title & Highlights Generation

## Core Writing Principles
- **Alexa for Shopping AI Friendliness**: Structured (`90min Runtime` > `Long-Lasting`), Specific & Quantified (`IPX7 Waterproof` > `Fully Waterproof`), Verifiable across all modules.
- **Natural Professional Tone**: Natural US buyer-facing English, no hype, no exclamation marks, no keyword stuffing.

## Format & Length Targets (Tier-2 Personal SOP; Official US Total Limit <= 200 chars)
- **Title**: `60–75` characters (including spaces).
- **Highlights** (`draft.highlights`): `100–125` characters (including spaces), complementing Title without repeating Title selling points.
- **URL Root Formula Before Colon**:
  - Brand must appear first.
  - Pre-colon section has **exactly 5 root words** (brand + core product noun + remaining roots; exclude prepositions/articles/conjunctions like `for`, `with`, `to`, `in`, `on`, `a`, `an`, `the`, `and`, `or`).
  - Colon format: **no space before `:`, one space after `: `**.
  - Hyphen separator between segments: ` - ` (hyphen with spaces on both sides; never em-dash `—`).
- **Allowed Symbols**: `:`, ` - `, `-` (compound words like `Skin-Friendly`), `,`, `/`, `&`.
- **Forbidden Symbols**: `!`, `?`, `"`, `(`, `)`, `*`, `%`, HTML tags, Emoji, full-width punctuation.

## Keyword & Deduplication Rules
- Embed the user-designated Title keyword verbatim after `:` and the Highlights keyword verbatim inside `highlights` (if provided in `brief.json`).
- Across `Title + Highlights`, any non-brand root word may appear **at most 2 times** (core noun allowed once in Title and once in Highlights).
- Produce **3 Variants** (A: Search-Matched, B: Conversion-Focused, C: AI-Recommended) and rank TOP1 / TOP2 / Backup with rationale before saving TOP1 into `draft.json`.
- Always verify exact character counts and EPA G2 compliance via tools (`compliance_rules_check`).
