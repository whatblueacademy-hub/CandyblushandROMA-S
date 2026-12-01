/**
 * Sistema Centralizado de Usuarios, Autenticación, Mi Cuenta y Candy Blush
 * Compartido entre Candy Blush y Roma's Beauty.
 * Completamente separado del panel administrativo (/admin).
 */
(function () {
  "use strict";

  const TOKEN_KEY = "cb_user_token";

  const accountState = {
    token: "",
    user: null,
    authTab: "login", // 'login' | 'register' | 'reset'
    accountTab: "profile", // 'profile' | 'addresses' | 'orders' | 'enrollments' | 'advisories' | 'collaborations'
    addresses: [],
    orders: [],
    enrollments: [],
    advisories: [],
    collaborations: [],
    editingAddressId: null,
    pendingAction: null // { type: 'preenroll', courseId } | { type: 'checkout' }
  };

  function app() {
    return window.CB_APP || {};
  }

  function esc(s) {
    return app().escapeHtml ? app().escapeHtml(s) : String(s || "");
  }

  function fmtUSD(v) {
    return app().formatUSD ? app().formatUSD(v) : "$" + Number(v || 0).toFixed(2);
  }

  function fmtBs(v) {
    return app().formatBs ? app().formatBs(v) : "Bs. " + Number(v || 0).toFixed(2);
  }

  function toast(msg) {
    if (app().showToast) app().showToast(msg);
  }

  function loadStoredToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function saveStoredToken(tok) {
    accountState.token = tok || "";
    try {
      if (tok) localStorage.setItem(TOKEN_KEY, tok);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (_) {}
  }

  async function apiFetch(url, options = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    if (accountState.token) {
      headers["Authorization"] = `Bearer ${accountState.token}`;
    }
    const res = await fetch(url, Object.assign({}, options, { headers }));
    let data = {};
    try {
      data = await res.json();
    } catch (_) {}
    if (!res.ok) {
      const err = new Error(data.error || `Error HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function normalizeArray(val) {
    if (Array.isArray(val)) return val;
    if (val === null || val === undefined) return [];
    return [val];
  }

  function renderHeaderAuth() {
    const el = document.getElementById("headerAuthControls");
    if (!el) return;

    if (accountState.user) {
      const firstName = accountState.user.firstName || "Mi cuenta";
      el.innerHTML = `
        <button type="button" class="icon-pill-btn auth-pill-btn auth-pill-btn--account" data-open-account="profile" title="Abrir Mi cuenta">
          <span class="auth-avatar-dot" aria-hidden="true">${esc(firstName.charAt(0).toUpperCase())}</span>
          <span>Mi cuenta</span>
          <span class="hide-mobile" style="opacity:0.85; font-weight:600;">· ${esc(firstName)}</span>
        </button>
        <button type="button" class="icon-pill-btn auth-pill-btn auth-pill-btn--ghost hide-mobile" data-user-logout title="Cerrar sesión">
          Salir
        </button>
      `;
    } else {
      el.innerHTML = `
        <button type="button" class="icon-pill-btn auth-pill-btn auth-pill-btn--ghost" data-open-auth="login">
          Iniciar sesión
        </button>
        <button type="button" class="icon-pill-btn auth-pill-btn auth-pill-btn--primary" data-open-auth="register">
          Registrarse
        </button>
      `;
    }
  }

  function prefillPublicForms() {
    const u = accountState.user;
    if (!u) return;

    const fullName = `${u.firstName || ""} ${u.lastName || ""}`.trim();

    const advName = document.getElementById("advFullName");
    const advEmail = document.getElementById("advEmail");
    const advPhone = document.getElementById("advPhone");
    if (advName && !advName.value) advName.value = fullName;
    if (advEmail && !advEmail.value) advEmail.value = u.email || "";
    if (advPhone && !advPhone.value) advPhone.value = u.phone || "";

    const b2bContact = document.getElementById("b2bContact");
    const b2bEmail = document.getElementById("b2bEmail");
    if (b2bContact && !b2bContact.value) b2bContact.value = fullName;
    if (b2bEmail && !b2bEmail.value) b2bEmail.value = u.email || "";
  }

  async function restoreSession() {
    const tok = loadStoredToken();
    if (!tok) {
      renderHeaderAuth();
      return;
    }
    accountState.token = tok;
    try {
      const data = await apiFetch("/api/auth/me", { method: "GET" });
      if (data.success && data.user) {
        accountState.user = data.user;
        renderHeaderAuth();
        prefillPublicForms();
        loadAddressesSilent();
      } else {
        saveStoredToken("");
        accountState.user = null;
        renderHeaderAuth();
      }
    } catch (_) {
      saveStoredToken("");
      accountState.user = null;
      renderHeaderAuth();
    }
  }

  async function loadAddressesSilent() {
    if (!accountState.user) return;
    try {
      const res = await apiFetch("/api/account/addresses");
      accountState.addresses = normalizeArray(res.addresses);
    } catch (_) {}
  }

  async function loadAllAccountData() {
    if (!accountState.user) return;
    const [addrRes, ordRes, enrRes, advRes, colRes] = await Promise.allSettled([
      apiFetch("/api/account/addresses"),
      apiFetch("/api/account/orders"),
      apiFetch("/api/account/enrollments"),
      apiFetch("/api/account/advisories"),
      apiFetch("/api/account/collaborations")
    ]);
    if (addrRes.status === "fulfilled") accountState.addresses = normalizeArray(addrRes.value.addresses);
    if (ordRes.status === "fulfilled") accountState.orders = normalizeArray(ordRes.value.orders);
    if (enrRes.status === "fulfilled") accountState.enrollments = normalizeArray(enrRes.value.enrollments);
    if (advRes.status === "fulfilled") accountState.advisories = normalizeArray(advRes.value.advisories);
    if (colRes.status === "fulfilled") accountState.collaborations = normalizeArray(colRes.value.collaborations);
  }

  /* ============================================================
     AUTH MODAL (LOGIN, REGISTER, PASSWORD RESET CODE)
     ============================================================ */
  const EYE_CLOSED_SVG =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const EYE_OPEN_SVG =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

  function openAuthModal(tab = "login", pendingAction = null, bannerMessage = "") {
    accountState.authTab = tab;
    if (pendingAction !== undefined && pendingAction !== null) {
      accountState.pendingAction = pendingAction;
    }
    renderAuthModal(bannerMessage);
    app().openModal?.("authModal");
  }

  function renderAuthModal(bannerMessage = "") {
    const body = document.getElementById("authModalBody");
    const titleEl = document.getElementById("authModalTitle");
    if (!body) return;

    const tab = accountState.authTab;
    if (titleEl) {
      titleEl.textContent =
        tab === "register"
          ? "Crear cuenta · Candy Blush & Roma's Beauty"
          : tab === "reset"
            ? "Recuperar contraseña"
            : "Iniciar sesión · Cuenta única";
    }

    const tabsHtml = `
      <div class="auth-tabs" role="tablist">
        <button type="button" class="auth-tab-btn ${tab === "login" ? "is-active" : ""}" data-auth-tab="login">Iniciar sesión</button>
        <button type="button" class="auth-tab-btn ${tab === "register" ? "is-active" : ""}" data-auth-tab="register">Crear cuenta</button>
      </div>
    `;

    const infoBanner = bannerMessage
      ? `<div class="info-box info-box--blush" style="margin-bottom:14px; font-size:13px;">${esc(bannerMessage)}</div>`
      : `<p class="section-desc" style="margin:0 0 14px; font-size:13px;">Una sola cuenta para comprar en <strong>Roma's Beauty</strong> y gestionar tus cursos, asesorías y colaboraciones en <strong>Candy Blush</strong>.</p>`;

    let formHtml = "";
    if (tab === "login") {
      formHtml = `
        <form id="userLoginForm" class="auth-form">
          <div id="userLoginError" class="auth-alert" hidden></div>
          <div class="form-group">
            <label class="form-label" for="loginEmail">Correo electrónico *</label>
            <input class="form-input" id="loginEmail" type="email" required autocomplete="email" placeholder="tu@correo.com" />
          </div>
          <div class="form-group">
            <label class="form-label" for="loginPassword">Contraseña *</label>
            <div class="password-input-wrap">
              <input class="form-input password-input-wrap__input" id="loginPassword" type="password" required autocomplete="current-password" placeholder="••••••••" />
              <button type="button" class="password-toggle-btn" data-toggle-password="loginPassword" aria-label="Mostrar contraseña" aria-pressed="false" title="Mostrar contraseña">
                ${EYE_CLOSED_SVG}
              </button>
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-block" id="userLoginSubmitBtn">Entrar a mi cuenta →</button>
          <div class="auth-recover-row">
            <span>¿Olvidaste tu contraseña?</span>
            <button type="button" class="link-inline-btn" data-auth-tab="reset">Recuperar acceso</button>
          </div>
        </form>
      `;
    } else if (tab === "register") {
      formHtml = `
        <form id="userRegisterForm" class="auth-form">
          <div id="userRegisterError" class="auth-alert" hidden></div>
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label" for="regFirstName">Nombre *</label>
              <input class="form-input" id="regFirstName" type="text" required autocomplete="given-name" placeholder="Ej. María" />
            </div>
            <div class="form-group">
              <label class="form-label" for="regLastName">Apellido *</label>
              <input class="form-input" id="regLastName" type="text" required autocomplete="family-name" placeholder="Ej. González" />
            </div>
            <div class="form-group">
              <label class="form-label" for="regEmail">Correo electrónico *</label>
              <input class="form-input" id="regEmail" type="email" required autocomplete="email" placeholder="tu@correo.com" />
            </div>
            <div class="form-group">
              <label class="form-label" for="regPhone">Número de teléfono *</label>
              <input class="form-input" id="regPhone" type="tel" required autocomplete="tel" placeholder="+58 412 5550199" />
            </div>
            <div class="form-group">
              <label class="form-label" for="regPassword">Contraseña (mín. 8 caracteres) *</label>
              <div class="password-input-wrap">
                <input class="form-input password-input-wrap__input" id="regPassword" type="password" required minlength="8" autocomplete="new-password" placeholder="Mínimo 8 caracteres" />
                <button type="button" class="password-toggle-btn" data-toggle-password="regPassword" aria-label="Mostrar contraseña" aria-pressed="false" title="Mostrar contraseña">
                  ${EYE_CLOSED_SVG}
                </button>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="regConfirmPassword">Confirmar contraseña *</label>
              <div class="password-input-wrap">
                <input class="form-input password-input-wrap__input" id="regConfirmPassword" type="password" required minlength="8" autocomplete="new-password" placeholder="Repite tu contraseña" />
                <button type="button" class="password-toggle-btn" data-toggle-password="regConfirmPassword" aria-label="Mostrar contraseña" aria-pressed="false" title="Mostrar contraseña">
                  ${EYE_CLOSED_SVG}
                </button>
              </div>
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-block" id="userRegisterSubmitBtn">Crear mi cuenta única →</button>
        </form>
      `;
    } else {
      formHtml = `
        <form id="userResetForm" class="auth-form">
          <div id="userResetError" class="auth-alert" hidden></div>
          <div id="userResetSuccess" class="info-box info-box--success" hidden style="margin-bottom:12px;"></div>
          <div class="info-box info-box--blush" style="margin-bottom:14px; font-size:12.5px;">
            Solicita al administrador de Roma's Beauty / Candy Blush un <strong>código temporal de un solo uso</strong> (válido por 30 minutos) e ingrésalo aquí junto con tu nueva contraseña.
          </div>
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label" for="resetEmail">Correo de tu cuenta *</label>
              <input class="form-input" id="resetEmail" type="email" required placeholder="tu@correo.com" />
            </div>
            <div class="form-group">
              <label class="form-label" for="resetCode">Código temporal *</label>
              <input class="form-input" id="resetCode" type="text" required placeholder="Ej. A7K9-M2P4" style="text-transform:uppercase; letter-spacing:0.08em;" />
            </div>
            <div class="form-group">
              <label class="form-label" for="resetNewPassword">Nueva contraseña *</label>
              <input class="form-input" id="resetNewPassword" type="password" required minlength="8" autocomplete="new-password" placeholder="Mínimo 8 caracteres" />
            </div>
            <div class="form-group">
              <label class="form-label" for="resetConfirmPassword">Confirmar nueva contraseña *</label>
              <input class="form-input" id="resetConfirmPassword" type="password" required minlength="8" autocomplete="new-password" placeholder="Repite la contraseña" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-block" id="userResetSubmitBtn">Restablecer contraseña</button>
          <div class="auth-recover-row">
            <button type="button" class="link-inline-btn" data-auth-tab="login">← Volver a iniciar sesión</button>
          </div>
        </form>
      `;
    }

    body.innerHTML = tabsHtml + infoBanner + formHtml;
  }

  async function completeLoginSuccess(data, welcomeMsg) {
    saveStoredToken(data.token);
    accountState.user = data.user;
    renderHeaderAuth();
    prefillPublicForms();
    await loadAddressesSilent();
    toast(welcomeMsg);

    const pending = accountState.pendingAction;
    accountState.pendingAction = null;

    if (pending && pending.type === "checkout") {
      app().closeAllModals?.();
      app().renderCheckoutModal?.();
      app().openModal?.("checkoutModal");
      return;
    }

    if (pending && pending.type === "preenroll" && pending.courseId) {
      app().closeAllModals?.();
      await performPreEnrollment(pending.courseId);
      return;
    }

    app().closeAllModals?.();
  }

  /* ============================================================
     "MI CUENTA" PRIVATE AREA MODAL
     ============================================================ */
  async function openAccountModal(tab = "profile") {
    if (!accountState.user) {
      openAuthModal("login", null, "Inicia sesión para acceder a tu área personal Mi cuenta.");
      return;
    }
    accountState.accountTab = tab;
    accountState.editingAddressId = null;
    app().openModal?.("accountModal");
    const body = document.getElementById("accountModalBody");
    if (body) {
      body.innerHTML = `<div style="padding:32px; text-align:center; color:var(--ink-secondary);">Cargando tu información...</div>`;
    }
    await loadAllAccountData();
    renderAccountModal();
  }

  function statusBadgeClass(st) {
    const s = String(st || "").toUpperCase();
    if (s === "VERIFICADO" || s === "CONFIRMADO" || s === "ACTIVO" || s === "COMPLETADO" || s === "COMPLETADA" || s === "APROBADA") {
      return "account-pill--success";
    }
    if (s === "ENVIADO" || s === "AGENDADA" || s === "PROPUESTA ENVIADA" || s === "INSCRITO") {
      return "account-pill--info";
    }
    if (s === "CANCELADO" || s === "CANCELADA" || s === "CERRADA") {
      return "account-pill--muted";
    }
    return "account-pill--warn";
  }

  function renderAccountModal() {
    const body = document.getElementById("accountModalBody");
    if (!body || !accountState.user) return;

    const u = accountState.user;
    const tab = accountState.accountTab;

    const tabs = [
      { id: "profile", label: "Mi perfil" },
      { id: "addresses", label: `Mis direcciones (${accountState.addresses.length})` },
      { id: "orders", label: `Mis pedidos (${accountState.orders.length})` },
      { id: "enrollments", label: `Mis cursos (${accountState.enrollments.length})` },
      { id: "advisories", label: `Mis asesorías (${accountState.advisories.length})` },
      { id: "collaborations", label: `Mis campañas (${accountState.collaborations.length})` }
    ];

    const headerBanner = `
      <div class="account-user-header">
        <div>
          <div style="font-size:11.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:var(--brand-primary);">Cuenta compartida · Candy Blush &amp; Roma's Beauty</div>
          <h4 style="margin:2px 0 0; font-size:20px;">${esc(u.firstName)} ${esc(u.lastName)}</h4>
          <div style="font-size:13px; color:var(--ink-secondary);">${esc(u.email)} · ${esc(u.phone)}</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-user-logout>Cerrar sesión</button>
      </div>
      <div class="account-tabs" role="tablist">
        ${tabs.map((t) => `<button type="button" class="account-tab-btn ${tab === t.id ? "is-active" : ""}" data-account-tab="${t.id}">${esc(t.label)}</button>`).join("")}
      </div>
    `;

    let panelHtml = "";

    if (tab === "profile") {
      panelHtml = `
        <div class="account-grid-2">
          <div class="account-card">
            <h4 class="account-card__title">Datos personales</h4>
            <div id="profileMsg" hidden style="margin-bottom:12px;"></div>
            <form id="accountProfileForm">
              <div class="form-group">
                <label class="form-label" for="profFirstName">Nombre *</label>
                <input class="form-input" id="profFirstName" type="text" required value="${esc(u.firstName)}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="profLastName">Apellido *</label>
                <input class="form-input" id="profLastName" type="text" required value="${esc(u.lastName)}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="profPhone">Teléfono *</label>
                <input class="form-input" id="profPhone" type="tel" required value="${esc(u.phone)}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="profEmail">Correo electrónico</label>
                <input class="form-input" id="profEmail" type="email" value="${esc(u.email)}" disabled style="background:#FAF5F7; opacity:0.85;" />
              </div>
              <button type="submit" class="btn btn-primary btn-sm">Guardar cambios</button>
            </form>
          </div>

          <div class="account-card">
            <h4 class="account-card__title">Seguridad · Cambiar contraseña</h4>
            <div id="passwordMsg" hidden style="margin-bottom:12px;"></div>
            <form id="accountPasswordForm">
              <div class="form-group">
                <label class="form-label" for="curPassword">Contraseña actual *</label>
                <input class="form-input" id="curPassword" type="password" required autocomplete="current-password" />
              </div>
              <div class="form-group">
                <label class="form-label" for="newPassword">Nueva contraseña (mín. 8 caracteres) *</label>
                <input class="form-input" id="newPassword" type="password" required minlength="8" autocomplete="new-password" />
              </div>
              <div class="form-group">
                <label class="form-label" for="confNewPassword">Confirmar nueva contraseña *</label>
                <input class="form-input" id="confNewPassword" type="password" required minlength="8" autocomplete="new-password" />
              </div>
              <button type="submit" class="btn btn-secondary btn-sm">Actualizar contraseña</button>
            </form>
          </div>
        </div>
      `;
    } else if (tab === "addresses") {
      const states = app().getVenezuelaStates ? app().getVenezuelaStates() : [];
      const zones = app().getDeliveryZones ? app().getDeliveryZones() : [];
      const editing = accountState.editingAddressId
        ? accountState.addresses.find((a) => Number(a.id) === Number(accountState.editingAddressId))
        : null;

      panelHtml = `
        <div class="account-grid-2">
          <div>
            <h4 class="account-card__title" style="margin-bottom:12px;">Direcciones guardadas</h4>
            ${
              accountState.addresses.length === 0
                ? `<div class="account-empty">Aún no tienes direcciones guardadas. Agrega una para agilizar tus compras en Roma's Beauty.</div>`
                : `<div style="display:grid; gap:10px;">
                    ${accountState.addresses
                      .map(
                        (a) => `
                      <div class="address-card">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                          <strong>${esc(a.label)}</strong>
                          ${a.isDefault ? `<span class="account-pill account-pill--success">Predeterminada</span>` : ""}
                        </div>
                        <div style="font-size:12.5px; color:var(--ink-secondary); margin-top:4px; line-height:1.5;">
                          ${
                            a.deliveryMethod === "nacional"
                              ? `Envíos nacionales (${esc(a.courier || "MRW")}) · ${esc(a.state)}, ${esc(a.city)} · Agencia: ${esc(a.agency)}`
                              : a.deliveryMethod === "delivery"
                                ? `Delivery local en Lechería · ${esc(a.address)}`
                                : `Retiro en tienda física Roma's Beauty (Lechería, Anzoátegui)`
                          }
                        </div>
                        <div style="display:flex; gap:8px; margin-top:10px;">
                          <button type="button" class="btn btn-secondary btn-sm" data-edit-address="${a.id}">Editar</button>
                          <button type="button" class="btn btn-secondary btn-sm" style="color:#B91C1C;" data-delete-address="${a.id}">Eliminar</button>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>`
            }
          </div>

          <div class="account-card">
            <h4 class="account-card__title">${editing ? "Editar dirección" : "Nueva dirección de entrega"}</h4>
            <div id="addressMsg" hidden style="margin-bottom:10px;"></div>
            <form id="accountAddressForm">
              <div class="form-group">
                <label class="form-label" for="addrLabel">Nombre o etiqueta *</label>
                <input class="form-input" id="addrLabel" type="text" required placeholder="Ej. Casa Lechería / Oficina Valencia" value="${esc(editing?.label || "")}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="addrMethod">Modalidad *</label>
                <select class="form-select" id="addrMethod">
                  <option value="nacional" ${!editing || editing.deliveryMethod === "nacional" ? "selected" : ""}>Envíos nacionales a toda Venezuela (MRW / Zoom / Tealca)</option>
                  <option value="delivery" ${editing?.deliveryMethod === "delivery" ? "selected" : ""}>Delivery local en Lechería</option>
                  <option value="pickup" ${editing?.deliveryMethod === "pickup" ? "selected" : ""}>Retiro en tienda física (Lechería, Anzoátegui)</option>
                </select>
              </div>
              <div class="form-grid">
                <div class="form-group">
                  <label class="form-label" for="addrCourier">Empresa de envío</label>
                  <select class="form-select" id="addrCourier">
                    <option value="MRW" ${editing?.courier === "MRW" ? "selected" : ""}>MRW</option>
                    <option value="Zoom" ${editing?.courier === "Zoom" ? "selected" : ""}>Zoom</option>
                    <option value="Tealca" ${editing?.courier === "Tealca" ? "selected" : ""}>Tealca</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="addrState">Estado</label>
                  <select class="form-select" id="addrState">
                    <option value="">Selecciona...</option>
                    ${states.map((st) => `<option value="${esc(st)}" ${editing?.state === st ? "selected" : ""}>${esc(st)}</option>`).join("")}
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="addrCity">Ciudad</label>
                  <input class="form-input" id="addrCity" type="text" placeholder="Ej. Valencia" value="${esc(editing?.city || "")}" />
                </div>
                <div class="form-group">
                  <label class="form-label" for="addrAgency">Agencia / Oficina</label>
                  <input class="form-input" id="addrAgency" type="text" placeholder="Ej. Agencia El Viñedo" value="${esc(editing?.agency || "")}" />
                </div>
              </div>
              <div class="form-group">
                <label class="form-label" for="addrZone">Cobertura Delivery local en Lechería</label>
                <select class="form-select" id="addrZone">
                  ${zones.map((z) => `<option value="${esc(z.id)}" ${editing?.zone === z.id ? "selected" : ""}>${esc(z.label)}</option>`).join("")}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="addrAddress">Dirección exacta (si aplica Delivery local o Nacional)</label>
                <input class="form-input" id="addrAddress" type="text" placeholder="Sector o urbanización, residencia, punto de referencia..." value="${esc(editing?.address || "")}" />
              </div>
              <label style="display:flex; align-items:center; gap:8px; font-size:13px; margin-bottom:14px; cursor:pointer;">
                <input type="checkbox" id="addrDefault" ${editing?.isDefault ? "checked" : ""} />
                Usar como dirección predeterminada en el checkout
              </label>
              <div style="display:flex; gap:8px;">
                <button type="submit" class="btn btn-primary btn-sm">${editing ? "Guardar cambios" : "Agregar dirección"}</button>
                ${editing ? `<button type="button" class="btn btn-secondary btn-sm" id="cancelEditAddressBtn">Cancelar</button>` : ""}
              </div>
            </form>
          </div>
        </div>
      `;
    } else if (tab === "orders") {
      panelHtml =
        accountState.orders.length === 0
          ? `<div class="account-empty">Todavía no tienes pedidos registrados con tu cuenta. Explora el catálogo de <strong>Roma's Beauty</strong> y realiza tu primera compra.</div>`
          : `<div style="display:grid; gap:12px;">
              ${accountState.orders
                .map((o) => {
                  const items = normalizeArray(o.items);
                  return `
                    <div class="account-card">
                      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px;">
                        <div>
                          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                            <strong style="font-size:15px; font-family:monospace; color:var(--brand-primary);">${esc(o.orderNumber)}</strong>
                            <span class="account-pill account-pill--store">${esc(o.store)}</span>
                            <span class="account-pill ${statusBadgeClass(o.status)}">${esc(o.status)}</span>
                          </div>
                          <div style="font-size:12px; color:var(--ink-secondary); margin-top:4px;">Registrado: ${esc(o.createdAt)} · ${esc(o.deliveryAgency || o.deliveryCity || o.deliveryAddress || o.deliveryType)}</div>
                        </div>
                        <div style="text-align:right;">
                          <div style="font-size:16px; font-weight:800; color:var(--brand-primary);">${fmtUSD(o.totalUsd)}</div>
                          <div style="font-size:11.5px; color:var(--ink-secondary);">Bs. ${Number(o.totalBs || 0).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                        </div>
                      </div>
                      <div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--border-subtle); font-size:12.5px;">
                        ${items
                          .map(
                            (it) => `<div style="display:flex; justify-content:space-between; padding:2px 0;">
                              <span>${it.quantity}x ${esc(it.productName)}</span>
                              <strong>${fmtUSD(it.lineTotalUsd)}</strong>
                            </div>`
                          )
                          .join("")}
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>`;
    } else if (tab === "enrollments") {
      panelHtml =
        accountState.enrollments.length === 0
          ? `<div class="account-empty">No tienes inscripciones en la Academia Candy Blush todavía. Puedes preinscribirte o inscribirte desde los cursos digitales de Candy Blush.</div>`
          : `<div style="display:grid; gap:12px;">
              ${accountState.enrollments
                .map(
                  (enr) => `
                <div class="account-card">
                  <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px;">
                    <div>
                      <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                        <strong style="font-family:monospace; color:var(--brand-primary);">${esc(enr.enrollmentCode)}</strong>
                        <span class="account-pill ${statusBadgeClass(enr.enrollmentStatus)}">Matrícula: ${esc(enr.enrollmentStatus)}</span>
                        <span class="account-pill ${statusBadgeClass(enr.paymentStatus)}">Pago: ${esc(enr.paymentStatus)}</span>
                      </div>
                      <h5 style="margin:6px 0 2px; font-size:15px;">${esc(enr.courseName)}</h5>
                      <div style="font-size:12px; color:var(--ink-secondary);">
                        ${enr.orderNumber ? `Pedido vinculado: <strong>${esc(enr.orderNumber)}</strong> (${esc(enr.orderStatus || "VERIFICACIÓN")})` : "Preinscripción registrada · Pago pendiente"}
                        · Fecha: ${esc(enr.createdAt)}
                      </div>
                    </div>
                    <div style="text-align:right;">
                      <div style="font-size:16px; font-weight:800; color:var(--brand-primary);">${fmtUSD(enr.priceUsd)}</div>
                      ${
                        enr.paymentStatus === "PENDIENTE" && enr.enrollmentStatus !== "CANCELADO"
                          ? `<button type="button" class="btn btn-primary btn-sm" style="margin-top:6px;" data-pay-enrollment="${esc(enr.courseId)}">Pagar inscripción →</button>`
                          : ""
                      }
                    </div>
                  </div>
                </div>`
                )
                .join("")}
            </div>`;
    } else if (tab === "advisories") {
      panelHtml = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
          <div style="font-size:13px; color:var(--ink-secondary);">Historial de solicitudes de asesoría de maquillaje y skincare en Candy Blush.</div>
          <button type="button" class="btn btn-secondary btn-sm" data-go-advisory-form>+ Solicitar nueva asesoría</button>
        </div>
        ${
          accountState.advisories.length === 0
            ? `<div class="account-empty">Aún no has enviado solicitudes de asesoría con tu cuenta.</div>`
            : `<div style="display:grid; gap:12px;">
                ${accountState.advisories
                  .map(
                    (a) => `
                  <div class="account-card">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                      <div>
                        <strong style="font-family:monospace; color:var(--brand-primary);">${esc(a.requestCode)}</strong>
                        <span class="account-pill ${statusBadgeClass(a.status)}" style="margin-left:8px;">${esc(a.status)}</span>
                      </div>
                      <span style="font-size:12px; color:var(--ink-secondary);">${esc(a.createdAt)}</span>
                    </div>
                    <div style="font-weight:700; margin-top:6px;">${esc(a.advisoryType)} · ${esc(a.modality)}</div>
                    ${a.preferredDate ? `<div style="font-size:12.5px; color:var(--ink-secondary);">Fecha preferida: ${esc(a.preferredDate)}</div>` : ""}
                    ${a.skinOrGoal ? `<div style="font-size:12.5px; color:var(--ink-secondary);">Objetivo / piel: ${esc(a.skinOrGoal)}</div>` : ""}
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      `;
    } else if (tab === "collaborations") {
      panelHtml =
        accountState.collaborations.length === 0
          ? `<div class="account-empty">No tienes solicitudes de campañas B2B o colaboraciones registradas con tu cuenta.</div>`
          : `<div style="display:grid; gap:12px;">
              ${accountState.collaborations
                .map(
                  (c) => `
                <div class="account-card">
                  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <div>
                      <strong style="font-family:monospace; color:var(--brand-primary);">${esc(c.requestCode)}</strong>
                      <span class="account-pill ${statusBadgeClass(c.status)}" style="margin-left:8px;">${esc(c.status)}</span>
                    </div>
                    <span style="font-size:12px; color:var(--ink-secondary);">${esc(c.createdAt)}</span>
                  </div>
                  <div style="font-weight:700; margin-top:6px;">${esc(c.brandName)} — ${esc(c.service)}</div>
                  <div style="font-size:12.5px; color:var(--ink-secondary);">Presupuesto: ${esc(c.budget || "Por definir")} · Lanzamiento: ${esc(c.launchDate || "Por definir")}</div>
                </div>`
                )
                .join("")}
            </div>`;
    }

    body.innerHTML = headerBanner + panelHtml;
  }

  /* ============================================================
     COURSE PRE-ENROLLMENT HELPER
     ============================================================ */
  async function performPreEnrollment(courseId) {
    const courses = app().getCourses ? app().getCourses() : [];
    const course = courses.find((c) => c.id === courseId);
    if (!course) return;

    if (!accountState.user) {
      openAuthModal(
        "register",
        { type: "preenroll", courseId },
        `Crea tu cuenta o inicia sesión para registrar tu preinscripción en "${course.name}".`
      );
      return;
    }

    try {
      const res = await apiFetch("/api/enrollments", {
        method: "POST",
        body: JSON.stringify({
          courseId: course.id,
          courseName: course.name,
          courseSku: course.sku || "",
          priceUsd: course.price
        })
      });
      toast(`Preinscripción ${res.enrollment.enrollmentCode} registrada (pago pendiente) ✓`);
      openAccountModal("enrollments");
    } catch (err) {
      if (err.status === 409) {
        toast(err.message);
        openAccountModal("enrollments");
      } else {
        toast(err.message || "No se pudo registrar la preinscripción.");
      }
    }
  }

  /* ============================================================
     EVENTS
     ============================================================ */
  function bindEvents() {
    document.addEventListener("click", async (e) => {
      const target = e.target;

      // Open Auth Modal
      const authBtn = target.closest("[data-open-auth]");
      if (authBtn) {
        const tab = authBtn.getAttribute("data-open-auth") || "login";
        const fromCheckout = Boolean(authBtn.closest("#checkoutModal"));
        openAuthModal(tab, fromCheckout ? { type: "checkout" } : null);
        return;
      }

      // Switch Auth Tabs
      const authTabBtn = target.closest("[data-auth-tab]");
      if (authTabBtn) {
        accountState.authTab = authTabBtn.getAttribute("data-auth-tab");
        renderAuthModal();
        return;
      }

      // Toggle Password Visibility
      const togglePwdBtn = target.closest("[data-toggle-password]");
      if (togglePwdBtn) {
        const inputId = togglePwdBtn.getAttribute("data-toggle-password");
        const inputEl = inputId ? document.getElementById(inputId) : null;
        if (inputEl) {
          const isHidden = inputEl.type === "password";
          inputEl.type = isHidden ? "text" : "password";
          togglePwdBtn.innerHTML = isHidden ? EYE_OPEN_SVG : EYE_CLOSED_SVG;
          togglePwdBtn.setAttribute("aria-pressed", isHidden ? "true" : "false");
          togglePwdBtn.setAttribute("aria-label", isHidden ? "Ocultar contraseña" : "Mostrar contraseña");
          togglePwdBtn.setAttribute("title", isHidden ? "Ocultar contraseña" : "Mostrar contraseña");
        }
        return;
      }

      // Open Account Modal
      const accBtn = target.closest("[data-open-account]");
      if (accBtn) {
        const tab = accBtn.getAttribute("data-open-account") || "profile";
        openAccountModal(tab);
        return;
      }

      // Switch Account Tabs
      const accTabBtn = target.closest("[data-account-tab]");
      if (accTabBtn) {
        accountState.accountTab = accTabBtn.getAttribute("data-account-tab");
        accountState.editingAddressId = null;
        renderAccountModal();
        return;
      }

      // Logout
      if (target.closest("[data-user-logout]")) {
        try {
          await apiFetch("/api/auth/logout", { method: "POST" });
        } catch (_) {}
        saveStoredToken("");
        accountState.user = null;
        accountState.addresses = [];
        accountState.orders = [];
        accountState.enrollments = [];
        accountState.advisories = [];
        accountState.collaborations = [];
        renderHeaderAuth();
        app().closeAllModals?.();
        toast("Sesión cerrada correctamente.");
        return;
      }

      // Pre-enroll course button
      const preBtn = target.closest("[data-preenroll-course]");
      if (preBtn) {
        performPreEnrollment(preBtn.getAttribute("data-preenroll-course"));
        return;
      }

      // Pay pending enrollment from "Mi cuenta"
      const payEnrBtn = target.closest("[data-pay-enrollment]");
      if (payEnrBtn) {
        const cid = payEnrBtn.getAttribute("data-pay-enrollment");
        app().closeAllModals?.();
        app().addToCart?.(cid);
        app().renderCheckoutModal?.();
        app().openModal?.("checkoutModal");
        return;
      }

      // Apply saved address inside Checkout
      const applyAddrBtn = target.closest("[data-apply-checkout-address]");
      if (applyAddrBtn) {
        const aid = Number(applyAddrBtn.getAttribute("data-apply-checkout-address"));
        const addr = accountState.addresses.find((a) => Number(a.id) === aid);
        if (addr && app().applyCheckoutAddress) {
          app().applyCheckoutAddress(addr);
          toast(`Dirección "${addr.label}" aplicada ✓`);
        }
        return;
      }

      // Go to Advisory form in Candy Blush
      if (target.closest("[data-go-advisory-form]")) {
        app().closeAllModals?.();
        app().setBrand?.("candy", false);
        setTimeout(() => {
          document.getElementById("candy-asesorias")?.scrollIntoView({ behavior: "smooth" });
        }, 80);
        return;
      }

      // Edit / Delete Address
      const editAddrBtn = target.closest("[data-edit-address]");
      if (editAddrBtn) {
        accountState.editingAddressId = Number(editAddrBtn.getAttribute("data-edit-address"));
        renderAccountModal();
        return;
      }
      if (target.closest("#cancelEditAddressBtn")) {
        accountState.editingAddressId = null;
        renderAccountModal();
        return;
      }
      const delAddrBtn = target.closest("[data-delete-address]");
      if (delAddrBtn) {
        const aid = Number(delAddrBtn.getAttribute("data-delete-address"));
        try {
          await apiFetch(`/api/account/addresses/${aid}`, { method: "DELETE" });
          accountState.addresses = accountState.addresses.filter((a) => Number(a.id) !== aid);
          toast("Dirección eliminada.");
          renderAccountModal();
        } catch (err) {
          toast(err.message || "No se pudo eliminar la dirección.");
        }
        return;
      }
    });

    document.addEventListener("submit", async (e) => {
      // 1. Login Form
      if (e.target.id === "userLoginForm") {
        e.preventDefault();
        const errEl = document.getElementById("userLoginError");
        const btn = document.getElementById("userLoginSubmitBtn");
        errEl.hidden = true;
        btn.disabled = true;
        btn.textContent = "Iniciando sesión...";
        try {
          const data = await apiFetch("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({
              email: document.getElementById("loginEmail").value.trim(),
              password: document.getElementById("loginPassword").value
            })
          });
          await completeLoginSuccess(data, `¡Bienvenida, ${data.user.firstName}!`);
        } catch (err) {
          errEl.textContent = err.message || "Credenciales inválidas.";
          errEl.hidden = false;
        } finally {
          btn.disabled = false;
          btn.textContent = "Entrar a mi cuenta →";
        }
        return;
      }

      // 2. Register Form (Nombre, Apellido, Correo, Teléfono, Contraseña, Confirmar)
      if (e.target.id === "userRegisterForm") {
        e.preventDefault();
        const errEl = document.getElementById("userRegisterError");
        const btn = document.getElementById("userRegisterSubmitBtn");
        const pw = document.getElementById("regPassword").value;
        const conf = document.getElementById("regConfirmPassword").value;

        errEl.hidden = true;
        if (pw.length < 8) {
          errEl.textContent = "La contraseña debe tener al menos 8 caracteres.";
          errEl.hidden = false;
          return;
        }
        if (pw !== conf) {
          errEl.textContent = "Las contraseñas no coinciden.";
          errEl.hidden = false;
          return;
        }

        btn.disabled = true;
        btn.textContent = "Creando cuenta...";
        try {
          const data = await apiFetch("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({
              firstName: document.getElementById("regFirstName").value.trim(),
              lastName: document.getElementById("regLastName").value.trim(),
              email: document.getElementById("regEmail").value.trim(),
              phone: document.getElementById("regPhone").value.trim(),
              password: pw,
              confirmPassword: conf
            })
          });
          await completeLoginSuccess(data, `¡Cuenta creada! Bienvenida, ${data.user.firstName} ✨`);
        } catch (err) {
          errEl.textContent = err.message || "No se pudo completar el registro.";
          errEl.hidden = false;
        } finally {
          btn.disabled = false;
          btn.textContent = "Crear mi cuenta única →";
        }
        return;
      }

      // 3. Reset Password with Admin Temporary Code
      if (e.target.id === "userResetForm") {
        e.preventDefault();
        const errEl = document.getElementById("userResetError");
        const okEl = document.getElementById("userResetSuccess");
        const btn = document.getElementById("userResetSubmitBtn");
        const pw = document.getElementById("resetNewPassword").value;
        const conf = document.getElementById("resetConfirmPassword").value;
        errEl.hidden = true;
        okEl.hidden = true;

        if (pw !== conf) {
          errEl.textContent = "Las contraseñas nuevas no coinciden.";
          errEl.hidden = false;
          return;
        }

        btn.disabled = true;
        try {
          const res = await apiFetch("/api/auth/reset-password", {
            method: "POST",
            body: JSON.stringify({
              email: document.getElementById("resetEmail").value.trim(),
              code: document.getElementById("resetCode").value.trim(),
              newPassword: pw,
              confirmPassword: conf
            })
          });
          okEl.textContent = res.message;
          okEl.hidden = false;
          e.target.reset();
          toast("Contraseña restablecida ✓");
        } catch (err) {
          errEl.textContent = err.message || "Código inválido o expirado.";
          errEl.hidden = false;
        } finally {
          btn.disabled = false;
        }
        return;
      }

      // 4. Update Profile
      if (e.target.id === "accountProfileForm") {
        e.preventDefault();
        const msg = document.getElementById("profileMsg");
        msg.hidden = true;
        try {
          const res = await apiFetch("/api/account/profile", {
            method: "PUT",
            body: JSON.stringify({
              firstName: document.getElementById("profFirstName").value.trim(),
              lastName: document.getElementById("profLastName").value.trim(),
              phone: document.getElementById("profPhone").value.trim()
            })
          });
          accountState.user = res.user;
          renderHeaderAuth();
          prefillPublicForms();
          msg.className = "info-box info-box--success";
          msg.textContent = "✓ Datos personales actualizados.";
          msg.hidden = false;
          toast("Perfil actualizado ✓");
        } catch (err) {
          msg.className = "auth-alert";
          msg.textContent = err.message;
          msg.hidden = false;
        }
        return;
      }

      // 5. Change Password
      if (e.target.id === "accountPasswordForm") {
        e.preventDefault();
        const msg = document.getElementById("passwordMsg");
        msg.hidden = true;
        const npw = document.getElementById("newPassword").value;
        const cpw = document.getElementById("confNewPassword").value;
        if (npw !== cpw) {
          msg.className = "auth-alert";
          msg.textContent = "Las contraseñas nuevas no coinciden.";
          msg.hidden = false;
          return;
        }
        try {
          await apiFetch("/api/account/password", {
            method: "PUT",
            body: JSON.stringify({
              currentPassword: document.getElementById("curPassword").value,
              newPassword: npw,
              confirmPassword: cpw
            })
          });
          e.target.reset();
          msg.className = "info-box info-box--success";
          msg.textContent = "✓ Contraseña actualizada correctamente.";
          msg.hidden = false;
          toast("Contraseña actualizada ✓");
        } catch (err) {
          msg.className = "auth-alert";
          msg.textContent = err.message;
          msg.hidden = false;
        }
        return;
      }

      // 6. Save / Edit Address
      if (e.target.id === "accountAddressForm") {
        e.preventDefault();
        const msg = document.getElementById("addressMsg");
        msg.hidden = true;
        const payload = {
          label: document.getElementById("addrLabel").value.trim(),
          deliveryMethod: document.getElementById("addrMethod").value,
          courier: document.getElementById("addrCourier").value,
          state: document.getElementById("addrState").value,
          city: document.getElementById("addrCity").value.trim(),
          agency: document.getElementById("addrAgency").value.trim(),
          zone: document.getElementById("addrZone").value,
          address: document.getElementById("addrAddress").value.trim(),
          isDefault: document.getElementById("addrDefault").checked
        };
        try {
          if (accountState.editingAddressId) {
            await apiFetch(`/api/account/addresses/${accountState.editingAddressId}`, {
              method: "PUT",
              body: JSON.stringify(payload)
            });
            toast("Dirección actualizada ✓");
          } else {
            await apiFetch("/api/account/addresses", {
              method: "POST",
              body: JSON.stringify(payload)
            });
            toast("Dirección guardada ✓");
          }
          accountState.editingAddressId = null;
          const res = await apiFetch("/api/account/addresses");
          accountState.addresses = normalizeArray(res.addresses);
          renderAccountModal();
        } catch (err) {
          msg.className = "auth-alert";
          msg.textContent = err.message;
          msg.hidden = false;
        }
        return;
      }

      // 7. Candy Blush Advisory Form (Auth or Guest -> SQLite)
      if (e.target.id === "advisoryRequestForm") {
        e.preventDefault();
        const box = document.getElementById("advisoryConfirmation");
        const submitBtn = document.getElementById("advisorySubmitBtn");
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = "Enviando solicitud...";
        }
        try {
          const res = await apiFetch("/api/advisories", {
            method: "POST",
            body: JSON.stringify({
              fullName: document.getElementById("advFullName").value.trim(),
              email: document.getElementById("advEmail").value.trim(),
              phone: document.getElementById("advPhone").value.trim(),
              advisoryType: document.getElementById("advType").value,
              modality: document.getElementById("advModality").value,
              preferredDate: document.getElementById("advPreferredDate").value,
              skinOrGoal: document.getElementById("advGoal").value.trim(),
              notes: document.getElementById("advNotes").value.trim()
            })
          });
          const adv = res.advisory;
          if (box) {
            box.hidden = false;
            box.innerHTML = `
              <div class="info-box info-box--success">
                <strong>✓ Solicitud de asesoría registrada — Código ${esc(adv.requestCode)}</strong><br/>
                Gracias, <strong>${esc(adv.fullName)}</strong>. Registramos tu solicitud de <strong>${esc(adv.advisoryType)}</strong> (${esc(adv.modality)}).
                ${accountState.user ? " Puedes consultar su estado en cualquier momento desde <strong>Mi cuenta → Mis asesorías</strong>." : ""}
              </div>
            `;
          }
          e.target.reset();
          prefillPublicForms();
          toast(`Asesoría ${adv.requestCode} registrada ✓`);
        } catch (err) {
          if (box) {
            box.hidden = false;
            box.innerHTML = `<div class="auth-alert">${esc(err.message)}</div>`;
          }
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Solicitar asesoría Candy Blush →";
          }
        }
        return;
      }
    });
  }

  window.CB_ACCOUNT = {
    getToken: () => accountState.token,
    getUser: () => accountState.user,
    getAddresses: () => accountState.addresses,
    openAuth: openAuthModal,
    openAccount: openAccountModal,
    syncHeader: renderHeaderAuth,
    prefillPublicForms,
    refreshAfterOrder: async () => {
      if (accountState.user) {
        await loadAllAccountData();
      }
    }
  };

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    restoreSession();
  });
})();
