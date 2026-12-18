/*
 * N & L / А good place — Autonomous Wedding Gallery App
 * 100% static, 0 external network requests, Cookie-backed Favorites, AI Face Filter,
 * Streaming client-side ZIP download, Lightbox with zoom/pan/swipe/slideshow, QR & vCard.
 */
(function () {
  "use strict";

  const DATA = window.GALLERY_DATA || { title: "N & L / А good place", date: "04.09.2026", photos: [], photographer: {} };
  const FACES = (window.FACES_DATA && Array.isArray(window.FACES_DATA.people))
    ? window.FACES_DATA.people.filter((p) => !p.hidden)
    : [];

  const PHOTOS = DATA.photos || [];
  const PHOTO_BY_ID = new Map(PHOTOS.map((p) => [p.id, p]));
  const COOKIE_NAME = "nl_fav_v1";

  // Russian month formatter matching Vigbo Cover #4 (e.g. "04.09.2026" -> "4 сентября 2026")
  const RU_MONTHS = [
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря"
  ];
  function formatRuDate(dStr) {
    const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec((dStr || "").trim());
    if (!m) return dStr || "";
    const day = parseInt(m[1], 10);
    const mon = parseInt(m[2], 10) - 1;
    return `${day} ${RU_MONTHS[mon] || m[2]} ${m[3]}`;
  }

  function pluralPhotos(n) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return `${n} фото`;
    return `${n} фото`;
  }

  // =========================================================
  // 1. FAVORITES BITMASK STORAGE IN COOKIES (+ localStorage mirror)
  //    694 photos = 87 bytes = 116 URL-safe Base64 chars (<3% of 4KB cookie limit!)
  // =========================================================
  function encodeBitmask(idSet) {
    if (!idSet || idSet.size === 0) return "";
    const byteLen = Math.ceil((PHOTOS.length + 1) / 8);
    const bytes = new Uint8Array(byteLen);
    idSet.forEach((id) => {
      if (id >= 1 && id <= PHOTOS.length) {
        bytes[id >> 3] |= 1 << (id & 7);
      }
    });
    // Trim trailing zero bytes for compact URLs
    let last = bytes.length - 1;
    while (last >= 0 && bytes[last] === 0) last--;
    if (last < 0) return "";
    let bin = "";
    for (let i = 0; i <= last; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeBitmask(b64) {
    const set = new Set();
    if (!b64) return set;
    try {
      let norm = b64.replace(/-/g, "+").replace(/_/g, "/");
      while (norm.length % 4 !== 0) norm += "=";
      const bin = atob(norm);
      for (let i = 0; i < bin.length; i++) {
        const byte = bin.charCodeAt(i);
        if (!byte) continue;
        for (let b = 0; b < 8; b++) {
          if (byte & (1 << b)) {
            const id = (i << 3) + b;
            if (PHOTO_BY_ID.has(id)) set.add(id);
          }
        }
      }
    } catch (_) {}
    return set;
  }

  function readCookie(name) {
    const parts = (document.cookie || "").split(";");
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].trim();
      if (p.startsWith(name + "=")) {
        return decodeURIComponent(p.slice(name.length + 1));
      }
    }
    return "";
  }

  function loadFavorites() {
    const fromCookie = readCookie(COOKIE_NAME);
    if (fromCookie) return decodeBitmask(fromCookie);
    try {
      const fromLs = localStorage.getItem(COOKIE_NAME);
      if (fromLs) return decodeBitmask(fromLs);
    } catch (_) {}
    return new Set();
  }

  function saveFavorites(favSet) {
    const encoded = encodeBitmask(favSet);
    // 10 years Max-Age cookie
    document.cookie = `${COOKIE_NAME}=${encodeURIComponent(encoded)}; Max-Age=315360000; Path=/; SameSite=Lax`;
    try {
      if (encoded) localStorage.setItem(COOKIE_NAME, encoded);
      else localStorage.removeItem(COOKIE_NAME);
    } catch (_) {}
  }

  // =========================================================
  // 2. APPLICATION STATE
  // =========================================================
  const state = {
    favorites: loadFavorites(),
    sharedSelection: null, // Set<number> if viewing a ?fav=... link
    activeTab: "all",      // "all" | "faces" | "favorites" | "shared"
    facePanelOpen: false,
    facesExpanded: false,
    selectedFaceIds: new Set(),
    faceMatchMode: "any",  // "any" | "all"
    visiblePhotos: PHOTOS,
    columnCount: 4,
    // Lightbox state
    lbOpen: false,
    lbIndex: 0,
    lbZoom: 1,
    lbPanX: 0,
    lbPanY: 0,
    lbSlideshowTimer: null,
    // Download state
    dlScope: "all",
    dlAbort: null,
  };

  // =========================================================
  // 3. DOM REFERENCES & HELPERS
  // =========================================================
  const $ = (id) => document.getElementById(id);

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("is-shown");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("is-shown"), 2600);
  }

  function getColumnCount() {
    const w = window.innerWidth;
    if (w < 640) return 2;
    if (w < 1180) return 3;
    return 4;
  }

  // =========================================================
  // 4. FILTERING & COMPUTED VISIBLE PHOTOS
  // =========================================================
  function computeFaceFilteredPhotos() {
    if (state.selectedFaceIds.size === 0) return PHOTOS;
    const chosen = FACES.filter((p) => state.selectedFaceIds.has(p.id));
    if (chosen.length === 0) return PHOTOS;

    let idSet;
    if (state.faceMatchMode === "all" && chosen.length > 1) {
      idSet = new Set(chosen[0].photos);
      for (let i = 1; i < chosen.length; i++) {
        const nextSet = new Set(chosen[i].photos);
        idSet = new Set([...idSet].filter((id) => nextSet.has(id)));
      }
    } else {
      idSet = new Set();
      chosen.forEach((p) => p.photos.forEach((id) => idSet.add(id)));
    }
    return PHOTOS.filter((ph) => idSet.has(ph.id));
  }

  function recomputeVisiblePhotos() {
    if (state.activeTab === "shared" && state.sharedSelection) {
      state.visiblePhotos = PHOTOS.filter((p) => state.sharedSelection.has(p.id));
    } else if (state.activeTab === "favorites") {
      state.visiblePhotos = PHOTOS.filter((p) => state.favorites.has(p.id));
    } else if (state.selectedFaceIds.size > 0) {
      state.visiblePhotos = computeFaceFilteredPhotos();
    } else {
      state.visiblePhotos = PHOTOS;
    }
  }

  // =========================================================
  // 5. RENDER FACE FILTER PANEL
  // =========================================================
  function renderFaceFilter() {
    const tabFaces = $("tabFaces");
    const btnToggleFaces = $("btnToggleFaces");
    const mobFacesBtn = $("mobFacesBtn");

    if (FACES.length === 0) {
      if (tabFaces) tabFaces.style.display = "none";
      if (btnToggleFaces) btnToggleFaces.parentElement.style.display = "none";
      if (mobFacesBtn) mobFacesBtn.style.display = "none";
      return;
    }

    $("countFaces").textContent = String(FACES.length);
    const panel = $("faceFilterPanel");
    panel.classList.toggle("is-open", state.facePanelOpen);

    const track = $("faceAvatarsTrack");
    track.classList.toggle("is-expanded", state.facesExpanded);
    $("btnExpandFaces").textContent = state.facesExpanded ? "Свернуть список" : `Показать всех (${FACES.length})`;

    const selCount = state.selectedFaceIds.size;
    $("btnClearFaces").style.display = selCount > 0 ? "inline-block" : "none";
    $("faceMatchModeGroup").style.display = selCount > 1 ? "inline-flex" : "none";

    // Mode toggle state
    document.querySelectorAll(".face-filter-mode__btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.mode === state.faceMatchMode);
    });

    // Badges
    const deskBadge = $("badgeSelectedFaces");
    const mobBadge = $("mobFacesBadge");
    if (selCount > 0) {
      deskBadge.style.display = "inline-flex";
      deskBadge.textContent = String(selCount);
      mobBadge.classList.add("is-shown");
      mobBadge.textContent = String(selCount);
    } else {
      deskBadge.style.display = "none";
      mobBadge.classList.remove("is-shown");
    }
    btnToggleFaces.classList.toggle("is-active", state.facePanelOpen || selCount > 0);
    mobFacesBtn.classList.toggle("is-active", state.facePanelOpen || selCount > 0);

    // Summary line
    if (selCount === 0) {
      $("faceFilterSummary").textContent = "Нажмите на портрет гостя, чтобы показать все фото с ним";
    } else {
      const matched = computeFaceFilteredPhotos().length;
      $("faceFilterSummary").textContent = `Найдено ${pluralPhotos(matched)} (выбрано людей: ${selCount})`;
    }

    // Populate avatar chips once, then toggle classes cleanly
    if (track.children.length !== FACES.length) {
      track.innerHTML = "";
      FACES.forEach((person, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "face-chip";
        btn.dataset.personId = person.id;
        const label = person.name && person.name.trim() ? person.name.trim() : `Гость ${idx + 1}`;
        btn.title = `${label} (${pluralPhotos(person.count)})`;
        btn.innerHTML = `
          <span class="face-chip__ring">
            <img class="face-chip__img" src="./${person.avatar}" alt="${label}" loading="lazy" />
            <span class="face-chip__check">
              <svg width="11" height="9" viewBox="0 0 14 10" fill="none">
                <path d="M5.5 8.5l-4-3m4 3l7-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </span>
          </span>
          ${person.name && person.name.trim() ? `<span class="face-chip__name">${person.name.trim()}</span>` : ""}
          <span class="face-chip__count">${person.count}</span>
        `;
        btn.addEventListener("click", () => togglePersonSelection(person.id));
        track.appendChild(btn);
      });
    }

    Array.from(track.children).forEach((chip) => {
      chip.classList.toggle("is-selected", state.selectedFaceIds.has(chip.dataset.personId));
    });
  }

  function togglePersonSelection(personId) {
    if (state.activeTab === "favorites" || state.activeTab === "shared") {
      state.activeTab = "faces";
      state.sharedSelection = null;
    }
    if (state.selectedFaceIds.has(personId)) {
      state.selectedFaceIds.delete(personId);
    } else {
      state.selectedFaceIds.add(personId);
    }
    if (state.selectedFaceIds.size === 1) {
      const onlyId = [...state.selectedFaceIds][0];
      history.replaceState(null, "", `#person-${onlyId}`);
    } else if (state.selectedFaceIds.size === 0) {
      if (location.hash.startsWith("#person-")) {
        history.replaceState(null, "", location.pathname + location.search);
      }
    }
    refreshUI(true);
  }

  // =========================================================
  // 6. TABS, BADGES & CONTEXT BAR
  // =========================================================
  function updateCountersAndBars() {
    const favCount = state.favorites.size;
    $("countAll").textContent = String(PHOTOS.length);
    $("countFavorites").textContent = String(favCount);

    const badgeFav = $("badgeFavorites");
    const mobFavBadge = $("mobFavBadge");
    if (favCount > 0) {
      badgeFav.style.display = "inline-flex";
      badgeFav.textContent = String(favCount);
      mobFavBadge.classList.add("is-shown");
      mobFavBadge.textContent = String(favCount);
    } else {
      badgeFav.style.display = "none";
      mobFavBadge.classList.remove("is-shown");
    }

    // Active tab underline
    document.querySelectorAll(".gallery-tab").forEach((btn) => {
      const t = btn.dataset.tab;
      const active =
        (t === "favorites" && state.activeTab === "favorites") ||
        (t === "faces" && (state.activeTab === "faces" || (state.activeTab === "all" && state.selectedFaceIds.size > 0))) ||
        (t === "all" && state.activeTab === "all" && state.selectedFaceIds.size === 0);
      btn.classList.toggle("is-active", active);
    });
    $("mobFavBtn").classList.toggle("is-active", state.activeTab === "favorites");

    // Context bar (Favorites, Shared Selection, or Active Face Filter)
    const ctxBar = $("contextBar");
    const btnReset = $("btnResetContext");
    if (state.activeTab === "favorites") {
      ctxBar.classList.toggle("is-visible", favCount > 0);
      $("contextTitle").textContent = "Избранное";
      $("contextCount").textContent = pluralPhotos(favCount);
      $("btnDownloadContextLabel").textContent = `Скачать избранное (${favCount})`;
      btnReset.style.display = "none";
    } else if (state.activeTab === "shared" && state.sharedSelection) {
      const cnt = state.visiblePhotos.length;
      ctxBar.classList.add("is-visible");
      $("contextTitle").textContent = "Подборка фотографий по ссылке";
      $("contextCount").textContent = pluralPhotos(cnt);
      $("btnDownloadContextLabel").textContent = `Скачать подборку (${cnt})`;
      btnReset.style.display = "inline-flex";
    } else if (state.selectedFaceIds.size > 0) {
      const cnt = state.visiblePhotos.length;
      ctxBar.classList.toggle("is-visible", cnt > 0);
      const names = FACES
        .filter((p) => state.selectedFaceIds.has(p.id))
        .map((p) => (p.name && p.name.trim() ? p.name.trim() : null))
        .filter(Boolean);
      $("contextTitle").textContent = names.length ? `Фильтр: ${names.join(", ")}` : "Фильтр по людям";
      $("contextCount").textContent = pluralPhotos(cnt);
      $("btnDownloadContextLabel").textContent = `Скачать эти фото (${cnt})`;
      btnReset.style.display = "inline-flex";
    } else {
      ctxBar.classList.remove("is-visible");
    }
  }

  // =========================================================
  // 7. SHORTEST-COLUMN VERTICAL MASONRY GRID
  // =========================================================
  const HEART_OUTLINE_SVG = `<svg width="17" height="15" viewBox="0 0 18 16" fill="none"><path d="M9 15c-.23 0-.45-.08-.62-.23-.65-.56-1.27-1.08-1.82-1.54C4.95 11.88 3.56 10.71 2.59 9.56 1.5 8.28 1 7.06 1 5.73c0-1.29.45-2.49 1.27-3.36C3.1 1.49 4.23 1 5.47 1c1.38 0 2.64.61 3.53 1.71C9.89 1.61 11.15 1 12.53 1c1.24 0 2.37.49 3.2 1.37.82.87 1.27 2.07 1.27 3.36 0 1.33-.5 2.55-1.59 3.83-.97 1.15-2.36 2.32-3.97 3.67-.55.46-1.17.98-1.82 1.54-.17.15-.39.23-.62.23Z" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const HEART_FILLED_SVG = `<svg width="16" height="14" viewBox="0 0 18 16" fill="currentColor"><path d="M9 15c-.23 0-.45-.08-.62-.23-.65-.56-1.27-1.08-1.82-1.54C4.95 11.88 3.56 10.71 2.59 9.56 1.5 8.28 1 7.06 1 5.73c0-1.29.45-2.49 1.27-3.36C3.1 1.49 4.23 1 5.47 1c1.38 0 2.64.61 3.53 1.71C9.89 1.61 11.15 1 12.53 1c1.24 0 2.37.49 3.2 1.37.82.87 1.27 2.07 1.27 3.36 0 1.33-.5 2.55-1.59 3.83-.97 1.15-2.36 2.32-3.97 3.67-.55.46-1.17.98-1.82 1.54-.17.15-.39.23-.62.23Z"/></svg>`;
  const DL_SMALL_SVG = `<svg width="15" height="15" viewBox="0 0 18 18" fill="none"><path d="M17 12v3.333c0 .92-.796 1.667-1.778 1.667H2.778C1.796 17 1 16.254 1 15.333V12m3-5l5 5 5-5m-5 5V1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const SHARE_SMALL_SVG = `<svg width="15" height="15" viewBox="0 0 18 18" fill="none"><path d="M17 12v3.333C17 16.254 16.204 17 15.222 17H2.778C1.796 17 1 16.254 1 15.333V12M14 6L9 1 4 6m5-5v11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  function createPhotoCard(photo, indexInVisible) {
    const isFav = state.favorites.has(photo.id);
    const card = document.createElement("article");
    card.className = "photo-card" + (isFav ? " is-fav" : "");
    card.id = `photo-card-${photo.id}`;
    card.dataset.photoId = String(photo.id);
    card.dataset.visIndex = String(indexInVisible);
    card.style.aspectRatio = `${photo.w} / ${photo.h}`;

    const img = document.createElement("img");
    img.className = "photo-card__img";
    img.src = `./photos/thumbs/${photo.file}`;
    img.alt = photo.name || `Фото ${photo.id}`;
    img.loading = indexInVisible < 12 ? "eager" : "lazy";
    img.decoding = "async";
    if (img.complete) img.classList.add("is-loaded");
    else img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });

    const favPin = document.createElement("button");
    favPin.type = "button";
    favPin.className = "photo-card__fav-pin";
    favPin.dataset.action = "fav";
    favPin.title = "Удалить из избранного";
    favPin.innerHTML = HEART_FILLED_SVG;

    const overlay = document.createElement("div");
    overlay.className = "photo-card__overlay";

    const actions = document.createElement("div");
    actions.className = "photo-card__actions";
    actions.innerHTML = `
      <button type="button" class="photo-card__btn ${isFav ? "is-fav" : ""}" data-action="fav" title="${isFav ? "Удалить из избранного" : "Добавить в избранное"}">
        ${isFav ? HEART_FILLED_SVG : HEART_OUTLINE_SVG}
      </button>
      <button type="button" class="photo-card__btn" data-action="download" title="Скачать фото">
        ${DL_SMALL_SVG}
      </button>
      <button type="button" class="photo-card__btn" data-action="share" title="Поделиться фото">
        ${SHARE_SMALL_SVG}
      </button>
    `;

    card.append(img, favPin, overlay, actions);
    return card;
  }

  function renderMasonryGrid() {
    const grid = $("masonryGrid");
    const empty = $("emptyState");
    const list = state.visiblePhotos;

    if (list.length === 0) {
      grid.innerHTML = "";
      empty.classList.add("is-visible");
      if (state.activeTab === "favorites") {
        $("emptyTitle").textContent = "В «Избранном» пока ничего нет";
        $("emptyDesc").textContent = "Нажмите на сердечко на любой фотографии, чтобы сохранить кадры в свою подборку и скачать их одним архивом.";
      } else {
        $("emptyTitle").textContent = "Совместных фотографий не найдено";
        $("emptyDesc").textContent = "Попробуйте переключить режим поиска на «Любой из выбранных» или сбросить фильтр по лицам.";
      }
      return;
    }

    empty.classList.remove("is-visible");
    const colsCount = getColumnCount();
    state.columnCount = colsCount;

    const cols = [];
    const heights = new Float64Array(colsCount);
    for (let c = 0; c < colsCount; c++) {
      const colEl = document.createElement("div");
      colEl.className = "masonry-col";
      cols.push(colEl);
    }

    for (let i = 0; i < list.length; i++) {
      const ph = list[i];
      let targetCol = 0;
      for (let c = 1; c < colsCount; c++) {
        if (heights[c] < heights[targetCol]) targetCol = c;
      }
      cols[targetCol].appendChild(createPhotoCard(ph, i));
      heights[targetCol] += ph.h / Math.max(1, ph.w) + 0.015;
    }

    grid.replaceChildren(...cols);
  }

  function toggleFavorite(photoId) {
    const nowFav = !state.favorites.has(photoId);
    if (nowFav) state.favorites.add(photoId);
    else state.favorites.delete(photoId);
    saveFavorites(state.favorites);

    // Update card DOM in-place without re-rendering all 694 cards (unless removing from Favorites tab!)
    if (state.activeTab === "favorites" && !nowFav) {
      recomputeVisiblePhotos();
      renderMasonryGrid();
    } else {
      const card = $(`photo-card-${photoId}`);
      if (card) {
        card.classList.toggle("is-fav", nowFav);
        const favBtn = card.querySelector('.photo-card__actions [data-action="fav"]');
        if (favBtn) {
          favBtn.classList.toggle("is-fav", nowFav);
          favBtn.title = nowFav ? "Удалить из избранного" : "Добавить в избранное";
          favBtn.innerHTML = nowFav ? HEART_FILLED_SVG : HEART_OUTLINE_SVG;
        }
      }
    }

    updateCountersAndBars();
    if (state.lbOpen) updateLightboxFavState();
    showToast(nowFav ? "Добавлено в избранное" : "Удалено из избранного");
  }

  function downloadSinglePhoto(photo) {
    if (!photo) return;
    const a = document.createElement("a");
    a.href = `./photos/full/${photo.file}`;
    a.download = photo.name || `фото-${photo.id}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // =========================================================
  // 8. FULLSCREEN LIGHTBOX VIEWER (Zoom, Pan, Swipe, Slideshow)
  // =========================================================
  function openLightbox(visIndex) {
    if (!state.visiblePhotos.length) return;
    state.lbIndex = Math.max(0, Math.min(state.visiblePhotos.length - 1, visIndex));
    state.lbOpen = true;
    resetLightboxZoom();
    $("lightbox").classList.add("is-open");
    document.body.classList.add("lock-scroll");
    renderLightboxSlide();
  }

  function closeLightbox() {
    stopSlideshow();
    state.lbOpen = false;
    $("lightbox").classList.remove("is-open");
    document.body.classList.remove("lock-scroll");
    if (location.hash.startsWith("#photo-")) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }

  function resetLightboxZoom() {
    state.lbZoom = 1;
    state.lbPanX = 0;
    state.lbPanY = 0;
    applyLightboxTransform();
    $("lbZoomBtn").classList.remove("is-active");
  }

  function applyLightboxTransform() {
    const img = $("lbImg");
    img.style.transform = `translate3d(${state.lbPanX}px, ${state.lbPanY}px, 0) scale(${state.lbZoom})`;
  }

  function updateLightboxFavState() {
    const photo = state.visiblePhotos[state.lbIndex];
    if (!photo) return;
    const isFav = state.favorites.has(photo.id);
    const btn = $("lbFavBtn");
    const path = $("lbFavPath");
    btn.classList.toggle("is-fav", isFav);
    path.setAttribute("fill", isFav ? "currentColor" : "none");
  }

  function renderLightboxSlide() {
    const list = state.visiblePhotos;
    if (!list.length) return closeLightbox();
    const photo = list[state.lbIndex];
    $("lbCounter").textContent = `${state.lbIndex + 1} / ${list.length}`;

    const img = $("lbImg");
    img.src = `./photos/full/${photo.file}`;
    img.alt = photo.name || `Фото ${photo.id}`;
    updateLightboxFavState();
    history.replaceState(null, "", `#photo-${photo.id}`);

    // Preload adjacent full-res photos
    [-1, 1].forEach((delta) => {
      const nIdx = (state.lbIndex + delta + list.length) % list.length;
      const pre = new Image();
      pre.src = `./photos/full/${list[nIdx].file}`;
    });
  }

  function stepLightbox(delta) {
    const len = state.visiblePhotos.length;
    if (!len) return;
    resetLightboxZoom();
    state.lbIndex = (state.lbIndex + delta + len) % len;
    renderLightboxSlide();
  }

  function toggleSlideshow() {
    if (state.lbSlideshowTimer) {
      stopSlideshow();
    } else {
      $("lbPlayBtn").classList.add("is-active");
      $("lbPlayIcon").innerHTML = `<rect x="5" y="4" width="3.2" height="12" rx="1" fill="currentColor"/><rect x="11.8" y="4" width="3.2" height="12" rx="1" fill="currentColor"/>`;
      state.lbSlideshowTimer = setInterval(() => stepLightbox(1), 3200);
    }
  }

  function stopSlideshow() {
    if (state.lbSlideshowTimer) {
      clearInterval(state.lbSlideshowTimer);
      state.lbSlideshowTimer = null;
    }
    $("lbPlayBtn").classList.remove("is-active");
    $("lbPlayIcon").innerHTML = `<path d="M5 3.5v13l11-6.5L5 3.5Z" fill="currentColor"/>`;
  }

  function toggleLightboxZoom() {
    if (state.lbZoom > 1.05) {
      resetLightboxZoom();
    } else {
      state.lbZoom = 2.35;
      state.lbPanX = 0;
      state.lbPanY = 0;
      applyLightboxTransform();
      $("lbZoomBtn").classList.add("is-active");
    }
  }

  function setupLightboxGestures() {
    const stage = $("lbStage");
    const img = $("lbImg");
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let basePanX = 0;
    let basePanY = 0;
    let lastTap = 0;

    stage.addEventListener("dblclick", (e) => {
      if (e.target.closest("button")) return;
      toggleLightboxZoom();
    });

    stage.addEventListener("wheel", (e) => {
      if (!state.lbOpen) return;
      e.preventDefault();
      const next = Math.max(1, Math.min(4, state.lbZoom - e.deltaY * 0.004));
      state.lbZoom = next;
      if (next <= 1.02) {
        state.lbZoom = 1;
        state.lbPanX = 0;
        state.lbPanY = 0;
      }
      $("lbZoomBtn").classList.toggle("is-active", state.lbZoom > 1.05);
      applyLightboxTransform();
    }, { passive: false });

    stage.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const now = Date.now();
      if (now - lastTap < 280 && e.pointerType === "touch") {
        toggleLightboxZoom();
        lastTap = 0;
        return;
      }
      lastTap = now;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      basePanX = state.lbPanX;
      basePanY = state.lbPanY;
      img.classList.add("is-dragging");
    });

    window.addEventListener("pointermove", (e) => {
      if (!dragging || !state.lbOpen) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (state.lbZoom > 1.05) {
        state.lbPanX = basePanX + dx;
        state.lbPanY = basePanY + dy;
        applyLightboxTransform();
      }
    });

    window.addEventListener("pointerup", (e) => {
      if (!dragging) return;
      dragging = false;
      img.classList.remove("is-dragging");
      if (state.lbZoom <= 1.05) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          stepLightbox(dx < 0 ? 1 : -1);
        }
      }
    });
  }

  // =========================================================
  // 9. MODALS: DOWNLOAD ZIP, SHARE (LINK + QR), VISIT CARD (.VCF)
  // =========================================================
  function openModal(id) {
    $(id).classList.add("is-open");
    document.body.classList.add("lock-scroll");
  }

  function closeModal(id) {
    if (id === "downloadModal" && state.dlAbort) return; // keep open if actively downloading unless canceled
    $(id).classList.remove("is-open");
    if (!state.lbOpen) document.body.classList.remove("lock-scroll");
  }

  function openDownloadModal(preferredScope) {
    const favCount = state.favorites.size;
    const facePhotos = state.selectedFaceIds.size > 0 ? computeFaceFilteredPhotos() : [];

    $("dlQtyAll").textContent = `${PHOTOS.length} шт`;
    $("dlQtyFavorites").textContent = `${favCount} шт`;
    $("dlOptFavorites").setAttribute("aria-disabled", favCount === 0 ? "true" : "false");

    const optFaces = $("dlOptFaces");
    if (facePhotos.length > 0) {
      optFaces.style.display = "flex";
      $("dlQtyFaces").textContent = `${facePhotos.length} шт`;
    } else {
      optFaces.style.display = "none";
    }

    let scope = preferredScope || "all";
    if (scope === "favorites" && favCount === 0) scope = "all";
    if (scope === "faces" && facePhotos.length === 0) scope = "all";
    selectDownloadScope(scope);

    openModal("downloadModal");
  }

  function selectDownloadScope(scope) {
    state.dlScope = scope;
    document.querySelectorAll(".dl-option").forEach((el) => {
      el.classList.toggle("is-selected", el.dataset.dlScope === scope);
    });
  }

  async function startBulkZipDownload() {
    if (state.dlAbort) return;
    let targetPhotos = PHOTOS;
    let zipName = "N-L-wedding-2026.zip";

    if (state.dlScope === "favorites") {
      targetPhotos = PHOTOS.filter((p) => state.favorites.has(p.id));
      zipName = "N-L-wedding-favorites.zip";
    } else if (state.dlScope === "faces") {
      targetPhotos = computeFaceFilteredPhotos();
      zipName = "N-L-wedding-selected-people.zip";
    } else if (state.dlScope === "shared" && state.sharedSelection) {
      targetPhotos = PHOTOS.filter((p) => state.sharedSelection.has(p.id));
      zipName = "N-L-wedding-selection.zip";
    }

    if (!targetPhotos.length) return;

    const ac = new AbortController();
    state.dlAbort = ac;

    $("dlProgress").classList.add("is-active");
    $("dlProgressFill").style.width = "0%";
    $("dlProgressLabel").textContent = `Скачивание: 0 / ${targetPhotos.length}`;
    $("dlProgressSize").textContent = "0 МБ";
    $("btnStartZipDownload").style.display = "none";
    $("btnCancelZipDownload").style.display = "inline-flex";

    try {
      const items = targetPhotos.map((p) => ({
        url: `./photos/full/${p.file}`,
        filename: p.name || `фото-${p.id}.jpg`,
      }));

      await window.GalleryZip.downloadAsZip(items, zipName, {
        concurrency: 6,
        signal: ac.signal,
        onProgress: ({ done, total, bytes }) => {
          const pct = Math.round((done / total) * 100);
          $("dlProgressFill").style.width = `${pct}%`;
          $("dlProgressLabel").textContent = done === total
            ? "Сборка ZIP-файла…"
            : `Загружено ${done} из ${total}`;
          $("dlProgressSize").textContent = `${(bytes / (1024 * 1024)).toFixed(0)} МБ`;
        },
      });
      showToast("ZIP-архив готов!");
      state.dlAbort = null;
      resetDownloadModalControls();
      closeModal("downloadModal");
    } catch (err) {
      state.dlAbort = null;
      resetDownloadModalControls();
      if (err && err.name === "AbortError") {
        showToast("Скачивание отменено");
      } else {
        showToast("Ошибка при сборке архива");
      }
    }
  }

  function resetDownloadModalControls() {
    $("dlProgress").classList.remove("is-active");
    $("btnStartZipDownload").style.display = "inline-flex";
    $("btnCancelZipDownload").style.display = "none";
  }

  function buildBaseUrl() {
    return location.origin === "null"
      ? location.href.split("#")[0].split("?")[0]
      : `${location.origin}${location.pathname}`;
  }

  function openShareModal(target) {
    // target: { type: 'gallery' | 'photo' | 'favorites' | 'faces', photo?: obj }
    const base = buildBaseUrl();
    let shareUrl = base;
    let title = "Поделиться галереей";
    let desc = "Скопируйте ссылку на свадебную галерею или отправьте её в мессенджер.";
    let shareText = `${DATA.title} (${DATA.date})`;

    if (target && target.type === "photo" && target.photo) {
      shareUrl = `${base}#photo-${target.photo.id}`;
      title = `Поделиться фото №${target.photo.id}`;
      desc = "Прямая ссылка сразу откроет эту фотографию в полноэкранном просмотре.";
      shareText = `${DATA.title} — фото №${target.photo.id}`;
    } else if (target && target.type === "favorites" && state.favorites.size > 0) {
      const mask = encodeBitmask(state.favorites);
      shareUrl = `${base}?fav=${mask}`;
      title = `Поделиться подборкой (${state.favorites.size} фото)`;
      desc = "По этой ссылке откроется ваша подборка отмеченных сердечком фотографий.";
      shareText = `${DATA.title} — подборка фотографий (${state.favorites.size} шт.)`;
    } else if (target && target.type === "faces" && state.selectedFaceIds.size > 0) {
      const ids = [...state.selectedFaceIds].join(",");
      shareUrl = `${base}#person-${ids}`;
      title = "Поделиться фотографиями гостя";
      desc = "Прямая ссылка сразу откроет отфильтрованные фотографии с выбранными людьми.";
    }

    $("shareModalTitle").textContent = title;
    $("shareModalDesc").textContent = desc;
    $("shareUrlInput").value = shareUrl;

    const encUrl = encodeURIComponent(shareUrl);
    const encTxt = encodeURIComponent(shareText);
    $("shareTgLink").href = `https://t.me/share/url?url=${encUrl}&text=${encTxt}`;
    $("shareWaLink").href = `https://wa.me/?text=${encTxt}%20${encUrl}`;
    $("shareVkLink").href = `https://vk.com/share.php?url=${encUrl}&title=${encTxt}`;

    const nativeBtn = $("btnNativeShare");
    if (navigator.share) {
      nativeBtn.style.display = "inline-flex";
      nativeBtn.onclick = () => {
        navigator.share({ title: DATA.title, text: shareText, url: shareUrl }).catch(() => {});
      };
    } else {
      nativeBtn.style.display = "none";
    }

    try {
      $("shareQrContainer").innerHTML = window.GalleryQR.renderSVG(shareUrl, 152);
    } catch (_) {
      $("shareQrContainer").innerHTML = "";
    }

    openModal("shareModal");
  }

  function openContactModal() {
    const ph = DATA.photographer || {};
    const qrTarget = ph.instagram || ph.telegram || "https://www.instagram.com/dobrolubov_d/";
    try {
      $("vcardQrContainer").innerHTML = window.GalleryQR.renderSVG(qrTarget, 164);
    } catch (_) {}
    openModal("contactModal");
  }

  function downloadPhotographerVcard() {
    const ph = DATA.photographer || {};
    const name = ph.name || "TWO DOBROLUBOVS PRDCTION";
    const phone = ph.phone || "+375299221900";
    const ig = ph.instagram || "https://www.instagram.com/dobrolubov_d/";
    const tg = ph.telegram || "https://t.me/Dobrolubov_d";
    const vk = ph.vkontakte || "https://vk.com/dobrolubov_d";

    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${name}`,
      `ORG:${name}`,
      `TEL;TYPE=CELL:${phone}`,
      `URL:${ig}`,
      `NOTE:Telegram: ${tg} | VK: ${vk}`,
      "END:VCARD"
    ].join("\r\n");

    const blob = new Blob([vcf], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "TWO-DOBROLUBOVS-PRDCTION.vcf";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    showToast("Контакт сохранён (.vcf)");
  }

  // =========================================================
  // 10. DEEP LINKS (?fav=... AND #photo-N / #person-pX)
  // =========================================================
  function applyUrlState() {
    const params = new URLSearchParams(location.search);
    const favParam = params.get("fav");
    if (favParam) {
      const shared = decodeBitmask(favParam);
      if (shared.size > 0) {
        state.sharedSelection = shared;
        state.activeTab = "shared";
      }
    }

    const hash = location.hash || "";
    if (hash.startsWith("#person-")) {
      const raw = hash.slice("#person-".length);
      const ids = raw.split(",").filter((id) => FACES.some((p) => p.id === id));
      if (ids.length) {
        state.selectedFaceIds = new Set(ids);
        state.facePanelOpen = true;
        state.activeTab = "faces";
      }
    }
  }

  function openHashPhotoIfPresent() {
    const m = /^#photo-(\d+)$/.exec(location.hash || "");
    if (!m) return;
    const pid = parseInt(m[1], 10);
    const idx = state.visiblePhotos.findIndex((p) => p.id === pid);
    if (idx !== -1) {
      openLightbox(idx);
    }
  }

  function refreshUI(scrollToHeader) {
    recomputeVisiblePhotos();
    renderFaceFilter();
    updateCountersAndBars();
    renderMasonryGrid();
    if (scrollToHeader) {
      const hdr = $("header");
      if (hdr && window.scrollY < hdr.offsetTop - 20) {
        hdr.scrollIntoView({ behavior: "smooth" });
      }
    }
  }

  // =========================================================
  // 11. INITIALIZATION & EVENT LISTENERS
  // =========================================================
  // Exact Vigbo cover title binary-search font fitter (ported verbatim from module 894102 for JOST)
  function countVisualLines(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set();
    for (const rect of range.getClientRects()) {
      if (rect.width > 0) tops.add(Math.round(rect.top));
    }
    return tops.size;
  }

  function fitCoverTitle() {
    const titleEl = $("coverTitle");
    const dateEl = $("coverDate");
    if (!titleEl) return;

    const lineHeightRatio = 1.05; // JOST
    const vw = window.innerWidth;
    const isMobile = window.matchMedia("(max-width: 768px)").matches;
    let rangePair = [80, 59];
    if (isMobile) {
      const m = { 320: [48, 30], 375: [48, 37], 430: [48, 42] };
      if (vw <= 320) rangePair = m[320];
      else if (vw >= 430) rangePair = m[430];
      else {
        const [loW, hiW] = vw <= 375 ? [320, 375] : [375, 430];
        const a = m[loW], b = m[hiW];
        const t = (vw - loW) / (hiW - loW);
        rangePair = [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t)];
      }
    }

    const titleCs = getComputedStyle(titleEl);
    const maxH = parseFloat(titleCs.maxHeight) || Infinity;
    let availH = maxH;
    if (dateEl) {
      const dateCs = getComputedStyle(dateEl);
      availH = maxH - (
        dateEl.offsetHeight +
        (parseFloat(dateCs.marginTop) || 0) +
        (parseFloat(dateCs.marginBottom) || 0) +
        (parseFloat(titleCs.marginBottom) || 0)
      );
    }

    const [maxFs, minFs] = rangePair;
    let lo = Math.ceil(Math.min(minFs, maxFs) / 2);
    let hi = maxFs;
    let best = lo;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const lh = Math.round(mid * lineHeightRatio);
      titleEl.style.fontSize = `${mid}px`;
      titleEl.style.lineHeight = `${lh}px`;
      const lines = countVisualLines(titleEl);
      if (lines <= 3 && lines * lh <= availH && titleEl.scrollWidth <= titleEl.clientWidth + 1) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    titleEl.style.fontSize = `${best}px`;
    titleEl.style.lineHeight = `${Math.round(best * lineHeightRatio)}px`;
  }

  function init() {
    // Cover metadata & exact Vigbo Odjx8q_animated trigger (module 295019)
    const titleEl = $("coverTitle");
    const dateEl = $("coverDate");
    const scrollBtn = $("scrollToGalleryBtn");
    const coverImg = $("coverImg");

    titleEl.textContent = DATA.title || "N & L / А good place";
    dateEl.textContent = formatRuDate(DATA.date || "04.09.2026");

    fitCoverTitle();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(fitCoverTitle).catch(() => {});
    }
    window.addEventListener("resize", () => requestAnimationFrame(fitCoverTitle));

    const activateCoverAnimations = () => {
      coverImg.classList.add("Odjx8q_loaded");
      titleEl.classList.add("Odjx8q_animated");
      dateEl.classList.add("Odjx8q_animated");
      scrollBtn.classList.add("Odjx8q_animated");
    };

    if (coverImg.complete) {
      activateCoverAnimations();
    } else {
      const fallback = setTimeout(activateCoverAnimations, 5000);
      coverImg.addEventListener("load", () => {
        clearTimeout(fallback);
        activateCoverAnimations();
      }, { once: true });
      coverImg.addEventListener("error", () => {
        clearTimeout(fallback);
        activateCoverAnimations();
      }, { once: true });
    }

    scrollBtn.addEventListener("click", () => {
      $("header").scrollIntoView({ behavior: "smooth" });
    });

    // Sticky header border + mobile pill bar visibility after scrolling past cover
    const updateScrollChrome = () => {
      const headerTop = $("header").getBoundingClientRect().top;
      $("header").classList.toggle("is-stuck", headerTop <= 1);
      const pastCover = window.scrollY > window.innerHeight * 0.45;
      $("mobilePillBar").classList.toggle("is-visible", pastCover);
    };
    window.addEventListener("scroll", updateScrollChrome, { passive: true });
    updateScrollChrome();

    // Responsive column count relayout
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (getColumnCount() !== state.columnCount) {
          renderMasonryGrid();
        }
      }, 140);
    });

    // Tabs
    $("tabAll").addEventListener("click", () => {
      state.activeTab = "all";
      state.sharedSelection = null;
      state.selectedFaceIds.clear();
      state.facePanelOpen = false;
      if (location.search.includes("fav=") || location.hash.startsWith("#person-")) {
        history.replaceState(null, "", location.pathname);
      }
      refreshUI(true);
    });

    $("tabFaces").addEventListener("click", () => {
      state.activeTab = "faces";
      state.sharedSelection = null;
      state.facePanelOpen = !state.facePanelOpen || state.selectedFaceIds.size > 0;
      if (!state.facePanelOpen) state.facePanelOpen = true;
      refreshUI(true);
    });

    $("tabFavorites").addEventListener("click", () => {
      state.activeTab = "favorites";
      state.sharedSelection = null;
      state.facePanelOpen = false;
      refreshUI(true);
    });

    // Header & Mobile Action Buttons
    const toggleFacePanel = () => {
      state.facePanelOpen = !state.facePanelOpen;
      if (state.facePanelOpen && (state.activeTab === "favorites" || state.activeTab === "shared")) {
        state.activeTab = "faces";
        state.sharedSelection = null;
      }
      refreshUI(state.facePanelOpen);
    };
    $("btnToggleFaces").addEventListener("click", toggleFacePanel);
    $("mobFacesBtn").addEventListener("click", toggleFacePanel);

    const goFavorites = () => {
      state.activeTab = state.activeTab === "favorites" ? "all" : "favorites";
      state.sharedSelection = null;
      if (state.activeTab === "favorites") state.facePanelOpen = false;
      refreshUI(true);
    };
    $("btnGoFavorites").addEventListener("click", goFavorites);
    $("mobFavBtn").addEventListener("click", goFavorites);

    $("btnOpenDownload").addEventListener("click", () => {
      const pref = state.activeTab === "favorites"
        ? "favorites"
        : state.selectedFaceIds.size > 0 ? "faces" : "all";
      openDownloadModal(pref);
    });
    $("mobDownloadBtn").addEventListener("click", () => {
      const pref = state.activeTab === "favorites"
        ? "favorites"
        : state.selectedFaceIds.size > 0 ? "faces" : "all";
      openDownloadModal(pref);
    });

    const openContextualShare = () => {
      if (state.activeTab === "favorites" && state.favorites.size > 0) {
        openShareModal({ type: "favorites" });
      } else if (state.selectedFaceIds.size > 0) {
        openShareModal({ type: "faces" });
      } else {
        openShareModal({ type: "gallery" });
      }
    };
    $("btnOpenShare").addEventListener("click", openContextualShare);
    $("mobShareBtn").addEventListener("click", openContextualShare);

    [$("brandContactBtn"), $("btnOpenContact"), $("mobContactBtn"), $("footerContactBtn")]
      .filter(Boolean)
      .forEach((b) => {
        b.addEventListener("click", openContactModal);
      });

    // Face Filter panel controls
    $("btnExpandFaces").addEventListener("click", () => {
      state.facesExpanded = !state.facesExpanded;
      renderFaceFilter();
    });
    $("btnClearFaces").addEventListener("click", () => {
      state.selectedFaceIds.clear();
      if (location.hash.startsWith("#person-")) {
        history.replaceState(null, "", location.pathname + location.search);
      }
      refreshUI(false);
    });
    document.querySelectorAll(".face-filter-mode__btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.faceMatchMode = btn.dataset.mode;
        refreshUI(false);
      });
    });

    // Context bar actions
    $("btnDownloadContext").addEventListener("click", () => {
      if (state.activeTab === "shared" && state.sharedSelection) {
        state.dlScope = "shared";
        startBulkZipDownload();
        openModal("downloadModal");
      } else if (state.activeTab === "favorites") {
        openDownloadModal("favorites");
      } else if (state.selectedFaceIds.size > 0) {
        openDownloadModal("faces");
      }
    });

    $("btnShareContext").addEventListener("click", () => {
      if (state.activeTab === "favorites") openShareModal({ type: "favorites" });
      else if (state.selectedFaceIds.size > 0) openShareModal({ type: "faces" });
      else openShareModal({ type: "gallery" });
    });

    $("btnResetContext").addEventListener("click", () => {
      state.activeTab = "all";
      state.sharedSelection = null;
      state.selectedFaceIds.clear();
      history.replaceState(null, "", location.pathname);
      refreshUI(false);
    });

    $("btnEmptyBack").addEventListener("click", () => {
      state.activeTab = "all";
      state.selectedFaceIds.clear();
      refreshUI(false);
    });

    // Delegated clicks on Masonry Grid
    $("masonryGrid").addEventListener("click", (e) => {
      const card = e.target.closest(".photo-card");
      if (!card) return;
      const pid = parseInt(card.dataset.photoId, 10);
      const photo = PHOTO_BY_ID.get(pid);
      const actBtn = e.target.closest("[data-action]");
      if (actBtn) {
        e.stopPropagation();
        const act = actBtn.dataset.action;
        if (act === "fav") toggleFavorite(pid);
        else if (act === "download") downloadSinglePhoto(photo);
        else if (act === "share") openShareModal({ type: "photo", photo });
        return;
      }
      const visIdx = parseInt(card.dataset.visIndex, 10);
      openLightbox(visIdx);
    });

    // Lightbox controls
    $("lbCloseBtn").addEventListener("click", closeLightbox);
    $("lbPrevBtn").addEventListener("click", () => stepLightbox(-1));
    $("lbNextBtn").addEventListener("click", () => stepLightbox(1));
    $("lbPlayBtn").addEventListener("click", toggleSlideshow);
    $("lbZoomBtn").addEventListener("click", toggleLightboxZoom);
    $("lbFavBtn").addEventListener("click", () => {
      const ph = state.visiblePhotos[state.lbIndex];
      if (ph) toggleFavorite(ph.id);
    });
    $("lbDownloadBtn").addEventListener("click", () => {
      downloadSinglePhoto(state.visiblePhotos[state.lbIndex]);
    });
    $("lbShareBtn").addEventListener("click", () => {
      const ph = state.visiblePhotos[state.lbIndex];
      if (ph) openShareModal({ type: "photo", photo: ph });
    });
    setupLightboxGestures();

    // Modals close & actions
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) closeModal(bd.id);
      });
    });

    document.querySelectorAll(".dl-option").forEach((opt) => {
      opt.addEventListener("click", () => selectDownloadScope(opt.dataset.dlScope));
    });
    $("btnStartZipDownload").addEventListener("click", startBulkZipDownload);
    $("btnCancelZipDownload").addEventListener("click", () => {
      if (state.dlAbort) state.dlAbort.abort();
    });

    $("btnCopyShareUrl").addEventListener("click", async () => {
      const val = $("shareUrlInput").value;
      try {
        await navigator.clipboard.writeText(val);
      } catch (_) {
        $("shareUrlInput").select();
        document.execCommand("copy");
      }
      showToast("Ссылка скопирована");
    });

    $("btnDownloadVcard").addEventListener("click", downloadPhotographerVcard);

    // Global keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      const openBackdrop = document.querySelector(".modal-backdrop.is-open");
      if (openBackdrop) {
        if (e.key === "Escape") closeModal(openBackdrop.id);
        return;
      }
      if (!state.lbOpen) return;
      if (e.key === "Escape") closeLightbox();
      else if (e.key === "ArrowLeft") stepLightbox(-1);
      else if (e.key === "ArrowRight") stepLightbox(1);
      else if (e.key === " ") {
        e.preventDefault();
        toggleSlideshow();
      } else if (e.key === "+" || e.key === "=") toggleLightboxZoom();
      else if (e.key === "-") resetLightboxZoom();
      else if (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "а") {
        const ph = state.visiblePhotos[state.lbIndex];
        if (ph) toggleFavorite(ph.id);
      }
    });

    // Apply URL deep links & initial render
    applyUrlState();
    refreshUI(false);
    openHashPhotoIfPresent();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
