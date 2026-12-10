/**
 * Dynamic Event Details Page \u2014 loads published events from API only.
 */
document.addEventListener('DOMContentLoaded', () => {
 initEventDetailsPage();
 setupEventDescriptionToggle();
 setupViewTicketLinks();
});

let currentSelectedPrice = 0;
let currentSelectedTicketType = "General Admission";
let currentSelectedOfferId = "";
let currentSelectedPaymentQr = "";
let currentSelectedQty = 1;
let currentTicketPurchase = { mode: "single", per_person_limit: 1 };
let currentEventData = null;
let startingTicketPrice = 0;
let galleryImages = [];
let galleryIndex = 0;
let galleryLightboxBound = false;
let hasIssuedTicket = false;
// Members booking link (?access=KEY) unlocks members-only ticket offers.
const membersAccessKey = (new URLSearchParams(window.location.search).get("access") || "").trim().slice(0, 64);

function setupViewTicketLinks() {
 const ordersHref = ordersPageHref();
 document.querySelectorAll(".post-purchase-actions [data-action='view-ticket']").forEach((el) => {
 el.setAttribute("href", ordersHref);
 });
 if (document.documentElement.dataset.viewTicketBound === "1") return;
 document.documentElement.dataset.viewTicketBound = "1";
 document.addEventListener("click", (event) => {
 const link = event.target && event.target.closest
 ? event.target.closest("[data-action='view-ticket']")
 : null;
 if (!link) return;
 event.preventDefault();
 window.location.href = ordersPageHref();
 });
}

function setupEventDescriptionToggle() {
 const descEl = document.getElementById("eventDescription");
 const btn = document.getElementById("eventDescToggle");
 if (!descEl || !btn) return;

 descEl.classList.add("is-collapsed");
 const measure = () => {
 const collapsed = descEl.classList.contains("is-collapsed");
 if (!collapsed) {
 btn.hidden = false;
 btn.textContent = "Read less";
 return;
 }
 const overflowing = descEl.scrollHeight > descEl.clientHeight + 4;
 btn.hidden = !overflowing;
 btn.textContent = "Read more";
 };

 window.requestAnimationFrame(measure);

 if (btn.dataset.bound === "1") return;
 btn.dataset.bound = "1";
 btn.addEventListener("click", () => {
 const nowCollapsed = descEl.classList.toggle("is-collapsed");
 btn.textContent = nowCollapsed ? "Read more" : "Read less";
 if (nowCollapsed) window.requestAnimationFrame(measure);
 });
 window.addEventListener("resize", () => {
 if (descEl.classList.contains("is-collapsed")) window.requestAnimationFrame(measure);
 });
}

async function readyAuthSession() {
 if (window.JodAuth && typeof window.JodAuth.ensureSession === "function") {
 try {
 await window.JodAuth.ensureSession();
 } catch (_) {}
 } else if (window.JodAuth && typeof window.JodAuth.validateSession === "function") {
 try {
 await window.JodAuth.validateSession();
 } catch (_) {}
 }
}

function eventLookupKey() {
 const params = new URLSearchParams(window.location.search);
 const id = (params.get("id") || "").trim();
 if (id) return id;
 const parts = String(window.location.pathname || "").replace(/\/+$/, "").split("/").filter(Boolean);
 if (!parts.length) return "";
 if ((parts[0] === "event-details" || parts[0] === "e") && parts[1]) {
 return decodeURIComponent(parts[1]);
 }
 if (parts.length === 1 && parts[0] !== "event-details") {
 return decodeURIComponent(parts[0]);
 }
 return "";
}

function syncPrettyEventUrl(event) {
 if (!event || !window.history || typeof window.history.replaceState !== "function") return;
 if (!(window.JodUrls && typeof window.JodUrls.eventHref === "function")) return;
 const nextPath = window.JodUrls.eventHref(event, { access: membersAccessKey });
 if (!nextPath) return;
 const current = window.location.pathname + window.location.search;
 if (current === nextPath) return;
 try {
 window.history.replaceState(null, "", nextPath);
 } catch (_) {}
}

async function initEventDetailsPage() {
 const lookupKey = eventLookupKey();
 const EP = window.JodEventsPublic;

 showLoadingState();

 if (!lookupKey) {
 showUnavailableState("This event is currently unavailable.", "No event was selected.");
 return;
 }

 if (!EP) {
 showUnavailableState("Unable to load event details.", "Please refresh the page and try again.");
 return;
 }

 await loadEventFromBackend(lookupKey);
 const canonicalId = (currentEventData && currentEventData.id) || lookupKey;
 await applyBookingCtaState(canonicalId);
 document.addEventListener("visibilitychange", () => {
 if (document.visibilityState === "visible") {
 applyBookingCtaState((currentEventData && currentEventData.id) || lookupKey);
 }
 });
}

function showLoadingState() {
 const main = document.getElementById('mainContent');
 const loading = document.getElementById('eventLoadingState');
 const unavailable = document.getElementById('eventUnavailableState');
 if (main) main.style.display = 'none';
 if (unavailable) unavailable.style.display = 'none';
 if (loading) loading.style.display = 'block';
}

function showUnavailableState(title, message) {
 const main = document.getElementById('mainContent');
 const loading = document.getElementById('eventLoadingState');
 const unavailable = document.getElementById('eventUnavailableState');
 const titleEl = document.getElementById('unavailableTitle');
 const msgEl = document.getElementById('unavailableMessage');
 if (loading) loading.style.display = 'none';
 if (main) main.style.display = 'none';
 if (unavailable) unavailable.style.display = 'block';
 if (titleEl) titleEl.textContent = title || 'This event is currently unavailable.';
 if (msgEl) msgEl.textContent = message || 'The event may be unpublished or no longer available.';
 document.title = 'Event Unavailable \u2014 JOD Events';
}

function showEventContent() {
 const main = document.getElementById('mainContent');
 const loading = document.getElementById('eventLoadingState');
 const unavailable = document.getElementById('eventUnavailableState');
 if (loading) loading.style.display = 'none';
 if (unavailable) unavailable.style.display = 'none';
 if (main) main.style.display = '';
}

async function loadEventFromBackend(eventId) {
 const EP = window.JodEventsPublic;
 try {
 const data = await EP.fetchPublishedEventById(eventId, membersAccessKey);
 currentEventData = data;
 renderEventDOM(data);
 syncPrettyEventUrl(data);
 showEventContent();
 await loadRecommendedEvents((data && data.id) || eventId);
 EP.startCountdownTicker();
 } catch (err) {
 console.warn('Event details load failed:', err);
 showUnavailableState(
 err.code === 'UNAVAILABLE' ? 'This event is currently unavailable.' : 'Unable to load event details.',
 err.message || 'Please try again later.'
 );
 }
}

async function loadRecommendedEvents(currentId) {
 const EP = window.JodEventsPublic;
 const grid = document.getElementById('recommendedGrid');
 const block = document.getElementById('recommendedBlock');
 if (!grid) return;
 grid.innerHTML = '';
 if (!EP) {
 if (block) block.style.display = 'none';
 return;
 }

 try {
 const events = await EP.fetchPublishedEvents({ limit: 8 });
 const others = events.filter(e => String(e.id) !== String(currentId)).slice(0, 4);
 if (!others.length) {
 if (block) block.style.display = 'none';
 return;
 }
 grid.innerHTML = others.map(ev => {
 const url = EP.eventDetailsUrl(ev);
 const img = EP.escapeHtml(EP.resolveImage(ev.image_url));
 const title = EP.escapeHtml(ev.title || 'Event');
 const venue = EP.escapeHtml(ev.venue || ev.location || '');
 const dateStr = EP.formatDateIST ? EP.escapeHtml(EP.formatDateIST(ev.start_date) || '') : '';
 const meta = [dateStr, venue].filter(Boolean).join(' \u00b7 ');
 const heart = EP.wishlistHeartButton ? EP.wishlistHeartButton(ev.id) : '';
 return `
 <a href="${url}" class="rec-card">
 <div class="rec-card-media">
 <img src="${img}" alt="${title}" loading="lazy" onerror="this.src='${EP.PLACEHOLDER_IMAGE}'" />
 ${heart}
 </div>
 <div class="rec-card-body">
 <h3 class="rec-card-title">${title}</h3>
 <p class="rec-card-meta">${meta}</p>
 </div>
 </a>
 `;
 }).join('');
 if (block) block.style.display = '';
 if (window.JodWishlist && typeof window.JodWishlist.refreshButtons === 'function') {
 window.JodWishlist.refreshButtons(grid);
 }
 } catch (_) {
 grid.innerHTML = '';
 if (block) block.style.display = 'none';
 }
}

function getCategoryThemeConfig(category) {
 const cat = (category || '').trim();
 const themes = {
 Sports: {
 themeClass: 'category-theme-festival',
 heroBadge: '\ud83c\udfc5 Sports Event',
 performersTitle: 'Athletes & Headliners',
 highlightsTitle: 'Sponsors',
 icon: '\ud83c\udfc5'
 },
 Conferences: {
 themeClass: 'category-theme-corporate',
 heroBadge: '\ud83d\udcbc Conference',
 performersTitle: 'Speakers',
 highlightsTitle: 'Sponsors',
 icon: '\ud83d\udcbc'
 },
 Performances: {
 themeClass: 'category-theme-comedy',
 heroBadge: '\ud83c\udfad Performance',
 performersTitle: 'Artists',
 highlightsTitle: 'Sponsors',
 icon: '\ud83c\udfad'
 },
 Experiences: {
 themeClass: 'category-theme-workshop',
 heroBadge: '\u2728 Experience',
 performersTitle: 'Hosts',
 highlightsTitle: 'Sponsors',
 icon: '\u2728'
 },
 Expositions: {
 themeClass: 'category-theme-launch',
 heroBadge: '\ud83c\udfdb\ufe0f Exposition',
 performersTitle: 'Exhibitors & Speakers',
 highlightsTitle: 'Sponsors',
 icon: '\ud83c\udfdb\ufe0f'
 },
 Parties: {
 themeClass: 'category-theme-wedding',
 heroBadge: '\ud83c\udf89 Party',
 performersTitle: 'Artists',
 highlightsTitle: 'Sponsors',
 icon: '\ud83c\udf89'
 },
 Workshops: {
 themeClass: 'category-theme-workshop',
 heroBadge: '\ud83d\udee0\ufe0f Workshop',
 performersTitle: 'Instructors',
 highlightsTitle: 'Sponsors',
 icon: '\ud83d\udee0\ufe0f'
 }
 };
 return themes[cat] || {
 themeClass: 'category-theme-comedy',
 heroBadge: cat || 'Event',
 performersTitle: 'Artists & Speakers',
 highlightsTitle: 'Sponsors',
 icon: '\ud83c\udf9f\ufe0f'
 };
}

function googleMapsVenueUrl(event) {
 if (!event) return '';
 const lat = Number(event.latitude);
 const lon = Number(event.longitude);
 if (Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0)) {
 return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lon}`)}`;
 }
 const query = [event.venue, event.location, event.address]
 .map((part) => String(part || '').trim())
 .filter((part, index, list) => part && list.findIndex((item) => item.toLowerCase() === part.toLowerCase()) === index)
 .join(', ');
 if (!query) return '';
 return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

let publicVenueMap = null;
let publicVenueMarker = null;

function renderPublicVenueMap(event) {
 const wrap = document.getElementById('publicVenueMapWrap');
 const mapEl = document.getElementById('publicVenueMap');
 const dirEl = document.getElementById('publicVenueDirections');
 if (!wrap || !mapEl) return;
 const format = String(event && event.event_format || '').toLowerCase();
 const isOnline = format === 'online' || format === 'virtual';
 const lat = Number(event && event.latitude);
 const lon = Number(event && event.longitude);
 const mapsUrl = googleMapsVenueUrl(event);
 if (dirEl) {
  if (mapsUrl && !isOnline) {
   dirEl.href = mapsUrl;
   dirEl.hidden = false;
  } else {
   dirEl.removeAttribute('href');
   dirEl.hidden = true;
  }
 }
 if (isOnline || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) {
  wrap.hidden = true;
  return;
 }
 wrap.hidden = false;
 if (!window.JodGoogleMaps || typeof window.JodGoogleMaps.load !== 'function') return;
 window.JodGoogleMaps.load('places').then(() => {
  const gmaps = window.google && window.google.maps;
  if (!gmaps) return;
  const position = { lat: lat, lng: lon };
  if (!publicVenueMap) {
   publicVenueMap = new gmaps.Map(mapEl, {
    center: position,
    zoom: 16,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
    clickableIcons: false,
    gestureHandling: 'cooperative',
   });
  } else {
   publicVenueMap.setCenter(position);
   publicVenueMap.setZoom(16);
  }
  if (!publicVenueMarker) {
   publicVenueMarker = new gmaps.Marker({ map: publicVenueMap, position: position, title: event.venue || event.location || 'Venue' });
  } else {
   publicVenueMarker.setPosition(position);
  }
  gmaps.event.trigger(publicVenueMap, 'resize');
  publicVenueMap.setCenter(position);
 }).catch(() => {
  wrap.hidden = true;
 });
}

function bindVenueMapsLink(event) {
 const venueLink = document.getElementById('infoVenueLink');
 if (!venueLink) return;
 const mapsUrl = googleMapsVenueUrl(event);
 const format = String(event && event.event_format || '').toLowerCase();
 const isOnline = format === 'online' || format === 'virtual';
 if (mapsUrl && !isOnline) {
 venueLink.href = mapsUrl;
 venueLink.target = '_blank';
 venueLink.rel = 'noopener noreferrer';
 venueLink.classList.remove('is-disabled');
 venueLink.setAttribute('title', 'Open venue in Google Maps');
 venueLink.setAttribute('aria-disabled', 'false');
 venueLink.onclick = null;
 } else {
 venueLink.href = '#';
 venueLink.removeAttribute('target');
 venueLink.classList.add('is-disabled');
 venueLink.removeAttribute('title');
 venueLink.setAttribute('aria-disabled', 'true');
 venueLink.onclick = (evt) => evt.preventDefault();
 }
}

function renderEventDOM(event) {
 if (!event) return;
 const EP = window.JodEventsPublic;
 const themeConfig = getCategoryThemeConfig(event.category);

 document.body.classList.remove('category-theme-comedy', 'category-theme-corporate', 'category-theme-launch', 'category-theme-wedding', 'category-theme-festival', 'category-theme-workshop');
 document.body.classList.add('sub-page', 'event-details-page', themeConfig.themeClass);

 document.title = `${event.title || 'Event Details'} \u2014 JOD Events`;

 const perfTitleEl = document.getElementById('performersTitle');
 if (perfTitleEl) {
 const customTitle = String(event.performers_title || '').trim();
 perfTitleEl.textContent = customTitle || themeConfig.performersTitle;
 }

 const titleEl = document.getElementById('eventTitle');
 if (titleEl) titleEl.textContent = event.title || 'Event';

 const venueEl = document.getElementById('headerVenue');
 if (venueEl) venueEl.textContent = event.venue || event.location || 'Event Venue';

 const heroFb = (window.JodConfig && window.JodConfig.assetUrl)
 ? window.JodConfig.assetUrl('images/hero-event.jpg')
 : 'https://assets.jodevents.com/images/hero-event.jpg';

 const imgEl = document.getElementById('eventImage');
 if (imgEl) {
 imgEl.src = EP ? EP.resolveImage(event.image_url) : (event.image_url ? (window.JodConfig && window.JodConfig.safeMediaUrl ? window.JodConfig.safeMediaUrl(event.image_url) : event.image_url) : heroFb);
 imgEl.alt = event.title || 'Event Banner';
 }

 const wishBtn = document.getElementById('btnWishlist');
 if (wishBtn && event.id) {
 wishBtn.setAttribute('data-wishlist-event', String(event.id));
 if (window.JodWishlist && typeof window.JodWishlist.refreshButtons === 'function') {
 window.JodWishlist.refreshButtons();
 }
 }

 const formatTagEl = document.getElementById('eventFormatTag');
 if (formatTagEl) formatTagEl.textContent = event.event_format || 'In-person';

 const catTagEl = document.getElementById('eventCategoryTag');
 if (catTagEl) {
 const cat = (event.category || '').trim();
 catTagEl.textContent = cat || 'Sport';
 catTagEl.style.display = cat ? '' : 'none';
 }

 const descEl = document.getElementById('eventDescription');
 if (descEl) {
 const raw = String(event.description || '').trim();
 const fallback = 'Event details will be shared by the host.';
 const editor = window.JodDescEditor;
 if (!raw) {
 descEl.textContent = fallback;
 descEl.classList.remove('is-rich');
 } else if (editor && typeof editor.looksLikeHtml === 'function' && editor.looksLikeHtml(raw)) {
 // Re-sanitize on the public page so older host HTML still wraps cleanly on mobile.
 const cleaned = editor.sanitize(raw)
 .replace(/\u00a0/g, ' ')
 .replace(/&nbsp;/gi, ' ');
 descEl.innerHTML = cleaned;
 descEl.classList.add('is-rich');
 } else {
 descEl.textContent = raw;
 descEl.classList.remove('is-rich');
 }
 }
 setupEventDescriptionToggle();

 const scheduleEl = document.getElementById('infoSchedule');
 if (scheduleEl && EP) {
 scheduleEl.textContent = EP.formatDateTimeIST(event.start_date);
 }

 const durationEl = document.getElementById('infoDuration');
 if (durationEl) {
 const durationText = String(event.duration || '').trim();
 durationEl.textContent = durationText || '\u2014';
 }

 const infoVenueEl = document.getElementById('infoVenue');
 const venueLabel = String(event.venue || event.location || '').trim();
 if (infoVenueEl) infoVenueEl.textContent = venueLabel;

 const infoLocEl = document.getElementById('infoLocation');
 const locationLabel = String(event.location || '').trim();
 if (infoLocEl) {
 const showSecondary = locationLabel && locationLabel.toLowerCase() !== venueLabel.toLowerCase();
 infoLocEl.textContent = showSecondary ? locationLabel : '';
 infoLocEl.style.display = showSecondary ? '' : 'none';
 }

 const venueLink = document.getElementById('infoVenueLink');
 bindVenueMapsLink(event);
 renderPublicVenueMap(event);
 if (venueLink && !venueLink.dataset.mapsBound) {
 venueLink.dataset.mapsBound = '1';
 venueLink.addEventListener('click', (evt) => {
 if (venueLink.classList.contains('is-disabled')) {
 evt.preventDefault();
 return;
 }
 const mapsUrl = googleMapsVenueUrl(currentEventData || event);
 if (!mapsUrl) {
 evt.preventDefault();
 return;
 }
 if (!venueLink.getAttribute('href') || venueLink.getAttribute('href') === '#') {
 evt.preventDefault();
 window.open(mapsUrl, '_blank', 'noopener,noreferrer');
 }
 });
 }

 const countdownEl = document.getElementById('eventCountdown');
 if (countdownEl && event.start_date && EP) {
 countdownEl.dataset.countdown = event.start_date;
 countdownEl.dataset.countdownEnd = event.end_date || '';
 countdownEl.style.display = '';
 EP.updateCountdownElement(countdownEl, event.start_date, event.end_date);
 }

 const startingPrice = lowestTicketPrice(event);
 startingTicketPrice = startingPrice;
 currentSelectedPrice = startingPrice;
 setStartingPriceDisplay(startingPrice);
 updateQuantityTotalDisplay(startingPrice);

 const escape = (EP && typeof EP.escapeHtml === 'function')
 ? EP.escapeHtml
 : (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

 applyEventShareMeta(event);

 const perfSection = document.getElementById('performersSection');
 if (event.performers && Array.isArray(event.performers) && event.performers.length > 0) {
 const pGrid = document.getElementById('performersGrid');
 if (pGrid) {
 pGrid.innerHTML = event.performers.map(p => {
 const name = escape(p.name || 'Speaker');
 const role = escape(p.role || '');
 const photo = EP
 ? EP.escapeHtml(EP.resolveImage(p.image_url || p.photo_url))
 : heroFb;
 return `
 <div class="performer-card">
 <img class="performer-avatar" src="${photo}" alt="${name}" onerror="this.src='${heroFb}'" />
 <h3 class="performer-name">${name}</h3>
 ${role ? `<p class="performer-role">${role}</p>` : ''}
 </div>`;
 }).join('');
 }
 if (perfSection) perfSection.style.display = '';
 } else if (perfSection) {
 perfSection.style.display = 'none';
 }

 renderEventSponsors(event, EP, escape);
 renderEventAds(event, EP);
 renderEventGallery(event, EP);
 paintTicketTypes(event);
 bindTicketPruneListener();
}

let eventAdsTimer = null;
let eventAdsIndex = 0;
let eventAdsItems = [];
let eventAdsLightboxBound = false;

function syncAdVideoControls(player) {
 const playBtn = document.getElementById('adVideoPlayBtn');
 const volBtn = document.getElementById('adVideoVolumeBtn');
 if (playBtn) {
  const paused = !player || player.paused;
  playBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  playBtn.dataset.state = paused ? 'paused' : 'playing';
  playBtn.innerHTML = paused
   ? '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>'
   : '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
 }
 if (volBtn && player) {
  const muted = player.muted || player.volume === 0;
  volBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  volBtn.dataset.state = muted ? 'muted' : 'on';
  volBtn.innerHTML = muted
   ? '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M16.5 12a4.5 4.5 0 0 0-2.5-4V9.7L16.5 12zm3.5 0c0-1.8-.7-3.4-1.8-4.6l-1.1 1.1A4.96 4.96 0 0 1 18.5 12c0 1.2-.4 2.3-1.1 3.2l1.1 1.1A6.9 6.9 0 0 0 20 12zM4.3 3 3 4.3 7.7 9H4v6h4l5 5v-6.7l5.7 5.7 1.3-1.3L4.3 3zM14 3.2v4.5l-2.1 2.1L9.2 7.1 14 3.2z"/></svg>'
   : '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>';
 }
}

function ensureAdVideoLightbox() {
 let box = document.getElementById('adVideoLightbox');
 if (box) return box;
 box = document.createElement('div');
 box.id = 'adVideoLightbox';
 box.className = 'ad-video-lightbox';
 box.hidden = true;
 box.innerHTML = [
  '<button type="button" class="ad-video-lightbox-close" id="adVideoLightboxClose" aria-label="Close video">X</button>',
  '<div class="ad-video-lightbox-stage">',
  '<video id="adVideoLightboxPlayer" playsinline loop autoplay></video>',
  '<div class="ad-video-controls" id="adVideoControls">',
  '<button type="button" class="ad-video-ctrl-btn" id="adVideoPlayBtn" aria-label="Pause" data-state="playing"></button>',
  '<button type="button" class="ad-video-ctrl-btn" id="adVideoVolumeBtn" aria-label="Mute" data-state="on"></button>',
  '</div>',
  '</div>'
 ].join('');
 document.body.appendChild(box);
 return box;
}

function closeAdVideoLightbox() {
 const box = document.getElementById('adVideoLightbox');
 const player = document.getElementById('adVideoLightboxPlayer');
 if (player) {
  try { player.pause(); } catch (_) {}
  player.removeAttribute('src');
  try { player.load(); } catch (_) {}
 }
 if (box) box.hidden = true;
 document.body.classList.remove('ad-video-lightbox-open');
}

function openAdVideoLightbox(url) {
 if (!url) return;
 const box = ensureAdVideoLightbox();
 const player = document.getElementById('adVideoLightboxPlayer');
 if (!player) return;
 if (eventAdsTimer) {
  clearInterval(eventAdsTimer);
  eventAdsTimer = null;
 }
 const inline = document.querySelector('#adsMedia video');
 if (inline) {
  try { inline.pause(); } catch (_) {}
 }
 player.controls = false;
 player.disablePictureInPicture = true;
 player.setAttribute('controlsList', 'nodownload nofullscreen noremoteplayback');
 player.src = url;
 player.muted = false;
 player.volume = 1;
 player.loop = true;
 box.hidden = false;
 document.body.classList.add('ad-video-lightbox-open');
 const play = () => {
  player.play().then(() => syncAdVideoControls(player)).catch(() => syncAdVideoControls(player));
 };
 player.addEventListener('loadeddata', play, { once: true });
 play();
 syncAdVideoControls(player);
 if (!eventAdsLightboxBound) {
  eventAdsLightboxBound = true;
  const closeBtn = document.getElementById('adVideoLightboxClose');
  const playBtn = document.getElementById('adVideoPlayBtn');
  const volBtn = document.getElementById('adVideoVolumeBtn');
  if (closeBtn) closeBtn.addEventListener('click', closeAdVideoLightbox);
  if (playBtn) {
   playBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (player.paused) player.play().catch(() => {});
    else player.pause();
    syncAdVideoControls(player);
   });
  }
  if (volBtn) {
   volBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    player.muted = !player.muted;
    if (!player.muted && player.volume === 0) player.volume = 1;
    syncAdVideoControls(player);
   });
  }
  player.addEventListener('play', () => syncAdVideoControls(player));
  player.addEventListener('pause', () => syncAdVideoControls(player));
  player.addEventListener('volumechange', () => syncAdVideoControls(player));
  box.addEventListener('click', (e) => {
   if (e.target === box) closeAdVideoLightbox();
  });
  document.addEventListener('keydown', (e) => {
   if (e.key === 'Escape' && box && !box.hidden) closeAdVideoLightbox();
  });
 }
}

function collectAdItems(event, EP) {
 let raw = event ? event.ad_items : null;
 if (typeof raw === 'string') {
  try { raw = JSON.parse(raw); } catch (_) { raw = []; }
 }
 if (!Array.isArray(raw)) raw = [];
 return raw.map((item) => {
  if (typeof item === 'string') {
   const url = EP ? EP.resolveImage(item) : item;
   if (!url) return null;
   const isVid = /\.(mp4|webm|mov)(\?|$)/i.test(url);
   return { type: isVid ? 'video' : 'image', url: url, title: '' };
  }
  if (!item || typeof item !== 'object') return null;
  const urlRaw = item.url || item.src || item.image_url || '';
  const url = urlRaw ? (EP ? EP.resolveImage(urlRaw) : urlRaw) : '';
  if (!url) return null;
  let type = String(item.type || '').toLowerCase();
  if (type !== 'image' && type !== 'video') {
   type = /\.(mp4|webm|mov)(\?|$)/i.test(url) ? 'video' : 'image';
  }
  return { type: type, url: url, title: String(item.title || '').trim() };
 }).filter(Boolean);
}

function renderEventAds(event, EP) {
 const section = document.getElementById('adsSection');
 const media = document.getElementById('adsMedia');
 const dots = document.getElementById('adsDots');
 const frame = document.getElementById('adsFrame');
 if (!section || !media || !frame) return;
 if (eventAdsTimer) {
  clearInterval(eventAdsTimer);
  eventAdsTimer = null;
 }
 eventAdsItems = collectAdItems(event, EP);
 eventAdsIndex = 0;
 if (!eventAdsItems.length) {
  section.style.display = 'none';
  media.innerHTML = '';
  if (dots) dots.innerHTML = '';
  frame.classList.remove('has-many');
  return;
 }
 frame.classList.toggle('has-many', eventAdsItems.length > 1);
 const startCarousel = () => {
  if (eventAdsTimer) {
   clearInterval(eventAdsTimer);
   eventAdsTimer = null;
  }
  if (eventAdsItems.length <= 1) return;
  const current = eventAdsItems[eventAdsIndex];
  // Keep video slides on screen; only auto-advance image slides.
  if (current && current.type === 'video') return;
  eventAdsTimer = setInterval(() => paint(eventAdsIndex + 1), 5500);
 };
 const paint = (idx) => {
  eventAdsIndex = ((idx % eventAdsItems.length) + eventAdsItems.length) % eventAdsItems.length;
  const item = eventAdsItems[eventAdsIndex];
  const safeUrl = EP && EP.escapeHtml ? EP.escapeHtml(item.url) : String(item.url || '');
  if (item.type === 'video') {
   media.innerHTML = `<video class="event-ads-video" src="${safeUrl}" autoplay muted loop playsinline preload="auto"></video>`;
   const vid = media.querySelector('video');
   const expand = () => openAdVideoLightbox(item.url);
   if (vid) {
    vid.muted = true;
    vid.setAttribute('muted', '');
    vid.loop = true;
    vid.playsInline = true;
    const tryPlay = () => { vid.play().catch(() => {}); };
    vid.addEventListener('loadeddata', tryPlay);
    tryPlay();
    vid.addEventListener('click', expand);
   }
  } else {
   media.innerHTML = `<img src="${safeUrl}" alt="${EP && EP.escapeHtml ? EP.escapeHtml(item.title || 'Sponsor spotlight') : 'Sponsor spotlight'}" loading="lazy" />`;
  }
  if (dots) {
   dots.querySelectorAll('.event-ads-dot').forEach((dot, i) => {
    dot.classList.toggle('is-active', i === eventAdsIndex);
   });
  }
  startCarousel();
 };
 if (dots) {
  dots.innerHTML = eventAdsItems.map((_, i) => `<button type="button" class="event-ads-dot${i === 0 ? ' is-active' : ''}" data-ad-index="${i}" aria-label="Ad ${i + 1}"></button>`).join('');
  dots.querySelectorAll('[data-ad-index]').forEach((btn) => {
   btn.addEventListener('click', () => paint(Number(btn.dataset.adIndex)));
  });
 }
 const prev = document.getElementById('adsPrev');
 const next = document.getElementById('adsNext');
 if (prev) prev.onclick = () => paint(eventAdsIndex - 1);
 if (next) next.onclick = () => paint(eventAdsIndex + 1);
 paint(0);
 section.style.display = '';
}

function collectGalleryUrls(event, EP) {
 let raw = event ? event.gallery_images : null;
 if (typeof raw === 'string') {
 const trimmed = raw.trim();
 if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
 try { raw = JSON.parse(trimmed); } catch (_) { raw = trimmed ? [trimmed] : []; }
 } else {
 raw = trimmed ? [trimmed] : [];
 }
 }
 if (!Array.isArray(raw)) raw = [];
 return raw.map((item) => {
 if (typeof item === 'string') return EP ? EP.resolveImage(item) : item;
 if (item && typeof item === 'object') {
 const url = item.url || item.image_url || item.src || '';
 return url ? (EP ? EP.resolveImage(url) : url) : '';
 }
 return '';
 }).filter(Boolean);
}

function renderEventGallery(event, EP) {
 const section = document.getElementById('gallerySection');
 const grid = document.getElementById('galleryGrid');
 const urls = collectGalleryUrls(event, EP);
 galleryImages = urls;
 if (!section || !grid) return;
 if (!urls.length) {
 section.style.display = 'none';
 grid.innerHTML = '';
 return;
 }

 const previewCount = 5;
 const hasMore = urls.length > previewCount;
 const visible = hasMore ? urls.slice(0, previewCount) : urls;
 grid.innerHTML = visible.map((url, i) => {
 const isOverlay = hasMore && i === visible.length - 1;
 const openIndex = isOverlay ? 0 : i;
 return `
 <button type="button" class="gallery-thumb${isOverlay ? ' gallery-thumb--more' : ''}" data-gallery-index="${openIndex}">
 <img src="${EP && EP.escapeHtml ? EP.escapeHtml(url) : ''}" alt="Gallery photo ${i + 1}" loading="lazy" />
 ${isOverlay ? '<span class="gallery-thumb-overlay">See the Entire Gallery</span>' : ''}
 </button>
 `;
 }).join('');
 section.style.display = '';
 grid.querySelectorAll('[data-gallery-index]').forEach((btn) => {
 btn.addEventListener('click', () => openGalleryLightbox(Number(btn.dataset.galleryIndex)));
 });
 bindGalleryLightbox();
}

function renderEventSponsors(event, EP, escape) {
 const section = document.getElementById('sponsorsSection');
 const grid = document.getElementById('sponsorsGrid');
 if (!section || !grid) return;

 // Use only the live sponsors list. Do not fall back to event.highlights \u2014
 // that field is a stale catalog snapshot and keeps deleted sponsors visible.
 let sponsors = Array.isArray(event.sponsors) ? event.sponsors : [];
 sponsors = sponsors.filter((s) => s && (s.logo_url || s.image_url || s.name || s.title));
 if (!sponsors.length) {
 section.style.display = 'none';
 grid.innerHTML = '';
 return;
 }

 const esc = escape || ((s) => String(s || ''));
 grid.innerHTML = sponsors.map((s) => {
 const name = esc(s.name || s.title || '');
 const logo = EP ? EP.escapeHtml(EP.resolveImage(s.logo_url || s.image_url)) : '';
 return `
 <div class="sponsor-logo-card">
 ${logo ? `<img src="${logo}" alt="${name || 'Sponsor'}" onerror="this.style.display='none'" />` : ''}
 ${name ? `<p class="sponsor-name">${name}</p>` : ''}
 </div>
 `;
 }).join('');
 section.style.display = '';
}

function bindGalleryLightbox() {
 if (galleryLightboxBound) return;
 const lightbox = document.getElementById('galleryLightbox');
 if (!lightbox) return;
 galleryLightboxBound = true;

 const closeBtn = document.getElementById('galleryLightboxClose');
 const prevBtn = document.getElementById('galleryLightboxPrev');
 const nextBtn = document.getElementById('galleryLightboxNext');
 if (closeBtn) closeBtn.addEventListener('click', closeGalleryLightbox);
 if (prevBtn) prevBtn.addEventListener('click', () => stepGalleryLightbox(-1));
 if (nextBtn) nextBtn.addEventListener('click', () => stepGalleryLightbox(1));
 lightbox.addEventListener('click', (e) => {
 if (e.target === lightbox) closeGalleryLightbox();
 });
 document.addEventListener('keydown', (e) => {
 if (lightbox.hidden) return;
 if (e.key === 'Escape') closeGalleryLightbox();
 if (e.key === 'ArrowLeft') stepGalleryLightbox(-1);
 if (e.key === 'ArrowRight') stepGalleryLightbox(1);
 });
}

function openGalleryLightbox(index) {
 if (!galleryImages.length) return;
 galleryIndex = Number.isFinite(index) ? index : 0;
 if (galleryIndex < 0) galleryIndex = 0;
 if (galleryIndex >= galleryImages.length) galleryIndex = 0;
 const lightbox = document.getElementById('galleryLightbox');
 const img = document.getElementById('galleryLightboxImg');
 const count = document.getElementById('galleryLightboxCount');
 if (!lightbox || !img) return;
 img.src = galleryImages[galleryIndex];
 img.alt = `Gallery photo ${galleryIndex + 1}`;
 if (count) count.textContent = `${galleryIndex + 1} / ${galleryImages.length}`;
 const prevBtn = document.getElementById('galleryLightboxPrev');
 const nextBtn = document.getElementById('galleryLightboxNext');
 const showNav = galleryImages.length > 1;
 if (prevBtn) prevBtn.style.display = showNav ? '' : 'none';
 if (nextBtn) nextBtn.style.display = showNav ? '' : 'none';
 lightbox.hidden = false;
 document.body.style.overflow = 'hidden';
}

function stepGalleryLightbox(delta) {
 if (!galleryImages.length) return;
 galleryIndex = (galleryIndex + delta + galleryImages.length) % galleryImages.length;
 openGalleryLightbox(galleryIndex);
}

function closeGalleryLightbox() {
 const lightbox = document.getElementById('galleryLightbox');
 if (lightbox) lightbox.hidden = true;
 document.body.style.overflow = '';
}

function liveTickets(event) {
 const EP = window.JodEventsPublic;
 if (EP && typeof EP.visibleTicketTypes === "function") {
 return EP.visibleTicketTypes(event);
 }
 return (event && Array.isArray(event.ticket_types)) ? event.ticket_types : [];
}

function setBuyTicketEnabled(enabled, label) {
 document.querySelectorAll(".btn-book-now").forEach((btn) => {
 if (btn.classList.contains("btn-view-ticket")) return;
 btn.disabled = !enabled;
 btn.style.opacity = enabled ? "" : "0.55";
 btn.style.cursor = enabled ? "" : "not-allowed";
 if (label) btn.textContent = label;
 });
}

function bulkOffersFromPurchase(purchase) {
 const list = purchase && Array.isArray(purchase.bulk_offers) ? purchase.bulk_offers : [];
 return list.filter((item) => {
 const tickets = Number(item && item.tickets);
 const percent = Number(item && item.percent);
 return tickets >= 2 && tickets <= 20 && percent >= 1 && percent <= 90;
 }).map((item) => ({ tickets: Math.round(Number(item.tickets)), percent: Math.round(Number(item.percent)) }));
}

function bulkPercentForQty(offers, qty) {
 let bestTickets = 0;
 let best = 0;
 (offers || []).forEach((offer) => {
 if (qty >= offer.tickets && offer.tickets >= bestTickets) {
 bestTickets = offer.tickets;
 best = offer.percent;
 }
 });
 return best;
}

function paintBulkOffers(event) {
 const host = document.getElementById("bulkOfferList");
 if (!host) return;
 const offers = bulkOffersFromPurchase((event && event.ticket_purchase) || currentTicketPurchase);
 if (!offers.length || maxTicketsPerPerson(event) <= 1) {
 host.hidden = true;
 host.innerHTML = "";
 return;
 }
 host.hidden = false;
 host.innerHTML = offers.map((offer) => {
 return "<p>Group of " + offer.tickets + ": " + offer.percent + "% off</p>";
 }).join("");
}

function selectedOfferMeta() {
 const el = document.querySelector(".ticket-type-option.selected");
 if (!el) return { offerId: "", pricing: "", packageQty: 0, max: 0, price: 0 };
 return {
 offerId: el.dataset.offerId || "",
 pricing: el.dataset.pricing || "",
 packageQty: Number(el.dataset.packageQty) || 0,
 max: Number(el.dataset.maxPerOrder) || 0,
 price: Number(el.dataset.price) || 0
 };
}

function maxTicketsPerPerson(event) {
 const meta = selectedOfferMeta();
 const purchase = (event && event.ticket_purchase) || currentTicketPurchase || {};
 const mode = String(purchase.mode || "single").toLowerCase();
 if (meta.max >= 1) return Math.round(meta.max);
 // A single purchase is one of the tickets above. Quantity opens only for multiple tickets.
 if (mode !== "multiple") return 1;
 if (meta.pricing === "per_person" || meta.pricing === "package") return 100000;
 const n = Number(purchase.per_person_limit);
 return Number.isFinite(n) && n >= 2 ? Math.min(20, Math.round(n)) : 2;
}

function selectedTicketQty() {
 const max = maxTicketsPerPerson(currentEventData);
 const input = document.getElementById("ticketQtyInput");
 let n = Number(input && input.value);
 if (!Number.isFinite(n) || n < 1) n = 1;
 n = Math.min(max, Math.round(n));
 currentSelectedQty = n;
 if (input) input.value = String(n);
 return n;
}

function applyTicketPurchaseFromEvent(event) {
 currentTicketPurchase = (event && event.ticket_purchase) || { mode: "single", per_person_limit: 1 };
 const max = maxTicketsPerPerson(event);
 const wrap = document.getElementById("ticketQtyWrap");
 const input = document.getElementById("ticketQtyInput");
 const hint = document.getElementById("ticketQtyHint");
 if (wrap) wrap.hidden = max <= 1;
 if (input) {
 input.max = String(max);
 input.min = "1";
 if (Number(input.value) > max || Number(input.value) < 1) input.value = "1";
 }
 currentSelectedQty = selectedTicketQty();
 if (hint) {
 const meta = selectedOfferMeta();
 const openQty = !(meta.max >= 1);
 if (openQty && (meta.pricing === "package" || meta.pricing === "per_person")) {
 hint.textContent = meta.pricing === "package"
 ? "No limit on how many packages you can buy."
 : "No limit on how many tickets you can buy.";
 } else if (meta.pricing === "package") {
 hint.textContent = "You can buy up to " + max + (max === 1 ? " package." : " packages.");
 } else if (meta.pricing === "per_person") {
 hint.textContent = "You can buy up to " + max + (max === 1 ? " ticket." : " tickets.");
 } else {
 hint.textContent = max > 1 ? ("You can buy up to " + max + " tickets.") : "";
 }
 }
 paintBulkOffers(event);
 const noteEl = document.getElementById("ticketPriceNote");
 const note = String((currentTicketPurchase && currentTicketPurchase.price_note) || "").trim();
 if (noteEl) {
 noteEl.textContent = note;
 noteEl.hidden = !note;
 }
 updateSelectedPriceUI(currentSelectedPrice, currentSelectedTicketType);
}

function bindTicketQtyControls() {
 const minus = document.getElementById("ticketQtyMinus");
 const plus = document.getElementById("ticketQtyPlus");
 const input = document.getElementById("ticketQtyInput");
 if (minus && !minus.dataset.bound) {
 minus.dataset.bound = "1";
 minus.addEventListener("click", () => {
 const max = maxTicketsPerPerson(currentEventData);
 currentSelectedQty = Math.max(1, selectedTicketQty() - 1);
 if (input) input.value = String(Math.min(max, currentSelectedQty));
 updateSelectedPriceUI(currentSelectedPrice, currentSelectedTicketType);
 });
 }
 if (plus && !plus.dataset.bound) {
 plus.dataset.bound = "1";
 plus.addEventListener("click", () => {
 const max = maxTicketsPerPerson(currentEventData);
 currentSelectedQty = Math.min(max, selectedTicketQty() + 1);
 if (input) input.value = String(currentSelectedQty);
 updateSelectedPriceUI(currentSelectedPrice, currentSelectedTicketType);
 });
 }
 if (input && !input.dataset.bound) {
 input.dataset.bound = "1";
 input.addEventListener("change", () => {
 selectedTicketQty();
 updateSelectedPriceUI(currentSelectedPrice, currentSelectedTicketType);
 });
 }
}

function ticketCarouselNav(tList) {
 return tList && tList.parentElement ? tList.parentElement.querySelector(".ticket-carousel-nav") : null;
}

function ticketCarouselIndex(tList) {
 const cards = Array.from(tList.querySelectorAll("[data-ticket-option]"));
 if (!cards.length) return 0;
 const edge = tList.getBoundingClientRect().left;
 let best = 0;
 let bestDist = Infinity;
 cards.forEach((card, index) => {
 const dist = Math.abs(card.getBoundingClientRect().left - edge);
 if (dist < bestDist) {
 bestDist = dist;
 best = index;
 }
 });
 return best;
}

function scrollTicketCard(tList, card) {
 if (!tList || !card) return;
 const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
 const delta = card.getBoundingClientRect().left - tList.getBoundingClientRect().left;
 tList.scrollTo({ left: tList.scrollLeft + delta, behavior: reduce ? "auto" : "smooth" });
}

function moveTicketCarousel(tList, direction) {
 const cards = Array.from(tList.querySelectorAll("[data-ticket-option]"));
 if (!cards.length) return;
 const next = Math.max(0, Math.min(cards.length - 1, ticketCarouselIndex(tList) + direction));
 scrollTicketCard(tList, cards[next]);
}

function refreshTicketCarousel(tList) {
 const nav = ticketCarouselNav(tList);
 const cards = Array.from(tList.querySelectorAll("[data-ticket-option]"));
 if (!nav || nav.hidden || !cards.length) return;
 const index = ticketCarouselIndex(tList);
 nav.querySelectorAll("[data-ticket-dot]").forEach((dot, dotIndex) => {
 const active = dotIndex === index;
 dot.classList.toggle("is-active", active);
 if (active) dot.setAttribute("aria-current", "true");
 else dot.removeAttribute("aria-current");
 });
 const prev = nav.querySelector("[data-ticket-carousel='prev']");
 const next = nav.querySelector("[data-ticket-carousel='next']");
 if (prev) prev.disabled = index <= 0;
 if (next) next.disabled = index >= cards.length - 1;
 const card = cards[index];
 if (card && !card.classList.contains("selected")) {
 selectTicketOption(card, Number(card.dataset.price) || 0, card.dataset.name || "");
 }
}

function setupTicketCarousel(tList, count, resetScroll) {
 if (!tList) return;
 let nav = ticketCarouselNav(tList);
 if (count < 2) {
 tList.classList.remove("is-carousel");
 tList.removeAttribute("tabindex");
 if (nav) nav.hidden = true;
 return;
 }
 tList.classList.add("is-carousel");
 tList.tabIndex = 0;
 tList.setAttribute("role", "region");
 tList.setAttribute("aria-label", "Ticket categories");
 if (!nav) {
 nav = document.createElement("div");
 nav.className = "ticket-carousel-nav";
 nav.innerHTML = '<button type="button" class="ticket-carousel-btn" data-ticket-carousel="prev" aria-label="Previous ticket">&#8249;</button><div class="ticket-carousel-dots"></div><button type="button" class="ticket-carousel-btn" data-ticket-carousel="next" aria-label="Next ticket">&#8250;</button>';
 tList.insertAdjacentElement("afterend", nav);
 nav.addEventListener("click", (event) => {
 const dirBtn = event.target.closest("[data-ticket-carousel]");
 const dot = event.target.closest("[data-ticket-dot]");
 if (dirBtn) moveTicketCarousel(tList, dirBtn.dataset.ticketCarousel === "next" ? 1 : -1);
 else if (dot) {
 const cards = Array.from(tList.querySelectorAll("[data-ticket-option]"));
 scrollTicketCard(tList, cards[Number(dot.dataset.ticketDot)]);
 }
 });
 if (!tList.dataset.carouselBound) {
 tList.dataset.carouselBound = "1";
 let frame = 0;
 tList.addEventListener("scroll", () => {
 if (frame) cancelAnimationFrame(frame);
 frame = requestAnimationFrame(() => refreshTicketCarousel(tList));
 }, { passive: true });
 tList.addEventListener("keydown", (event) => {
 if (!tList.classList.contains("is-carousel")) return;
 if (event.key === "ArrowRight") {
 event.preventDefault();
 moveTicketCarousel(tList, 1);
 } else if (event.key === "ArrowLeft") {
 event.preventDefault();
 moveTicketCarousel(tList, -1);
 }
 });
 }
 }
 nav.hidden = false;
 const dots = nav.querySelector(".ticket-carousel-dots");
 dots.innerHTML = Array.from({ length: count }, (_, index) => {
 return '<button type="button" class="ticket-carousel-dot' + (index === 0 ? " is-active" : "") + '" data-ticket-dot="' + index + '" aria-label="Ticket ' + (index + 1) + ' of ' + count + '"></button>';
 }).join("");
 if (resetScroll) tList.scrollLeft = 0;
 refreshTicketCarousel(tList);
}

function paintTicketTypes(event) {
 const tList = document.getElementById("ticketsList");
 if (!tList) return;
 const EP = window.JodEventsPublic;
 const escape = (EP && typeof EP.escapeHtml === "function")
 ? EP.escapeHtml
 : (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
 const closedReason = EP && typeof EP.ticketSalesClosedReason === "function"
 ? EP.ticketSalesClosedReason(event)
 : "";
 if (closedReason) {
 const ended = EP && typeof EP.getEventPhase === "function" && EP.getEventPhase(event) === "ended";
 tList.innerHTML = `<p class="ticket-unavailable">${closedReason}</p>`;
 setupTicketCarousel(tList, 0, true);
 setBuyTicketEnabled(false, ended ? "Event ended" : "Event live");
 startingTicketPrice = 0;
 setStartingPriceDisplay(0);
 updateQuantityTotalDisplay(0);
 const qtyWrap = document.getElementById("ticketQtyWrap");
 if (qtyWrap) qtyWrap.hidden = true;
 return;
 }
 const types = liveTickets(event);
 if (!types.length) {
 const hadTimed = Array.isArray(event.ticket_types) && event.ticket_types.length > 0;
 tList.innerHTML = `<p class="ticket-unavailable">${hadTimed ? "This ticket offer is not on sale right now." : "Tickets will be announced soon."}</p>`;
 setupTicketCarousel(tList, 0, true);
 setBuyTicketEnabled(false, hadTimed ? "Offer closed" : "Unavailable");
 const qtyWrap = document.getElementById("ticketQtyWrap");
 if (qtyWrap) qtyWrap.hidden = true;
 return;
 }
 setBuyTicketEnabled(true, "Buy Ticket");
 tList.innerHTML = types.map((t, idx) => {
 const start = EP && EP.ticketSaleStart ? EP.ticketSaleStart(t) : (t.sales_start || "");
 const end = EP && EP.ticketSaleEnd ? EP.ticketSaleEnd(t) : (t.sales_end || "");
 const timed = Boolean(start || end);
 const name = escape(t.name || "Ticket");
 const pricing = t.pricing_type === "package" ? "package" : (t.pricing_type === "per_person" ? "per_person" : "");
 const packageQty = Number(t.package_quantity) || 0;
 const price = pricing === "package" ? (Number(t.package_price != null ? t.package_price : t.price) || 0) : (Number(t.unit_price != null ? t.unit_price : t.price) || 0);
 const maxOrder = Number(t.max_per_order);
 const maxAttr = Number.isFinite(maxOrder) && maxOrder >= 1 ? String(Math.round(maxOrder)) : "";
 const offerId = escape(t.offer_id || "");
 const qrUrl = escape(t.payment_qr_url || t.qr_url || t.payment_qr || "");
 const isEarlyBird = t.ticket_kind === "early_bird";
 const basePrice = Number(t.base_price);
 const percentOff = Number(t.discount_percent) || 0;
 const strike = isEarlyBird && Number.isFinite(basePrice) && basePrice > price
 ? `<s class="ticket-price-strike">\u20b9${Number(basePrice).toLocaleString("en-IN")}</s>`
 : "";
 let priceHtml;
 if (price <= 0) {
 priceHtml = `<span class="ticket-price-amount">Free</span>`;
 } else if (pricing === "package") {
 priceHtml = `${strike}<span class="ticket-price-amount">\u20b9${Number(price).toLocaleString("en-IN")}</span><span class="ticket-price-unit">for ${packageQty} people</span>`;
 } else if (pricing === "per_person") {
 priceHtml = `${strike}<span class="ticket-price-amount">\u20b9${Number(price).toLocaleString("en-IN")}</span><span class="ticket-price-unit">per person</span>`;
 } else {
 priceHtml = `${strike}<span class="ticket-price-amount">\u20b9${Number(price).toLocaleString("en-IN")}</span>`;
 }
 const baseStatus = pricing === "package"
 ? ("Group ticket \u00b7 " + packageQty + " tickets")
 : (isEarlyBird && percentOff
 ? ("Early Bird \u00b7 " + percentOff + "% off")
 : (t.availability || (timed ? "Limited-time offer" : "Available")));
 const statusLabel = t.members_only && !event.is_private ? ("Members only \u00b7 " + baseStatus) : baseStatus;
 const ticketNote = String(t.price_note || "").trim();
 return `<div class="ticket-type-option ${idx === 0 ? "selected" : ""}" data-ticket-option data-sales-start="${escape(start)}" data-sales-end="${escape(end)}" data-price="${price}" data-name="${name}" data-payment-qr="${qrUrl}" data-offer-id="${offerId}" data-pricing="${pricing}" data-package-qty="${packageQty}" data-max-per-order="${maxAttr}" data-note="${escape(ticketNote)}">
 <div class="ticket-type-meta">
 ${timed ? `<div class="ticket-offer-countdown" data-ticket-countdown data-ticket-start="${escape(start)}" data-ticket-end="${escape(end)}"></div>` : ""}
 <div class="ticket-name">${name}</div>
 <div class="ticket-status">${escape(statusLabel)}</div>
 ${ticketNote ? `<div class="ticket-status ticket-status-note">${escape(ticketNote)}</div>` : ""}
 </div>
 <div class="ticket-price">${priceHtml}</div>
 </div>`;
 }).join("");
 tList.querySelectorAll("[data-ticket-option]").forEach((opt) => {
 opt.addEventListener("click", () => {
 selectTicketOption(opt, Number(opt.dataset.price), opt.dataset.name);
 if (tList.classList.contains("is-carousel")) scrollTicketCard(tList, opt);
 });
 });
 const first = types[0];
 currentSelectedTicketType = first.name || "General Admission";
 currentSelectedPrice = Number(first.pricing_type === "package" ? (first.package_price != null ? first.package_price : first.price) : (first.unit_price != null ? first.unit_price : first.price)) || 0;
 currentSelectedOfferId = first.offer_id || "";
 currentSelectedPaymentQr = first.payment_qr_url || first.qr_url || first.payment_qr || "";
 bindTicketQtyControls();
 applyTicketPurchaseFromEvent(event);
 updateSelectedPriceUI(currentSelectedPrice, currentSelectedTicketType);
 if (EP && typeof EP.startCountdownTicker === "function") EP.startCountdownTicker();
 setupTicketCarousel(tList, types.length, true);
}

let ticketPruneBound = false;
function bindTicketPruneListener() {
 if (ticketPruneBound) return;
 ticketPruneBound = true;
 window.addEventListener("jod:tickets-pruned", () => {
 if (currentEventData) syncTicketAvailability(currentEventData);
 });
}

function syncTicketAvailability(event) {
 const tList = document.getElementById("ticketsList");
 if (!tList) return;
 const remaining = tList.querySelectorAll("[data-ticket-option]");
 if (!remaining.length) {
 paintTicketTypes(event);
 return;
 }
 setupTicketCarousel(tList, remaining.length, false);
 if (!tList.querySelector(".ticket-type-option.selected") && remaining[0]) {
 remaining[0].click();
 return;
 }
 const selected = tList.querySelector(".ticket-type-option.selected");
 if (selected) {
 updateSelectedPriceUI(Number(selected.dataset.price) || 0, selected.dataset.name);
 }
}

function selectTicketOption(element, price, ticketName) {
 const options = document.querySelectorAll('.ticket-type-option');
 options.forEach(opt => opt.classList.remove('selected'));
 element.classList.add('selected');

 currentSelectedPrice = price;
 currentSelectedOfferId = (element && element.dataset && element.dataset.offerId) || "";
 currentSelectedPaymentQr = (element && element.dataset && element.dataset.paymentQr) || "";
 const qtyInput = document.getElementById("ticketQtyInput");
 if (qtyInput) qtyInput.value = "1";
 currentSelectedQty = 1;
 if (ticketName) {
 currentSelectedTicketType = ticketName;
 } else {
 const nameEl = element.querySelector('.ticket-name');
 if (nameEl && nameEl.textContent) {
 currentSelectedTicketType = nameEl.textContent.trim();
 }
 }
 updateSelectedPriceUI(currentSelectedPrice, currentSelectedTicketType);
}

function lowestTicketPrice(event) {
 const types = liveTickets(event);
 const prices = types
 .map((t) => Number(t && t.price))
 .filter((n) => Number.isFinite(n));
 if (prices.length) return Math.min(...prices);
 const fallback = Number(event && event.price);
 return Number.isFinite(fallback) ? fallback : 0;
}

function formatTicketPrice(price) {
 return Number(price) <= 0 ? 'Free' : `\u20b9${Number(price).toLocaleString('en-IN')}`;
}

function setStartingPriceDisplay(price) {
 const displayPrice = document.getElementById('displayPrice');
 if (displayPrice) displayPrice.textContent = formatTicketPrice(price);
}

function setMobileSelectedPrice(total) {
 const mobilePrice = document.getElementById('mobileStickyPrice');
 if (mobilePrice) mobilePrice.textContent = formatTicketPrice(total);
 document.querySelectorAll(".sticky-bottom-bar .bar-price-group p").forEach((el) => {
 if (el.textContent === "Your ticket") return;
 el.textContent = "Total";
 });
}

function updateQuantityTotalDisplay(unitPrice) {
 const totalEl = document.getElementById('ticketQtyTotalPrice');
 if (!totalEl) return;
 const qty = selectedTicketQty();
 const unit = Number(unitPrice) || 0;
 const meta = selectedOfferMeta();
 let percent = 0;
 let total = unit * qty;
 if (meta.pricing !== "per_person" && meta.pricing !== "package") {
 percent = bulkPercentForQty(bulkOffersFromPurchase(currentTicketPurchase), qty);
 total = unit * qty * (100 - percent) / 100;
 }
 totalEl.textContent = formatTicketPrice(total);
 setMobileSelectedPrice(total);
 const applied = document.getElementById("bulkOfferApplied");
 const showQty = maxTicketsPerPerson(currentEventData) > 1;
 if (applied) {
 if (!showQty) {
 applied.hidden = true;
 applied.textContent = "";
 } else if (meta.pricing === "package") {
 const people = (meta.packageQty || 0) * qty;
 applied.hidden = false;
 applied.textContent = qty + (qty === 1 ? " package" : " packages") + " \u00b7 " + people + " attendees";
 } else if (meta.pricing === "per_person") {
 applied.hidden = false;
 applied.textContent = qty + (qty === 1 ? " ticket" : " tickets") + " \u00b7 " + qty + " attendees";
 } else {
 applied.hidden = percent <= 0;
 applied.textContent = percent > 0 ? (percent + "% bulk offer applied") : "";
 }
 }
}

function updateSelectedPriceUI(price, ticketName) {
 const unit = Number(price) || 0;
 currentSelectedPrice = unit;
 const max = maxTicketsPerPerson(currentEventData);
 const qtyInput = document.getElementById("ticketQtyInput");
 const qtyWrap = document.getElementById("ticketQtyWrap");
 if (qtyWrap) qtyWrap.hidden = max <= 1;
 if (qtyInput) {
 qtyInput.max = String(max);
 if (Number(qtyInput.value) > max) qtyInput.value = String(max);
 }
 const qtyHint = document.getElementById("ticketQtyHint");
 if (qtyHint) {
 const meta = selectedOfferMeta();
 const openQty = !(meta.max >= 1);
 if (openQty && meta.pricing === "package") qtyHint.textContent = "No limit on how many packages you can buy.";
 else if (openQty && meta.pricing === "per_person") qtyHint.textContent = "No limit on how many tickets you can buy.";
 else if (meta.pricing === "package") qtyHint.textContent = "You can buy up to " + max + (max === 1 ? " package." : " packages.");
 else if (meta.pricing === "per_person") qtyHint.textContent = "You can buy up to " + max + (max === 1 ? " ticket." : " tickets.");
 }
 // Top "Ticket Starts at" stays on the event's initial lowest price.
 setStartingPriceDisplay(startingTicketPrice);
 updateQuantityTotalDisplay(unit);
 const label = String(ticketName || "").trim();
 document.querySelectorAll(".bar-price-group p").forEach((el) => {
 if (el.textContent === "Your ticket") return;
 el.dataset.defaultLabel = el.dataset.defaultLabel || el.textContent || "Starts from";
 el.textContent = document.querySelector(".ticket-type-option.selected") ? "Total" : (el.dataset.defaultLabel || "Starts from");
 });
}

function absoluteShareUrl(event) {
 if (window.JodUrls && typeof window.JodUrls.eventHref === "function") {
 const href = window.JodUrls.eventHref(event || {}, { origin: true });
 if (href) return href;
 }
 const id = event && event.id ? String(event.id) : "";
 const origin = (window.location && window.location.origin) || "https://jodevents.com";
 if (id) return `${origin.replace(/\/$/, "")}/event-details?id=${encodeURIComponent(id)}`;
 try {
 return window.location.href.split("#")[0];
 } catch (_) {
 return "https://jodevents.com/event-details";
 }
}

function absoluteMediaUrl(raw) {
 const EP = window.JodEventsPublic;
 let url = "";
 if (EP && typeof EP.resolveImage === "function") {
 url = EP.resolveImage(raw || "");
 } else if (window.JodConfig && typeof window.JodConfig.safeMediaUrl === "function") {
 url = window.JodConfig.safeMediaUrl(raw || "", "images/hero-event.jpg");
 } else {
 url = String(raw || "").trim();
 }
 if (!url) url = "https://assets.jodevents.com/images/hero-event.jpg";
 if (/^https?:\/\//i.test(url)) return url;
 if (url.startsWith("//")) return `https:${url}`;
 const origin = (window.location && window.location.origin) || "https://jodevents.com";
 if (url.startsWith("/")) return `${origin}${url}`;
 return `${origin}/${url.replace(/^\.\//, "")}`;
}

function setMetaTag(attr, key, value) {
 if (!value) return;
 let el = document.head.querySelector(`meta[${attr}="${key}"]`);
 if (!el) {
 el = document.createElement("meta");
 el.setAttribute(attr, key);
 document.head.appendChild(el);
 }
 el.setAttribute("content", value);
}

function applyEventShareMeta(event) {
 if (!event) return;
 const title = String(event.title || "Event Details").trim() || "Event Details";
 const rawDesc = (window.JodDescEditor && typeof window.JodDescEditor.stripToText === "function")
 ? window.JodDescEditor.stripToText(event.description || "")
 : String(event.description || "").replace(/<[^>]+>/g, " ");
 const desc = String(rawDesc || "")
 .replace(/\s+/g, " ")
 .trim()
 .slice(0, 220) || `Book tickets for ${title} on JOD Events.`;
 const pageUrl = absoluteShareUrl(event);
 const imageUrl = absoluteMediaUrl(event.image_url || event.card_image || "");

 document.title = `${title} \u2014 JOD Events`;
 setMetaTag("name", "description", desc);
 setMetaTag("property", "og:type", "website");
 setMetaTag("property", "og:site_name", "JOD Events");
 setMetaTag("property", "og:title", title);
 setMetaTag("property", "og:description", desc);
 setMetaTag("property", "og:url", pageUrl);
 setMetaTag("property", "og:image", imageUrl);
 setMetaTag("property", "og:image:alt", title);
 setMetaTag("name", "twitter:card", "summary_large_image");
 setMetaTag("name", "twitter:title", title);
 setMetaTag("name", "twitter:description", desc);
 setMetaTag("name", "twitter:image", imageUrl);

 let canonical = document.head.querySelector('link[rel="canonical"]');
 if (!canonical) {
 canonical = document.createElement("link");
 canonical.setAttribute("rel", "canonical");
 document.head.appendChild(canonical);
 }
 canonical.setAttribute("href", pageUrl);
}

function copyEventShareLink() {
 const shareUrl = absoluteShareUrl(currentEventData);
 navigator.clipboard.writeText(shareUrl).then(() => {
 showToast('Event link copied to clipboard! \ud83d\udccb');
 }).catch(() => {
 showToast('Sharing link: ' + shareUrl);
 });
}

function showToast(message) {
 const toast = document.getElementById('toastMsg');
 if (!toast) return;
 toast.textContent = message;
 toast.classList.add('show');
 setTimeout(() => {
 toast.classList.remove('show');
 }, 3000);
}

function authFetch(url, options) {
 const opts = Object.assign({
 cache: "no-store",
 credentials: "include",
 headers: { Accept: "application/json" }
 }, options || {});
 if (window.JodAuth && typeof window.JodAuth.fetchAuth === "function") {
 return window.JodAuth.fetchAuth(url, opts);
 }
 return fetch(url, opts);
}

function getApiRoot() {
 if (window.JodConfig && typeof window.JodConfig.getApiOrigin === "function") {
 return window.JodConfig.getApiOrigin().replace(/\/$/, "");
 }
 if (window.JodAuth && window.JodAuth.API_BASE) return window.JodAuth.API_BASE.replace(/\/$/, "");
 if (window.JodHealth && typeof window.JodHealth.getApiBaseUrl === "function") {
 return window.JodHealth.getApiBaseUrl().replace(/\/$/, "");
 }
 return (window.JOD_API_BASE_OVERRIDE || "").replace(/\/$/, "");
}

function sameEventId(a, b) {
 const x = String(a || "").trim().toLowerCase().replace(/-/g, "");
 const y = String(b || "").trim().toLowerCase().replace(/-/g, "");
 return Boolean(x && y && x === y);
}

function normEventTitle(value) {
 return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function isAction360Title(value) {
 return /action\s*360/i.test(String(value || "")) || String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "").includes("action360");
}

function bookingMatchesEvent(row, eventId, eventData) {
 if (!row) return false;
 if (sameEventId(row.event_id, eventId)) return true;
 const eventTitle = normEventTitle(eventData && eventData.title);
 const bookingTitle = normEventTitle(row.event_title);
 if (!eventTitle || !bookingTitle) return false;
 if (eventTitle === bookingTitle) return true;
 // Action 360 host/catalog naming only — never merge "Meet" into "Meet 2.0".
 const eventRaw = (eventData && eventData.title) || "";
 const bookingRaw = row.event_title || "";
 if (isAction360Title(eventRaw) || isAction360Title(bookingRaw)) {
  const a = eventTitle.replace(/\s+/g, "");
  const b = bookingTitle.replace(/\s+/g, "");
  if (a.length >= 16 && b.length >= 16 && (a.includes(b) || b.includes(a))) return true;
 }
 return false;
}

function isActiveBookingRow(row) {
 const status = String((row && row.status) || "").toUpperCase();
 const ticketStatus = String((row && row.ticket_status) || "").toUpperCase();
 if (["CANCELLED", "CANCELED", "REFUNDED"].includes(status)) return false;
 if (["CANCELLED", "CANCELED"].includes(ticketStatus)) return false;
 return true;
}

function ticketStateFromBooking(row) {
 return {
 state: "ticket",
 booking_id: row.booking_id,
 ticket_type: row.ticket_type,
 price: row.total_price != null ? row.total_price : row.price,
 event_title: row.event_title,
 venue: row.event_venue || row.venue
 };
}

function findCachedBookingForEvent(eventId) {
 try {
 const key = window.JodAuth && typeof window.JodAuth.bookingsCacheKey === "function"
 ? window.JodAuth.bookingsCacheKey()
 : null;
 if (!key) return null;
 const cache = JSON.parse(localStorage.getItem(key) || "[]");
 if (!Array.isArray(cache)) return null;
 return cache.find((row) => row && row.booking_id && bookingMatchesEvent(row, eventId, currentEventData) && isActiveBookingRow(row)) || null;
 } catch (_) {
 return null;
 }
}

async function fetchMyBookingForEvent(eventId) {
 if (!eventId) return null;
 try {
 const res = await authFetch(`${getApiRoot()}/api/bookings/my-bookings`, { allowGuest: true });
 if (!res.ok) return null;
 const rows = await res.json();
 if (!Array.isArray(rows)) return null;
 return rows.find((row) => row && row.booking_id && bookingMatchesEvent(row, eventId, currentEventData) && isActiveBookingRow(row)) || null;
 } catch (_) {
 return null;
 }
}

async function fetchRegistrationStatus(eventId) {
 if (!eventId) return { state: "new" };
 await readyAuthSession();
 const loggedIn = window.JodAuth && typeof window.JodAuth.isLoggedIn === "function"
 ? window.JodAuth.isLoggedIn()
 : false;
 let status = { state: "new" };
 let apiOk = false;
 if (loggedIn) {
 try {
 const res = await authFetch(
 `${getApiRoot()}/api/bookings/registration-status?event_id=${encodeURIComponent(eventId)}`,
 { allowGuest: true }
 );
 if (res.ok) {
 apiOk = true;
 const data = await res.json();
 if (data && data.state) status = data;
 }
 } catch (_) {}
 }
 if (status.state === "ticket" && status.booking_id) return status;
 if (loggedIn && apiOk && status.state !== "ticket") return status;
 const mine = loggedIn ? await fetchMyBookingForEvent(eventId) : null;
 if (mine) {
 const row = ticketStateFromBooking(mine);
 row.qr_token = mine.qr_token || null;
 return row;
 }
 const cached = findCachedBookingForEvent(eventId);
 if (cached) {
 const row = ticketStateFromBooking(cached);
 row.qr_token = cached.qr_token || null;
 return row;
 }
 return status;
}

function setBookNowLabels(label) {
 document.querySelectorAll(".btn-book-now").forEach((btn) => {
 if (btn.classList.contains("btn-view-ticket")) return;
 btn.textContent = label;
 });
}

function ordersPageHref() {
 if (window.JodUrls && typeof window.JodUrls.prettyHref === "function") {
 return window.JodUrls.prettyHref("orders.html");
 }
 return "orders.html";
}

function setPostPurchaseLinks(bookingId) {
 // View Ticket goes to Your Orders so every ticket in a multi-ticket
 // booking is reachable rather than jumping to a single QR page.
 const agendaHref = bookingId
 ? `agenda.html?id=${encodeURIComponent(bookingId)}`
 : "orders.html";
 const ordersHref = ordersPageHref();
 document.querySelectorAll(".post-purchase-actions [data-action='view-ticket']").forEach((el) => {
 el.setAttribute("href", ordersHref);
 });
 document.querySelectorAll(".post-purchase-actions [data-action='view-agenda']").forEach((el) => {
 el.setAttribute("href", agendaHref);
 });
}

function showPostPurchaseActions(bookingId) {
 hasIssuedTicket = true;
 setPostPurchaseLinks(bookingId);
 // Keep Buy Ticket visible so the same user can purchase again for this event.
 document.querySelectorAll(".btn-book-now").forEach((btn) => {
 if (btn.classList.contains("btn-view-ticket")) return;
 btn.hidden = false;
 btn.style.removeProperty("display");
 if (!btn.disabled) btn.textContent = "Buy Ticket";
 });
 document.querySelectorAll(".post-purchase-actions").forEach((el) => {
 el.hidden = false;
 });
 document.querySelectorAll(".bar-price-group p").forEach((el) => {
 el.dataset.defaultLabel = el.dataset.defaultLabel || el.textContent;
 el.textContent = "Your ticket";
 });
}

function hidePostPurchaseActions() {
 hasIssuedTicket = false;
 document.querySelectorAll(".btn-book-now").forEach((btn) => {
 if (btn.classList.contains("btn-view-ticket")) return;
 btn.hidden = false;
 btn.style.removeProperty("display");
 });
 document.querySelectorAll(".post-purchase-actions").forEach((el) => {
 el.hidden = true;
 });
 document.querySelectorAll(".bar-price-group p").forEach((el) => {
 el.textContent = document.querySelector(".ticket-type-option.selected") ? "Total" : (el.dataset.defaultLabel || "Starts from");
 });
}

async function applyBookingCtaState(eventId) {
 const status = await fetchRegistrationStatus(eventId);
 const hasTicket = Boolean(status.has_ticket || status.state === "ticket" || status.booking_id);
 const closedReason = window.JodEventsPublic && typeof window.JodEventsPublic.ticketSalesClosedReason === "function" && currentEventData
 ? window.JodEventsPublic.ticketSalesClosedReason(currentEventData)
 : "";
 if (hasTicket) {
 showPostPurchaseActions(status.booking_id);
 } else {
 hidePostPurchaseActions();
 }
 if (closedReason) {
 const ended = window.JodEventsPublic.getEventPhase(currentEventData) === "ended";
 setBuyTicketEnabled(false, ended ? "Event ended" : "Event live");
 } else if (hasTicket) {
 setBuyTicketEnabled(true, "Buy Ticket");
 } else {
 setBookNowLabels("Buy Ticket");
 }
 return status;
}

async function triggerBookingModal() {
 const eventId = (currentEventData && currentEventData.id) || eventLookupKey();

 if (!eventId || !currentEventData) {
 showToast("This event is currently unavailable.");
 return;
 }
 const EP = window.JodEventsPublic;
 const closedReason = EP && typeof EP.ticketSalesClosedReason === "function"
 ? EP.ticketSalesClosedReason(currentEventData)
 : "";
 if (closedReason) {
 showToast(closedReason);
 return;
 }
 if (EP && typeof EP.visibleTicketTypes === "function") {
 const live = EP.visibleTicketTypes(currentEventData);
 if (!live.length && Array.isArray(currentEventData.ticket_types) && currentEventData.ticket_types.length) {
 showToast("This ticket offer is not on sale right now.");
 return;
 }
 }

 let ticketType = typeof currentSelectedTicketType !== "undefined" ? currentSelectedTicketType : "General Admission";
 const activeOptName = document.querySelector('.ticket-type-option.selected .ticket-name');
 if (activeOptName && activeOptName.textContent.trim()) {
 ticketType = activeOptName.textContent.trim();
 }
 const price = typeof currentSelectedPrice !== "undefined" ? currentSelectedPrice : 0;

 const status = await fetchRegistrationStatus(eventId);
 // Holding a ticket must not block another purchase. Resume only real payment_pending.
 if (status.state === "ticket") {
 status.state = "new";
 status.ticket_type = null;
 status.price = null;
 }

 const pendingTicket = status.ticket_type || ticketType;
 const pendingPrice = (status.price != null && status.price !== "") ? status.price : price;
 const selectedOpt = document.querySelector(".ticket-type-option.selected");
 const types = (currentEventData && Array.isArray(currentEventData.ticket_types)) ? currentEventData.ticket_types : [];
 const ticketKey = String(pendingTicket || "").replace(/\+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
 const matchedTicket = types.find((item) => {
 const name = String((item && (item.name || item.ticket_name || item.type)) || "").replace(/\+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
 return name && name === ticketKey;
 });
 const pendingQr = (matchedTicket && (matchedTicket.payment_qr_url || matchedTicket.qr_url || matchedTicket.payment_qr))
 || (selectedOpt && selectedOpt.dataset && selectedOpt.dataset.paymentQr)
 || currentSelectedPaymentQr
 || "";
 try {
 sessionStorage.setItem("jod_pending_ticket_bill", JSON.stringify({
 eventId: eventId,
 eventTitle: status.event_title || (currentEventData && currentEventData.title) || "",
 venue: status.venue || (currentEventData && (currentEventData.venue || currentEventData.location)) || "",
 ticket: pendingTicket,
 price: String(pendingPrice),
 quantity: selectedTicketQty(),
 offerId: (selectedOfferMeta().offerId) || (matchedTicket && matchedTicket.offer_id) || "",
 pricingType: (selectedOfferMeta().pricing) || (matchedTicket && matchedTicket.pricing_type) || "",
 packageQuantity: (selectedOfferMeta().packageQty) || Number(matchedTicket && matchedTicket.package_quantity) || 0,
 bulkOffers: (selectedOfferMeta().pricing === "per_person" || selectedOfferMeta().pricing === "package") ? [] : bulkOffersFromPurchase(currentTicketPurchase),
 paymentQrUrl: pendingQr,
 accessKey: membersAccessKey,
 priceNote: String((selectedOpt && selectedOpt.dataset && selectedOpt.dataset.note)
 || (currentTicketPurchase && currentTicketPurchase.price_note)
 || (currentEventData && currentEventData.ticket_purchase && currentEventData.ticket_purchase.price_note)
 || "")
 }));
 } catch (_) {}

 const regUrl = new URL("published-form.html", window.location.href);
 regUrl.searchParams.set("eventId", eventId);
 regUrl.searchParams.set("ticket", pendingTicket);
 regUrl.searchParams.set("price", String(pendingPrice));
 regUrl.searchParams.set("v", "23");
 // Always open the registration form from Buy Ticket. Never skip to billing —
 // resume=payment raced auth and skipped the form for hosts testing as attendees.
 window.location.href = regUrl.toString();
}
