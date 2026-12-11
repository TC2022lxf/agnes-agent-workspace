# Step 4: Long Description & Final Cross-Module Audit

## Long Description Rules (Tier-2 Personal SOP)
- **Length**: `1700–2000` characters (verify via code tool, never estimate).
- **Format**: Pure plain text, **no HTML tags** (`<p>`, `<br>`, etc.), **no bullet lists or numbered lists**, natural paragraphs separated by blank lines.
- **Three Principles**: Scenario-based attributes, Quantified data, Emotional resonance (avoiding exaggerated/unverifiable claims).
- **Four-Paragraph Structure**:
  1. **Opening Scenario (400–500 chars)**: Choose 1 of 5 openings (Pain-point resonance question grounded in Q4/Q5, Time pressure, Travel/commute, Daily annoyance, Lifestyle upgrade) + introduce product.
  2. **Core Scenarios (800–1000 chars)**: Weave 3 priority selling points together in multi-feature scenario flow (different angle from single-feature bullets).
  3. **Technical Proof (400–500 chars)**: Consolidated structured specs matching Title, Highlights, Bullets, and `technicalSpecs` 100%.
  4. **Closing Call-to-Action (200–300 chars)**: Value summary + multi-scenario/gift wrap-up without promotional `Buy Now` phrasing.
- **Keywords**: Naturally weave 5–10 unused supplementary pool keywords (verbatim, no bolding, no duplicates with prior steps).

## Prohibited Narrative Content
- No fabricated user stories/quotes (`"Sarah from Texas loves..."`), no unsourced statistics (`"95% of users..."`), no implied competitor comparisons (`"unlike other..."`).

## Final Cross-Module & Independent Audit
- Ensure every numeric spec matches identically across Title, Highlights, Bullets, Description, and `technicalSpecs`.
- Run `compliance_rules_check`, `compliance_similarity_check`, `compliance_ip_check`, `compliance_image_audit`, AND **`compliance_subjective_audit`** (passing `draftId` so `brief.json` is audited), followed by `compliance_audit_summary`.
