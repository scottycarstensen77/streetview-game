// Fake google.maps for headless testing (no API key needed).
(() => {
  const box = (div, label, bg) => { div.style.background = bg; div.style.position = div.style.position || "relative"; div.innerHTML = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;font:12px monospace;text-align:center;padding:8px;opacity:.85">${label}</div>`; return div; };
  const ll = (lat, lng) => ({ lat: () => lat, lng: () => lng });
  class Map { constructor(d, o) { this.d = d; this.o = o; this.zoom = o.zoom; box(d, "[stub Map] zoom " + o.zoom, o.mapTypeId === "satellite" ? "linear-gradient(#0a2a4a,#16486e)" : "linear-gradient(135deg,#0d1117,#1e3a5f)"); window.__mapCount = (window.__mapCount || 0) + 1; }
    setZoom(z) { this.zoom = z; this.d.firstChild.textContent = "[stub Map] zoom " + z; } fitBounds() {} panTo() {} setCenter() {} }
  class LatLngBounds { extend() { return this; } }
  class Marker { constructor(o) { this.o = o; } setMap() {} setPosition(p) { this.pos = p; window.__carPos = p; } }
  class Polyline { constructor() {} setMap() {} }
  class StreetViewPanorama { constructor(d) { this.d = d; this.vis = false; } setPano(p) { this.pano = p; } setPov(p) { this.pov = p; }
    setVisible(v) { box(this.d, "[stub Street View] " + this.pano + " heading " + Math.round(this.pov?.heading || 0), "linear-gradient(180deg,#3a5f8a 0%,#6d8aa5 55%,#4b4b4b 56%,#2b2b2b 100%)"); } }
  class StreetViewService { getPanorama(req, cb) {
    setTimeout(() => {
      const noSV = (window.__noSVLats || []).some((l) => Math.abs(l - req.location.lat) < 1e-6);
      if (noSV) cb(null, "ZERO_RESULTS");
      else cb({ location: { pano: "pano_" + req.location.lat.toFixed(4), latLng: ll(req.location.lat + 0.0003, req.location.lng - 0.0002) } }, "OK");
    }, 120);
  } }
  const Place = {
    async searchNearby(req) {
      window.__nearbyCalls = (window.__nearbyCalls || 0) + 1;
      window.__nearbyReqs = (window.__nearbyReqs || []).concat([{ r: req.locationRestriction.radius, t: req.includedTypes[0] }]);
      if (window.__stubEmpty) return { places: [] };
      if (window.__stubDenied) throw new Error("Places API (New) has not been used in project 123 before or it is disabled. PERMISSION_DENIED");
      const t = req.includedTypes[0], c = req.locationRestriction.center;
      return { places: Array.from({ length: 6 }, (_, i) => {
        const lat = +(c.lat + 0.001 * (i + 1) * (i % 2 ? 1 : -1)).toFixed(6), lng = +(c.lng + 0.0012 * (i + 1) * (i % 3 ? 1 : -1)).toFixed(6);
        return { displayName: `${t.replace(/_/g, " ")} #${i + 1}`, location: ll(lat, lng), formattedAddress: `${10 + i} Test St`, rating: 3 + (i % 3) * 0.7 };
      }) };
    },
    async searchByText(req) { return { places: req.textQuery.includes("nowhere") ? [] : [{ displayName: req.textQuery, formattedAddress: req.textQuery + " (stub)", location: ll(48.8584, 2.2945) }] }; },
  };
  window.google = { maps: {
    importLibrary: async () => ({}), Map, LatLngBounds, Marker, Polyline, StreetViewPanorama, StreetViewService,
    StreetViewSource: { OUTDOOR: "outdoor" }, SymbolPath: { CIRCLE: 0, FORWARD_CLOSED_ARROW: 1 }, places: { Place },
  } };
})();
