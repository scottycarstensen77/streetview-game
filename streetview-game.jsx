import { useState, useEffect, useRef, useCallback, useMemo } from "react";

/* ═══════════════════════════════════════════════════════════════════════════════
   STREET VIEW SIGN TAP
   Single-file React game. Drop into a Claude artifact or any React 18 app
   (default export <App/>). Needs a Google Maps API key with: Maps JavaScript API,
   Places API (New) and Street View enabled. The key is typed into the app and
   saved on your device (localStorage, or window.storage inside Claude).
   ═══════════════════════════════════════════════════════════════════════════════ */

// ─── CONFIG ───────────────────────────────────────────────────────────────────
const SIGN_WINDOW = 5000;                 // ms the sign stays tappable
const STOP_DWELL = SIGN_WINDOW + 1500;    // ms before moving on if you miss
const HIT_ADVANCE = 1300;                 // ms before moving on after a hit
const SKIP_ADVANCE = 1600;                // ms before moving on when no Street View
const MAX_SEARCH_RADIUS = 50000;          // Places API hard limit (metres)
const SCRIPT_ID = "svsign-gmaps";

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const shuffle = (arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const SCALES = [
  { id: "block",  label: "Block",    emoji: "🏘️", radiusM: 600,    stops: 4 },
  { id: "hood",   label: "District", emoji: "🏙️", radiusM: 2500,   stops: 5 },
  { id: "city",   label: "City",     emoji: "🌆", radiusM: 8000,   stops: 6 },
  { id: "metro",  label: "Metro",    emoji: "🗺️", radiusM: 28000,  stops: 6 },
  { id: "region", label: "Region",   emoji: "🌍", radiusM: 100000, stops: 5 },
];

// `type` = legacy Places type, `newType` = Places API (New) type
const POI_CATS = [
  { id: "restaurant",  label: "🍔 Restaurant",  type: "restaurant",    newType: "restaurant" },
  { id: "fast_food",   label: "🍕 Fast Food",   type: "meal_takeaway", newType: "fast_food_restaurant" },
  { id: "cafe",        label: "☕ Coffee",       type: "cafe",          newType: "cafe" },
  { id: "library",     label: "📚 Library",     type: "library",       newType: "library" },
  { id: "post_office", label: "📮 Post Office", type: "post_office",   newType: "post_office" },
  { id: "hospital",    label: "🏥 Hospital",    type: "hospital",      newType: "hospital" },
  { id: "park",        label: "🌳 Park",        type: "park",          newType: "park" },
  { id: "gas_station", label: "⛽ Gas Station", type: "gas_station",   newType: "gas_station" },
  { id: "school",      label: "🏫 School",      type: "school",        newType: "school" },
  { id: "supermarket", label: "🛒 Grocery",     type: "supermarket",   newType: "supermarket" },
  { id: "pharmacy",    label: "💊 Pharmacy",    type: "pharmacy",      newType: "pharmacy" },
  { id: "bank",        label: "🏦 Bank",        type: "bank",          newType: "bank" },
];

const FAMOUS_CITIES = [
  { name: "Rome",         lat: 41.9028,  lng: 12.4964  },
  { name: "New York",     lat: 40.7128,  lng: -74.0060 },
  { name: "Tokyo",        lat: 35.6762,  lng: 139.6503 },
  { name: "London",       lat: 51.5074,  lng: -0.1278  },
  { name: "Paris",        lat: 48.8566,  lng: 2.3522   },
  { name: "Sydney",       lat: -33.8688, lng: 151.2093 },
  { name: "Dubai",        lat: 25.2048,  lng: 55.2708  },
  { name: "Cairo",        lat: 30.0444,  lng: 31.2357  },
  { name: "Chicago",      lat: 41.8781,  lng: -87.6298 },
  { name: "Mumbai",       lat: 19.0760,  lng: 72.8777  },
  { name: "Seoul",        lat: 37.5665,  lng: 126.9780 },
  { name: "Buenos Aires", lat: -34.6037, lng: -58.3816 },
];

// ─── STORAGE ADAPTER ──────────────────────────────────────────────────────────
// Uses Claude's window.storage when it exists, otherwise localStorage, otherwise memory.
// `shared` only matters for window.storage (shared = visible to other people).
const LS_PREFIX = "svsign:";
const memStore = new Map();
const hasClaudeStorage = () => typeof window !== "undefined" && !!window.storage && typeof window.storage.get === "function";
const lsAvailable = (() => { try { const k = "__svsign_t"; window.localStorage.setItem(k, "1"); window.localStorage.removeItem(k); return true; } catch { return false; } })();
const storage = {
  async get(key, shared = false) {
    if (hasClaudeStorage()) { try { const r = await window.storage.get(key, shared); return r && r.value != null ? r.value : null; } catch { return null; } }
    if (lsAvailable) { try { return window.localStorage.getItem(LS_PREFIX + key); } catch { return null; } }
    return memStore.has(key) ? memStore.get(key) : null;
  },
  async set(key, value, shared = false) {
    if (hasClaudeStorage()) { try { await window.storage.set(key, value, shared); return true; } catch { return false; } }
    if (lsAvailable) { try { window.localStorage.setItem(LS_PREFIX + key, value); return true; } catch { /* quota: fall through */ } }
    memStore.set(key, value); return true;
  },
  async remove(key, shared = false) {
    if (hasClaudeStorage()) { try { await window.storage.delete(key, shared); } catch { /* ignore */ } return; }
    if (lsAvailable) { try { window.localStorage.removeItem(LS_PREFIX + key); } catch { /* ignore */ } }
    memStore.delete(key);
  },
  async list(prefix, shared = false) {
    if (hasClaudeStorage()) { try { const r = await window.storage.list(prefix, shared); return r?.keys || []; } catch { return []; } }
    const out = [];
    if (lsAvailable) { try { for (let i = 0; i < window.localStorage.length; i++) { const k = window.localStorage.key(i); if (k && k.startsWith(LS_PREFIX + prefix)) out.push(k.slice(LS_PREFIX.length)); } } catch { /* ignore */ } }
    for (const k of memStore.keys()) if (k.startsWith(prefix) && !out.includes(k)) out.push(k);
    return out;
  },
};
const KEY_STORE = "gmaps_key";
const NAME_STORE = "player_name";

// ─── GOOGLE MAPS LOADER (one script, one shared state) ────────────────────────
const maps = { status: "idle", error: "", listeners: new Set() };
const setMaps = (patch) => { Object.assign(maps, patch); maps.listeners.forEach((f) => f()); };
function useMapsState() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); maps.listeners.add(f); return () => { maps.listeners.delete(f); }; }, []);
  return { status: maps.status, error: maps.error };
}
const AUTH_MSG = "Google rejected this API key. Check that it is typed correctly, billing is on for the project, Maps JavaScript API is enabled, and any website restriction on the key allows this page.";
async function importLibs() {
  const g = window.google.maps;
  if (typeof g.importLibrary === "function") await Promise.all(["core", "maps", "places", "streetView", "marker"].map((l) => g.importLibrary(l)));
}
function loadMaps(key) {
  if (maps.status === "ready" || maps.status === "loading") return;
  const g = window.google?.maps;
  if (g && (g.Map || g.importLibrary)) { // already on the page (host app or another script)
    setMaps({ status: "loading", error: "" });
    importLibs().then(() => setMaps({ status: "ready" })).catch((e) => setMaps({ status: "error", error: "Couldn't start Google Maps: " + (e?.message || e) }));
    return;
  }
  if (!key) { setMaps({ status: "nokey", error: "" }); return; }
  if (document.getElementById(SCRIPT_ID)) return; // never inject twice
  setMaps({ status: "loading", error: "" });
  window.gm_authFailure = () => setMaps({ status: "error", error: AUTH_MSG });
  window.__svsignMapsReady = () => {
    importLibs().then(() => { if (maps.status !== "error") setMaps({ status: "ready" }); })
      .catch((e) => setMaps({ status: "error", error: "Couldn't start Google Maps: " + (e?.message || e) }));
  };
  const s = document.createElement("script");
  s.id = SCRIPT_ID;
  s.async = true;
  s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&loading=async&v=weekly&callback=__svsignMapsReady`;
  s.onerror = () => setMaps({ status: "error", error: "Couldn't reach Google Maps. Check your internet connection (or an ad-blocker) and reload." });
  document.head.appendChild(s);
  setTimeout(() => { if (maps.status === "loading") setMaps({ status: "error", error: "Google Maps is taking too long to load. Check your connection and reload." }); }, 20000);
}

// ─── PLACES HELPERS (Places API New first, legacy fallback) ───────────────────
function friendlyPlacesError(e) {
  const m = String(e?.message || e || "");
  if (/not been used|not enabled|PERMISSION_DENIED|REQUEST_DENIED|API_NOT_ACTIVATED|API key|403/i.test(m))
    return "Google refused the places search. In Google Cloud, enable “Places API (New)” (and keep Maps JavaScript API on) for this key's project, and make sure billing is active.";
  if (/OVER_QUERY_LIMIT|RESOURCE_EXHAUSTED|quota/i.test(m)) return "Google says this key is over its quota right now. Try again in a bit.";
  if (/network|failed to fetch/i.test(m)) return "Network problem talking to Google. Check your connection and try again.";
  return "Places search failed: " + m;
}
function searchCenters(center, radiusM) {
  if (radiusM <= MAX_SEARCH_RADIUS) return [{ center, radius: radiusM }];
  // Places only searches up to 50 km: cover big regions with a centre + 4 offset circles
  const off = radiusM - MAX_SEARCH_RADIUS, dLat = off / 111320, dLng = off / (111320 * Math.cos((center.lat * Math.PI) / 180) || 1);
  return [
    { center, radius: MAX_SEARCH_RADIUS },
    { center: { lat: center.lat + dLat, lng: center.lng }, radius: MAX_SEARCH_RADIUS },
    { center: { lat: center.lat - dLat, lng: center.lng }, radius: MAX_SEARCH_RADIUS },
    { center: { lat: center.lat, lng: center.lng + dLng }, radius: MAX_SEARCH_RADIUS },
    { center: { lat: center.lat, lng: center.lng - dLng }, radius: MAX_SEARCH_RADIUS },
  ];
}
async function nearbyNew(center, radius, cat) {
  const { Place } = window.google.maps.places;
  const { places } = await Place.searchNearby({
    fields: ["displayName", "location", "formattedAddress", "rating"],
    locationRestriction: { center, radius }, includedTypes: [cat.newType], maxResultCount: 12,
  });
  return (places || []).filter((p) => p.location).map((p) => ({ name: p.displayName, lat: p.location.lat(), lng: p.location.lng(), vicinity: p.formattedAddress || "", rating: p.rating }));
}
function nearbyLegacy(center, radius, cat) {
  return new Promise((resolve, reject) => {
    const svc = new window.google.maps.places.PlacesService(document.createElement("div"));
    svc.nearbySearch({ location: center, radius, type: cat.type }, (res, status) => {
      if (status === "OK") resolve((res || []).filter((r) => r.geometry?.location).map((r) => ({ name: r.name, lat: r.geometry.location.lat(), lng: r.geometry.location.lng(), vicinity: r.vicinity || "", rating: r.rating })));
      else if (status === "ZERO_RESULTS") resolve([]);
      else reject(new Error(status));
    });
  });
}
async function nearby(center, radius, cat) {
  const P = window.google.maps.places;
  if (P.Place && typeof P.Place.searchNearby === "function") {
    try { return await nearbyNew(center, radius, cat); }
    catch (e) { if (P.PlacesService) { try { return await nearbyLegacy(center, radius, cat); } catch { /* report the first error */ } } throw e; }
  }
  return nearbyLegacy(center, radius, cat);
}
async function findPlace(query) {
  const P = window.google.maps.places;
  if (P.Place && typeof P.Place.searchByText === "function") {
    try {
      const { places } = await P.Place.searchByText({ textQuery: query, fields: ["displayName", "location", "formattedAddress"], maxResultCount: 1 });
      const p = places?.[0];
      return p?.location ? { lat: p.location.lat(), lng: p.location.lng(), name: p.formattedAddress || p.displayName || query } : null;
    } catch (e) { if (!P.PlacesService) throw e; }
  }
  return new Promise((resolve, reject) => {
    new P.PlacesService(document.createElement("div")).findPlaceFromQuery({ query, fields: ["name", "geometry", "formatted_address"] }, (res, status) => {
      if (status === "OK" && res?.[0]?.geometry?.location) resolve({ lat: res[0].geometry.location.lat(), lng: res[0].geometry.location.lng(), name: res[0].formatted_address || res[0].name || query });
      else if (status === "OK" || status === "ZERO_RESULTS") resolve(null);
      else reject(new Error(status));
    });
  });
}
const bearing = (lat1, lng1, lat2, lng2) => {
  const r = Math.PI / 180, y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
};
const stars = (rating) => (rating ? "★".repeat(Math.round(rating)) + "☆".repeat(5 - Math.round(rating)) : "");

// ─── CSS ──────────────────────────────────────────────────────────────────────
const GLOBAL_CSS = `
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; background: #080c14; }
  body { overscroll-behavior: none; }
  button { font-family: inherit; }
  button, [role="button"], .chip, .pill { cursor: pointer; touch-action: manipulation; }
  button:disabled { cursor: not-allowed; opacity: .45; }
  :focus-visible { outline: 2px solid #00f5ff; outline-offset: 2px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .chip, .pill { background: #0d1117; border: 1px solid #1c2a3d; color: #8aa0b8; border-radius: 999px; padding: 10px 14px; min-height: 44px; font-size: 13px; transition: border-color .15s, color .15s, box-shadow .15s, background .15s; }
  .chip[aria-pressed="true"], .pill[aria-pressed="true"] { border-color: #00f5ff; color: #00f5ff; background: #00f5ff12; box-shadow: 0 0 14px #00f5ff33; }
  .scale-btn { background: #0d1117; border: 1px solid #1c2a3d; color: #8aa0b8; border-radius: 12px; padding: 10px 6px; min-height: 64px; flex: 1 1 0; min-width: 0; font-size: 12px; transition: border-color .15s, box-shadow .15s; }
  .scale-btn[aria-checked="true"] { border-color: #00f5ff; color: #00f5ff; background: #00f5ff12; box-shadow: 0 0 14px #00f5ff33; }
  .btn { border-radius: 10px; border: 1px solid #00f5ff66; background: #00f5ff18; color: #00f5ff; padding: 12px 20px; min-height: 44px; font-weight: 700; letter-spacing: 1px; font-size: 13px; font-family: 'Orbitron', monospace; transition: filter .15s, transform .1s, box-shadow .15s; }
  .btn.primary { background: linear-gradient(135deg, #00f5ff, #00aaff); color: #021018; border-color: transparent; font-weight: 900; }
  .btn.ghost { background: transparent; border-color: #2a3a50; color: #9fb0c4; }
  @media (hover: hover) {
    .chip:hover, .pill:hover { border-color: #00f5ff88; color: #00f5ff; box-shadow: 0 0 12px #00f5ff22; }
    .scale-btn:hover { border-color: #00f5ff88; box-shadow: 0 0 12px #00f5ff22; }
    .btn:hover:not(:disabled) { filter: brightness(1.15); box-shadow: 0 0 18px #00f5ff44; }
    .btn.ghost:hover:not(:disabled) { border-color: #00f5ff66; color: #00f5ff; }
    .tap-btn:hover { filter: brightness(1.15); }
  }
  .btn:active:not(:disabled), .tap-btn:active { transform: scale(0.96); }

  .input { width: 100%; padding: 13px 16px; border-radius: 10px; background: #0d1117; border: 1px solid #00f5ff44; color: #fff; font-size: 16px; font-family: 'Inter', sans-serif; outline: none; -webkit-appearance: none; }
  .input:focus { border-color: #00f5ff; box-shadow: 0 0 0 2px #00f5ff33; }
  .card { background: #0b111b; border: 1px solid #14233a; border-radius: 14px; padding: 16px; margin-bottom: 16px; }
  .h { font-family: 'Orbitron', monospace; font-size: 11px; letter-spacing: 3px; color: #00f5ffaa; margin: 0 0 10px; font-weight: 700; }

  @keyframes ripple { from { transform: scale(0); opacity: .6; } to { transform: scale(4); opacity: 0; } }
  .ripple-wrapper { position: relative; overflow: hidden; }
  .ripple-circle { position: absolute; border-radius: 50%; width: 80px; height: 80px; margin-top: -40px; margin-left: -40px; background: rgba(255,255,255,.25); animation: ripple .5s linear; pointer-events: none; }
  @keyframes scalePop   { from { transform: scale(1); } to { transform: scale(1.05); } }
  @keyframes twinkle    { from { opacity: .1; } to { opacity: .85; } }
  @keyframes zoomBar    { from { width: 0; } to { width: 100%; } }
  @keyframes fadeIn     { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes scoreFloat { 0% { opacity: 1; transform: translate(-50%, 0); } 100% { opacity: 0; transform: translate(-50%, -60px); } }
  @keyframes spinIt     { from { transform: rotate(0); } to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .001s !important; animation-iteration-count: 1 !important; transition-duration: .001s !important; } }

  .page { font-family: 'Inter', system-ui, sans-serif; background: #080c14; min-height: 100vh; min-height: 100dvh; color: #e8eaf0; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 20px 16px 40px; }
  .setup-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; }

  .game-layout { display: grid; height: 100vh; height: 100dvh; width: 100%; overflow: hidden;
    grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr) 160px; }
  .game-hud { grid-row: 1; display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: #060a11; border-bottom: 1px solid #0d1b2e; }
  .game-sv { grid-row: 2; position: relative; min-height: 0; background: #05080d; }
  .game-bottom { grid-row: 3; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); border-top: 1px solid #0d1b2e; min-height: 0; background: #060a11; }
  .game-map { position: relative; min-height: 0; }
  .game-stops { overflow: auto; padding: 6px 8px; min-height: 0; }

  .kbd-hint { display: none; }
  @media (hover: hover) { .kbd-hint { display: inline; } }

  @media (min-width: 860px) {
    .setup-layout { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 24px; align-items: start; }
    .game-layout { grid-template-columns: minmax(0, 1fr) 340px; grid-template-rows: auto minmax(0, 1fr); }
    .game-hud { grid-column: 1 / 3; padding: 10px 18px; }
    .game-sv { grid-column: 1; grid-row: 2; }
    .game-bottom { grid-column: 2; grid-row: 2; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(180px, 1fr) minmax(0, 1fr); border-top: none; border-left: 1px solid #0d1b2e; }
  }
`;

// ─── RIPPLE ───────────────────────────────────────────────────────────────────
function useRipple() {
  const [ripples, setRipples] = useState([]);
  const timers = useRef([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const addRipple = useCallback((e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX ?? rect.width / 2 + rect.left) - rect.left, y = (e.clientY ?? rect.height / 2 + rect.top) - rect.top;
    const id = Math.random();
    setRipples((r) => [...r, { x, y, id }]);
    timers.current.push(setTimeout(() => setRipples((r) => r.filter((ri) => ri.id !== id)), 520));
  }, []);
  const layer = ripples.map((r) => <span key={r.id} className="ripple-circle" style={{ left: r.x, top: r.y }} />);
  return { addRipple, layer };
}

// ─── SIGN ─────────────────────────────────────────────────────────────────────
function SignOverlay({ sign, onTap }) {
  const [pct, setPct] = useState(1);
  const btnRef = useRef(null);
  const { addRipple, layer } = useRipple();
  useEffect(() => {
    const iv = setInterval(() => setPct(Math.max(0, (sign.deadline - Date.now()) / SIGN_WINDOW)), 50);
    return () => clearInterval(iv);
  }, [sign]);
  useEffect(() => { btnRef.current?.focus({ preventScroll: true }); }, [sign]);
  const stop = sign.stop;
  return (
    <div data-testid="sign-overlay" onPointerDown={onTap}
      style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, zIndex: 5, animation: "fadeIn .2s ease", cursor: "pointer", touchAction: "manipulation" }}>
      <button ref={btnRef} data-sign className="tap-btn ripple-wrapper"
        aria-label={`Tap to score ${stop.name}`}
        onPointerDown={(e) => { addRipple(e); onTap(); e.stopPropagation(); }}
        onClick={onTap}
        style={{ position: "relative", background: "rgba(8,12,20,.95)", border: "3px solid #4ade80", borderRadius: 18, padding: "16px 28px 28px", color: "#4ade80", fontSize: 20, fontFamily: "'Orbitron', monospace", fontWeight: 900, letterSpacing: 2, boxShadow: "0 0 50px rgba(74,222,128,.5)", animation: "scalePop .4s ease infinite alternate", textAlign: "center", width: "min(320px, 100%)", overflow: "hidden", userSelect: "none", WebkitUserSelect: "none" }}>
        {layer}
        <div style={{ fontSize: 32, marginBottom: 4 }} aria-hidden="true">{stop.emoji || "📍"}</div>
        <div style={{ fontSize: 16, marginBottom: 3, overflowWrap: "anywhere" }}>{stop.name}</div>
        <div style={{ fontSize: 11, color: "#7fb08f", fontFamily: "'Inter', sans-serif", fontWeight: 400, marginBottom: 10, lineHeight: 1.4 }}>{stop.vicinity}</div>
        <div style={{ fontSize: 11, color: "#4f9c69", letterSpacing: 1 }}>CLICK / TAP<span className="kbd-hint"> / SPACE</span></div>
        <div aria-hidden="true" style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: 6, background: "#0d1117" }}>
          <div style={{ height: "100%", background: pct > 0.5 ? "#4ade80" : pct > 0.25 ? "#facc15" : "#ef4444", width: `${pct * 100}%`, transition: "background .3s" }} />
        </div>
      </button>
    </div>
  );
}

// ─── STREET VIEW ──────────────────────────────────────────────────────────────
function StreetViewPane({ stop, idx, onStatus }) {
  const ref = useRef(null), panoRef = useRef(null), svcRef = useRef(null), cbRef = useRef(onStatus);
  cbRef.current = onStatus;
  const [state, setState] = useState("loading");
  useEffect(() => {
    const g = window.google.maps; let cancelled = false;
    try {
      if (!panoRef.current) panoRef.current = new g.StreetViewPanorama(ref.current, {
        addressControl: false, showRoadLabels: false, linksControl: false, panControl: false, zoomControl: false,
        fullscreenControl: false, motionTracking: false, motionTrackingControl: false, enableCloseButton: false, clickToGo: false, visible: false,
      });
      if (!svcRef.current) svcRef.current = new g.StreetViewService();
    } catch { setState("none"); cbRef.current(idx, false); return; }
    setState("loading");
    svcRef.current.getPanorama({ location: { lat: stop.lat, lng: stop.lng }, radius: 120, source: g.StreetViewSource?.OUTDOOR }, (data, status) => {
      if (cancelled) return;
      if (status === "OK" && data?.location?.pano) {
        const ll = data.location.latLng;
        panoRef.current.setPano(data.location.pano);
        panoRef.current.setPov({ heading: ll ? bearing(ll.lat(), ll.lng(), stop.lat, stop.lng) : 0, pitch: 5 });
        panoRef.current.setVisible(true);
        setState("ok"); cbRef.current(idx, true);
      } else { setState("none"); cbRef.current(idx, false); }
    });
    return () => { cancelled = true; };
  }, [stop.lat, stop.lng, idx]);
  return (
    <div style={{ position: "absolute", inset: 0 }}>
      <div ref={ref} aria-label="Street View" style={{ position: "absolute", inset: 0 }} />
      {state !== "ok" && (
        <div role="status" style={{ position: "absolute", inset: 0, background: "linear-gradient(135deg,#0d1117,#1a2535)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "#6b7f95", textAlign: "center", padding: 16 }}>
          <div style={{ fontSize: 44, marginBottom: 10 }} aria-hidden="true">{state === "none" ? "📍" : "🛰️"}</div>
          <div style={{ fontFamily: "'Orbitron',monospace", fontSize: 12 }}>{state === "none" ? "No Street View here" : "Loading Street View…"}</div>
          {state === "none" && <div style={{ fontSize: 11, marginTop: 4 }}>Skipping this stop — no penalty.</div>}
        </div>
      )}
    </div>
  );
}

// ─── MINI MAP ─────────────────────────────────────────────────────────────────
function MiniMap({ stops, currentIdx }) {
  const ref = useRef(null), mapRef = useRef(null), carRef = useRef(null);
  useEffect(() => {
    if (!ref.current || !stops?.length) return;
    const g = window.google.maps; const owned = [];
    try {
      if (!mapRef.current) mapRef.current = new g.Map(ref.current, {
        center: { lat: stops[0].lat, lng: stops[0].lng }, zoom: 14, disableDefaultUI: true, gestureHandling: "greedy",
        styles: [
          { elementType: "geometry", stylers: [{ color: "#0d1117" }] },
          { elementType: "labels.text.fill", stylers: [{ color: "#556677" }] },
          { featureType: "road", elementType: "geometry", stylers: [{ color: "#1e3a5f" }] },
          { featureType: "road.arterial", elementType: "geometry", stylers: [{ color: "#2d5a8e" }] },
          { featureType: "water", elementType: "geometry", stylers: [{ color: "#051929" }] },
          { featureType: "poi", stylers: [{ visibility: "off" }] },
        ],
      });
      const map = mapRef.current;
      const bounds = new g.LatLngBounds();
      stops.forEach((s) => bounds.extend({ lat: s.lat, lng: s.lng }));
      map.fitBounds(bounds, 28);
      owned.push(new g.Polyline({ path: stops.map((s) => ({ lat: s.lat, lng: s.lng })), geodesic: true, strokeColor: "#00f5ff", strokeOpacity: 0.4, strokeWeight: 2, map }));
      stops.forEach((s, i) => owned.push(new g.Marker({
        position: { lat: s.lat, lng: s.lng }, map, title: s.name,
        icon: { path: g.SymbolPath.CIRCLE, scale: 8, fillColor: "#38bdf8", fillOpacity: 0.85, strokeColor: "#fff", strokeWeight: 1 },
        label: { text: String(i + 1), color: "#fff", fontSize: "10px", fontWeight: "bold" },
      })));
      carRef.current = new g.Marker({ position: { lat: stops[0].lat, lng: stops[0].lng }, map, zIndex: 20, icon: { path: g.SymbolPath.FORWARD_CLOSED_ARROW, scale: 7, fillColor: "#00f5ff", fillOpacity: 1, strokeColor: "#fff", strokeWeight: 1 } });
      owned.push(carRef.current);
    } catch { /* map is a nice-to-have: never crash the game */ }
    return () => { owned.forEach((o) => { try { o.setMap(null); } catch { /* ignore */ } }); carRef.current = null; };
  }, [stops]);
  useEffect(() => { const s = stops[currentIdx]; if (s && carRef.current) carRef.current.setPosition({ lat: s.lat, lng: s.lng }); }, [currentIdx, stops]);
  return <div ref={ref} role="img" aria-label="Map of the route" style={{ position: "absolute", inset: 0 }} />;
}

// ─── PLANETARY ZOOM INTRO ─────────────────────────────────────────────────────
function PlanetaryZoom({ lat, lng, onDone }) {
  const ref = useRef(null), doneRef = useRef(onDone);
  doneRef.current = onDone;
  const [label, setLabel] = useState("EARTH"), [sub, setSub] = useState("");
  useEffect(() => {
    const timers = []; let finished = false;
    const done = () => { if (!finished) { finished = true; doneRef.current(); } };
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let map = null;
    try { map = new window.google.maps.Map(ref.current, { center: { lat, lng }, zoom: 2, mapTypeId: "satellite", disableDefaultUI: true, gestureHandling: "none" }); } catch { /* skip intro */ }
    if (!map || reduce) { timers.push(setTimeout(done, 0)); return () => timers.forEach(clearTimeout); }
    const steps = [
      { zoom: 2,  label: "EARTH",     sub: "Locking coordinates…", ms: 700 },
      { zoom: 5,  label: "CONTINENT", sub: "Narrowing region…",    ms: 600 },
      { zoom: 8,  label: "REGION",    sub: "Scanning area…",       ms: 550 },
      { zoom: 12, label: "CITY",      sub: "Identifying streets…", ms: 500 },
      { zoom: 15, label: "DISTRICT",  sub: "Finding landmarks…",   ms: 450 },
      { zoom: 18, label: "STREET",    sub: "Target acquired.",     ms: 350 },
    ];
    let i = 0;
    const next = () => {
      if (i >= steps.length) { timers.push(setTimeout(done, 300)); return; }
      const s = steps[i++];
      try { map.setZoom(s.zoom); } catch { /* ignore */ }
      setLabel(s.label); setSub(s.sub);
      timers.push(setTimeout(next, s.ms));
    };
    timers.push(setTimeout(next, 400));
    const onKey = (e) => { if (e.key === "Escape") done(); };
    window.addEventListener("keydown", onKey);
    return () => { timers.forEach(clearTimeout); window.removeEventListener("keydown", onKey); };
  }, [lat, lng]);
  return (
    <div role="dialog" aria-label="Zooming to your location" style={{ position: "fixed", inset: 0, zIndex: 999, background: "#000" }}>
      <div ref={ref} style={{ width: "100%", height: "100%" }} />
      <button className="btn ghost" onClick={() => doneRef.current()} style={{ position: "absolute", top: 14, right: 14, background: "#000a" }}>SKIP ▸</button>
      <div aria-live="polite" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", paddingBottom: 60, pointerEvents: "none" }}>
        <div style={{ fontFamily: "'Orbitron',monospace", fontSize: 9, color: "#00f5ffaa", letterSpacing: 5, marginBottom: 6 }}>LOCKING ON TARGET</div>
        <div style={{ fontFamily: "'Orbitron',monospace", fontSize: 30, fontWeight: 900, color: "#00f5ff", letterSpacing: 5, textShadow: "0 0 30px #00f5ff", marginBottom: 6 }}>{label}</div>
        <div style={{ fontSize: 12, color: "#8fb7d0", marginBottom: 14 }}>{sub}</div>
        <div style={{ width: 240, height: 2, background: "#0d1b2e", borderRadius: 2, overflow: "hidden" }}>
          <div style={{ height: "100%", background: "linear-gradient(to right,#00f5ff,#00aaff)", animation: "zoomBar 3.8s linear forwards" }} />
        </div>
      </div>
    </div>
  );
}

// ─── LEADERBOARD ──────────────────────────────────────────────────────────────
async function loadBoard(lbKey) {
  const keys = await storage.list(`lb:${lbKey}:`, true);
  const items = await Promise.all(keys.slice(0, 200).map(async (k) => { try { const v = await storage.get(k, true); return v ? JSON.parse(v) : null; } catch { return null; } }));
  return items.filter((e) => e && typeof e.score === "number").sort((a, b) => b.score - a.score || a.time - b.time);
}
function Leaderboard({ lbKey, title, myId, onClose }) {
  const [rows, setRows] = useState([]), [loading, setLoading] = useState(true);
  const closeRef = useRef(null);
  useEffect(() => {
    const prev = document.activeElement; closeRef.current?.focus();
    return () => { try { prev?.focus?.(); } catch { /* ignore */ } };
  }, []);
  useEffect(() => { let live = true; loadBoard(lbKey).then((r) => { if (live) { setRows(r); setLoading(false); } }); return () => { live = false; }; }, [lbKey]);
  const myRank = myId ? rows.findIndex((e) => e.id === myId) + 1 : 0;
  const top = rows.slice(0, 10);
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.88)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Leaderboard" style={{ background: "#0d1117", border: "1px solid #00f5ff33", borderRadius: 16, padding: 24, maxWidth: 440, width: "100%", fontFamily: "'Orbitron',monospace", maxHeight: "85vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <div style={{ color: "#00f5ff", fontSize: 15, fontWeight: 700, letterSpacing: 2 }}>LEADERBOARD</div>
          <button ref={closeRef} onClick={onClose} className="btn ghost" style={{ padding: "4px 12px", fontSize: 11 }} aria-label="Close leaderboard">✕ ESC</button>
        </div>
        <div style={{ color: "#6b7f95", fontSize: 10, fontFamily: "'Inter',sans-serif", marginBottom: 14 }}>{title}{!hasClaudeStorage() ? " · scores are saved on this device" : ""}</div>
        {myRank > 0 && <div style={{ background: "#00f5ff0f", border: "1px solid #00f5ff33", borderRadius: 8, padding: "8px 12px", marginBottom: 12, display: "flex", justifyContent: "space-between" }}><span style={{ color: "#00f5ff", fontSize: 11 }}>YOUR RANK #{myRank} OF {rows.length}</span></div>}
        {loading ? <div style={{ color: "#6b7f95", textAlign: "center", padding: 24 }}>Loading…</div>
          : rows.length === 0 ? <div style={{ color: "#6b7f95", textAlign: "center", padding: 24 }}>No runs yet — be the first!</div>
          : <>
            {top.map((e, i) => <BoardRow key={e.id || i} e={e} i={i} mine={e.id === myId} />)}
            {myRank > 10 && <><div style={{ color: "#445", textAlign: "center" }}>⋯</div><BoardRow e={rows[myRank - 1]} i={myRank - 1} mine /></>}
          </>}
      </div>
    </div>
  );
}
function BoardRow({ e, i, mine }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "34px 1fr auto auto", gap: 8, alignItems: "center", padding: "7px 6px", borderRadius: 6, background: mine ? "#00f5ff18" : i === 0 ? "#ffd70010" : "transparent", marginBottom: 3 }}>
      <span style={{ color: "#8899aa", fontWeight: 700, fontSize: 13 }}>{["🥇", "🥈", "🥉"][i] || `#${i + 1}`}</span>
      <span style={{ color: "#ccd", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.name}</span>
      <span style={{ color: "#00f5ff", fontSize: 12, fontWeight: 700 }}>{e.score}</span>
      <span style={{ color: "#778", fontSize: 10 }}>{fmt(e.time)}</span>
    </div>
  );
}

// ─── API KEY PANEL ────────────────────────────────────────────────────────────
function KeyPanel({ apiKey, mapsState, onSave, onClear }) {
  const [editing, setEditing] = useState(!apiKey);
  const [val, setVal] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => { if (!apiKey) setEditing(true); }, [apiKey]);
  const submit = (e) => {
    e.preventDefault();
    const k = val.trim();
    if (!/^AIza[0-9A-Za-z_-]{30,}$/.test(k)) { setErr("That doesn't look like a Google API key. They start with “AIza” and are about 39 characters."); return; }
    setErr(""); setVal(""); setEditing(false); onSave(k);
  };
  const ok = mapsState.status === "ready", bad = mapsState.status === "error";
  return (
    <section className="card" aria-labelledby="key-h">
      <h2 className="h" id="key-h">GOOGLE MAPS KEY</h2>
      {!editing && apiKey ? (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, color: bad ? "#f87171" : ok ? "#4ade80" : "#facc15" }}>
              {bad ? "⚠️ Key problem" : ok ? "✅ Connected" : "⏳ Connecting…"} <span style={{ color: "#6b7f95" }}>· ••••{apiKey.slice(-4)}</span>
            </span>
            <button className="btn ghost" style={{ padding: "6px 12px", fontSize: 11 }} onClick={() => setEditing(true)}>CHANGE</button>
            <button className="btn ghost" style={{ padding: "6px 12px", fontSize: 11 }} onClick={onClear}>REMOVE</button>
          </div>
          {bad && <p role="alert" style={{ color: "#f87171", fontSize: 12, lineHeight: 1.5, marginBottom: 0 }}>{mapsState.error}</p>}
        </div>
      ) : (
        <form onSubmit={submit}>
          <p style={{ fontSize: 12.5, color: "#8aa0b8", lineHeight: 1.5, marginTop: 0 }}>
            To load real maps and Street View, this game needs your own Google Maps API key (enable <b>Maps JavaScript API</b>, <b>Places API (New)</b> and Street View). It is saved only on this device.
          </p>
          <label className="sr-only" htmlFor="gkey">Google Maps API key</label>
          <input id="gkey" className="input" placeholder="AIza…" value={val} autoComplete="off" spellCheck="false" onChange={(e) => setVal(e.target.value)} />
          {err && <p role="alert" style={{ color: "#f87171", fontSize: 12, margin: "8px 0 0" }}>{err}</p>}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" type="submit" disabled={!val.trim()}>SAVE KEY</button>
            {apiKey && <button className="btn ghost" type="button" onClick={() => { setEditing(false); setErr(""); }}>CANCEL</button>}
          </div>
        </form>
      )}
    </section>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN APP
// ═══════════════════════════════════════════════════════════════════════════════
export default function App() {
  const mapsState = useMapsState();
  const mapsReady = mapsState.status === "ready";
  const [apiKey, setApiKey] = useState("");
  const [screen, setScreen] = useState("splash"); // splash | setup | game | results
  const [playerName, setPlayerName] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [location, setLocation] = useState(null);
  const [searchText, setSearchText] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState("");
  const [scale, setScale] = useState(SCALES[1]);
  const [cats, setCats] = useState([POI_CATS[0], POI_CATS[3], POI_CATS[4]]);
  const [building, setBuilding] = useState(false);
  const [buildErr, setBuildErr] = useState("");
  const [showZoom, setShowZoom] = useState(false);
  const [lb, setLb] = useState(null); // { lbKey, title, myId }

  // game state
  const [stops, setStops] = useState([]);
  const [idx, setIdx] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [running, setRunning] = useState(false);
  const [scoreDisplay, setScoreDisplay] = useState(0);
  const [activeSign, setActiveSign] = useState(null);
  const [stopResults, setStopResults] = useState([]);
  const [feedback, setFeedback] = useState(null);
  const [results, setResults] = useState(null);
  const [rankInfo, setRankInfo] = useState(null);
  const [confirmEnd, setConfirmEnd] = useState(false);

  // refs hold everything timers/handlers need, so nothing is ever stale
  const scoreRef = useRef(0), startRef = useRef(0), finishedRef = useRef(true);
  const activeRef = useRef(null), idxRef = useRef(0), stopsRef = useRef([]), resultsRef = useRef([]);
  const advanceTimerRef = useRef(null), feedbackTimerRef = useRef(null), endTimerRef = useRef(null);
  const cfgRef = useRef({}); cfgRef.current = { playerName, location, scale };
  stopsRef.current = stops; idxRef.current = idx;

  // CSS + fonts (once)
  useEffect(() => {
    if (!document.getElementById("svsign-styles")) {
      const s = document.createElement("style"); s.id = "svsign-styles"; s.textContent = GLOBAL_CSS; document.head.appendChild(s);
      const f = document.createElement("link"); f.rel = "stylesheet"; f.id = "svsign-fonts";
      f.href = "https://fonts.googleapis.com/css2?family=Orbitron:wght@400;700;900&family=Inter:wght@400;500;600&display=swap";
      document.head.appendChild(f);
    }
  }, []);

  // saved key + name; start Maps loading
  useEffect(() => {
    let live = true;
    (async () => {
      const k = (await storage.get(KEY_STORE, false)) || "", n = (await storage.get(NAME_STORE, false)) || "";
      if (!live) return;
      setApiKey(k); if (n) setNameInput(n);
      loadMaps(k);
    })();
    return () => { live = false; };
  }, []);

  const saveKey = async (k) => {
    await storage.set(KEY_STORE, k, false); setApiKey(k);
    if (document.getElementById(SCRIPT_ID) && maps.status !== "ready") window.location.reload(); // a failed script can't be re-keyed in place
    else loadMaps(k);
  };
  const clearKey = async () => {
    await storage.remove(KEY_STORE, false); setApiKey("");
    if (document.getElementById(SCRIPT_ID)) window.location.reload(); else setMaps({ status: "nokey", error: "" });
  };

  const flash = useCallback((msg, color) => {
    setFeedback({ msg, color, id: Math.random() });
    clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), 1800);
  }, []);
  const setStopResult = useCallback((i, r) => {
    resultsRef.current = resultsRef.current.map((x, j) => (j === i ? r : x));
    setStopResults(resultsRef.current);
  }, []);

  // ── finish (reads only refs → no stale values) ──
  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    clearTimeout(advanceTimerRef.current);
    activeRef.current = null; setActiveSign(null); setRunning(false); setConfirmEnd(false);
    const { playerName: name, location: loc, scale: sc } = cfgRef.current;
    const t = Math.round((Date.now() - startRef.current) / 1000);
    const budget = sc.stops * 7;
    const timeBonus = t < budget ? Math.round((budget - t) * 8) : 0;
    const rawScore = scoreRef.current, total = rawScore + timeBonus;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const entry = { id, name, score: total, time: t, location: loc?.name || "?", scale: sc.label, date: new Date().toISOString() };
    const lbKey = `${sc.id}_${Math.round((loc?.lat || 0) * 10)}_${Math.round((loc?.lng || 0) * 10)}`;
    const detail = stopsRef.current.map((s, i) => ({ ...s, ...(resultsRef.current[i] || { status: "unplayed" }) }));
    setResults({ ...entry, timeBonus, rawScore, detail, lbKey });
    setRankInfo(null);
    setScreen("results");
    storage.set(`lb:${lbKey}:${id}`, JSON.stringify(entry), true)
      .then(() => loadBoard(lbKey))
      .then((rows) => setRankInfo({ rank: rows.findIndex((e) => e.id === id) + 1, of: rows.length }))
      .catch(() => {});
  }, []);

  const advance = useCallback(() => {
    if (finishedRef.current) return;
    if (idxRef.current >= stopsRef.current.length - 1) finish(); else setIdx((i) => i + 1);
  }, [finish]);
  const advanceRef = useRef(advance); advanceRef.current = advance;

  // ── score the current sign (idempotent: touch + click + key can all fire safely) ──
  const tap = useCallback(() => {
    const s = activeRef.current;
    if (!s || finishedRef.current) return;
    activeRef.current = null; setActiveSign(null);
    const tl = clamp((s.deadline - Date.now()) / SIGN_WINDOW, 0, 1);
    const earned = Math.round(250 * (0.4 + tl * 0.6));
    scoreRef.current += earned; setScoreDisplay(scoreRef.current);
    setStopResult(s.idx, { status: "hit", points: earned });
    flash(`+${earned}  ${s.stop.emoji || "📍"} ${s.stop.name}`, "#4ade80");
    try { navigator.vibrate?.(25); } catch { /* ignore */ }
    clearTimeout(advanceTimerRef.current);
    advanceTimerRef.current = setTimeout(() => advanceRef.current(), HIT_ADVANCE);
  }, [flash, setStopResult]);

  // ── per-stop lifecycle: sign window, miss, move on ──
  useEffect(() => {
    if (!running) return;
    const stop = stopsRef.current[idx];
    if (!stop) return;
    const sign = { stop, idx, deadline: Date.now() + SIGN_WINDOW };
    activeRef.current = sign; setActiveSign(sign);
    const missT = setTimeout(() => {
      if (activeRef.current !== sign) return;
      activeRef.current = null; setActiveSign(null);
      setStopResult(idx, { status: "miss" });
      flash(`❌ Missed — ${stop.name}`, "#f87171");
    }, SIGN_WINDOW);
    advanceTimerRef.current = setTimeout(() => advanceRef.current(), STOP_DWELL);
    return () => { clearTimeout(missT); clearTimeout(advanceTimerRef.current); if (activeRef.current === sign) activeRef.current = null; };
  }, [running, idx, flash, setStopResult]);

  // Street View reported this stop has no imagery → skip it, no penalty
  const onPanoStatus = useCallback((i, ok) => {
    if (ok || i !== idxRef.current || finishedRef.current) return;
    const cur = resultsRef.current[i];
    if (cur && cur.status !== "pending") return;
    activeRef.current = null; setActiveSign(null);
    setStopResult(i, { status: "skip" });
    clearTimeout(advanceTimerRef.current);
    advanceTimerRef.current = setTimeout(() => advanceRef.current(), SKIP_ADVANCE);
  }, [setStopResult]);

  // elapsed clock (wall-clock based, no drift)
  useEffect(() => {
    if (!running) return;
    const iv = setInterval(() => setElapsed((Date.now() - startRef.current) / 1000), 250);
    return () => clearInterval(iv);
  }, [running]);

  // keyboard: Space/Enter taps the sign (not while typing / on other controls); Esc closes leaderboard
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") { setLb(null); return; }
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code !== "Space" && e.code !== "Enter") return;
      const t = e.target;
      if (t instanceof HTMLElement) {
        if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
        if (t.closest("button,a,[role='button']") && !t.closest("[data-sign]")) return;
      }
      if (!activeRef.current) return;
      e.preventDefault();
      tap();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tap]);

  useEffect(() => () => { clearTimeout(advanceTimerRef.current); clearTimeout(feedbackTimerRef.current); clearTimeout(endTimerRef.current); }, []);

  const startGame = useCallback(() => {
    const n = stopsRef.current.length;
    resultsRef.current = Array.from({ length: n }, () => ({ status: "pending" }));
    setStopResults(resultsRef.current);
    scoreRef.current = 0; setScoreDisplay(0); setElapsed(0); setIdx(0); idxRef.current = 0;
    setFeedback(null); setResults(null); setConfirmEnd(false);
    finishedRef.current = false; startRef.current = Date.now();
    setScreen("game"); setRunning(true);
  }, []);

  const onEndPress = () => {
    if (!confirmEnd) { setConfirmEnd(true); clearTimeout(endTimerRef.current); endTimerRef.current = setTimeout(() => setConfirmEnd(false), 3000); return; }
    finish();
  };

  // ── search for a location by text ──
  const doSearch = async (e) => {
    e?.preventDefault();
    const q = searchText.trim();
    if (!q || !mapsReady) return;
    setSearching(true); setSearchErr("");
    try {
      const p = await findPlace(q);
      if (!p) setSearchErr(`Couldn't find “${q}”. Try a city name or a fuller address.`);
      else { setLocation(p); setBuildErr(""); }
    } catch (err) { setSearchErr(friendlyPlacesError(err)); }
    setSearching(false);
  };

  // ── build the route ──
  const buildRoute = async () => {
    if (!location || !mapsReady || !cats.length || building) return;
    setBuilding(true); setBuildErr("");
    try {
      const centers = searchCenters({ lat: location.lat, lng: location.lng }, scale.radiusM);
      const jobs = cats.flatMap((cat) => centers.map((c) => nearby(c.center, c.radius, cat).then((r) => r.map((p) => ({ ...p, type: cat.type, emoji: cat.label.split(" ")[0], label: cat.label })))));
      const settled = await Promise.allSettled(jobs);
      const failed = settled.filter((s) => s.status === "rejected");
      if (failed.length === settled.length) throw failed[0].reason;
      const seen = new Set(), pool = [];
      const perCat = new Map();
      settled.forEach((s) => { if (s.status === "fulfilled") s.value.forEach((p) => { const k = `${p.name}|${p.lat.toFixed(4)}|${p.lng.toFixed(4)}`; if (!seen.has(k)) { seen.add(k); (perCat.get(p.type) || perCat.set(p.type, []).get(p.type)).push(p); } }); });
      perCat.forEach((list) => shuffle(list).slice(0, 4).forEach((p) => pool.push(p)));
      if (pool.length < 2) { setBuildErr("Not enough places found there. Try a bigger scale or add more categories."); setBuilding(false); return; }
      const chosen = shuffle(pool).slice(0, scale.stops);
      chosen.sort((a, b) => Math.atan2(a.lat - location.lat, a.lng - location.lng) - Math.atan2(b.lat - location.lat, b.lng - location.lng));
      stopsRef.current = chosen; setStops(chosen);
      setBuilding(false); setShowZoom(true);
    } catch (e) { setBuildErr(friendlyPlacesError(e)); setBuilding(false); }
  };

  const goSetup = (e) => {
    e?.preventDefault();
    const n = nameInput.trim().slice(0, 20) || "Player";
    setPlayerName(n); storage.set(NAME_STORE, n, false); setScreen("setup");
  };
  const openLB = (lbKey, title, myId) => setLb({ lbKey, title, myId });
  const currentLbKey = () => `${scale.id}_${Math.round((location?.lat || 0) * 10)}_${Math.round((location?.lng || 0) * 10)}`;
  const toggleCat = (c) => setCats((cs) => (cs.some((x) => x.id === c.id) ? cs.filter((x) => x.id !== c.id) : [...cs, c]));
  const stars60 = useMemo(() => Array.from({ length: 60 }, (_, i) => ({ l: (i * 37.7) % 100, t: (i * 53.3) % 100, s: 1 + (i % 3), d: 1.5 + (i % 7) * 0.4, o: (i % 9) * 0.3 })), []);

  const lbModal = lb && <Leaderboard {...lb} onClose={() => setLb(null)} />;
  const zoomModal = showZoom && location && <PlanetaryZoom lat={location.lat} lng={location.lng} onDone={() => { setShowZoom(false); startGame(); }} />;

  // ── SPLASH ──
  if (screen === "splash") return (
    <main className="page" style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 24, position: "relative", overflow: "hidden" }}>
      <div aria-hidden="true" style={{ position: "absolute", inset: 0, background: "radial-gradient(ellipse at 50% 35%, #081828 0%, #020508 70%)" }}>
        {stars60.map((s, i) => <span key={i} style={{ position: "absolute", left: `${s.l}%`, top: `${s.t}%`, width: s.s, height: s.s, borderRadius: "50%", background: "#9fe", animation: `twinkle ${s.d}s ease-in-out ${s.o}s infinite alternate` }} />)}
      </div>
      <form onSubmit={goSetup} style={{ position: "relative", textAlign: "center", maxWidth: 420, width: "100%" }}>
        <div style={{ fontSize: 56 }} aria-hidden="true">🛰️</div>
        <h1 style={{ fontFamily: "'Orbitron',monospace", fontSize: 28, letterSpacing: 4, color: "#00f5ff", textShadow: "0 0 30px #00f5ff88", margin: "8px 0" }}>STREET VIEW<br />SIGN TAP</h1>
        <p style={{ color: "#8aa0b8", fontSize: 14, lineHeight: 1.5 }}>Drop into real streets. When a sign pops up, tap it fast — the quicker you are, the more you score.</p>
        <label htmlFor="pname" className="sr-only">Your name</label>
        <input id="pname" className="input" placeholder="Your name" maxLength={20} value={nameInput} onChange={(e) => setNameInput(e.target.value)} autoComplete="nickname" style={{ textAlign: "center", marginBottom: 14 }} />
        <button type="submit" className="btn primary" style={{ width: "100%", fontSize: 15 }}>START ▸</button>
      </form>
    </main>
  );

  // ── SETUP ──
  if (screen === "setup") {
    const canBuild = !!location && mapsReady && cats.length > 0 && !building;
    return (
      <main className="page">
        <div className="wrap">
          <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 18, flexWrap: "wrap" }}>
            <div>
              <h1 style={{ fontFamily: "'Orbitron',monospace", fontSize: 20, letterSpacing: 3, color: "#00f5ff", margin: 0 }}>MISSION SETUP</h1>
              <div style={{ fontSize: 12, color: "#6b7f95" }}>Pilot: {playerName}</div>
            </div>
            <div className="row">
              <button className="btn ghost" onClick={() => openLB(currentLbKey(), `${scale.label} · ${location?.name || "no location yet"}`)}>🏆 LEADERBOARD</button>
              <button className="btn ghost" onClick={() => setScreen("splash")}>◂ NAME</button>
            </div>
          </header>
          <div className="setup-layout">
            <div>
              <KeyPanel apiKey={apiKey} mapsState={mapsState} onSave={saveKey} onClear={clearKey} />
              <section className="card" aria-labelledby="loc-h">
                <h2 className="h" id="loc-h">1 · WHERE IN THE WORLD?</h2>
                <div className="row" style={{ marginBottom: 14 }} role="group" aria-label="Famous cities">
                  {FAMOUS_CITIES.map((c) => (
                    <button key={c.name} className="pill" aria-pressed={location?.name === c.name} onClick={() => { setLocation(c); setBuildErr(""); }}>{c.name}</button>
                  ))}
                </div>
                <form onSubmit={doSearch} style={{ display: "flex", gap: 8 }}>
                  <label htmlFor="locq" className="sr-only">Search any address, city or landmark</label>
                  <input id="locq" className="input" placeholder="Any address, city, or landmark…" value={searchText} onChange={(e) => setSearchText(e.target.value)} disabled={!mapsReady} />
                  <button type="submit" className="btn" disabled={!mapsReady || searching || !searchText.trim()}>{searching ? "…" : "GO"}</button>
                </form>
                {searchErr && <p role="alert" style={{ color: "#f87171", fontSize: 12, margin: "8px 0 0" }}>{searchErr}</p>}
                <p style={{ fontSize: 12.5, margin: "12px 0 0", color: location ? "#4ade80" : "#6b7f95" }} aria-live="polite">{location ? `📍 ${location.name}` : "Pick a city above or search for a place."}</p>
              </section>
            </div>
            <div>
              <section className="card" aria-labelledby="scale-h">
                <h2 className="h" id="scale-h">2 · HOW BIG?</h2>
                <div className="row" role="radiogroup" aria-label="Area size" style={{ flexWrap: "nowrap" }}>
                  {SCALES.map((s) => (
                    <button key={s.id} role="radio" aria-checked={scale.id === s.id} className="scale-btn" onClick={() => setScale(s)}>
                      <div style={{ fontSize: 20 }} aria-hidden="true">{s.emoji}</div>
                      <div style={{ fontWeight: 600, marginTop: 2 }}>{s.label}</div>
                      <div style={{ fontSize: 10, opacity: .7 }}>{s.stops} stops</div>
                    </button>
                  ))}
                </div>
              </section>
              <section className="card" aria-labelledby="cat-h">
                <h2 className="h" id="cat-h">3 · WHAT TO FIND?</h2>
                <div className="row" role="group" aria-label="Place categories">
                  {POI_CATS.map((c) => <button key={c.id} className="chip" aria-pressed={cats.some((x) => x.id === c.id)} onClick={() => toggleCat(c)}>{c.label}</button>)}
                </div>
                {!cats.length && <p role="alert" style={{ color: "#facc15", fontSize: 12, marginBottom: 0 }}>Pick at least one category.</p>}
              </section>
              {buildErr && <p role="alert" style={{ color: "#f87171", fontSize: 13, lineHeight: 1.5 }}>{buildErr}</p>}
              <button className="btn primary" style={{ width: "100%", fontSize: 15, padding: 16 }} disabled={!canBuild} onClick={buildRoute}>
                {building ? "BUILDING ROUTE…" : "LAUNCH ▸"}
              </button>
              {!mapsReady && <p style={{ fontSize: 12, color: "#8aa0b8", textAlign: "center" }}>{mapsState.status === "nokey" ? "Add your Google Maps key to start." : mapsState.status === "error" ? "Fix the key problem above to start." : "Connecting to Google Maps…"}</p>}
            </div>
          </div>
        </div>
        {zoomModal}{lbModal}
      </main>
    );
  }

  // ── GAME ──
  if (screen === "game") {
    const cur = stops[idx];
    return (
      <div className="page game-layout">
        <header className="game-hud">
          <div style={{ fontFamily: "'Orbitron',monospace", fontSize: 11, color: "#6b7f95", whiteSpace: "nowrap" }}>STOP <b style={{ color: "#00f5ff" }}>{idx + 1}/{stops.length}</b></div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cur?.emoji} {cur?.name}</div>
            <div style={{ fontSize: 11, color: "#6b7f95", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cur?.vicinity}<span className="kbd-hint"> · SPACE / ENTER to tap</span></div>
          </div>
          <div style={{ fontFamily: "'Orbitron',monospace", textAlign: "right", whiteSpace: "nowrap" }}>
            <div style={{ fontSize: 16, fontWeight: 900, color: "#4ade80" }} data-testid="score" aria-label={`Score ${scoreDisplay}`}>{scoreDisplay}</div>
            <div style={{ fontSize: 10, color: "#6b7f95" }}>{fmt(elapsed)}</div>
          </div>
          <button className="btn ghost" onClick={onEndPress} style={{ padding: "6px 12px", fontSize: 11, borderColor: confirmEnd ? "#f87171" : undefined, color: confirmEnd ? "#f87171" : undefined }} aria-label={confirmEnd ? "Press again to confirm ending the game" : "End game early"}>{confirmEnd ? "SURE?" : "END"}</button>
        </header>
        <div className="game-sv">
          {cur && <StreetViewPane stop={cur} idx={idx} onStatus={onPanoStatus} />}
          {activeSign && <SignOverlay sign={activeSign} onTap={tap} />}
          {feedback && <div key={feedback.id} role="status" style={{ position: "absolute", left: "50%", top: "18%", zIndex: 6, padding: "8px 16px", borderRadius: 999, background: "#000c", border: `1px solid ${feedback.color}`, color: feedback.color, fontFamily: "'Orbitron',monospace", fontWeight: 700, fontSize: 14, whiteSpace: "nowrap", maxWidth: "94%", overflow: "hidden", textOverflow: "ellipsis", animation: "scoreFloat 1.8s ease forwards", pointerEvents: "none" }}>{feedback.msg}</div>}
        </div>
        <div className="game-bottom">
          <div className="game-map"><MiniMap stops={stops} currentIdx={idx} /></div>
          <ol className="game-stops" aria-label="Route stops" style={{ listStyle: "none", margin: 0 }}>
            {stops.map((s, i) => {
              const r = stopResults[i]?.status;
              return (
                <li key={i} aria-current={i === idx ? "step" : undefined} style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 6px", borderRadius: 6, background: i === idx ? "#00f5ff14" : "transparent", fontSize: 12, opacity: i > idx ? 0.55 : 1 }}>
                  <span aria-hidden="true">{s.emoji}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{i + 1}. {s.name}</span>
                    {s.rating && <span style={{ color: "#facc15", fontSize: 10 }} aria-label={`Rated ${s.rating} of 5`}>{stars(s.rating)}</span>}
                  </span>
                  <span style={{ fontFamily: "'Orbitron',monospace", fontSize: 11, color: r === "hit" ? "#4ade80" : r === "miss" ? "#f87171" : "#6b7f95" }}>
                    {r === "hit" ? `+${stopResults[i].points}` : r === "miss" ? "✗" : r === "skip" ? "skip" : i === idx ? "▸" : ""}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
        {lbModal}
      </div>
    );
  }

  // ── RESULTS ──
  const R = results;
  const hits = R ? R.detail.filter((d) => d.status === "hit").length : 0;
  const playable = R ? R.detail.filter((d) => d.status !== "skip").length : 0;
  return (
    <main className="page">
      <div className="wrap" style={{ maxWidth: 640 }}>
        <h1 style={{ fontFamily: "'Orbitron',monospace", fontSize: 22, letterSpacing: 3, color: "#00f5ff", textAlign: "center" }}>MISSION COMPLETE</h1>
        {R && <>
          <div className="card" style={{ textAlign: "center" }}>
            <div style={{ fontFamily: "'Orbitron',monospace", fontSize: 48, fontWeight: 900, color: "#4ade80" }} data-testid="final-score">{R.score}</div>
            <div style={{ color: "#8aa0b8", fontSize: 13 }}>{R.name} · {R.scale} · {R.location}</div>
            <div className="row" style={{ justifyContent: "center", marginTop: 14, gap: 18 }}>
              <Stat label="SIGNS HIT" v={`${hits}/${playable}`} />
              <Stat label="TIME" v={fmt(R.time)} />
              <Stat label="SIGN PTS" v={R.rawScore} />
              <Stat label="SPEED BONUS" v={`+${R.timeBonus}`} />
              {rankInfo && rankInfo.rank > 0 && <Stat label="RANK" v={`#${rankInfo.rank}/${rankInfo.of}`} />}
            </div>
          </div>
          <section className="card" aria-labelledby="sum-h">
            <h2 className="h" id="sum-h">STOP BY STOP</h2>
            <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {R.detail.map((d, i) => (
                <li key={i} style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: i ? "1px solid #14233a" : "none", fontSize: 13, alignItems: "center" }}>
                  <span aria-hidden="true">{d.emoji}</span>
                  <span style={{ flex: 1, minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.name}</span><span style={{ fontSize: 11, color: "#6b7f95" }}>{d.vicinity}</span></span>
                  <span style={{ fontFamily: "'Orbitron',monospace", fontSize: 12, color: d.status === "hit" ? "#4ade80" : d.status === "miss" ? "#f87171" : "#6b7f95" }}>
                    {d.status === "hit" ? `+${d.points}` : d.status === "miss" ? "missed" : d.status === "skip" ? "no Street View" : "not reached"}
                  </span>
                </li>
              ))}
            </ol>
          </section>
          <div className="row" style={{ justifyContent: "center" }}>
            <button className="btn primary" onClick={buildRoute} disabled={building || !mapsReady}>{building ? "BUILDING…" : "▸ PLAY AGAIN HERE"}</button>
            <button className="btn" onClick={() => setScreen("setup")}>NEW SETUP</button>
            <button className="btn ghost" onClick={() => openLB(R.lbKey, `${R.scale} · ${R.location}`, R.id)}>🏆 LEADERBOARD</button>
          </div>
          {buildErr && <p role="alert" style={{ color: "#f87171", textAlign: "center", fontSize: 13 }}>{buildErr}</p>}
        </>}
      </div>
      {zoomModal}{lbModal}
    </main>
  );
}
function Stat({ label, v }) {
  return <div style={{ textAlign: "center" }}><div style={{ fontFamily: "'Orbitron',monospace", fontSize: 16, fontWeight: 700 }}>{v}</div><div style={{ fontSize: 9, letterSpacing: 2, color: "#6b7f95" }}>{label}</div></div>;
}
