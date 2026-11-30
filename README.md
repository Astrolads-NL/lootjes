# Lootjes 🎁

Lootjes trekken + verlanglijstjes + raadspel (2 rondes + bonus voor mooist ingepakt).
Eén HTML-pagina + één Netlify Function, opslag in Netlify Blobs (geen database nodig).

## Live zetten
1. `npm install`
2. Push naar GitHub en importeer in Netlify (geen build command nodig, `netlify.toml` regelt de rest).
3. Netlify → Site configuration → Environment variables → `ADMIN_CODE` = iets geheims → opnieuw deployen.

Lokaal testen: zet `ADMIN_CODE=test123` in een `.env` en draai `npx netlify-cli dev`.

## Gebruik
- Beheer: `jouwsite.netlify.app/#beheer` (of het linkje onderaan de startpagina).
- Iedereen meldt zich aan met naam + zelfgekozen code → jij klikt **Lootjes verdelen**.
- Iedereen trekt zijn lootje, ziet het verlanglijstje van zijn persoon en krijgt een **kadonummer** om op het kado te schrijven.
- Vóór het diner: **Ronde 1** (door wie ingepakt?). Na het uitpakken: **Ronde 2** (voor wie?).
- Kies het **mooist ingepakte kado** (+2 voor de inpakker) → **Uitslag**.

Puntentelling: 1 punt per goede inpakker, 1 per goede ontvanger, +2 bonus. Je eigen kado hoef je niet te raden.
