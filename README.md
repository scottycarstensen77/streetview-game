# Street View Sign Tap

Play it: **https://scottycarstensen77.github.io/streetview-game/**

A Google Street View game: pick a location, scale and place categories, then tap each sign that pops up within 5 seconds. Faster taps score more.

## Files
- `index.html`           – the playable game (standalone, React bundled in; needs internet for Google Maps + fonts).
- `streetview-game.jsx`  – single-file React component (default export App). Drop into a Claude artifact / React 18 app.
- `tools/build.sh`       – rebuilds index.html from the JSX (run `npm install` in `tools/` first).
- `tests/run.py`         – headless Playwright test with a stubbed google.maps (`tests/maps-stub.js`).
- `screenshots/`         – setup/game/results/leaderboard at 1440x900 and 390x844.

## Google Maps API key
The game needs your own Google Maps API key. It is **not** stored in this repo; you type it into the game once and it is saved only in your browser (localStorage) on that device.

1. In Google Cloud, create/choose a project and turn on billing.
2. Enable **Maps JavaScript API** and **Places API (New)** (Street View is covered by the Maps JavaScript API).
3. Create an API key and paste it into the **Google Maps key** box on the setup screen.
4. Restrict the key so others can't use it if they copy it:
   - Application restriction: **Websites (HTTP referrers)**, allowing `https://scottycarstensen77.github.io/*`
   - API restriction: **Maps JavaScript API** and **Places API (New)** only.

If the key is missing or rejected, the game shows a message explaining what to fix.
