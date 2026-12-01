/**
 * Lógica interactiva completa — Ecosistema Candy Blush & Roma's Beauty
 * Sin dependencias externas, compatible con servidor local y apertura directa.
 */

(function () {
  "use strict";

  const DATA = window.CB_DATA;
  const ALL_ITEMS = [...DATA.bundles, ...DATA.products, ...DATA.courses];

  const state = {
    brand: "romas", // 'romas' | 'candy'
    cart: loadCart(),
    couponApplied: false,
    bundleIndex: 0,
    reviewPage: 0, // 0..1 (muestra 3 por página desktop, contador 01 / 06)
    activeProductId: null,
    lastBcvSyncAt: 0,
    filters: {
      skincare: "Todos",
      skincareStep: "Todos",
      skincareVzla: "Todos",
      skincareVzlaBrand: "Todos",
      maquillaje: "Todos",
      maquillajeBrand: "Todos",
      perfumes: "Todos",
      perfumesBrand: "Todos"
    },
    expanded: {
      skincare: false,
      skincareVzla: false,
      maquillaje: false,
      perfumes: false
    },
    quiz: {
      step: 1,
      focus: "",
      goal: "",
      name: "",
      phone: ""
    },
    checkout: {
      deliveryMethod: "nacional", // 'nacional' | 'delivery' | 'pickup'
      courier: "MRW",
      deliveryZone: "lecheria",
      paymentMethod: "pagomovil", // 'pagomovil' | 'zelle' | 'binance' | 'efectivo'
      paymentProof: null, // { dataUrl, fileName, fileSize }
      paymentProofError: "",
      confirmedOrder: null,
      form: {
        name: "",
        cedulaPrefix: "V-",
        cedulaNum: "",
        phone: "",
        email: "",
        state: "",
        city: "",
        municipality: "",
        agency: "",
        nationalAddress: "",
        address: "",
        payRef: ""
      }
    }
  };

  function loadCart() {
    try {
      const saved = localStorage.getItem("cb_romas_cart_v1");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    // Carrito inicial vacío para que la clienta pruebe desde cero, o se llena en 1 clic
    return [];
  }

  function saveCart() {
    try {
      localStorage.setItem("cb_romas_cart_v1", JSON.stringify(state.cart));
    } catch (_) {}
  }

  function getItemById(id) {
    return ALL_ITEMS.find((item) => item.id === id);
  }

  function formatUSD(amount) {
    return "$" + Number(amount).toFixed(2);
  }

  function formatBs(usd) {
    const bs = Number(usd) * DATA.bcvRate;
    return "Bs. " + bs.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function updateStaticBcvBadges() {
    const rateNum = Number(DATA.bcvRate || 0);
    if (rateNum <= 0) return;

    const formattedRate = "Bs. " + rateNum.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const headerValEl = document.getElementById("headerBcvRateValue");
    if (headerValEl) {
      headerValEl.textContent = formattedRate;
    }

    const headerPillEl = document.getElementById("headerBcvPill");
    if (headerPillEl) {
      const exactStr = rateNum.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
      const dateNote = DATA.bcvMeta?.valueDate ? ` · Fecha Valor: ${DATA.bcvMeta.valueDate}` : "";
      headerPillEl.title = `Tasa oficial BCV: Bs. ${exactStr} / USD${dateNote}`;
    }

    document.querySelectorAll(".promo-marquee__rate").forEach((el) => {
      el.textContent = `${formattedRate} / USD (BCV)`;
    });
  }

  function refreshAllPricesForBcvRate() {
    updateStaticBcvBadges();
    renderSelectedWorks();
    renderBundleCarousel();
    renderCollections();
    renderCandySections();
    renderCart();
    const productModal = document.getElementById("productModal");
    if (productModal?.classList.contains("is-open") && state.activeProductId) {
      openProductModal(state.activeProductId);
    }
    const checkoutModal = document.getElementById("checkoutModal");
    if (checkoutModal?.classList.contains("is-open")) {
      if (!state.checkout.confirmedOrder) {
        captureCheckoutForm();
      }
      renderCheckoutModal();
    }
  }

  async function syncBcvRateFromServer(force = false) {
    if (typeof fetch !== "function" || window.location.protocol === "file:") return DATA.bcvRate;
    const now = Date.now();
    if (!force && now - state.lastBcvSyncAt < 8000) return DATA.bcvRate;
    state.lastBcvSyncAt = now;

    try {
      const res = await fetch("/api/bcv-rate", { cache: "no-store" });
      if (!res.ok) return DATA.bcvRate;
      const data = await res.json();
      if (data?.success && data.bcv && Number(data.bcv.rate) > 0) {
        const nextRate = Number(data.bcv.rate);
        const prevDate = DATA.bcvMeta?.valueDate || "";
        const nextDate = data.bcv.valueDate || "";
        DATA.bcvMeta = data.bcv;
        if (Math.abs(nextRate - Number(DATA.bcvRate)) > 0.00001 || prevDate !== nextDate) {
          DATA.bcvRate = nextRate;
          refreshAllPricesForBcvRate();
        } else {
          updateStaticBcvBadges();
        }
      }
    } catch (_) {}
    return DATA.bcvRate;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function isPendingText(value) {
    if (value === null || value === undefined) return true;
    const text = String(value).trim();
    if (!text) return true;
    return /^(por confirmar|pendiente|sin confirmar|por definir)$/i.test(text) ||
      /pendientes? de verificaci[óo]n|sujetos? a confirmaci[óo]n de empaque|por confirmar/i.test(text);
  }

  function cleanPublicField(value) {
    return isPendingText(value) ? "" : String(value).trim();
  }

  let toastTimer = null;
  function showToast(message) {
    const el = document.getElementById("globalToast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("is-visible"), 3000);
  }

  function syncHeroH1Tag(elementId, asH1) {
    const el = document.getElementById(elementId);
    if (!el) return;
    const targetTag = asH1 ? "H1" : "H2";
    if (el.tagName === targetTag) return;
    const next = document.createElement(asH1 ? "h1" : "h2");
    next.id = el.id;
    next.className = el.className;
    next.innerHTML = el.innerHTML;
    el.replaceWith(next);
  }

  function setMetaTag(selector, attrName, value) {
    const el = document.querySelector(selector);
    if (el && value) el.setAttribute(attrName, value);
  }

  function getBrandFromLocation() {
    if (typeof window !== "undefined" && window.location) {
      if (/^\/romas-beauty\/?$/i.test(window.location.pathname || "")) {
        return "romas";
      }
      if (window.location.protocol === "file:" && document.body?.getAttribute("data-brand") === "romas") {
        return "romas";
      }
    }
    return "candy";
  }

  const BRAND_SCHEMAS = {
    candy: {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebSite",
          "@id": "https://candyblush.com.es/#website",
          "url": "https://candyblush.com.es/",
          "name": "Candy Blush & Roma's Beauty",
          "inLanguage": "es-VE",
          "publisher": { "@id": "https://candyblush.com.es/#candy-blush" }
        },
        {
          "@type": "Person",
          "@id": "https://candyblush.com.es/#dalinda",
          "name": "Dalinda Guzmán",
          "alternateName": "Candy Blush",
          "jobTitle": "Ingeniera, maquilladora, educadora y creadora de contenido de belleza",
          "url": "https://candyblush.com.es/",
          "image": "https://candyblush.com.es/assets/images/dalinda-guzman-candy-blush-portada.webp",
          "worksFor": { "@id": "https://candyblush.com.es/#candy-blush" }
        },
        {
          "@type": ["Organization", "ProfessionalService"],
          "@id": "https://candyblush.com.es/#candy-blush",
          "name": "Candy Blush",
          "alternateName": "Candy Blush by Dalinda Guzmán",
          "description": "Marca personal de Dalinda Guzmán enfocada en campañas publicitarias, colaboraciones digitales, academia y cursos de maquillaje y skincare, asesorías de belleza y creación de contenido en Venezuela.",
          "url": "https://candyblush.com.es/",
          "logo": "https://candyblush.com.es/assets/images/logo-candy-blush.webp",
          "image": "https://candyblush.com.es/assets/images/dalinda-guzman-candy-blush-portada.webp",
          "founder": { "@id": "https://candyblush.com.es/#dalinda" },
          "areaServed": { "@type": "Country", "name": "Venezuela" },
          "hasOfferCatalog": {
            "@type": "OfferCatalog",
            "name": "Servicios y Academia Candy Blush",
            "itemListElement": [
              {
                "@type": "Offer",
                "itemOffered": {
                  "@type": "Service",
                  "name": "Campañas publicitarias y reseñas de producto",
                  "description": "Análisis técnico y honesto en video corto (Reels y TikTok) demostrando textura, aplicación real y resultados en piel latina."
                }
              },
              {
                "@type": "Offer",
                "itemOffered": {
                  "@type": "Service",
                  "name": "Colaboraciones y contenido de belleza",
                  "description": "Unboxings, tutoriales educativos K-Beauty y makeup, secuencias con códigos de conversión y cobertura de eventos."
                }
              },
              {
                "@type": "Offer",
                "itemOffered": {
                  "@type": "Service",
                  "name": "Asesorías personalizadas de maquillaje y skincare",
                  "description": "Acompañamiento personalizado para diagnóstico de piel, rutina de cuidado facial y selección de maquillaje."
                }
              },
              {
                "@type": "Offer",
                "itemOffered": {
                  "@type": "Service",
                  "name": "Maquillaje social profesional y masterclasses",
                  "description": "Servicios de maquillaje profesional para campañas, eventos sociales y talleres privados."
                }
              },
              {
                "@type": "Offer",
                "itemOffered": {
                  "@type": "Service",
                  "name": "Academia digital de cursos de maquillaje y skincare",
                  "description": "Formación online en automaquillaje desde cero, maquillaje social profesional y química cosmética aplicada al skincare."
                }
              }
            ]
          }
        },
        {
          "@type": "Course",
          "@id": "https://candyblush.com.es/#course-01",
          "name": "Automaquillaje desde cero",
          "courseCode": "CB-ACA-001",
          "description": "Aprende a preparar tu piel, elegir tu subtono real y dominar el maquillaje diario y de noche sin gastar de más.",
          "educationalLevel": "Principiante",
          "inLanguage": "es-VE",
          "image": "https://candyblush.com.es/assets/images/curso-automaquillaje-desde-cero.webp",
          "provider": { "@id": "https://candyblush.com.es/#candy-blush" },
          "offers": {
            "@type": "Offer",
            "price": "39.00",
            "priceCurrency": "USD",
            "url": "https://candyblush.com.es/#candy-academia"
          }
        },
        {
          "@type": "Course",
          "@id": "https://candyblush.com.es/#course-02",
          "name": "Maquillaje social profesional",
          "courseCode": "CB-ACA-002",
          "description": "Perfecciona pieles blindadas, difuminado editorial, colorimetría en pieles latinas y cómo cobrar tus servicios de maquillaje.",
          "educationalLevel": "Intermedio / Avanzado",
          "inLanguage": "es-VE",
          "image": "https://candyblush.com.es/assets/images/curso-maquillaje-social-profesional.webp",
          "provider": { "@id": "https://candyblush.com.es/#candy-blush" },
          "offers": {
            "@type": "Offer",
            "price": "79.00",
            "priceCurrency": "USD",
            "url": "https://candyblush.com.es/#candy-academia"
          }
        },
        {
          "@type": "Course",
          "@id": "https://candyblush.com.es/#course-03",
          "name": "Skincare y piel perfecta",
          "courseCode": "CB-ACA-003",
          "description": "Aprende a leer etiquetas, combinar activos coreanos sin irritarte y construir una rutina real para acné, grasa o manchas.",
          "educationalLevel": "Todos los niveles",
          "inLanguage": "es-VE",
          "image": "https://candyblush.com.es/assets/images/curso-skincare-piel-perfecta.webp",
          "provider": { "@id": "https://candyblush.com.es/#candy-blush" },
          "offers": {
            "@type": "Offer",
            "price": "45.00",
            "priceCurrency": "USD",
            "url": "https://candyblush.com.es/#candy-academia"
          }
        }
      ]
    },
    romas: {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebSite",
          "@id": "https://candyblush.com.es/#website",
          "url": "https://candyblush.com.es/",
          "name": "Candy Blush & Roma's Beauty",
          "inLanguage": "es-VE"
        },
        {
          "@type": ["Store", "LocalBusiness"],
          "@id": "https://candyblush.com.es/romas-beauty#store",
          "name": "Roma's Beauty",
          "description": "Tienda física en Lechería, estado Anzoátegui, y tienda online en Venezuela de maquillaje, skincare coreano, skincare venezolano y perfumería 100% original. Retiro en tienda en Lechería, delivery local en toda Lechería y envíos nacionales a toda Venezuela.",
          "url": "https://candyblush.com.es/romas-beauty",
          "logo": "https://candyblush.com.es/assets/images/logo-romas-beauty.webp",
          "image": "https://candyblush.com.es/assets/images/tienda-romas-beauty-lecheria-portada.webp",
          "telephone": "+584269840343",
          "founder": {
            "@type": "Person",
            "@id": "https://candyblush.com.es/#dalinda",
            "name": "Dalinda Guzmán"
          },
          "address": {
            "@type": "PostalAddress",
            "addressLocality": "Lechería",
            "addressRegion": "Anzoátegui",
            "addressCountry": "VE"
          },
          "areaServed": [
            { "@type": "City", "name": "Lechería" },
            { "@type": "AdministrativeArea", "name": "Anzoátegui" },
            { "@type": "Country", "name": "Venezuela" }
          ],
          "hasOfferCatalog": {
            "@type": "OfferCatalog",
            "name": "Catálogo de Belleza Roma's Beauty",
            "itemListElement": [
              { "@type": "OfferCatalog", "name": "Skincare Coreano" },
              { "@type": "OfferCatalog", "name": "Skincare Venezolano" },
              { "@type": "OfferCatalog", "name": "Maquillaje Original" },
              { "@type": "OfferCatalog", "name": "Perfumería y Fragancias" },
              { "@type": "OfferCatalog", "name": "Kits y Rutinas de Belleza" }
            ]
          }
        },
        {
          "@type": "BreadcrumbList",
          "@id": "https://candyblush.com.es/romas-beauty#breadcrumb",
          "itemListElement": [
            {
              "@type": "ListItem",
              "position": 1,
              "name": "Inicio",
              "item": "https://candyblush.com.es/"
            },
            {
              "@type": "ListItem",
              "position": 2,
              "name": "Roma's Beauty",
              "item": "https://candyblush.com.es/romas-beauty"
            }
          ]
        },
        {
          "@type": "ItemList",
          "@id": "https://candyblush.com.es/romas-beauty#featured-products",
          "name": "Productos y kits destacados de Roma's Beauty",
          "itemListElement": [
            {
              "@type": "ListItem",
              "position": 1,
              "item": {
                "@type": "Product",
                "name": "SKIN REVIVE",
                "sku": "RB-KIT-MC01",
                "brand": { "@type": "Brand", "name": "MEDICUBE" },
                "image": "https://candyblush.com.es/assets/images/bundle-medicube-skin-revive.webp",
                "description": "Rutina facial que ayuda a hidratar, mejorar la apariencia de la firmeza y devolverle luminosidad a la piel.",
                "offers": {
                  "@type": "Offer",
                  "price": "75.00",
                  "priceCurrency": "USD",
                  "url": "https://candyblush.com.es/romas-beauty#favoritos-romas",
                  "seller": { "@id": "https://candyblush.com.es/romas-beauty#store" }
                }
              }
            },
            {
              "@type": "ListItem",
              "position": 2,
              "item": {
                "@type": "Product",
                "name": "PDRN pink peptide serum 30ml",
                "sku": "RB-MC-101",
                "brand": { "@type": "Brand", "name": "MEDICUBE" },
                "image": "https://candyblush.com.es/assets/images/medicube/medicube-01.webp",
                "description": "Serum formulado con PDRN derivado del ADN de salmón y un complejo de péptidos para regenerar, reparar y rejuvenecer la piel.",
                "offers": {
                  "@type": "Offer",
                  "price": "35.00",
                  "priceCurrency": "USD",
                  "url": "https://candyblush.com.es/romas-beauty#favoritos-romas",
                  "seller": { "@id": "https://candyblush.com.es/romas-beauty#store" }
                }
              }
            },
            {
              "@type": "ListItem",
              "position": 3,
              "item": {
                "@type": "Product",
                "name": "Body Mist 250 ml (Bare Vanilla, Velvet Petals, Midnight Bloom, Coconut Passion)",
                "sku": "RB-VS-001",
                "brand": { "@type": "Brand", "name": "Victoria's Secret" },
                "image": "https://candyblush.com.es/assets/images/perfumeria/vs-01.webp",
                "description": "Aroma corporal para perfumar la piel en presentación 250 ml.",
                "offers": {
                  "@type": "Offer",
                  "price": "20.00",
                  "priceCurrency": "USD",
                  "url": "https://candyblush.com.es/romas-beauty#favoritos-romas",
                  "seller": { "@id": "https://candyblush.com.es/romas-beauty#store" }
                }
              }
            },
            {
              "@type": "ListItem",
              "position": 4,
              "item": {
                "@type": "Product",
                "name": "Base Liquid Foundation",
                "sku": "RB-AN-001",
                "brand": { "@type": "Brand", "name": "Anyeluz" },
                "image": "https://candyblush.com.es/assets/images/anyeluz/anyeluz-01.webp",
                "description": "Maquillaje de rostro para unificar visualmente el tono de la piel.",
                "offers": {
                  "@type": "Offer",
                  "price": "12.00",
                  "priceCurrency": "USD",
                  "url": "https://candyblush.com.es/romas-beauty#favoritos-romas",
                  "seller": { "@id": "https://candyblush.com.es/romas-beauty#store" }
                }
              }
            }
          ]
        }
      ]
    }
  };

  function updateBrandSeoMetadata(brand) {
    const seoByBrand = {
      candy: {
        title: "Maquillaje, Cursos y Skincare en Venezuela | Candy Blush",
        description:
          "Dalinda Guzmán (Candy Blush): marca personal de belleza en Venezuela. Cursos de automaquillaje, maquillaje social profesional, skincare, asesorías personalizadas y campañas publicitarias con marcas.",
        canonical: "https://candyblush.com.es/",
        image: "https://candyblush.com.es/assets/images/dalinda-guzman-candy-blush-portada.webp",
        favicon: "assets/images/logo-candy-blush.webp"
      },
      romas: {
        title: "Tienda de Maquillaje y Skincare en Lechería | Roma's Beauty",
        description:
          "Roma's Beauty: tienda física en Lechería, estado Anzoátegui, y tienda online en Venezuela de maquillaje, skincare coreano, skincare venezolano y perfumería 100% original. Retiro en tienda, delivery local en Lechería y envíos nacionales.",
        canonical: "https://candyblush.com.es/romas-beauty",
        image: "https://candyblush.com.es/assets/images/tienda-romas-beauty-lecheria-portada.webp",
        favicon: "assets/images/logo-romas-beauty.webp"
      }
    };

    const meta = seoByBrand[brand] || seoByBrand.candy;
    document.title = meta.title;
    setMetaTag('meta[name="description"]', "content", meta.description);
    setMetaTag('link[rel="canonical"]', "href", meta.canonical);
    setMetaTag('meta[property="og:url"]', "content", meta.canonical);
    setMetaTag('meta[property="og:title"]', "content", meta.title);
    setMetaTag('meta[property="og:description"]', "content", meta.description);
    setMetaTag('meta[property="og:image"]', "content", meta.image);
    setMetaTag('meta[name="twitter:title"]', "content", meta.title);
    setMetaTag('meta[name="twitter:description"]', "content", meta.description);
    setMetaTag('meta[name="twitter:image"]', "content", meta.image);

    const faviconEl = document.getElementById("siteFavicon");
    if (faviconEl) faviconEl.setAttribute("href", meta.favicon);
    setMetaTag('link[rel="apple-touch-icon"]', "href", meta.favicon);

    const schemaEl = document.getElementById("brandSchemaJsonLd");
    if (schemaEl && BRAND_SCHEMAS[brand]) {
      schemaEl.textContent = JSON.stringify(BRAND_SCHEMAS[brand]);
    }

    // Mantener un único <h1> activo según la marca visible
    syncHeroH1Tag("candyHeroTitle", brand === "candy");
    syncHeroH1Tag("romasHeroTitle", brand === "romas");
  }

  /* ============================================================
     1. BRAND SWITCHER (CANDY BLUSH | ROMA'S BEAUTY)
     ============================================================ */
  function setBrand(brand, scrollTop = true, updateHistory = true, targetHash = "") {
    if (brand !== "romas" && brand !== "candy") return;
    state.brand = brand;
    document.body.setAttribute("data-brand", brand);

    // Toggle switcher pills (desktop & mobile)
    document.querySelectorAll(".brand-switcher__btn[data-switch]").forEach((btn) => {
      const active = btn.getAttribute("data-switch") === brand;
      btn.classList.toggle("is-active", active);
      if (active) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    });

    // Toggle main views
    const romasView = document.getElementById("view-romas");
    const candyView = document.getElementById("view-candy");
    if (romasView) {
      romasView.classList.toggle("is-active", brand === "romas");
      romasView.setAttribute("aria-hidden", brand === "romas" ? "false" : "true");
    }
    if (candyView) {
      candyView.classList.toggle("is-active", brand === "candy");
      candyView.setAttribute("aria-hidden", brand === "candy" ? "false" : "true");
    }

    // Update dynamic header logo text & emblem
    const logoTitle = document.getElementById("headerBrandTitle");
    const logoSub = document.getElementById("headerBrandSub");
    const logoMark = document.getElementById("headerBrandMark");

    if (brand === "candy") {
      logoTitle.textContent = "Candy Blush";
      logoSub.textContent = "by Dalinda Guzmán · B2B & Academia";
      logoMark.innerHTML = `<img src="assets/images/logo-candy-blush.webp" alt="Logo Candy Blush" class="brand-mark__img" width="320" height="188" decoding="async" />`;
    } else {
      logoTitle.textContent = "Roma's Beauty";
      logoSub.textContent = "Lechería, Anzoátegui · Tienda Oficial";
      logoMark.innerHTML = `<img src="assets/images/logo-romas-beauty.webp" alt="Logo Roma's Beauty" class="brand-mark__img" width="360" height="167" decoding="async" />`;
    }

    // Update brand-differentiated SEO metadata, schema & active H1
    updateBrandSeoMetadata(brand);

    // Sync browser URL via History API for clean direct-link sharing
    if (updateHistory && typeof window !== "undefined" && window.location && window.location.protocol !== "file:") {
      const nextPath = brand === "romas" ? "/romas-beauty" : "/";
      const nextUrl = targetHash ? nextPath + targetHash : nextPath;
      if (window.location.pathname + window.location.hash !== nextUrl) {
        try {
          window.history.pushState({ brand }, "", nextUrl);
        } catch (_) {}
      }
    }

    // Update contextual sub-navigation links
    renderSubnav();

    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: "instant" });
      document.documentElement.scrollTop = 0;
    }
  }

  function renderSubnav() {
    const container = document.getElementById("subnavLinks");
    const desktopNav = document.getElementById("desktopNavLinks");

    if (state.brand === "romas") {
      if (desktopNav) {
        desktopNav.innerHTML = `
          <a href="#favoritos-romas">Favoritos</a>
          <a href="#colecciones">Catálogo</a>
          <a href="#quiz-rutina">Quiz</a>
          <a href="#resenas">Reseñas</a>
        `;
      }
      if (container) {
        container.innerHTML = `
          <a href="#favoritos-romas">Favoritos</a>
          <a href="#kits-dalinda">Kits de Dalinda</a>
          <a href="#coleccion-skincare">Skincare Coreano</a>
          <a href="#coleccion-skincare-venezolano">Skincare Venezolano</a>
          <a href="#coleccion-maquillaje">Maquillaje</a>
          <a href="#coleccion-perfumes">Perfumería y Fragancias</a>
          <a href="#quiz-rutina">Quiz de Rutina</a>
          <a href="#community-stories">Community Stories</a>
          <a href="#resenas">Client Love</a>
        `;
      }
    } else {
      if (desktopNav) {
        desktopNav.innerHTML = `
          <a href="#candy-destacados">Destacados</a>
          <a href="#candy-servicios">Servicios</a>
          <a href="#candy-academia">Academia</a>
          <a href="#candy-b2b-form">B2B</a>
        `;
      }
      if (container) {
        container.innerHTML = `
          <a href="#candy-destacados">Cursos &amp; Asesorías</a>
          <a href="#candy-servicios">Servicios B2B</a>
          <a href="#candy-marcas">Marcas (+50)</a>
          <a href="#candy-academia">Cursos Digitales</a>
          <a href="#candy-asesorias">Asesorías</a>
          <a href="#candy-b2b-form">Solicitar Campaña</a>
          <a href="/romas-beauty#quiz-rutina" data-action="go-quiz">Quiz de Rutina ↗</a>
        `;
      }
    }
  }

  function renderSelectedWorks() {
    const renderCards = (ids) =>
      ids
        .map((id) => {
          const item = getItemById(id);
          if (!item) return "";
          const catMap = {
            kits: "Kit Ahorro",
            skincare: "Skincare Coreano",
            "skincare-venezolano": "Skincare Venezolano",
            maquillaje: "Maquillaje",
            perfumes: "Perfumería y Fragancias",
            cursos: "Curso Digital"
          };
          const shortTitle = item.name.length > 28 ? item.name.slice(0, 27) + "…" : item.name;
          const safeBrand = cleanPublicField(item.brand);
          return `
            <article class="selected-card">
              <span class="selected-card__cat">${escapeHtml(catMap[item.category] || safeBrand || "Catálogo")}</span>
              <h3 class="selected-card__title">${escapeHtml(shortTitle)}</h3>
              <div class="selected-card__price-line">
                <span>${escapeHtml(safeBrand)}</span>
                <strong>${formatUSD(item.price)}</strong>
              </div>
              <div class="selected-card__media">
                <img src="${item.image}" alt="${escapeHtml(item.name)}" width="400" height="400" loading="lazy" decoding="async" />
                <button type="button" class="selected-card__arrow" data-view-product="${item.id}" aria-label="Ver ${escapeHtml(item.name)}" title="Ver detalle y agregar">↗</button>
              </div>
            </article>
          `;
        })
        .join("");

    const romasEl = document.getElementById("selectedWorksRomas");
    if (romasEl) {
      romasEl.innerHTML = renderCards(["kit-medicube-skin-revive", "kb-mc-01", "pf-vs-01", "mk-any-01"]);
    }

    const candyEl = document.getElementById("selectedWorksCandy");
    if (candyEl) {
      candyEl.innerHTML = renderCards(["course-01", "course-02", "course-03"]);
    }
  }

  /* ============================================================
     2. CURATED BUNDLES CAROUSEL (01 / 03)
     ============================================================ */
  function renderBundleCarousel() {
    const container = document.getElementById("bundleShowcase");
    if (!container) return;
    const b = DATA.bundles[state.bundleIndex];

    container.innerHTML = `
      <div class="bundle-grid">
        <div class="bundle-media">
          <img src="${b.image}" alt="${escapeHtml(b.name)}" width="1000" height="747" loading="lazy" decoding="async" />
          <span class="bundle-counter-pill">${b.indexLabel}</span>
          <span class="bundle-savings-pill">${b.badge}</span>
        </div>
        <div class="bundle-content">
          <div>
            <span class="bundle-tag">${escapeHtml(b.tag)}</span>
            <h3 class="bundle-title">${escapeHtml(b.name)}</h3>
            <p class="section-desc">${escapeHtml(b.subtitle)}</p>
            <ul class="bundle-list">
              ${b.includes.map((inc) => `<li>${escapeHtml(inc)}</li>`).join("")}
            </ul>
            <div class="dalinda-mini-tip">
              <strong>Tip de Dalinda:</strong> ${escapeHtml(b.dalindaTip)}
            </div>
          </div>

          <div>
            <div class="bundle-pricing-row" style="margin-bottom: 16px;">
              <span class="price-current">${formatUSD(b.price)}</span>
              <span class="price-old">${formatUSD(b.originalPrice)}</span>
              <span class="price-bcv">Ref. Pago Móvil: ${formatBs(b.price)}</span>
            </div>

            <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:18px;">
              <button type="button" class="btn btn-primary" data-add-cart="${b.id}">
                Agregar kit al carrito ↗
              </button>
              <button type="button" class="btn btn-secondary" data-view-product="${b.id}">
                Ver ficha del kit
              </button>
            </div>

            <div class="bundle-controls">
              <div class="bundle-dots" role="tablist" aria-label="Seleccionar kit">
                ${DATA.bundles
                  .map(
                    (item, idx) => `
                  <button type="button"
                    class="bundle-dot ${idx === state.bundleIndex ? "is-active" : ""}"
                    data-bundle-dot="${idx}"
                    aria-label="Ver ${escapeHtml(item.name)}"></button>`
                  )
                  .join("")}
              </div>
              <div class="carousel-nav">
                <button type="button" class="circle-btn" data-bundle-prev aria-label="Kit anterior">←</button>
                <button type="button" class="circle-btn" data-bundle-next aria-label="Siguiente kit">→</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  /* ============================================================
     3. EXPLORE COLLECTION SHOWCASES (SKINCARE, MAQUILLAJE, PERFUMES)
     ============================================================ */
  function renderProductCard(p) {
    const isPerfume = p.category === "perfumes";
    const safeBrand = cleanPublicField(p.brand);
    const safePresentation = cleanPublicField(p.presentation);
    const metaText = [safeBrand, safePresentation].filter(Boolean).join(" · ");
    const extraTags = (
      p.category === "skincare" || p.category === "skincare-venezolano"
        ? [p.routineStep || "Botánica Nacional", ...(p.skinTypes || []).slice(0, 2)]
        : p.category === "maquillaje"
          ? p.subCategory === "Accesorios de maquillaje"
            ? [p.subCategory, safePresentation]
            : [p.subCategory, ...(p.finish || []).slice(0, 2)]
          : [
              p.olfactoryFamily,
              p.occasion ? "Ocasión: " + p.occasion : null,
              !p.olfactoryFamily && p.subCategory ? p.subCategory : null
            ]
    )
      .map((t) => cleanPublicField(t))
      .filter(Boolean);

    return `
      <article class="product-card">
        <div class="product-card__media">
          <img src="${p.image}" alt="${escapeHtml(p.name)}" width="400" height="400" loading="lazy" decoding="async" />
          <div class="product-card__badges">
            ${
              isPerfume
                ? `<span class="badge-original">✓ 100% Original</span>`
                : `<span class="badge-promo">${escapeHtml(p.promoBadge || (p.category === "skincare-venezolano" ? "Hecho en Venezuela" : "Destacado"))}</span>`
            }
            ${p.originalPrice ? `<span class="badge-promo" style="background:var(--ink-primary);">Oferta</span>` : ""}
          </div>
        </div>
        <div class="product-card__body">
          <div class="product-card__meta">
            <span>${escapeHtml(metaText)}</span>
            ${
              p.rating
                ? `<span class="rating-chip"><span class="star">★</span> ${p.rating.toFixed(1)} (${p.reviewsCount || 0})</span>`
                : `<span class="rating-chip">Catálogo oficial</span>`
            }
          </div>
          <h3 class="product-card__title">${escapeHtml(p.name)}</h3>
          ${
            extraTags.length
              ? `<div class="product-card__tags">${extraTags.map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`).join("")}</div>`
              : ""
          }
          <div class="product-card__footer">
            <div class="product-card__price-row">
              <div>
                <span class="product-card__price">${formatUSD(p.price)}</span>
                ${p.originalPrice ? `<span class="price-old" style="font-size:13px; margin-left:6px;">${formatUSD(p.originalPrice)}</span>` : ""}
              </div>
              <span class="price-bcv">${formatBs(p.price)}</span>
            </div>
            <div class="product-card__actions">
              <button type="button" class="btn btn-secondary btn-sm" data-view-product="${p.id}">Ver producto</button>
              <button type="button" class="btn btn-primary btn-sm" data-add-cart="${p.id}">+ Agregar</button>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  function renderCollections() {
    // 1. Skincare Coreano
    const skincareAll = DATA.products.filter((p) => p.category === "skincare");
    const skincareFiltered = skincareAll.filter((p) => {
      const matchSkin = state.filters.skincare === "Todos" || (p.skinTypes || []).includes(state.filters.skincare);
      const matchStep = state.filters.skincareStep === "Todos" || p.routineStep === state.filters.skincareStep;
      return matchSkin && matchStep;
    });
    const skincareVisible = state.expanded.skincare ? skincareFiltered : skincareFiltered.slice(0, 3);
    const skincareGrid = document.getElementById("grid-skincare");
    if (skincareGrid) {
      skincareGrid.innerHTML = skincareVisible.length
        ? skincareVisible.map(renderProductCard).join("")
        : `<p class="section-desc">No hay productos con esa combinación de filtros. Prueba seleccionando "Todos".</p>`;
    }
    const skincareBtn = document.querySelector('[data-toggle-collection="skincare"]');
    if (skincareBtn) {
      skincareBtn.textContent = state.expanded.skincare
        ? "Mostrar vista resumida"
        : `Ver colección completa (${skincareFiltered.length}) →`;
    }

    // 2. Skincare Venezolano
    const vzlaAll = DATA.products.filter((p) => p.category === "skincare-venezolano");
    const vzlaFiltered = vzlaAll.filter((p) => {
      const matchSkin = state.filters.skincareVzla === "Todos" || (p.skinTypes || []).includes(state.filters.skincareVzla);
      const matchBrand = (state.filters.skincareVzlaBrand || "Todos") === "Todos" || p.brand === state.filters.skincareVzlaBrand;
      return matchSkin && matchBrand;
    });
    const vzlaVisible = state.expanded.skincareVzla ? vzlaFiltered : vzlaFiltered.slice(0, 3);
    const vzlaGrid = document.getElementById("grid-skincare-venezolano");
    if (vzlaGrid) {
      vzlaGrid.innerHTML = vzlaVisible.length
        ? vzlaVisible.map(renderProductCard).join("")
        : `
          <div class="empty-category-card" style="grid-column: 1 / -1; background: #FFF8F9; border: 1.5px dashed var(--pink-pop, #E91E63); border-radius: 18px; padding: 40px 24px; text-align: center;">
            <div style="font-size: 36px; margin-bottom: 10px;">🇻🇪 🌿</div>
            <h3 style="font-size: 18px; color: var(--ink, #1F2937); margin: 0 0 8px; font-weight: 700;">Próximamente: Cosmética Nacional &amp; Botánica Local</h3>
            <p style="font-size: 14px; color: var(--ink-secondary, #6B7280); max-width: 520px; margin: 0 auto 14px; line-height: 1.55;">
              Estamos seleccionando y formulando productos de skincare venezolano pensados para nuestro clima y tipo de piel. ¡Pronto estarán disponibles aquí!
            </p>
            <span class="badge" style="background: rgba(233,30,99,0.1); color: var(--pink-pop, #E91E63); font-weight: 700; padding: 6px 14px; border-radius: 99px; font-size: 12px;">Categoría Activa · Lista para Nuevos Productos</span>
          </div>
        `;
    }
    const vzlaBtn = document.querySelector('[data-toggle-collection="skincareVzla"]');
    if (vzlaBtn) {
      if (vzlaFiltered.length <= 3) {
        vzlaBtn.style.display = vzlaFiltered.length > 0 ? "inline-flex" : "none";
      } else {
        vzlaBtn.style.display = "inline-flex";
        vzlaBtn.textContent = state.expanded.skincareVzla
          ? "Mostrar vista resumida"
          : `Ver colección completa (${vzlaFiltered.length}) →`;
      }
    }

    // 3. Maquillaje
    const makeupAll = DATA.products.filter((p) => p.category === "maquillaje");
    const makeupFiltered = makeupAll.filter((p) => {
      const matchFinish = state.filters.maquillaje === "Todos" || (p.finish || []).includes(state.filters.maquillaje);
      const bFilter = state.filters.maquillajeBrand || "Todos";
      const matchBrand =
        bFilter === "Todos"
          ? true
          : bFilter === "Roma's"
            ? (p.brand || "").includes("Roma's")
            : bFilter === "Accesorios de maquillaje"
              ? p.subCategory === "Accesorios de maquillaje"
              : p.brand === bFilter;
      return matchFinish && matchBrand;
    });
    const makeupVisible = state.expanded.maquillaje ? makeupFiltered : makeupFiltered.slice(0, 3);
    const makeupGrid = document.getElementById("grid-maquillaje");
    if (makeupGrid) {
      makeupGrid.innerHTML = makeupVisible.length
        ? makeupVisible.map(renderProductCard).join("")
        : `<p class="section-desc">No hay productos con esa combinación de marca y acabado.</p>`;
    }
    const makeupBtn = document.querySelector('[data-toggle-collection="maquillaje"]');
    if (makeupBtn) {
      makeupBtn.textContent = state.expanded.maquillaje
        ? "Mostrar vista resumida"
        : `Ver colección completa (${makeupFiltered.length}) →`;
    }

    // 4. Perfumería y Fragancias
    const perfumeAll = DATA.products.filter((p) => p.category === "perfumes");
    const perfumeFiltered = perfumeAll.filter((p) => {
      const f = state.filters.perfumes;
      const matchFamily =
        f === "Todos" ||
        p.olfactoryFamily === f ||
        p.occasion === f ||
        (f === "Mist y Corporales" && ["Body Mist", "Perfume Mist", "Crema Corporal", "Set Corporal"].includes(p.subCategory));
      const bFilter = state.filters.perfumesBrand || "Todos";
      const matchBrand = bFilter === "Todos" || p.brand === bFilter;
      return matchFamily && matchBrand;
    });
    const perfumeVisible = state.expanded.perfumes ? perfumeFiltered : perfumeFiltered.slice(0, 3);
    const perfumeGrid = document.getElementById("grid-perfumes");
    if (perfumeGrid) {
      perfumeGrid.innerHTML = perfumeVisible.length
        ? perfumeVisible.map(renderProductCard).join("")
        : `<p class="section-desc">No hay fragancias con ese filtro.</p>`;
    }
    const perfumeBtn = document.querySelector('[data-toggle-collection="perfumes"]');
    if (perfumeBtn) {
      perfumeBtn.textContent = state.expanded.perfumes
        ? "Mostrar vista resumida"
        : `Ver colección completa (${perfumeFiltered.length}) →`;
    }
  }

  /* ============================================================
     4. INTERACTIVE 3-STEP ROUTINE QUIZ
     ============================================================ */
  function getQuizRecommendation() {
    const { focus, goal } = state.quiz;
    if (focus === "Cursos Candy Blush" || goal === "Aprender desde cero") {
      return {
        headline: "Tu plan ideal: Academia Candy Blush + Básicos Roma's",
        note: "Combinamos el curso paso a paso de Dalinda con herramientas clave para practicar desde el día uno.",
        itemIds: focus === "Skincare Coreano" ? ["course-03", "kit-medicube-clear-glow"] : ["course-01", "kit-automaquillaje"]
      };
    }
    if (focus === "Perfumería y Fragancias" || goal === "Fragancia duradera") {
      return {
        headline: "Tu selección de Perfumería y Fragancias 100% originales",
        note: "Fragancias árabes, marcas internacionales y mists con excelente fijación en clima venezolano.",
        itemIds: ["pf-vs-01", "pf-sdj-01"]
      };
    }
    if (focus === "Maquillaje") {
      return {
        headline: "Tu rutina Soft Glam resistente al calor",
        note: "Acabado piel real con sellado inteligente para que nada se corra durante el día.",
        itemIds: ["mk-any-01", "mk-any-06"]
      };
    }
    if (goal === "Glow y manchas/melanina") {
      return {
        headline: "Rutina Glass Skin & Control de Manchas para Piel Latina",
        note: "Activos coreanos suaves que iluminan y protegen sin irritar ni dejar rastro blanco.",
        itemIds: ["kb-mc-01", "kb-mc-04"]
      };
    }
    return {
      headline: "Rutina K-Beauty Control de Grasa y Poros",
      note: "Fórmulas ligeras con centella y niacinamida pensadas para climas cálidos y húmedos.",
      itemIds: ["kit-medicube-clear-glow", "kb-mc-07"]
    };
  }

  function renderQuiz() {
    const container = document.getElementById("quizContainer");
    if (!container) return;

    const q = state.quiz;
    const step1Opts = [
      { value: "Skincare Coreano", desc: "Limpieza, hidratación y activos K-Beauty para piel latina" },
      { value: "Maquillaje", desc: "Fórmulas luminosas y de larga duración para clima cálido" },
      { value: "Perfumería y Fragancias", desc: "Perfumes árabes, marcas internacionales, body mist, splash y fragancias 100% originales" },
      { value: "Cursos Candy Blush", desc: "Aprende técnica profesional directamente con Dalinda" }
    ];
    const step2Opts = [
      { value: "Control grasa y acné", desc: "Regular brillo, calmar brotes y afinar poros" },
      { value: "Glow y manchas/melanina", desc: "Unificar tono, desvanecer marcas y lograr efecto glass skin" },
      { value: "Aprender desde cero", desc: "Dominar una rutina práctica sin comprar de más" },
      { value: "Fragancia duradera", desc: "Encontrar un perfume firma para día o noche" }
    ];

    let bodyHtml = "";

    if (q.step === 1) {
      bodyHtml = `
        <h3 style="margin:0 0 6px; font-size:21px;">Paso 1: ¿En qué quieres enfocarte hoy?</h3>
        <p class="section-desc">Elige una categoría para personalizar tu curaduría con el criterio de Dalinda.</p>
        <div class="quiz-options">
          ${step1Opts
            .map(
              (o) => `
            <button type="button" class="quiz-option ${q.focus === o.value ? "is-selected" : ""}" data-quiz-focus="${escapeHtml(o.value)}">
              <span class="quiz-option__title">${escapeHtml(o.value)}</span>
              <span class="quiz-option__desc">${escapeHtml(o.desc)}</span>
            </button>`
            )
            .join("")}
        </div>
        <div style="display:flex; justify-content:flex-end;">
          <button type="button" class="btn btn-primary" data-quiz-next="2" ${!q.focus ? "disabled style='opacity:0.5; cursor:not-allowed;'" : ""}>
            Continuar al paso 2 →
          </button>
        </div>
      `;
    } else if (q.step === 2) {
      bodyHtml = `
        <h3 style="margin:0 0 6px; font-size:21px;">Paso 2: ¿Cuál es tu objetivo principal?</h3>
        <p class="section-desc">Enfoque elegido: <strong>${escapeHtml(q.focus)}</strong>.</p>
        <div class="quiz-options">
          ${step2Opts
            .map(
              (o) => `
            <button type="button" class="quiz-option ${q.goal === o.value ? "is-selected" : ""}" data-quiz-goal="${escapeHtml(o.value)}">
              <span class="quiz-option__title">${escapeHtml(o.value)}</span>
              <span class="quiz-option__desc">${escapeHtml(o.desc)}</span>
            </button>`
            )
            .join("")}
        </div>
        <div style="display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary" data-quiz-back="1">← Volver</button>
          <button type="button" class="btn btn-primary" data-quiz-next="3" ${!q.goal ? "disabled style='opacity:0.5; cursor:not-allowed;'" : ""}>
            Continuar al paso 3 →
          </button>
        </div>
      `;
    } else if (q.step === 3) {
      bodyHtml = `
        <h3 style="margin:0 0 6px; font-size:21px;">Paso 3: Recibe tu rutina personalizada al instante</h3>
        <p class="section-desc">Déjanos tu nombre y número de teléfono para ver tu recomendación ahora mismo.</p>
        <form id="quizFinalForm" class="form-grid" style="margin: 20px 0;">
          <div class="form-group">
            <label class="form-label" for="quizName">Tu nombre *</label>
            <input class="form-input" id="quizName" type="text" required placeholder="Ej. Camila Rodríguez" value="${escapeHtml(q.name)}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="quizPhone">Tu Teléfono / Móvil *</label>
            <input class="form-input" id="quizPhone" type="tel" required placeholder="Ej. 0412 1234567" value="${escapeHtml(q.phone)}" />
          </div>
          <div class="form-group form-group--full" style="display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-top:6px;">
            <button type="button" class="btn btn-secondary" data-quiz-back="2">← Volver</button>
            <button type="submit" class="btn btn-primary">Ver mi rutina recomendada ✨</button>
          </div>
        </form>
      `;
    } else {
      const rec = getQuizRecommendation();
      const items = rec.itemIds.map(getItemById).filter(Boolean);
      const total = items.reduce((sum, i) => sum + i.price, 0);

      bodyHtml = `
        <div class="info-box info-box--success" style="margin-bottom:18px;">
          <strong>¡Listo, ${escapeHtml(q.name)}!</strong> ${escapeHtml(rec.headline)} — ${escapeHtml(rec.note)}
        </div>
        <div class="quiz-result-grid">
          ${items
            .map((item) => {
              const safeBrand = cleanPublicField(item.brand);
              return `
            <div class="quiz-rec-item">
              <img src="${item.image}" alt="${escapeHtml(item.name)}" width="120" height="120" loading="lazy" decoding="async" />
              <div style="flex:1; min-width:0;">
                ${
                  item.type === "digital"
                    ? `<span class="mini-tag">Curso Digital</span>`
                    : safeBrand
                      ? `<span class="mini-tag">${escapeHtml(safeBrand)}</span>`
                      : ""
                }
                <div style="font-weight:800; font-size:14.5px; margin:5px 0 3px;">${escapeHtml(item.name)}</div>
                <div style="font-size:14px; font-weight:800; color:var(--brand-primary);">${formatUSD(item.price)} <span style="font-weight:600; color:var(--ink-secondary); font-size:12px;">(${formatBs(item.price)})</span></div>
              </div>
            </div>`;
            })
            .join("")}
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; padding-top:16px; border-top:1px solid var(--border-subtle);">
          <div>
            <div style="font-size:12.5px; color:var(--ink-secondary); font-weight:600;">Total rutina recomendada</div>
            <div style="font-size:22px; font-weight:800;">${formatUSD(total)} <span class="price-bcv">· usa cupón CANDY10 (-10%)</span></div>
          </div>
          <div style="display:flex; gap:10px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" data-quiz-add-all="${items.map((i) => i.id).join(",")}">
              Agregar rutina al carrito
            </button>
            <button type="button" class="btn btn-secondary btn-sm" data-quiz-reset>Reiniciar quiz</button>
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="quiz-progress">
        <div class="quiz-step-pill ${q.step === 1 ? "is-active" : q.step > 1 ? "is-done" : ""}">
          <span class="quiz-step-num">${q.step > 1 ? "✓" : "1"}</span> Enfoque
        </div>
        <div class="quiz-step-pill ${q.step === 2 ? "is-active" : q.step > 2 ? "is-done" : ""}">
          <span class="quiz-step-num">${q.step > 2 ? "✓" : "2"}</span> Objetivo
        </div>
        <div class="quiz-step-pill ${q.step === 3 ? "is-active" : q.step > 3 ? "is-done" : ""}">
          <span class="quiz-step-num">${q.step > 3 ? "✓" : "3"}</span> Tu Rutina
        </div>
      </div>
      ${bodyHtml}
    `;
  }

  /* ============================================================
     5. COMMUNITY STORIES (SHOPPABLE VERTICAL CARDS)
     ============================================================ */
  function renderCommunityStories() {
    const container = document.getElementById("storiesScroller");
    if (!container) return;

    container.innerHTML = DATA.communityStories
      .map((st) => {
        const prod = getItemById(st.productId);
        const label = prod ? prod.name : st.storyLabel;
        const price = prod ? prod.price : st.storyPrice;
        if (!label) return "";
        const actionAttr = prod
          ? `data-view-product="${prod.id}"`
          : `onclick="document.querySelector('${escapeHtml(st.storyHref || "#colecciones")}')?.scrollIntoView({behavior:'smooth'})"`;
        const btnHtml = prod
          ? `<button type="button" class="story-shop-btn" data-add-cart="${prod.id}" title="Agregar al carrito" aria-label="Agregar ${escapeHtml(label)} al carrito">↗</button>`
          : `<a href="${escapeHtml(st.storyHref || "#colecciones")}" class="story-shop-btn" title="Ver catálogo" aria-label="Ver ${escapeHtml(label)} en el catálogo">↗</a>`;
        return `
          <article class="story-card">
            <img class="story-card__bg" src="${st.image}" alt="${escapeHtml(st.title)}" width="559" height="1000" loading="lazy" decoding="async" />
            <div class="story-card__overlay">
              <div class="story-card__top">
                <span class="story-pill">▶ ${escapeHtml(st.platform)}</span>
                <span class="story-pill">${st.duration}</span>
              </div>
              <div>
                <p class="story-card__caption">${escapeHtml(st.title)}</p>
                <div class="story-product-chip">
                  <div style="min-width:0; cursor:pointer;" ${actionAttr}>
                    <div class="story-product-chip__name">${escapeHtml(label)}</div>
                    <div class="story-product-chip__price">${formatUSD(price)} · ${prod ? "Ver detalle" : "Ver categoría"}</div>
                  </div>
                  ${btnHtml}
                </div>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  /* ============================================================
     6. REVIEWS BY BRAND (ROMA'S BEAUTY & ACADEMIA CANDY BLUSH)
     ============================================================ */
  function renderReviewCard(r) {
    const initials = r.name
      .split(" ")
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();
    return `
      <article class="client-love-card">
        <div style="display:flex; justify-content:space-between; align-items:flex-start;">
          <span class="quote-mark" aria-hidden="true">“</span>
          <span class="mini-tag" style="background:#FFFFFF;">${escapeHtml(r.city)}</span>
        </div>
        <p class="client-love__quote">${escapeHtml(r.quote)}</p>
        <div class="client-love__author">
          <div class="author-avatar" aria-hidden="true">${initials}</div>
          <div>
            <div class="author-name">— ${escapeHtml(r.name)}</div>
            <div class="author-meta">${escapeHtml(r.item)}</div>
          </div>
        </div>
      </article>`;
  }

  function renderReviews() {
    const grid = document.getElementById("reviewsGrid");
    const counter = document.getElementById("reviewsCounter");
    const romasReviews = DATA.reviews.filter((r) => r.brand === "romas");

    if (grid) {
      const perPage = 2;
      const total = romasReviews.length;
      const totalPages = Math.max(1, Math.ceil(total / perPage));
      if (state.reviewPage >= totalPages) state.reviewPage = 0;
      const start = state.reviewPage * perPage;
      const slice = romasReviews.slice(start, start + perPage);

      if (counter) {
        const startNum = String(start + 1).padStart(2, "0");
        const endNum = String(Math.min(start + perPage, total)).padStart(2, "0");
        counter.textContent = `${startNum}–${endNum} / ${String(total).padStart(2, "0")}`;
      }

      grid.innerHTML = slice.map(renderReviewCard).join("");
    }

    const candyGrid = document.getElementById("candyReviewsGrid");
    if (candyGrid) {
      const candyReviews = DATA.reviews.filter((r) => r.brand === "candy");
      candyGrid.innerHTML = candyReviews.map(renderReviewCard).join("");
    }
  }

  /* ============================================================
     7. CANDY BLUSH SECTIONS (BRANDS, 6 B2B SERVICES, 3 COURSES)
     ============================================================ */
  function getServiceIconSvg(icon) {
    const icons = {
      sparkles: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5z"/></svg>`,
      gift: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/></svg>`,
      video: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/></svg>`,
      tag: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/></svg>`,
      camera: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
      brush: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M9.06 11.9l8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/></svg>`
    };
    return icons[icon] || icons.sparkles;
  }

  function renderCandySections() {
    // Partner brands
    const brandsEl = document.getElementById("partnerBrandsGrid");
    if (brandsEl) {
      brandsEl.innerHTML = DATA.partnerBrands
        .map((b) => `<span class="brand-partner-pill">${escapeHtml(b)}</span>`)
        .join("");
    }

    // 6 B2B services (estilo 2 columnas con íconos circulares fucsia/rosa, clicables hacia el formulario B2B)
    const servicesEl = document.getElementById("b2bServicesGrid");
    if (servicesEl) {
      servicesEl.innerHTML = DATA.b2bServices
        .map(
          (s, idx) => `
        <button type="button" class="split-feature-item split-feature-item--clickable" data-select-b2b="${escapeHtml(s.title)}">
          <span class="feature-icon-circle ${idx % 2 === 1 ? "feature-icon-circle--fuchsia" : ""}">${getServiceIconSvg(s.icon)}</span>
          <div>
            <h3 class="split-feature__title">${escapeHtml(s.title)}</h3>
            <p class="split-feature__desc">${escapeHtml(s.description)}</p>
            <span style="display:inline-block; margin-top:4px; font-size:11px; font-weight:800; color:var(--brand-primary);">Cotizar →</span>
          </div>
        </button>`
        )
        .join("");
    }

    // 3 Academy digital courses
    const coursesEl = document.getElementById("academyCoursesGrid");
    if (coursesEl) {
      coursesEl.innerHTML = DATA.courses
        .map(
          (c) => `
        <article class="product-card">
          <div class="product-card__media">
            <img src="${c.image}" alt="${escapeHtml(c.name)}" width="720" height="540" loading="lazy" decoding="async" />
            <div class="product-card__badges">
              <span class="badge-digital">⚡ Acceso digital inmediato</span>
              <span class="badge-promo">${escapeHtml(c.promoBadge)}</span>
            </div>
          </div>
          <div class="product-card__body">
            <div class="product-card__meta">
              <span>${escapeHtml(c.level)} · ${escapeHtml(c.duration)}</span>
              <span class="rating-chip"><span class="star">★</span> ${c.rating.toFixed(1)} (${c.reviewsCount})</span>
            </div>
            <h3 class="product-card__title">${escapeHtml(c.name)}</h3>
            <p class="product-card__sub" style="margin:0;">${escapeHtml(c.summary)}</p>
            <div class="product-card__tags">
              <span class="mini-tag">Sin envío físico</span>
              <span class="mini-tag">Acceso vitalicio</span>
            </div>
            <div class="product-card__footer">
              <div class="product-card__price-row">
                <div>
                  <span class="product-card__price">${formatUSD(c.price)}</span>
                  <span class="price-old" style="font-size:13px; margin-left:6px;">${formatUSD(c.originalPrice)}</span>
                </div>
                <span class="price-bcv">${formatBs(c.price)}</span>
              </div>
              <div class="product-card__actions">
                <button type="button" class="btn btn-secondary btn-sm" data-view-product="${c.id}">Ver temario</button>
                <button type="button" class="btn btn-secondary btn-sm" data-preenroll-course="${c.id}" title="Registrar preinscripción con pago pendiente">Preinscribirme</button>
                <button type="button" class="btn btn-primary btn-sm" data-add-cart="${c.id}">+ Inscribirme</button>
              </div>
            </div>
          </div>
        </article>`
        )
        .join("");
    }

    // Populate B2B select dropdown
    const b2bSelect = document.getElementById("b2bService");
    if (b2bSelect) {
      b2bSelect.innerHTML =
        `<option value="">Selecciona un servicio...</option>` +
        DATA.b2bServices.map((s) => `<option value="${escapeHtml(s.title)}">${escapeHtml(s.title)}</option>`).join("");
    }
  }

  /* ============================================================
     8. PRODUCT DETAIL / QUICK VIEW MODAL (SKU, BCV, TIP DALINDA, PAIR WITH)
     ============================================================ */
  function openProductModal(id) {
    const item = getItemById(id);
    if (!item) return;
    state.activeProductId = id;

    const modal = document.getElementById("productModal");
    const content = document.getElementById("productModalBody");
    const titleEl = document.getElementById("productModalTitle");
    titleEl.textContent = item.type === "digital" ? "Ficha del Curso · Academia Candy Blush" : "Detalle del Producto · Roma's Beauty";

    const pairItems = (item.pairWith || []).map(getItemById).filter(Boolean);

    const safeBrand = cleanPublicField(item.brand);
    const safePresentation = cleanPublicField(item.presentation);
    const safeNotes = cleanPublicField(item.notes);
    const safeDescription = cleanPublicField(item.description);
    const safeTip = cleanPublicField(item.dalindaTip);
    const headerMeta = [safeBrand, item.sku ? "SKU: " + item.sku : ""].filter(Boolean).join(" · ");

    content.innerHTML = `
      <div class="pdp-grid">
        <div>
          <div class="pdp-image">
            <img src="${item.image}" alt="${escapeHtml(item.name)}" width="500" height="500" decoding="async" />
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:12px;">
            ${(item.badges || [])
              .map(
                (b) =>
                  `<span class="${item.type === "digital" ? "badge-digital" : "badge-original"}">✓ ${escapeHtml(b)}</span>`
              )
              .join("")}
          </div>
        </div>

        <div style="display:flex; flex-direction:column; gap:14px;">
          <div>
            ${
              headerMeta
                ? `<div style="font-size:12px; font-weight:700; color:var(--brand-primary); text-transform:uppercase; letter-spacing:0.06em;">${escapeHtml(headerMeta)}</div>`
                : ""
            }
            <h3 style="margin:6px 0 4px; font-size:23px; line-height:1.2;">${escapeHtml(item.name)}</h3>
            ${
              safePresentation
                ? `<div style="font-size:13.5px; color:var(--ink-secondary); font-weight:600;">Presentación: ${escapeHtml(safePresentation)}</div>`
                : ""
            }
          </div>

          <div style="background:var(--surface-cream); border:1px solid var(--border-subtle); border-radius:14px; padding:14px 16px;">
            <div style="display:flex; align-items:baseline; gap:10px; flex-wrap:wrap;">
              <span class="price-current" style="font-size:26px;">${formatUSD(item.price)}</span>
              ${item.originalPrice ? `<span class="price-old">${formatUSD(item.originalPrice)}</span>` : ""}
            </div>
            <div style="font-size:12.5px; color:var(--ink-secondary); margin-top:4px;">
              Referencia en bolívares a tasa BCV (${DATA.bcvRate.toFixed(2)}): <strong>${formatBs(item.price)}</strong> (Pago Móvil)
            </div>
          </div>

          ${
            safeNotes
              ? `<div style="font-size:13.5px; color:var(--ink-primary);"><strong>Notas olfativas:</strong> ${escapeHtml(safeNotes)}</div>`
              : ""
          }

          ${
            item.includes
              ? `<div><strong style="font-size:13.5px;">Incluye este kit:</strong><ul class="bundle-list" style="margin:8px 0 0;">${item.includes.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>`
              : ""
          }

          ${
            item.modules
              ? `<div><strong style="font-size:13.5px;">Temario principal:</strong><ul class="bundle-list" style="margin:8px 0 0;">${item.modules.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>`
              : ""
          }

          ${
            safeDescription
              ? `<div class="dalinda-mini-tip"><strong>Ficha del producto:</strong> ${escapeHtml(safeDescription)}</div>`
              : safeTip
                ? `<div class="dalinda-mini-tip"><strong>Tip de Dalinda:</strong> ${escapeHtml(safeTip)}</div>`
                : ""
          }

          <button type="button" class="btn btn-primary btn-block" data-add-cart="${item.id}" data-close-after-add="productModal">
            Agregar al carrito — ${formatUSD(item.price)}
          </button>

          ${
            pairItems.length
              ? `
            <div style="padding-top:10px; border-top:1px solid var(--border-subtle);">
              <strong style="font-size:13px; text-transform:uppercase; letter-spacing:0.06em; color:var(--ink-secondary);">Combínalo con</strong>
              <div class="cross-sell-grid">
                ${pairItems
                  .map(
                    (p) => `
                  <div class="cross-sell-card">
                    <img src="${p.image}" alt="${escapeHtml(p.name)}" width="64" height="64" loading="lazy" decoding="async" />
                    <div style="flex:1; min-width:0;">
                      <div style="font-size:12.5px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(p.name)}</div>
                      <div style="font-size:12.5px; font-weight:800; color:var(--brand-primary);">${formatUSD(p.price)}</div>
                    </div>
                    <button type="button" class="btn btn-soft btn-sm" style="padding:6px 10px;" data-add-cart="${p.id}">+</button>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>`
              : ""
          }
        </div>
      </div>
    `;

    openModal("productModal");
  }

  /* ============================================================
     9. CART LOGIC & UNIFIED DRAWER (PHYSICAL + DIGITAL + CANDY10)
     ============================================================ */
  function addToCart(id, openDrawerAfter = false) {
    const item = getItemById(id);
    if (!item) return;

    const existing = state.cart.find((c) => c.id === id);
    if (existing) {
      existing.qty += 1;
    } else {
      state.cart.push({ id, qty: 1 });
    }
    saveCart();
    renderCart();

    const badge = document.getElementById("cartCountBadge");
    if (badge) {
      badge.classList.add("bump");
      setTimeout(() => badge.classList.remove("bump"), 240);
    }

    showToast(`Agregado: ${item.name}`);
    if (openDrawerAfter) openCartDrawer();
  }

  function updateQty(id, delta) {
    const idx = state.cart.findIndex((c) => c.id === id);
    if (idx === -1) return;
    state.cart[idx].qty += delta;
    if (state.cart[idx].qty <= 0) {
      state.cart.splice(idx, 1);
    }
    saveCart();
    renderCart();
  }

  function getCartTotals() {
    const detailed = state.cart
      .map((entry) => {
        const item = getItemById(entry.id);
        return item ? { ...item, qty: entry.qty, lineTotal: item.price * entry.qty } : null;
      })
      .filter(Boolean);

    const physicalItems = detailed.filter((i) => i.type === "physical");
    const digitalItems = detailed.filter((i) => i.type === "digital");
    const subtotal = detailed.reduce((sum, i) => sum + i.lineTotal, 0);
    const discount = state.couponApplied ? subtotal * DATA.couponDiscount : 0;
    const totalAfterDiscount = Math.max(0, subtotal - discount);
    const totalCount = detailed.reduce((sum, i) => sum + i.qty, 0);

    return {
      detailed,
      physicalItems,
      digitalItems,
      hasPhysical: physicalItems.length > 0,
      hasDigital: digitalItems.length > 0,
      subtotal,
      discount,
      totalAfterDiscount,
      totalCount
    };
  }

  function renderCart() {
    const totals = getCartTotals();
    const badge = document.getElementById("cartCountBadge");
    if (badge) badge.textContent = totals.totalCount;

    const body = document.getElementById("cartDrawerBody");
    const footer = document.getElementById("cartDrawerFooter");
    if (!body || !footer) return;

    if (totals.detailed.length === 0) {
      body.innerHTML = `
        <div style="text-align:center; padding:42px 16px;">
          <div style="font-size:38px; margin-bottom:10px;">🛍️</div>
          <h4 style="margin:0 0 6px; font-size:18px;">Tu carrito está vacío</h4>
          <p class="section-desc" style="margin:0 auto 20px;">Explora los favoritos de Skincare Coreano, Perfumería y Fragancias o los cursos de la Academia Candy Blush.</p>
          <button type="button" class="btn btn-primary btn-sm" data-close-drawer>Seguir explorando</button>
        </div>
      `;
      footer.innerHTML = "";
      return;
    }

    const renderGroupItem = (item) => {
      const cartSub = [cleanPublicField(item.brand), item.sku].filter(Boolean).join(" · ");
      return `
      <div class="cart-item">
        <img src="${item.image}" alt="${escapeHtml(item.name)}" width="72" height="72" decoding="async" />
        <div style="display:flex; flex-direction:column; gap:6px; min-width:0;">
          <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
            <div style="font-size:13.5px; font-weight:700; line-height:1.3;">${escapeHtml(item.name)}</div>
            <button type="button" style="background:none; border:none; color:#9A8790; cursor:pointer; font-size:16px; padding:0;" data-cart-remove="${item.id}" aria-label="Eliminar">×</button>
          </div>
          ${cartSub ? `<div style="font-size:11.5px; color:var(--ink-secondary);">${escapeHtml(cartSub)}</div>` : ""}
          <div style="display:flex; align-items:center; justify-content:space-between; margin-top:2px;">
            <div class="qty-control">
              <button type="button" data-cart-dec="${item.id}" aria-label="Disminuir">−</button>
              <span>${item.qty}</span>
              <button type="button" data-cart-inc="${item.id}" aria-label="Aumentar">+</button>
            </div>
            <div style="text-align:right;">
              <div style="font-size:14.5px; font-weight:800;">${formatUSD(item.lineTotal)}</div>
              <div style="font-size:11px; color:var(--ink-secondary);">${formatBs(item.lineTotal)}</div>
            </div>
          </div>
        </div>
      </div>
    `;
    };

    let html = "";
    if (totals.hasPhysical) {
      html += `
        <div>
          <div class="cart-group-header cart-group-header--physical">
            <span>Roma's Beauty · Productos Físicos</span>
            <span>Envío VE / Retiro</span>
          </div>
          ${totals.physicalItems.map(renderGroupItem).join("")}
        </div>
      `;
    }
    if (totals.hasDigital) {
      html += `
        <div>
          <div class="cart-group-header cart-group-header--digital">
            <span>Candy Blush · Cursos Digitales</span>
            <span>Entrega inmediata</span>
          </div>
          ${totals.digitalItems.map(renderGroupItem).join("")}
        </div>
      `;
    }
    body.innerHTML = html;

    footer.innerHTML = `
      <div>
        <div class="coupon-row">
          <input id="couponInput" class="form-input" type="text" placeholder="Cupón (prueba CANDY10)" value="${state.couponApplied ? "CANDY10" : ""}" style="padding:9px 12px;" />
          <button type="button" class="btn btn-secondary btn-sm" id="applyCouponBtn">
            ${state.couponApplied ? "Quitar" : "Aplicar"}
          </button>
        </div>
        ${
          state.couponApplied
            ? `<div style="font-size:12px; color:var(--success-ink); font-weight:700; margin-top:6px;">✓ Cupón CANDY10 activo (-10% de descuento)</div>`
            : `<div style="font-size:11.5px; color:var(--ink-secondary); margin-top:5px;">Usa el código <strong>CANDY10</strong> para obtener 10% de descuento.</div>`
        }
      </div>

      <div style="display:grid; gap:6px; font-size:14px; padding-top:8px; border-top:1px solid var(--border-subtle);">
        <div style="display:flex; justify-content:space-between; color:var(--ink-secondary);">
          <span>Subtotal</span>
          <span>${formatUSD(totals.subtotal)}</span>
        </div>
        ${
          state.couponApplied
            ? `<div style="display:flex; justify-content:space-between; color:var(--success-ink); font-weight:700;">
                <span>Descuento CANDY10 (-10%)</span>
                <span>−${formatUSD(totals.discount)}</span>
              </div>`
            : ""
        }
        <div style="display:flex; justify-content:space-between; font-size:17px; font-weight:800; color:var(--ink-primary); margin-top:2px;">
          <span>Total estimado</span>
          <span>${formatUSD(totals.totalAfterDiscount)}</span>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:12px; color:var(--ink-secondary);">
          <span>Ref. Pago Móvil (Tasa BCV ${DATA.bcvRate.toFixed(2)}${DATA.bcvMeta?.valueDate ? ` · ${escapeHtml(DATA.bcvMeta.valueDate)}` : ""})</span>
          <strong>${formatBs(totals.totalAfterDiscount)}</strong>
        </div>
      </div>

      <button type="button" class="btn btn-primary btn-block" id="openCheckoutBtn">
        Continuar al Checkout Venezuela →
      </button>
    `;
  }

  function openCartDrawer() {
    document.getElementById("cartBackdrop").classList.add("is-open");
    document.getElementById("cartDrawer").classList.add("is-open");
    document.body.style.overflow = "hidden";
    syncBcvRateFromServer(true);
  }

  function closeCartDrawer() {
    document.getElementById("cartBackdrop").classList.remove("is-open");
    document.getElementById("cartDrawer").classList.remove("is-open");
    document.body.style.overflow = "";
  }

  /* ============================================================
     10. VENEZUELA CHECKOUT MODAL (CONDICIONAL FÍSICO/DIGITAL + PAGOS VE)
     ============================================================ */
  function getShippingCost(totals) {
    if (!totals.hasPhysical) return 0;
    if (state.checkout.deliveryMethod === "delivery") {
      const z = DATA.deliveryZones.find((item) => item.id === state.checkout.deliveryZone) || DATA.deliveryZones[0];
      return z ? z.price : 3.0;
    }
    return 0; // Nacional es cobro en destino (MRW/Zoom/Tealca) y Pick-up es gratis
  }

  function processPaymentProofFile(file) {
    if (!file) return;
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowed.includes(file.type)) {
      state.checkout.paymentProofError = "Formato no compatible. Sube una imagen JPG, PNG, WEBP o GIF.";
      captureCheckoutForm();
      renderCheckoutModal();
      showToast("Formato de imagen inválido.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      state.checkout.paymentProofError = "La imagen supera el límite de 10 MB. Intenta con una captura más liviana.";
      captureCheckoutForm();
      renderCheckoutModal();
      showToast("La imagen excede los 10 MB.");
      return;
    }

    const saveProof = (dataUrl) => {
      state.checkout.paymentProof = {
        dataUrl,
        fileName: file.name || "comprobante.jpg",
        fileSize: file.size
      };
      state.checkout.paymentProofError = "";
      captureCheckoutForm();
      renderCheckoutModal();
      showToast("Comprobante de pago adjuntado ✓");
    };

    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = reader.result;
      if (typeof rawDataUrl !== "string") return;

      if (file.size <= 700 * 1024 || file.type === "image/gif") {
        saveProof(rawDataUrl);
        return;
      }

      const img = new Image();
      img.onload = () => {
        const maxSide = 1600;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          saveProof(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        saveProof(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => saveProof(rawDataUrl);
      img.src = rawDataUrl;
    };
    reader.onerror = () => {
      state.checkout.paymentProofError = "No pudimos leer el archivo seleccionado. Intenta nuevamente.";
      captureCheckoutForm();
      renderCheckoutModal();
    };
    reader.readAsDataURL(file);
  }

  function captureCheckoutForm() {
    const f = state.checkout.form;
    const readVal = (id, key) => {
      const el = document.getElementById(id);
      if (el) f[key] = el.value;
    };
    readVal("chkName", "name");
    readVal("chkCedulaPrefix", "cedulaPrefix");
    readVal("chkCedulaNum", "cedulaNum");
    readVal("chkPhone", "phone");
    readVal("chkEmail", "email");
    readVal("chkState", "state");
    readVal("chkCity", "city");
    readVal("chkMunicipality", "municipality");
    readVal("chkAgency", "agency");
    readVal("chkNationalAddress", "nationalAddress");
    readVal("chkAddress", "address");
    readVal("chkPayRef", "payRef");
  }

  function renderCheckoutModal() {
    const totals = getCartTotals();
    const body = document.getElementById("checkoutModalBody");
    if (!body) return;
    const f = state.checkout.form;

    if (state.checkout.confirmedOrder) {
      const ord = state.checkout.confirmedOrder;
      const isCandy = ord.store === "Candy Blush";
      const storeBadgeClass = isCandy ? "badge-store-candy" : "badge-store-romas";
      const statusBadgeClass = "badge-status-verificacion";

      const itemsHtml = (ord.items || [])
        .map(
          (i) => `
        <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 0; border-bottom:1px dashed var(--border-subtle); font-size:13.5px;">
          <div>
            <strong>${i.quantity || i.qty || 1}x</strong> ${escapeHtml(i.productName || i.name)}
            <span style="font-size:11.5px; color:var(--ink-secondary); display:block;">SKU: ${escapeHtml(i.productSku || i.sku || "N/A")} · ${escapeHtml(i.productBrand || i.brand || "")}</span>
          </div>
          <div style="font-weight:700; color:var(--brand-primary);">${formatUSD(i.lineTotalUsd || i.lineTotal || (i.price * (i.quantity || i.qty || 1)))}</div>
        </div>`
        )
        .join("");

      body.innerHTML = `
        <div style="text-align:center; padding:6px 0 16px;">
          <div style="width:64px; height:64px; border-radius:50%; background:var(--success-bg); color:var(--success-ink); display:inline-grid; place-items:center; font-size:32px; font-weight:800; margin-bottom:12px; box-shadow:0 4px 14px rgba(22,101,52,0.15);">✓</div>
          <div style="display:flex; gap:8px; justify-content:center; align-items:center; margin-bottom:8px; flex-wrap:wrap;">
            <span class="order-badge-store ${storeBadgeClass}">${escapeHtml(ord.store)}</span>
            <span class="order-badge-status ${statusBadgeClass}">● ESTADO: ${escapeHtml(ord.status || "VERIFICACIÓN")}</span>
          </div>
          <h3 style="margin:6px 0 4px; font-size:26px; letter-spacing:-0.02em;">¡Orden Registrada!</h3>
          <div style="font-size:18px; font-weight:800; color:var(--brand-primary); font-family:var(--font-mono, monospace);">${escapeHtml(ord.orderNumber || ord.code)}</div>
          <p class="section-desc" style="margin:8px auto 0; max-width:480px; font-size:13.5px;">Tu pedido ha quedado registrado en la base de datos de <strong>${escapeHtml(ord.store)}</strong>. Nuestro equipo administrativo verificará el pago para continuar con el despacho.</p>
        </div>

        <div class="order-receipt-card">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:14px; margin-bottom:14px;">
            <div>
              <span style="font-size:11px; text-transform:uppercase; color:var(--ink-secondary); font-weight:700; letter-spacing:0.05em;">Cliente:</span>
              <div style="font-weight:700; font-size:14px;">${escapeHtml(ord.customerName || f.name)}</div>
              <div style="font-size:12.5px; color:var(--ink-secondary);">Tel: ${escapeHtml(ord.customerPhone || f.phone)}</div>
              <div style="font-size:12.5px; color:var(--ink-secondary);">${escapeHtml(ord.customerEmail || f.email)}</div>
            </div>
            <div>
              <span style="font-size:11px; text-transform:uppercase; color:var(--ink-secondary); font-weight:700; letter-spacing:0.05em;">Pago & Modalidad:</span>
              <div style="font-weight:700; font-size:13.5px;">${escapeHtml(ord.paymentMethod || state.checkout.paymentMethod)}</div>
              <div style="font-size:12.5px; color:var(--ink-secondary);">Ref: ${escapeHtml(ord.paymentReference || f.payRef || "Sin referencia")}</div>
              <div style="font-size:12.5px; color:var(--ink-secondary);">${escapeHtml(ord.deliveryAgency || ord.deliveryCity || ord.deliveryAddress || "Entrega digital inmediata")}</div>
            </div>
          </div>

          <div style="border-top:1px solid var(--border-subtle); padding-top:12px;">
            <div style="font-size:12px; font-weight:800; text-transform:uppercase; color:var(--ink-secondary); margin-bottom:6px;">Detalle de productos:</div>
            ${itemsHtml}
          </div>

          <div style="display:flex; justify-content:space-between; align-items:baseline; margin-top:14px; padding-top:10px; border-top:2px solid var(--ink-primary);">
            <span style="font-size:14px; font-weight:800; text-transform:uppercase;">Total de la compra:</span>
            <div style="text-align:right;">
              <span style="font-size:22px; font-weight:800; color:var(--brand-primary);">${formatUSD(ord.totalUsd)}</span>
              <div style="font-size:12px; color:var(--ink-secondary); font-weight:600;">Ref. BCV${ord.bcvRate ? ` (${Number(ord.bcvRate).toFixed(2)})` : ""}: ${ord.totalBs ? "Bs. " + Number(ord.totalBs).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : formatBs(ord.totalUsd)}</div>
            </div>
          </div>
          ${
            ord.paymentProofPreview
              ? `
            <div style="margin-top:14px; padding-top:12px; border-top:1px dashed var(--border-subtle); display:flex; align-items:center; gap:12px;">
              <img src="${ord.paymentProofPreview}" alt="Comprobante adjunto" style="width:54px; height:54px; object-fit:cover; border-radius:10px; border:1px solid var(--border-subtle);" />
              <div style="font-size:12.5px;">
                <strong style="color:var(--success-ink);">✓ Comprobante de pago adjuntado</strong>
                <div style="color:var(--ink-secondary);">Nuestro equipo verificará esta captura en el panel administrativo.</div>
              </div>
            </div>`
              : ""
          }
        </div>

        <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:16px; justify-content:center;">
          <button type="button" class="btn btn-secondary" onclick="window.print()">🖨️ Imprimir comprobante</button>
          ${window.CB_ACCOUNT?.getUser() ? `<button type="button" class="btn btn-secondary" data-open-account="orders">Ver en Mis pedidos</button>` : ""}
          <button type="button" class="btn btn-primary" id="finishCheckoutBtn">Listo, volver a la tienda</button>
        </div>
      `;
      return;
    }

    if (totals.detailed.length === 0) {
      body.innerHTML = `<p class="section-desc">Agrega al menos un producto o curso para continuar al checkout.</p>`;
      return;
    }

    const activeUser = window.CB_ACCOUNT?.getUser ? window.CB_ACCOUNT.getUser() : null;
    if (activeUser) {
      const fullName = `${activeUser.firstName || ""} ${activeUser.lastName || ""}`.trim();
      if (!f.name) f.name = fullName;
      if (!f.phone) f.phone = activeUser.phone || "";
      if (!f.email) f.email = activeUser.email || "";
    }
    const savedAddresses = activeUser && window.CB_ACCOUNT?.getAddresses ? window.CB_ACCOUNT.getAddresses() : [];

    const checkoutAuthBannerHtml = activeUser
      ? `
      <div class="checkout-auth-banner checkout-auth-banner--signed">
        <div>
          <strong>✓ Sesión activa: ${escapeHtml(activeUser.firstName)} ${escapeHtml(activeUser.lastName)}</strong>
          <div style="font-size:12px; color:var(--ink-secondary);">Este pedido quedará guardado automáticamente en <strong>Mi cuenta → Mis pedidos</strong>.</div>
        </div>
        <span class="account-pill account-pill--success">Cuenta vinculada</span>
      </div>`
      : `
      <div class="checkout-auth-banner">
        <div>
          <strong>¿Quieres guardar este pedido en tu historial "Mis pedidos"?</strong>
          <div style="font-size:12px; color:var(--ink-secondary);">Inicia sesión o regístrate en 1 paso, o continúa comprando como invitado sin crear cuenta.</div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" data-open-auth="login">Iniciar sesión</button>
          <button type="button" class="btn btn-primary btn-sm" data-open-auth="register">Registrarse</button>
        </div>
      </div>`;

    const savedAddressesHtml =
      totals.hasPhysical && savedAddresses.length > 0
        ? `
      <div style="margin-bottom:12px; padding:10px 12px; border-radius:12px; background:#FAF5F8; border:1px solid var(--border-subtle);">
        <div style="font-size:11.5px; font-weight:800; text-transform:uppercase; color:var(--ink-secondary); margin-bottom:8px;">Usar una dirección guardada en Mi cuenta:</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${savedAddresses
            .map(
              (a) =>
                `<button type="button" class="btn btn-secondary btn-sm" data-apply-checkout-address="${a.id}">${a.isDefault ? "★ " : ""}${escapeHtml(a.label)}</button>`
            )
            .join("")}
        </div>
      </div>`
        : "";

    // Asegurar que Efectivo USD solo esté activo en Delivery o Pick-up
    const allowCash = totals.hasPhysical && (state.checkout.deliveryMethod === "delivery" || state.checkout.deliveryMethod === "pickup");
    if (!allowCash && state.checkout.paymentMethod === "efectivo") {
      state.checkout.paymentMethod = "pagomovil";
    }

    const shippingCost = getShippingCost(totals);
    const grandTotal = totals.totalAfterDiscount + shippingCost;

    let deliverySectionHtml = "";
    if (!totals.hasPhysical) {
      deliverySectionHtml = `
        <div class="info-box info-box--success">
          <strong>⚡ Entrega digital inmediata (Academia Candy Blush):</strong><br/>
          Tu carrito solo contiene cursos digitales. No requiere envío físico ni datos de agencia. Recibirás tus credenciales de acceso directo en tu correo electrónico apenas validemos tu pago.
        </div>
      `;
    } else {
      const dm = state.checkout.deliveryMethod;
      deliverySectionHtml = `
        <div class="choice-grid">
          <button type="button" class="choice-card ${dm === "nacional" ? "is-selected" : ""}" data-delivery="nacional">
            <div style="font-weight:800; font-size:14px;">📦 Envíos nacionales</div>
            <div style="font-size:12px; color:var(--ink-secondary); margin-top:3px;">A toda Venezuela vía MRW · Zoom · Tealca (cobro en destino)</div>
          </button>
          <button type="button" class="choice-card ${dm === "delivery" ? "is-selected" : ""}" data-delivery="delivery">
            <div style="font-weight:800; font-size:14px;">🛵 Delivery local en Lechería</div>
            <div style="font-size:12px; color:var(--ink-secondary); margin-top:3px;">Disponible en toda Lechería, Anzoátegui (${formatUSD(DATA.deliveryZones[0]?.price || 3)})</div>
          </button>
          <button type="button" class="choice-card ${dm === "pickup" ? "is-selected" : ""}" data-delivery="pickup">
            <div style="font-weight:800; font-size:14px;">🏪 Retiro en tienda física</div>
            <div style="font-size:12px; color:var(--ink-secondary); margin-top:3px;">Exclusivo en Lechería, Anzoátegui ($0.00)</div>
          </button>
        </div>

        ${
          dm === "nacional"
            ? `
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label" for="chkCourier">Empresa de envíos *</label>
              <select class="form-select" id="chkCourier">
                <option value="MRW" ${state.checkout.courier === "MRW" ? "selected" : ""}>MRW</option>
                <option value="Zoom" ${state.checkout.courier === "Zoom" ? "selected" : ""}>Zoom</option>
                <option value="Tealca" ${state.checkout.courier === "Tealca" ? "selected" : ""}>Tealca</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label" for="chkState">Estado *</label>
              <select class="form-select" id="chkState" required>
                <option value="">Selecciona tu estado...</option>
                ${DATA.venezuelaStates.map((st) => `<option value="${escapeHtml(st)}" ${f.state === st ? "selected" : ""}>${escapeHtml(st)}</option>`).join("")}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label" for="chkCity">Ciudad *</label>
              <input class="form-input" id="chkCity" type="text" required placeholder="Ej. Valencia / Maracaibo / Maturín" value="${escapeHtml(f.city)}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="chkMunicipality">Municipio</label>
              <input class="form-input" id="chkMunicipality" type="text" placeholder="Ej. Libertador / Chacao / Diego Bautista Urbaneja" value="${escapeHtml(f.municipality || "")}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="chkAgency">Agencia / Código de oficina *</label>
              <input class="form-input" id="chkAgency" type="text" required placeholder="Ej. Agencia El Viñedo #0702" value="${escapeHtml(f.agency)}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="chkNationalAddress">Dirección de entrega / referencia</label>
              <input class="form-input" id="chkNationalAddress" type="text" placeholder="Ej. Urbanización, calle o punto de referencia" value="${escapeHtml(f.nationalAddress || "")}" />
            </div>
          </div>`
            : dm === "delivery"
              ? `
          <div class="form-grid">
            <div class="form-group form-group--full">
              <label class="form-label" for="chkZone">Cobertura de Delivery local *</label>
              <select class="form-select" id="chkZone">
                ${DATA.deliveryZones
                  .map(
                    (z) =>
                      `<option value="${z.id}" ${state.checkout.deliveryZone === z.id ? "selected" : ""}>${escapeHtml(z.label)} — ${formatUSD(z.price)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="form-group form-group--full">
              <label class="form-label" for="chkAddress">Dirección exacta y punto de referencia en Lechería *</label>
              <input class="form-input" id="chkAddress" type="text" required placeholder="Ej. Sector o urbanización, residencia y punto de referencia en Lechería" value="${escapeHtml(f.address)}" />
            </div>
          </div>`
              : `
          <div class="info-box info-box--blush">
            <strong>🏪 Retiro en Tienda Física Roma's Beauty — Lechería, estado Anzoátegui (Sin costo):</strong><br/>
            Retiro exclusivo en nuestra tienda física ubicada en Lechería, estado Anzoátegui, Venezuela. Dirección exacta y horario de atención pendientes de configuración (te confirmaremos los detalles al verificar tu orden). Presenta tu cédula y número de orden al retirar.
          </div>`
        }
      `;
    }

    // Payment method dynamic instructions
    const pm = state.checkout.paymentMethod;
    const proof = state.checkout.paymentProof;
    const proofErr = state.checkout.paymentProofError;
    const proofSizeText = proof ? `${(proof.fileSize / 1024).toFixed(0)} KB` : "";
    const paymentProofHtml =
      pm === "efectivo"
        ? ""
        : `
        <div class="form-group proof-upload-block" id="proofUploadBlock">
          <label class="form-label" for="chkPayProofInput">Comprobante de pago (captura o foto) *</label>
          <input id="chkPayProofInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
          ${
            proof
              ? `
            <div class="proof-preview-card">
              <img src="${proof.dataUrl}" alt="Vista previa del comprobante de pago" class="proof-preview-card__thumb" />
              <div class="proof-preview-card__info">
                <span class="proof-preview-card__badge">✓ Comprobante adjunto</span>
                <div class="proof-preview-card__name">${escapeHtml(proof.fileName)}</div>
                <div class="proof-preview-card__size">${proofSizeText} · Listo para verificación</div>
              </div>
              <div class="proof-preview-card__actions">
                <button type="button" class="btn btn-secondary btn-sm" id="changeProofBtn">Cambiar</button>
                <button type="button" class="btn btn-secondary btn-sm" id="removeProofBtn" style="color:#B91C1C;">Quitar</button>
              </div>
            </div>`
              : `
            <div class="proof-upload-zone ${proofErr ? "has-error" : ""}" id="proofUploadZone" role="button" tabindex="0" aria-label="Subir imagen del comprobante de pago">
              <div class="proof-upload-zone__icon">📷</div>
              <div class="proof-upload-zone__title">Subir imagen del comprobante de pago</div>
              <div class="proof-upload-zone__hint">Toca para seleccionar o arrastra tu captura (JPG, PNG, WEBP · máx. 10 MB)</div>
            </div>`
          }
          ${proofErr ? `<div class="proof-error-msg">${escapeHtml(proofErr)}</div>` : ""}
        </div>
      `;

    let paymentDetailsHtml = "";
    if (pm === "pagomovil") {
      paymentDetailsHtml = `
        <div class="info-box info-box--blush" style="margin-bottom:14px;">
          <strong>Datos para Pago Móvil (Bs. a tasa BCV ${DATA.bcvRate.toFixed(2)}${DATA.bcvMeta?.valueDate ? ` · ${escapeHtml(DATA.bcvMeta.valueDate)}` : ""}):</strong><br/>
          Banco: <strong>Banesco (0134)</strong> · RIF: <strong>J-50192834-1</strong> · Teléfono: <strong>0412-5550198</strong><br/>
          Monto exacto a transferir: <strong style="color:var(--brand-primary); font-size:15px;">${formatBs(grandTotal)}</strong>
        </div>
        <div class="form-group">
          <label class="form-label" for="chkPayRef">Últimos 4–6 dígitos de referencia Pago Móvil *</label>
          <input class="form-input" id="chkPayRef" type="text" required placeholder="Ej. 482910" maxlength="10" value="${escapeHtml(f.payRef || "")}" />
        </div>
        ${paymentProofHtml}
      `;
    } else if (pm === "zelle") {
      paymentDetailsHtml = `
        <div class="info-box info-box--blush" style="margin-bottom:14px;">
          <strong>Datos para Zelle (USD):</strong><br/>
          Correo: <strong>pagos@romasbeautyve.com</strong> · Titular: <strong>Roma's Beauty LLC</strong><br/>
          Monto exacto: <strong style="color:var(--brand-primary); font-size:15px;">${formatUSD(grandTotal)}</strong>
        </div>
        <div class="form-group">
          <label class="form-label" for="chkPayRef">Nombre completo del titular de la cuenta Zelle emisora *</label>
          <input class="form-input" id="chkPayRef" type="text" required placeholder="Ej. María Fernanda Pérez" value="${escapeHtml(f.payRef || "")}" />
        </div>
        ${paymentProofHtml}
      `;
    } else if (pm === "binance") {
      paymentDetailsHtml = `
        <div class="info-box info-box--blush" style="margin-bottom:14px;">
          <strong>Binance Pay / Transferencia USDT:</strong><br/>
          Binance Pay ID: <strong>482910384</strong> · Correo: <strong>binance@romasbeautyve.com</strong><br/>
          Monto exacto: <strong style="color:var(--brand-primary); font-size:15px;">${formatUSD(grandTotal)} USDT</strong>
        </div>
        <div class="form-group">
          <label class="form-label" for="chkPayRef">ID de orden Binance o correo emisor *</label>
          <input class="form-input" id="chkPayRef" type="text" required placeholder="Ej. Order ID 28394011 o tu correo Binance" value="${escapeHtml(f.payRef || "")}" />
        </div>
        ${paymentProofHtml}
      `;
    } else {
      paymentDetailsHtml = `
        <div class="info-box info-box--warning" style="margin-bottom:14px;">
          <strong>Efectivo USD al recibir / retirar:</strong><br/>
          Total a cancelar: <strong>${formatUSD(grandTotal)}</strong>. Indícanos si necesitas vuelto para enviar cambio con el motorizado o tenerlo listo en caja.
        </div>
        <div class="form-group">
          <label class="form-label" for="chkPayRef">¿Necesitas vuelto? (opcional)</label>
          <input class="form-input" id="chkPayRef" type="text" placeholder="Ej. Pago exacto / Billete de $50" value="${escapeHtml(f.payRef || "")}" />
        </div>
      `;
    }

    body.innerHTML = `
      <form id="checkoutForm" style="display:flex; flex-direction:column; gap:22px;">
        <!-- Resumen compacto -->
        ${checkoutAuthBannerHtml}
        <div class="info-box info-box--blush" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div>
            <strong>${totals.totalCount} ítem(s) en tu orden</strong>
            <div style="font-size:12.5px; color:var(--ink-secondary);">
              ${totals.hasPhysical ? `${totals.physicalItems.length} físico(s) Roma's Beauty` : ""}
              ${totals.hasPhysical && totals.hasDigital ? " + " : ""}
              ${totals.hasDigital ? `${totals.digitalItems.length} curso(s) digital(es) Candy Blush` : ""}
              ${state.couponApplied ? " · Cupón CANDY10 aplicado (-10%)" : ""}
            </div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:20px; font-weight:800; color:var(--brand-primary);">${formatUSD(grandTotal)}</div>
            <div style="font-size:12px; color:var(--ink-secondary);">${formatBs(grandTotal)}</div>
          </div>
        </div>

        <!-- 1. Datos clienta -->
        <div>
          <h4 style="margin:0 0 12px; font-size:16px;">1. Datos de la clienta</h4>
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label" for="chkName">Nombre y apellido *</label>
              <input class="form-input" id="chkName" type="text" required placeholder="Ej. Paola Rodríguez" value="${escapeHtml(f.name)}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="chkCedulaNum">Cédula de identidad (requerida por couriers) *</label>
              <div class="cedula-row">
                <select class="form-select" id="chkCedulaPrefix" aria-label="Prefijo cédula">
                  <option value="V-" ${f.cedulaPrefix === "V-" ? "selected" : ""}>V-</option>
                  <option value="E-" ${f.cedulaPrefix === "E-" ? "selected" : ""}>E-</option>
                </select>
                <input class="form-input" id="chkCedulaNum" type="text" required placeholder="26458910" value="${escapeHtml(f.cedulaNum)}" />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="chkPhone">Teléfono / Móvil *</label>
              <input class="form-input" id="chkPhone" type="tel" required placeholder="+58 412 5550199" value="${escapeHtml(f.phone || "")}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="chkEmail">Correo electrónico *</label>
              <input class="form-input" id="chkEmail" type="email" required placeholder="tu@correo.com" value="${escapeHtml(f.email)}" />
            </div>
          </div>
        </div>

        <!-- 2. Modalidad de entrega -->
        <div>
          <h4 style="margin:0 0 12px; font-size:16px;">2. Modalidad de entrega</h4>
          ${savedAddressesHtml}
          ${deliverySectionHtml}
        </div>

        <!-- 3. Método de pago -->
        <div>
          <h4 style="margin:0 0 12px; font-size:16px;">3. Método de pago en Venezuela</h4>
          <div class="choice-grid choice-grid--2">
            <button type="button" class="choice-card ${pm === "pagomovil" ? "is-selected" : ""}" data-payment="pagomovil">
              <div style="font-weight:800; font-size:14px;">📱 Pago Móvil (Bs. BCV)</div>
              <div style="font-size:12px; color:var(--ink-secondary);">${formatBs(grandTotal)}</div>
            </button>
            <button type="button" class="choice-card ${pm === "zelle" ? "is-selected" : ""}" data-payment="zelle">
              <div style="font-weight:800; font-size:14px;">💵 Zelle (USD)</div>
              <div style="font-size:12px; color:var(--ink-secondary);">${formatUSD(grandTotal)} sin comisiones</div>
            </button>
            <button type="button" class="choice-card ${pm === "binance" ? "is-selected" : ""}" data-payment="binance">
              <div style="font-weight:800; font-size:14px;">🪙 Binance Pay / USDT</div>
              <div style="font-size:12px; color:var(--ink-secondary);">${formatUSD(grandTotal)} USDT</div>
            </button>
            <button type="button" class="choice-card ${pm === "efectivo" ? "is-selected" : ""}" data-payment="efectivo" ${!allowCash ? "disabled title='Disponible solo para Delivery local o Retiro en tienda'" : ""}>
              <div style="font-weight:800; font-size:14px;">💸 Efectivo USD</div>
              <div style="font-size:12px; color:var(--ink-secondary);">${allowCash ? "Al recibir o retirar en tienda" : "Solo delivery local o retiro"}</div>
            </button>
          </div>
          ${paymentDetailsHtml}
        </div>

        <button type="submit" class="btn btn-primary btn-block" style="padding:14px 24px; font-size:15px;" id="submitOrderBtn">
          Confirmar y Registrar Pedido en Línea — ${formatUSD(grandTotal)}
        </button>
      </form>
    `;
  }

  /* ============================================================
     11. QUICK SEARCH MODAL
     ============================================================ */
  function renderSearchResults(query) {
    const container = document.getElementById("searchResults");
    if (!container) return;

    const norm = (s) =>
      String(s || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();

    const q = norm(query).trim();
    const matches = ALL_ITEMS.filter((item) => {
      if (!q) return true;
      const catKeywords =
        item.category === "perfumes"
          ? "perfumeria y fragancias perfumes arabes internacionales victoria secret sol de janeiro body mist splash brumas corporales"
          : item.category === "skincare-venezolano"
            ? "skincare venezolano nacional"
            : item.category;
      const hay = norm(
        `${item.name} ${cleanPublicField(item.brand)} ${catKeywords} ${item.subCategory || ""} ${cleanPublicField(item.presentation)} ${item.sku} ${(item.skinTypes || []).join(" ")} ${item.olfactoryFamily || ""} ${cleanPublicField(item.notes)} ${cleanPublicField(item.description)}`
      );
      return hay.includes(q);
    }).slice(0, 12);

    if (!matches.length) {
      container.innerHTML = `<p class="section-desc">No encontramos resultados para “${escapeHtml(query)}”. Prueba con “Perfumería”, “Victoria's Secret”, “Sol de Janeiro”, “Body Mist”, “Yara” o “Anyeluz”.</p>`;
      return;
    }

    container.innerHTML = matches
      .map((item) => {
        const safeBrand = cleanPublicField(item.brand);
        const searchBrandLabel = item.type === "digital" ? "Candy Blush · Curso Digital" : safeBrand;
        return `
      <div class="cross-sell-card" style="justify-content:space-between;">
        <div style="display:flex; align-items:center; gap:12px; min-width:0; cursor:pointer;" data-view-product="${item.id}">
          <img src="${item.image}" alt="${escapeHtml(item.name)}" width="56" height="56" loading="lazy" decoding="async" />
          <div style="min-width:0;">
            ${searchBrandLabel ? `<div style="font-size:11.5px; color:var(--brand-primary); font-weight:700;">${escapeHtml(searchBrandLabel)}</div>` : ""}
            <div style="font-size:14px; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(item.name)}</div>
            <div style="font-size:13px; font-weight:800;">${formatUSD(item.price)} <span style="font-weight:500; color:var(--ink-secondary);">(${formatBs(item.price)})</span></div>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-add-cart="${item.id}">+ Agregar</button>
      </div>`;
      })
      .join("");
  }

  /* ============================================================
     MODAL HELPERS
     ============================================================ */
  function openModal(id) {
    document.getElementById("modalBackdrop").classList.add("is-open");
    document.getElementById(id).classList.add("is-open");
    document.body.style.overflow = "hidden";
  }

  function closeAllModals() {
    state.activeProductId = null;
    document.getElementById("modalBackdrop").classList.remove("is-open");
    document.querySelectorAll(".modal.is-open").forEach((m) => m.classList.remove("is-open"));
    document.body.style.overflow = "";
  }

  /* ============================================================
     EVENT DELEGATION & INITIALIZATION
     ============================================================ */
  function initEvents() {
    document.addEventListener("click", (e) => {
      const target = e.target;

      const isModifiedClick = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

      // Brand switcher
      const switchBtn = target.closest("[data-switch]");
      if (switchBtn) {
        if (isModifiedClick) return;
        e.preventDefault();
        setBrand(switchBtn.getAttribute("data-switch"), true, true);
        return;
      }

      // Footer & cross-brand section links
      const switchHashLink = target.closest("[data-switch-hash]");
      if (switchHashLink) {
        if (isModifiedClick) return;
        e.preventDefault();
        const targetBrand = switchHashLink.getAttribute("data-switch-hash");
        const href = switchHashLink.getAttribute("href") || "";
        const hashIdx = href.indexOf("#");
        const hash = hashIdx >= 0 ? href.slice(hashIdx) : "";
        setBrand(targetBrand, false, true, hash);
        if (hash) {
          setTimeout(() => {
            document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: "smooth" });
          }, 60);
        }
        return;
      }

      // Bridge actions
      if (target.closest('[data-action="go-romas"]')) {
        if (isModifiedClick) return;
        e.preventDefault();
        setBrand("romas", true, true);
        return;
      }
      if (target.closest('[data-action="go-candy"]')) {
        if (isModifiedClick) return;
        e.preventDefault();
        setBrand("candy", true, true);
        return;
      }
      if (target.closest('[data-action="go-quiz"]')) {
        if (isModifiedClick) return;
        e.preventDefault();
        setBrand("romas", false, true, "#quiz-rutina");
        setTimeout(() => {
          document.getElementById("quiz-rutina")?.scrollIntoView({ behavior: "smooth" });
        }, 60);
        return;
      }

      // Bundle carousel controls
      if (target.closest("[data-bundle-prev]")) {
        state.bundleIndex = (state.bundleIndex - 1 + DATA.bundles.length) % DATA.bundles.length;
        renderBundleCarousel();
        return;
      }
      if (target.closest("[data-bundle-next]")) {
        state.bundleIndex = (state.bundleIndex + 1) % DATA.bundles.length;
        renderBundleCarousel();
        return;
      }
      const dotBtn = target.closest("[data-bundle-dot]");
      if (dotBtn) {
        state.bundleIndex = Number(dotBtn.getAttribute("data-bundle-dot"));
        renderBundleCarousel();
        return;
      }

      // Collection filters
      const filterBtn = target.closest("[data-filter-group]");
      if (filterBtn) {
        const group = filterBtn.getAttribute("data-filter-group");
        const val = filterBtn.getAttribute("data-filter-value");
        state.filters[group] = val;
        if (group === "maquillajeBrand" && val !== "Todos") {
          state.expanded.maquillaje = true;
        }
        if (group === "skincareVzlaBrand" && val !== "Todos") {
          state.expanded.skincareVzla = true;
        }
        if (group === "perfumesBrand" && val !== "Todos") {
          state.expanded.perfumes = true;
        }
        filterBtn
          .closest(".filter-pills")
          .querySelectorAll(".filter-pill")
          .forEach((b) => b.classList.toggle("is-active", b === filterBtn));
        renderCollections();
        return;
      }

      // Toggle full collection
      const toggleCol = target.closest("[data-toggle-collection]");
      if (toggleCol) {
        const col = toggleCol.getAttribute("data-toggle-collection");
        state.expanded[col] = !state.expanded[col];
        renderCollections();
        return;
      }

      // Add to cart
      const addBtn = target.closest("[data-add-cart]");
      if (addBtn) {
        const id = addBtn.getAttribute("data-add-cart");
        const closeMod = addBtn.getAttribute("data-close-after-add");
        addToCart(id, Boolean(closeMod));
        if (closeMod) closeAllModals();
        return;
      }

      // View product detail
      const viewBtn = target.closest("[data-view-product]");
      if (viewBtn) {
        closeAllModals();
        openProductModal(viewBtn.getAttribute("data-view-product"));
        return;
      }

      // Quiz interactions
      const quizFocus = target.closest("[data-quiz-focus]");
      if (quizFocus) {
        state.quiz.focus = quizFocus.getAttribute("data-quiz-focus");
        renderQuiz();
        return;
      }
      const quizGoal = target.closest("[data-quiz-goal]");
      if (quizGoal) {
        state.quiz.goal = quizGoal.getAttribute("data-quiz-goal");
        renderQuiz();
        return;
      }
      const quizNext = target.closest("[data-quiz-next]");
      if (quizNext) {
        const nextStep = Number(quizNext.getAttribute("data-quiz-next"));
        if (nextStep === 2 && !state.quiz.focus) return;
        if (nextStep === 3 && !state.quiz.goal) return;
        state.quiz.step = nextStep;
        renderQuiz();
        return;
      }
      const quizBack = target.closest("[data-quiz-back]");
      if (quizBack) {
        state.quiz.step = Number(quizBack.getAttribute("data-quiz-back"));
        renderQuiz();
        return;
      }
      const quizAddAll = target.closest("[data-quiz-add-all]");
      if (quizAddAll) {
        const ids = quizAddAll.getAttribute("data-quiz-add-all").split(",").filter(Boolean);
        ids.forEach((id) => addToCart(id, false));
        openCartDrawer();
        return;
      }
      if (target.closest("[data-quiz-reset]")) {
        state.quiz = { step: 1, focus: "", goal: "", name: "", phone: "" };
        renderQuiz();
        return;
      }

      // Reviews pagination
      if (target.closest("[data-reviews-prev]")) {
        const totalPages = Math.max(1, Math.ceil(DATA.reviews.filter((r) => r.brand === "romas").length / 2));
        state.reviewPage = (state.reviewPage - 1 + totalPages) % totalPages;
        renderReviews();
        return;
      }
      if (target.closest("[data-reviews-next]")) {
        const totalPages = Math.max(1, Math.ceil(DATA.reviews.filter((r) => r.brand === "romas").length / 2));
        state.reviewPage = (state.reviewPage + 1) % totalPages;
        renderReviews();
        return;
      }

      // Community stories horizontal scroll arrows
      if (target.closest("[data-stories-prev]")) {
        document.getElementById("storiesScroller")?.scrollBy({ left: -290, behavior: "smooth" });
        return;
      }
      if (target.closest("[data-stories-next]")) {
        document.getElementById("storiesScroller")?.scrollBy({ left: 290, behavior: "smooth" });
        return;
      }

      // Pre-select B2B service from cards
      const b2bBtn = target.closest("[data-select-b2b]");
      if (b2bBtn) {
        const serviceName = b2bBtn.getAttribute("data-select-b2b");
        const select = document.getElementById("b2bService");
        if (select) select.value = serviceName;
        document.getElementById("candy-b2b-form")?.scrollIntoView({ behavior: "smooth" });
        showToast(`Servicio preseleccionado: ${serviceName}`);
        return;
      }

      // Cart drawer actions
      if (target.closest("#openCartBtn") || target.closest("#ctaOpenCartBtn")) {
        openCartDrawer();
        return;
      }
      if (target.closest("[data-close-drawer]") || target.id === "cartBackdrop") {
        closeCartDrawer();
        return;
      }
      const incBtn = target.closest("[data-cart-inc]");
      if (incBtn) {
        updateQty(incBtn.getAttribute("data-cart-inc"), 1);
        return;
      }
      const decBtn = target.closest("[data-cart-dec]");
      if (decBtn) {
        updateQty(decBtn.getAttribute("data-cart-dec"), -1);
        return;
      }
      const remBtn = target.closest("[data-cart-remove]");
      if (remBtn) {
        state.cart = state.cart.filter((c) => c.id !== remBtn.getAttribute("data-cart-remove"));
        saveCart();
        renderCart();
        return;
      }
      if (target.closest("#applyCouponBtn")) {
        if (state.couponApplied) {
          state.couponApplied = false;
          showToast("Cupón removido.");
        } else {
          const val = (document.getElementById("couponInput")?.value || "").trim().toUpperCase();
          if (val === DATA.couponCode) {
            state.couponApplied = true;
            showToast("¡Cupón CANDY10 aplicado! 10% de descuento.");
          } else {
            showToast("Cupón no válido. Usa CANDY10 para -10%.");
          }
        }
        renderCart();
        return;
      }
      if (target.closest("#openCheckoutBtn")) {
        closeCartDrawer();
        state.checkout.confirmedOrder = null;
        state.checkout.paymentProofError = "";
        renderCheckoutModal();
        openModal("checkoutModal");
        syncBcvRateFromServer(true);
        return;
      }

      // Checkout payment proof controls
      if (target.closest("#proofUploadZone") || target.closest("#changeProofBtn")) {
        document.getElementById("chkPayProofInput")?.click();
        return;
      }
      if (target.closest("#removeProofBtn")) {
        state.checkout.paymentProof = null;
        state.checkout.paymentProofError = "";
        captureCheckoutForm();
        renderCheckoutModal();
        return;
      }

      // Checkout dynamic toggles
      const delBtn = target.closest("[data-delivery]");
      if (delBtn) {
        captureCheckoutForm();
        state.checkout.deliveryMethod = delBtn.getAttribute("data-delivery");
        renderCheckoutModal();
        return;
      }
      const payBtn = target.closest("[data-payment]");
      if (payBtn && !payBtn.disabled) {
        captureCheckoutForm();
        state.checkout.paymentMethod = payBtn.getAttribute("data-payment");
        renderCheckoutModal();
        return;
      }
      if (target.closest("#copyOrderBtn")) {
        const ord = state.checkout.confirmedOrder;
        const text = ord ? `Pedido ${ord.orderNumber} (${ord.store}) - Total: ${formatUSD(ord.totalUsd)} - Estado: ${ord.status}` : "";
        if (navigator.clipboard && text) {
          navigator.clipboard.writeText(text).then(() => showToast("Número de orden copiado al portapapeles ✓"));
        } else {
          showToast("Número de orden listo para copiar.");
        }
        return;
      }
      if (target.closest("#finishCheckoutBtn")) {
        state.checkout.confirmedOrder = null;
        closeAllModals();
        return;
      }

      // Search modal
      if (target.closest("#openSearchBtn")) {
        openModal("searchModal");
        renderSearchResults("");
        setTimeout(() => document.getElementById("quickSearchInput")?.focus(), 100);
        return;
      }

      // Close modals
      if (target.closest("[data-close-modal]") || target.id === "modalBackdrop") {
        closeAllModals();
        return;
      }
    });

    // Change events inside Checkout (courier, delivery zone & payment proof file)
    document.addEventListener("change", (e) => {
      if (e.target.id === "chkCourier") {
        state.checkout.courier = e.target.value;
      }
      if (e.target.id === "chkZone") {
        captureCheckoutForm();
        state.checkout.deliveryZone = e.target.value;
        renderCheckoutModal();
      }
      if (e.target.id === "chkPayProofInput" && e.target.files?.[0]) {
        processPaymentProofFile(e.target.files[0]);
      }
    });

    // Keyboard & Drag-and-drop support for payment proof upload zone
    document.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.id === "proofUploadZone") {
        e.preventDefault();
        document.getElementById("chkPayProofInput")?.click();
      }
    });
    document.addEventListener("dragover", (e) => {
      const zone = e.target.closest?.("#proofUploadZone");
      if (zone) {
        e.preventDefault();
        zone.classList.add("is-dragover");
      }
    });
    document.addEventListener("dragleave", (e) => {
      const zone = e.target.closest?.("#proofUploadZone");
      if (zone && !zone.contains(e.relatedTarget)) {
        zone.classList.remove("is-dragover");
      }
    });
    document.addEventListener("drop", (e) => {
      const zone = e.target.closest?.("#proofUploadZone");
      if (zone) {
        e.preventDefault();
        zone.classList.remove("is-dragover");
        const file = e.dataTransfer?.files?.[0];
        if (file) processPaymentProofFile(file);
      }
    });

    // Live search input
    document.getElementById("quickSearchInput")?.addEventListener("input", (e) => {
      renderSearchResults(e.target.value);
    });

    // Form submissions (Quiz step 3, Checkout VE, B2B Campaign Form, Journal Newsletter)
    document.addEventListener("submit", (e) => {
      // Quiz final step
      if (e.target.id === "quizFinalForm") {
        e.preventDefault();
        state.quiz.name = document.getElementById("quizName").value.trim();
        state.quiz.phone = document.getElementById("quizPhone").value.trim();
        state.quiz.step = 4;
        renderQuiz();
        return;
      }

      // Checkout VE submission -> Direct SQLite Backend
      if (e.target.id === "checkoutForm") {
        e.preventDefault();
        const totals = getCartTotals();
        if (totals.detailed.length === 0) return;

        if (state.checkout.paymentMethod !== "efectivo" && !state.checkout.paymentProof) {
          state.checkout.paymentProofError = "Debes adjuntar la imagen del comprobante de pago para registrar el pedido.";
          captureCheckoutForm();
          renderCheckoutModal();
          document.getElementById("proofUploadBlock")?.scrollIntoView({ behavior: "smooth", block: "center" });
          showToast("Adjunta la imagen del comprobante de pago.");
          return;
        }

        const shippingCost = getShippingCost(totals);
        const grandTotal = totals.totalAfterDiscount + shippingCost;

        const name = document.getElementById("chkName").value.trim();
        const cedula = document.getElementById("chkCedulaPrefix").value + document.getElementById("chkCedulaNum").value.trim();
        const phone = document.getElementById("chkPhone").value.trim();
        const email = document.getElementById("chkEmail").value.trim();
        const payRef = (document.getElementById("chkPayRef")?.value || "").trim();

        // Identificación automática de tienda:
        // Si el usuario está navegando en Candy Blush o su carrito contiene únicamente cursos digitales, la orden es de Candy Blush.
        // Si contiene productos físicos o está en Roma's Beauty, la orden es de Roma's Beauty.
        let store = (!totals.hasPhysical || state.brand === "candy") ? "Candy Blush" : "Roma's Beauty";

        let deliveryType = "digital";
        let deliveryCity = "";
        let deliveryAgency = "";
        let deliveryAddress = "";
        let deliveryLine = "Entrega digital inmediata por correo electrónico";

        if (totals.hasPhysical) {
          deliveryType = state.checkout.deliveryMethod;
          if (deliveryType === "nacional") {
            const courier = document.getElementById("chkCourier").value;
            const st = document.getElementById("chkState").value;
            const city = document.getElementById("chkCity").value.trim();
            const mun = (document.getElementById("chkMunicipality")?.value || "").trim();
            const agency = document.getElementById("chkAgency").value.trim();
            const natAddr = (document.getElementById("chkNationalAddress")?.value || "").trim();
            deliveryCity = mun ? `${st} - ${city} (Mun. ${mun})` : `${st} - ${city}`;
            deliveryAgency = `${courier}: ${agency}`;
            deliveryAddress = natAddr ? `${natAddr} · Agencia ${courier} en ${city}, ${st}` : `Agencia ${courier} en ${city}, ${st}`;
            deliveryLine = `Envíos nacionales (${courier}) — ${st}, ${city}${mun ? `, Mun. ${mun}` : ""}, Agencia: ${agency}${natAddr ? ` · Dir: ${natAddr}` : ""}`;
          } else if (deliveryType === "delivery") {
            const z = DATA.deliveryZones.find((x) => x.id === state.checkout.deliveryZone) || DATA.deliveryZones[0];
            const addr = document.getElementById("chkAddress").value.trim();
            deliveryCity = "Lechería";
            deliveryAgency = `Delivery local en Lechería (${z?.label || "Toda Lechería, Anzoátegui"})`;
            deliveryAddress = addr;
            deliveryLine = `Delivery local en Lechería — ${addr} (+${formatUSD(shippingCost)})`;
          } else {
            deliveryCity = "Lechería";
            deliveryAgency = "Tienda Física Roma's Beauty (Lechería, Anzoátegui)";
            deliveryAddress = "Retiro en tienda física Roma's Beauty — Lechería, estado Anzoátegui (dirección exacta y horario pendientes de configuración)";
            deliveryLine = "Retiro en Tienda Física Roma's Beauty — Lechería, Anzoátegui (Pick-up $0.00)";
          }
        }

        const payLabels = {
          pagomovil: `Pago Móvil (${formatBs(grandTotal)} a tasa BCV ${DATA.bcvRate.toFixed(2)}) · Ref: ${payRef || "Sin ref"}`,
          zelle: `Zelle USD (${formatUSD(grandTotal)}) · Titular: ${payRef || "Sin ref"}`,
          binance: `Binance Pay / USDT (${formatUSD(grandTotal)}) · ID/Correo: ${payRef || "Sin ref"}`,
          efectivo: `Efectivo USD (${formatUSD(grandTotal)}) · Nota: ${payRef || "Pago exacto"}`
        };

        const submitBtn = document.getElementById("submitOrderBtn");
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = "Registrando pedido en el sistema...";
        }

        const proofSnapshot = state.checkout.paymentProof ? state.checkout.paymentProof.dataUrl : "";
        const orderPayload = {
          store: store,
          customerName: name,
          customerPhone: phone,
          customerEmail: email,
          deliveryCity: deliveryCity,
          deliveryAgency: deliveryAgency,
          deliveryAddress: deliveryAddress,
          deliveryType: deliveryType,
          paymentMethod: payLabels[state.checkout.paymentMethod] || state.checkout.paymentMethod,
          paymentReference: payRef,
          paymentProofBase64: proofSnapshot,
          totalUsd: grandTotal,
          bcvRate: DATA.bcvRate,
          notes: `Cédula: ${cedula} | ${deliveryLine}${state.couponApplied ? " | Cupón CANDY10 aplicado" : ""}`,
          items: totals.detailed.map((i) => ({
            id: i.id,
            name: i.name,
            sku: i.sku || "",
            brand: i.brand || store,
            type: i.type || (totals.hasPhysical ? "physical" : "digital"),
            qty: i.qty,
            price: i.price
          }))
        };

        const userToken = window.CB_ACCOUNT?.getToken ? window.CB_ACCOUNT.getToken() : "";
        const orderHeaders = { "Content-Type": "application/json" };
        if (userToken) {
          orderHeaders["Authorization"] = `Bearer ${userToken}`;
        }

        fetch("/api/orders", {
          method: "POST",
          headers: orderHeaders,
          body: JSON.stringify(orderPayload)
        })
          .then((r) => r.json())
          .then((data) => {
            if (data.success && data.order) {
              const savedOrder = data.order;
              window.CB_ACCOUNT?.refreshAfterOrder?.();
              state.checkout.confirmedOrder = {
                orderNumber: savedOrder.orderNumber,
                code: savedOrder.orderNumber,
                store: savedOrder.store,
                status: savedOrder.status || "VERIFICACIÓN",
                customerName: name,
                customerPhone: phone,
                customerEmail: email,
                deliveryType: deliveryType,
                deliveryCity: deliveryCity,
                deliveryAgency: deliveryAgency,
                deliveryAddress: deliveryAddress,
                paymentMethod: payLabels[state.checkout.paymentMethod],
                paymentReference: payRef,
                paymentProofPreview: proofSnapshot,
                totalUsd: savedOrder.totalUsd || grandTotal,
                totalBs: savedOrder.totalBs || grandTotal * DATA.bcvRate,
                items: totals.detailed
              };
              state.cart = [];
              state.couponApplied = false;
              state.checkout.paymentProof = null;
              state.checkout.paymentProofError = "";
              state.checkout.form.payRef = "";
              saveCart();
              renderCart();
              renderCheckoutModal();
              showToast(`¡Orden ${savedOrder.orderNumber} registrada con éxito!`);
            } else {
              alert(data.error || "No se pudo procesar el pedido. Intente nuevamente.");
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = `Confirmar y Registrar Pedido en Línea — ${formatUSD(grandTotal)}`;
              }
            }
          })
          .catch((err) => {
            console.error("Order submission error:", err);
            alert("Error al conectar con el servidor para registrar el pedido.");
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = `Confirmar y Registrar Pedido en Línea — ${formatUSD(grandTotal)}`;
            }
          });
        return;
      }

      // B2B Campaign Form -> Persist to SQLite (/api/collaborations)
      if (e.target.id === "b2bCampaignForm") {
        e.preventDefault();
        const brand = document.getElementById("b2bBrand").value.trim();
        const contact = document.getElementById("b2bContact").value.trim();
        const email = document.getElementById("b2bEmail").value.trim();
        const service = document.getElementById("b2bService").value;
        const budget = document.getElementById("b2bBudget").value;
        const date = document.getElementById("b2bDate").value;
        const notes = document.getElementById("b2bNotes")?.value.trim() || "";

        const confirmBox = document.getElementById("b2bConfirmation");
        const submitBtn = e.target.querySelector('button[type="submit"]');
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = "Enviando solicitud...";
        }

        const headers = { "Content-Type": "application/json" };
        const userToken = window.CB_ACCOUNT?.getToken ? window.CB_ACCOUNT.getToken() : "";
        if (userToken) headers["Authorization"] = `Bearer ${userToken}`;

        fetch("/api/collaborations", {
          method: "POST",
          headers,
          body: JSON.stringify({
            brandName: brand,
            contactName: contact,
            email,
            phone: window.CB_ACCOUNT?.getUser?.()?.phone || "",
            service,
            budget,
            launchDate: date,
            notes
          })
        })
          .then((r) => r.json())
          .then((res) => {
            if (!res.success || !res.collaboration) {
              throw new Error(res.error || "No se pudo registrar la solicitud.");
            }
            const refId = res.collaboration.requestCode;
            confirmBox.hidden = false;
            confirmBox.innerHTML = `
              <div class="info-box info-box--success">
                <strong>✓ Brief de campaña registrado — Código ${escapeHtml(refId)}</strong><br/>
                Gracias, <strong>${escapeHtml(contact)}</strong> (${escapeHtml(brand)}). Recibimos tu solicitud para <strong>${escapeHtml(service)}</strong> (presupuesto ${escapeHtml(budget)}, fecha tentativa ${escapeHtml(date || "por definir")}). El equipo comercial de Dalinda Guzmán te responderá a <strong>${escapeHtml(email)}</strong> en menos de 24 horas hábiles.
                ${userToken ? " Puedes seguir su estado desde <strong>Mi cuenta → Mis campañas</strong>." : ""}
              </div>
            `;
            e.target.reset();
            window.CB_ACCOUNT?.prefillPublicForms?.();
            showToast(`Solicitud B2B ${refId} registrada ✓`);
          })
          .catch((err) => {
            confirmBox.hidden = false;
            confirmBox.innerHTML = `<div class="auth-alert">${escapeHtml(err.message || "Error de conexión al enviar la solicitud.")}</div>`;
          })
          .finally(() => {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = "Enviar solicitud de campaña B2B →";
            }
          });
        return;
      }

      // Candy Blush Journal Newsletter
      if (e.target.id === "journalForm") {
        e.preventDefault();
        const emailInput = document.getElementById("journalEmail");
        const msg = document.getElementById("journalFeedback");
        if (msg) {
          msg.hidden = false;
          msg.textContent = `✓ ¡Bienvenida al Candy Blush Journal! Te enviamos tu cupón CANDY10 a ${emailInput.value.trim()}.`;
        }
        emailInput.value = "";
        showToast("Suscripción confirmada al Candy Blush Journal ✨");
        return;
      }
    });

    // Browser history back/forward sync
    window.addEventListener("popstate", () => {
      setBrand(getBrandFromLocation(), false, false);
    });

    // Sync latest BCV rate when returning to tab
    window.addEventListener("focus", () => {
      syncBcvRateFromServer(false);
    });

    // Escape key closes modals/drawer
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAllModals();
        closeCartDrawer();
      }
    });
  }

  function bootstrap() {
    renderSubnav();
    renderSelectedWorks();
    renderBundleCarousel();
    renderCollections();
    renderQuiz();
    renderCommunityStories();
    renderReviews();
    renderCandySections();
    renderCart();
    updateStaticBcvBadges();
    syncBcvRateFromServer(true);
    const initialBrand = getBrandFromLocation();
    setBrand(initialBrand, false, false);
    if (window.location.hash) {
      const hashTarget = document.getElementById(window.location.hash.slice(1));
      if (hashTarget) {
        setTimeout(() => hashTarget.scrollIntoView({ behavior: "smooth" }), 80);
      }
    }
    initEvents();
  }

  window.CB_APP = {
    openModal,
    closeAllModals,
    showToast,
    escapeHtml,
    formatUSD,
    formatBs,
    syncBcvRate: syncBcvRateFromServer,
    getBrand: () => state.brand,
    setBrand,
    addToCart,
    renderCheckoutModal,
    getCourses: () => DATA.courses || [],
    getDeliveryZones: () => DATA.deliveryZones || [],
    getVenezuelaStates: () => DATA.venezuelaStates || [],
    applyCheckoutAddress: (addr) => {
      if (!addr) return;
      captureCheckoutForm();
      state.checkout.deliveryMethod = addr.deliveryMethod || "nacional";
      if (addr.courier) state.checkout.courier = addr.courier;
      if (addr.zone) {
        state.checkout.deliveryZone = DATA.deliveryZones.some((z) => z.id === addr.zone) ? addr.zone : "lecheria";
      }
      state.checkout.form.state = addr.state || "";
      state.checkout.form.city = addr.city || "";
      state.checkout.form.agency = addr.agency || "";
      state.checkout.form.address = addr.address || "";
      state.checkout.form.nationalAddress = addr.deliveryMethod === "nacional" ? (addr.address || "") : "";
      renderCheckoutModal();
    }
  };

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
