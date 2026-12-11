# Step 1: Competitor Analysis & S①SPPS² User Persona

*(Run when competitor ASINs or market research data are provided; degrade gracefully and record `missingDataPolicy` in `brief.json` when absent.)*

## Inputs
- Product baseline specs, brand, target market (`US`), core functions.
- Designated Keywords (SOP default: 1 Title core noun/phrase + 1 Highlights keyword + 10 Bullet keywords, all distinct) + optional supplementary keyword pool (CSV/Excel with search volume & relevance).
- 1–3 Competitor ASINs.
- Optional Alexa Q&A consumer insights (Q1 top positive features, Q2 decision drivers, Q3 scenarios/audience, Q4 pre-purchase hesitations, Q5 post-purchase complaints). Attachments take precedence over manual notes.

## Required Analytical Outputs (Persist Key Findings to `brief.json.sopStageArtifacts`)
1. **5-Dimension Competitor Comparison**: Title keyword coverage, Bullet scenarios, Quantified specs, Consumer-question coverage (against Alexa Q&A), AI Information Friendliness (Structured / Specific / Verifiable).
2. **Core Specs Matrix**: 3 universal dimensions (core technical specs, unique functions, color/design) + 3 category-specific dimensions.
3. **3-Tier Opportunity Classification**:
   - **Exclusive Advantage** (unique to us) → Title / Highlights / BP1.
   - **Differentiated Opportunity** (addresses Alexa Q4/Q5 pain points better than competitors) → BP1–BP3.
   - **Table-Stakes Parity** (competitors have it too) → BP4–BP5 / Description (include, do not over-hype).
4. **Weakness Handling**: Minor weaknesses go to later bullets using scenario framing; glaring inferior specs are omitted from hero claims (never fabricated).
5. **Complaint → Listing Response Map**: Map high/medium-frequency Alexa Q4/Q5 concerns to concrete product features and assign target slots (`BP1–BP3` for high frequency, `BP4–BP5` / `Description` for medium).
6. **S①SPPS² Persona**: Selling Point (quantified) → Scenario → Persona → Pain (functional & emotional) → Solution, plus market whitespace (uncovered scenarios, personas, pains, functions).
   - *Note*: Extract target personas strictly from competitor titles & bullets (not customer reviews) and never fabricate non-existent ASINs.
