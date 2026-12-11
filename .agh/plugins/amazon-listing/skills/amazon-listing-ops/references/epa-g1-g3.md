# EPA & Health Claim Compliance Guide (G1–G5)

Applies to **all outputs** across Steps 1–4 (excluding verbatim quotes of competitor text in competitor audit tables).

## G1: Four Core Principles (Higher Priority Than Any Selling Point)
1. **Positive Description Only**: State what the product *has* or *is made of*, NEVER what it is *free of* (e.g., use `Food-Grade PP` / `Solid Maple Wood`, NOT `Non-Toxic` / `Chemical-Free` / `Coating-Free`).
2. **Physical Attributes & Usage Only**: Describe physical structure, ergonomics, and cleaning ease; NEVER claim killing, inhibiting, disinfecting, sanitizing, purifying, repelling pests, or preserving food (e.g., use `Smooth Non-Porous Surface` / `Easy-Clean Design`, NOT `Antibacterial` / `Self-Sanitizing`).
3. **Material Grade Only**: Describe material name, hardness, thickness, or thermal rating; NEVER link materials to antibacterial/purifying efficacy (e.g., `304 Stainless Steel`, NOT `Silver Ion Antibacterial`).
4. **No Uncertified Eco/Natural Claims**: Avoid `All Natural`, `Eco-Friendly`, `Organic`, `Biodegradable` unless formally certified; state concrete material origin instead (e.g., `Made from Renewable Bamboo`).

## G3: Safe Replacement Directions
| Violation Direction | Safe Physical / Material Direction |
|---|---|
| Eco / Natural (`all natural`, `eco-friendly`, `organic`) | Concrete renewable/sourced material (`Made from Renewable Bamboo`, `Sustainably Sourced Wood`) |
| Safety / Health (`non-toxic`, `safe for kids`, `hypoallergenic`) | Physical ergonomics, rounded edges, temperature rating, intended usage scope |
| Antimicrobial / Pest (`antibacterial`, `mold-proof`, `repels insects`) | Smooth non-porous surface, rinse-clean geometry, sealed gasket, physical mesh barrier |
| Chemical / Coating-Free (`chemical-free`, `PFOA-free`, `uncoated`) | Positive material grade (`Raw Cast Iron`, `18/8 Stainless Steel`, `Solid Maple Wood`) |
| Freshness / Material Efficacy (`keeps food fresh longer`, `silver ion`) | Airtight silicone gasket, thermal insulation hours, physical durability |

## G4 & G5: Mandatory Regeneration & Per-Step Verification
- **Never** do crude substring deletion on EPA hits; **rewrite the whole sentence/bullet** using G3 directions grounded in real product specs (skip a selling point if the product lacks real physical backing).
- Run `compliance_rules_check` after each draft/revision to deterministically scan the 162-term G2 lexicon and contextual exemptions (`dishwasher safe`, `microwave safe`, `freezer safe`, `oven safe`).
