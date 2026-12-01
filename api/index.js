const { URL } = require("url");
const db = require("../lib/db");
const { fetchOfficialBcvRate } = require("../lib/bcv");

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
}

function sendJson(res, statusCode, payload) {
  setCorsHeaders(res);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  res.end(JSON.stringify(payload));
}

function getBearerOrQueryToken(req, searchParams) {
  const auth = req.headers?.authorization || req.headers?.Authorization || "";
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  const qTok = searchParams.get("token");
  return qTok ? qTok.trim() : "";
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") {
      if (!req.body.trim()) return {};
      try { return JSON.parse(req.body); } catch { return null; }
    }
  }
  return new Promise((resolve) => {
    let raw = "";
    let tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 14 * 1024 * 1024) {
        tooLarge = true;
        req.destroy();
      }
    });
    req.on("end", () => {
      if (tooLarge) return resolve(null);
      if (!raw || !raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

async function getOptionalCustomerSession(req, searchParams) {
  const token = getBearerOrQueryToken(req, searchParams);
  if (!token) return null;
  return db.validateUserSession(token);
}

module.exports = async (req, res) => {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    setCorsHeaders(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || "/", "http://localhost");
  } catch {
    sendJson(res, 400, { error: "URL inválida." });
    return;
  }

  const rawPath = parsedUrl.pathname.toLowerCase();
  const qs = parsedUrl.searchParams;

  try {
    /* =============================================================
       PUBLIC USER AUTH (/api/auth/*)
       ============================================================= */
    if (method === "POST" && rawPath === "/api/auth/register") {
      const body = await readJsonBody(req);
      if (!body) return sendJson(res, 400, { error: "Datos de registro inválidos." });

      const firstName = String(body.firstName || "").trim();
      const lastName = String(body.lastName || "").trim();
      const email = String(body.email || "").trim();
      const phone = String(body.phone || "").trim();
      const password = String(body.password || "");
      const confirm = String(body.confirmPassword || "");

      if (!firstName || !lastName || !email || !phone || !password) {
        return sendJson(res, 400, {
          error: "Todos los campos son obligatorios: nombre, apellido, correo, teléfono y contraseña."
        });
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        return sendJson(res, 400, { error: "Ingresa un correo electrónico válido." });
      }
      if (password.length < 8) {
        return sendJson(res, 400, { error: "La contraseña debe tener al menos 8 caracteres." });
      }
      if (password !== confirm) {
        return sendJson(res, 400, { error: "Las contraseñas no coinciden." });
      }

      try {
        const result = await db.registerUser(firstName, lastName, email, phone, password);
        return sendJson(res, 201, {
          success: true,
          token: result.token,
          expiresAt: result.expiresAt,
          user: result.user,
          message: "Cuenta creada exitosamente."
        });
      } catch (err) {
        if (err.message === "DUPLICATE_EMAIL") {
          return sendJson(res, 409, { error: "Ya existe una cuenta registrada con este correo electrónico." });
        }
        throw err;
      }
    }

    if (method === "POST" && rawPath === "/api/auth/login") {
      const body = await readJsonBody(req);
      if (!body || !String(body.email || "").trim() || !String(body.password || "").trim()) {
        return sendJson(res, 400, { error: "Ingresa tu correo electrónico y contraseña." });
      }
      const auth = await db.authenticateUser(body.email, body.password);
      if (!auth) {
        return sendJson(res, 401, { error: "Correo electrónico o contraseña incorrectos." });
      }
      return sendJson(res, 200, {
        success: true,
        token: auth.token,
        expiresAt: auth.expiresAt,
        user: auth.user
      });
    }

    if (method === "POST" && rawPath === "/api/auth/logout") {
      const token = getBearerOrQueryToken(req, qs);
      if (token) await db.revokeUserSession(token);
      return sendJson(res, 200, { success: true, message: "Sesión cerrada correctamente." });
    }

    if (method === "GET" && rawPath === "/api/auth/me") {
      const session = await getOptionalCustomerSession(req, qs);
      if (!session) {
        return sendJson(res, 401, { error: "Sesión no iniciada o expirada." });
      }
      return sendJson(res, 200, { success: true, user: session.user });
    }

    if (method === "POST" && rawPath === "/api/auth/reset-password") {
      const body = await readJsonBody(req);
      if (!body) return sendJson(res, 400, { error: "Datos inválidos." });

      const email = String(body.email || "").trim();
      const code = String(body.code || "").trim();
      const newPw = String(body.newPassword || "");
      const conf = String(body.confirmPassword || "");

      if (!email || !code || !newPw) {
        return sendJson(res, 400, { error: "Debes ingresar correo, código temporal y nueva contraseña." });
      }
      if (newPw.length < 8) {
        return sendJson(res, 400, { error: "La nueva contraseña debe tener al menos 8 caracteres." });
      }
      if (newPw !== conf) {
        return sendJson(res, 400, { error: "La confirmación de contraseña no coincide." });
      }

      try {
        await db.resetUserPasswordWithCode(email, code, newPw);
        return sendJson(res, 200, {
          success: true,
          message: "Contraseña restablecida correctamente. Ya puedes iniciar sesión."
        });
      } catch (err) {
        if (err.message === "INVALID_RESET_CODE") {
          return sendJson(res, 400, { error: "El código temporal es inválido, ya fue utilizado o expiró." });
        }
        throw err;
      }
    }

    /* =============================================================
       PUBLIC FORMS, ORDERS & ACTIVE BCV RATE
       ============================================================= */
    if (method === "GET" && rawPath === "/api/bcv-rate") {
      const activeBcv = await db.getActiveBcvRate();
      return sendJson(res, 200, { success: true, bcv: activeBcv });
    }

    if (method === "POST" && rawPath === "/api/advisories") {
      const body = await readJsonBody(req);
      if (
        !body ||
        !String(body.fullName || "").trim() ||
        !String(body.email || "").trim() ||
        !String(body.phone || "").trim() ||
        !String(body.advisoryType || "").trim()
      ) {
        return sendJson(res, 400, {
          error: "Nombre completo, correo, teléfono y tipo de asesoría son obligatorios."
        });
      }
      const session = await getOptionalCustomerSession(req, qs);
      const adv = await db.createAdvisoryRequest(body, session ? session.userId : null);
      return sendJson(res, 201, {
        success: true,
        advisory: adv,
        message: "Solicitud de asesoría registrada exitosamente."
      });
    }

    if (method === "POST" && rawPath === "/api/collaborations") {
      const body = await readJsonBody(req);
      if (
        !body ||
        !String(body.brandName || "").trim() ||
        !String(body.contactName || "").trim() ||
        !String(body.email || "").trim() ||
        !String(body.service || "").trim()
      ) {
        return sendJson(res, 400, {
          error: "Marca, nombre de contacto, correo y servicio son obligatorios."
        });
      }
      const session = await getOptionalCustomerSession(req, qs);
      const collab = await db.createCollaborationRequest(body, session ? session.userId : null);
      return sendJson(res, 201, {
        success: true,
        collaboration: collab,
        message: "Solicitud de campaña y colaboración registrada exitosamente."
      });
    }

    if (method === "POST" && rawPath === "/api/orders") {
      const body = await readJsonBody(req);
      if (!body) return sendJson(res, 400, { error: "Datos del pedido inválidos o vacíos." });
      if (
        !String(body.customerName || "").trim() ||
        !String(body.customerPhone || "").trim() ||
        !String(body.customerEmail || "").trim()
      ) {
        return sendJson(res, 400, { error: "Nombre, teléfono y correo electrónico son obligatorios." });
      }
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return sendJson(res, 400, { error: "El pedido debe contener al menos un producto." });
      }
      const custSession = await getOptionalCustomerSession(req, qs);
      const orderResult = await db.createOrder(body, custSession ? custSession.userId : null);
      return sendJson(res, 201, {
        success: true,
        orderNumber: orderResult.orderNumber,
        order: orderResult,
        message: "Pedido registrado exitosamente en estado VERIFICACIÓN."
      });
    }

    const pubOrderMatch = method === "GET" ? rawPath.match(/^\/api\/orders\/([^/]+)$/) : null;
    if (pubOrderMatch) {
      const orderNum = decodeURIComponent(pubOrderMatch[1]).toUpperCase();
      const order = await db.getOrderByNumber(orderNum);
      if (!order) {
        return sendJson(res, 404, { error: `Pedido no encontrado con el código ${orderNum}.` });
      }
      return sendJson(res, 200, { success: true, order });
    }

    /* =============================================================
       CUSTOMER PROTECTED ROUTES (/api/account/* & /api/enrollments)
       ============================================================= */
    if (rawPath.startsWith("/api/account/") || rawPath === "/api/account" || rawPath === "/api/enrollments") {
      const userSession = await getOptionalCustomerSession(req, qs);
      if (!userSession) {
        return sendJson(res, 401, { error: "Debes iniciar sesión con tu cuenta de cliente para continuar." });
      }
      const uid = userSession.userId;

      if (method === "PUT" && rawPath === "/api/account/profile") {
        const body = await readJsonBody(req);
        if (
          !body ||
          !String(body.firstName || "").trim() ||
          !String(body.lastName || "").trim() ||
          !String(body.phone || "").trim()
        ) {
          return sendJson(res, 400, { error: "Nombre, apellido y teléfono son obligatorios." });
        }
        const updatedUser = await db.updateUserProfile(uid, body.firstName, body.lastName, body.phone);
        return sendJson(res, 200, { success: true, user: updatedUser, message: "Datos personales actualizados." });
      }

      if (method === "PUT" && rawPath === "/api/account/password") {
        const body = await readJsonBody(req);
        if (!body || !String(body.currentPassword || "").trim() || !String(body.newPassword || "").trim()) {
          return sendJson(res, 400, { error: "Debes ingresar tu contraseña actual y la nueva contraseña." });
        }
        const newPw = String(body.newPassword);
        if (newPw.length < 8) {
          return sendJson(res, 400, { error: "La nueva contraseña debe tener al menos 8 caracteres." });
        }
        if (newPw !== String(body.confirmPassword || "")) {
          return sendJson(res, 400, { error: "Las contraseñas nuevas no coinciden." });
        }
        try {
          await db.changeUserPassword(uid, String(body.currentPassword), newPw);
          return sendJson(res, 200, { success: true, message: "Contraseña actualizada correctamente." });
        } catch (err) {
          if (err.message === "INVALID_CURRENT_PASSWORD") {
            return sendJson(res, 400, { error: "La contraseña actual es incorrecta." });
          }
          throw err;
        }
      }

      if (method === "GET" && rawPath === "/api/account/addresses") {
        const addresses = await db.getUserAddresses(uid);
        return sendJson(res, 200, { success: true, addresses });
      }

      if (method === "POST" && rawPath === "/api/account/addresses") {
        const body = await readJsonBody(req);
        if (!body || !String(body.label || "").trim()) {
          return sendJson(res, 400, { error: "La etiqueta de la dirección (ej. Casa, Oficina) es obligatoria." });
        }
        const created = await db.createUserAddress(uid, body);
        return sendJson(res, 201, { success: true, address: created, message: "Dirección guardada." });
      }

      const addrMatch = rawPath.match(/^\/api\/account\/addresses\/(\d+)$/);
      if (addrMatch && method === "PUT") {
        const addrId = Number(addrMatch[1]);
        const body = await readJsonBody(req);
        if (!body || !String(body.label || "").trim()) {
          return sendJson(res, 400, { error: "La etiqueta de la dirección es obligatoria." });
        }
        const upd = await db.updateUserAddress(uid, addrId, body);
        if (!upd) return sendJson(res, 404, { error: "Dirección no encontrada." });
        return sendJson(res, 200, { success: true, address: upd, message: "Dirección actualizada." });
      }

      if (addrMatch && method === "DELETE") {
        const addrId = Number(addrMatch[1]);
        const deleted = await db.deleteUserAddress(uid, addrId);
        if (!deleted) return sendJson(res, 404, { error: "Dirección no encontrada." });
        return sendJson(res, 200, { success: true, message: "Dirección eliminada." });
      }

      if (method === "GET" && rawPath === "/api/account/orders") {
        const orders = await db.getUserOrders(uid);
        return sendJson(res, 200, { success: true, orders });
      }

      const accOrderMatch = method === "GET" ? rawPath.match(/^\/api\/account\/orders\/(\d+)$/) : null;
      if (accOrderMatch) {
        const ord = await db.getUserOrderDetail(uid, Number(accOrderMatch[1]));
        if (!ord) return sendJson(res, 404, { error: "Pedido no encontrado en tu cuenta." });
        return sendJson(res, 200, { success: true, order: ord });
      }

      if (method === "GET" && rawPath === "/api/account/enrollments") {
        const enrollments = await db.getUserEnrollments(uid);
        return sendJson(res, 200, { success: true, enrollments });
      }

      if (method === "POST" && rawPath === "/api/enrollments") {
        const body = await readJsonBody(req);
        if (!body || !String(body.courseId || "").trim() || !String(body.courseName || "").trim()) {
          return sendJson(res, 400, { error: "Debes seleccionar un curso válido." });
        }
        try {
          const created = await db.createCoursePreEnrollment(uid, body);
          return sendJson(res, 201, {
            success: true,
            enrollment: created,
            message: "Preinscripción registrada con pago pendiente."
          });
        } catch (err) {
          if (err.message === "DUPLICATE_ENROLLMENT") {
            return sendJson(res, 409, { error: "Ya tienes una inscripción activa o pendiente registrada para este curso." });
          }
          throw err;
        }
      }

      if (method === "GET" && rawPath === "/api/account/advisories") {
        const advisories = await db.getUserAdvisories(uid);
        return sendJson(res, 200, { success: true, advisories });
      }

      if (method === "GET" && rawPath === "/api/account/collaborations") {
        const collaborations = await db.getUserCollaborations(uid);
        return sendJson(res, 200, { success: true, collaborations });
      }

      return sendJson(res, 404, { error: `Ruta de API no encontrada: ${method} ${rawPath}` });
    }

    /* =============================================================
       ADMIN AUTHENTICATION (/api/admin/*)
       ============================================================= */
    if (method === "POST" && rawPath === "/api/admin/login") {
      const body = await readJsonBody(req);
      if (!body || !body.email || !body.password) {
        return sendJson(res, 400, { error: "Debe ingresar correo y contraseña." });
      }
      const authResult = await db.authenticateAdmin(body.email, body.password);
      if (!authResult) {
        return sendJson(res, 401, { error: "Correo o contraseña incorrectos." });
      }
      return sendJson(res, 200, {
        success: true,
        token: authResult.token,
        email: authResult.email,
        expiresAt: authResult.expiresAt
      });
    }

    if (method === "POST" && rawPath === "/api/admin/logout") {
      const token = getBearerOrQueryToken(req, qs);
      if (token) await db.revokeAdminSession(token);
      return sendJson(res, 200, { success: true, message: "Sesión cerrada correctamente." });
    }

    if (method === "GET" && rawPath === "/api/admin/check-auth") {
      const token = getBearerOrQueryToken(req, qs);
      const session = await db.validateAdminSession(token);
      if (!session) {
        return sendJson(res, 401, { error: "No autorizado o sesión expirada." });
      }
      return sendJson(res, 200, { success: true, admin: session });
    }

    /* =============================================================
       PROTECTED ADMIN ENDPOINTS
       ============================================================= */
    if (rawPath.startsWith("/api/admin/")) {
      const token = getBearerOrQueryToken(req, qs);
      const session = await db.validateAdminSession(token);
      if (!session) {
        return sendJson(res, 401, { error: "Acceso no autorizado. Debe iniciar sesión en el panel." });
      }

      if (method === "GET" && rawPath === "/api/admin/bcv") {
        const active = await db.getActiveBcvRate();
        return sendJson(res, 200, { success: true, active });
      }

      if (method === "GET" && rawPath === "/api/admin/bcv/official") {
        const active = await db.getActiveBcvRate();
        const official = await fetchOfficialBcvRate();
        if (!official.ok) {
          return sendJson(res, 502, { success: false, error: official.error, active });
        }
        return sendJson(res, 200, { success: true, active, official });
      }

      if (method === "POST" && rawPath === "/api/admin/bcv/sync") {
        const body = await readJsonBody(req);
        let rateToApply = 0;
        let rawToApply = "";
        let dateToApply = "";
        let dateIsoToApply = "";

        if (body && body.rate && !body.fetchLive) {
          const candidate = Number.parseFloat(String(body.rate));
          if (Number.isFinite(candidate) && candidate > 0) {
            rateToApply = candidate;
            rawToApply = String(body.rateRaw || "");
            dateToApply = String(body.valueDate || "");
            dateIsoToApply = String(body.valueDateIso || "");
          }
        }

        if (rateToApply <= 0) {
          const official = await fetchOfficialBcvRate();
          if (!official.ok) {
            return sendJson(res, 502, { success: false, error: official.error });
          }
          rateToApply = Number(official.rate);
          rawToApply = String(official.rateRaw || "");
          dateToApply = String(official.valueDate || "");
          dateIsoToApply = String(official.valueDateIso || "");
        }

        const saved = await db.setActiveBcvRate(
          rateToApply,
          rawToApply,
          dateToApply,
          dateIsoToApply,
          "bcv.org.ve",
          session.email
        );
        return sendJson(res, 200, {
          success: true,
          active: saved,
          message: "Tasa BCV actualizada en la web principal, carrito y checkout."
        });
      }

      if (method === "GET" && rawPath === "/api/admin/orders") {
        const orders = await db.getOrders(qs.get("store"), qs.get("status"), qs.get("q"), qs.get("from"), qs.get("to"));
        const stats = await db.getOrdersStats();
        return sendJson(res, 200, { success: true, orders, stats });
      }

      const proofMatch = method === "GET" ? rawPath.match(/^\/api\/admin\/orders\/(\d+)\/payment-proof$/) : null;
      if (proofMatch) {
        const proof = await db.getOrderPaymentProof(Number(proofMatch[1]));
        if (!proof) {
          return sendJson(res, 404, { error: "Comprobante de pago no encontrado." });
        }
        setCorsHeaders(res);
        res.statusCode = 200;
        res.setHeader("Content-Type", proof.contentType);
        res.setHeader("Cache-Control", "private, max-age=300");
        res.setHeader("Content-Length", proof.buffer.length);
        res.end(proof.buffer);
        return;
      }

      const admOrdMatch = method === "GET" ? rawPath.match(/^\/api\/admin\/orders\/(\d+)$/) : null;
      if (admOrdMatch) {
        const order = await db.getOrderById(Number(admOrdMatch[1]));
        if (!order) return sendJson(res, 404, { error: "Pedido no encontrado." });
        return sendJson(res, 200, { success: true, order });
      }

      const admOrdStatusMatch = method === "PUT" ? rawPath.match(/^\/api\/admin\/orders\/(\d+)\/status$/) : null;
      if (admOrdStatusMatch) {
        const oid = Number(admOrdStatusMatch[1]);
        const body = await readJsonBody(req);
        if (!body || !body.status) return sendJson(res, 400, { error: "Debe proporcionar el nuevo estado." });
        const newStatus = String(body.status).trim();
        const ok = await db.updateOrderStatus(oid, newStatus);
        if (!ok) return sendJson(res, 404, { error: "Pedido no encontrado para actualizar." });
        const updatedOrder = await db.getOrderById(oid);
        const stats = await db.getOrdersStats();
        return sendJson(res, 200, {
          success: true,
          order: updatedOrder,
          stats,
          message: `Estado actualizado a ${newStatus}.`
        });
      }

      if (method === "GET" && rawPath === "/api/admin/enrollments") {
        const enrollments = await db.getAllEnrollments(qs.get("status"), qs.get("payment"), qs.get("q"));
        return sendJson(res, 200, { success: true, enrollments });
      }

      const enrStatusMatch = method === "PUT" ? rawPath.match(/^\/api\/admin\/enrollments\/(\d+)\/status$/) : null;
      if (enrStatusMatch) {
        const body = await readJsonBody(req);
        if (!body || (!body.paymentStatus && !body.enrollmentStatus)) {
          return sendJson(res, 400, { error: "Debes indicar el estado de pago o inscripción." });
        }
        const ok = await db.updateEnrollmentStatus(
          Number(enrStatusMatch[1]),
          String(body.paymentStatus || "").trim(),
          String(body.enrollmentStatus || "").trim()
        );
        if (!ok) return sendJson(res, 404, { error: "Inscripción no encontrada." });
        return sendJson(res, 200, { success: true, message: "Inscripción actualizada." });
      }

      if (method === "GET" && rawPath === "/api/admin/advisories") {
        const advisories = await db.getAllAdvisories(qs.get("status"), qs.get("q"));
        return sendJson(res, 200, { success: true, advisories });
      }

      const advStatusMatch = method === "PUT" ? rawPath.match(/^\/api\/admin\/advisories\/(\d+)\/status$/) : null;
      if (advStatusMatch) {
        const body = await readJsonBody(req);
        if (!body || !String(body.status || "").trim()) {
          return sendJson(res, 400, { error: "Debes proporcionar el nuevo estado." });
        }
        const ok = await db.updateAdvisoryStatus(Number(advStatusMatch[1]), String(body.status).trim());
        if (!ok) return sendJson(res, 404, { error: "Solicitud de asesoría no encontrada." });
        return sendJson(res, 200, { success: true, message: "Asesoría actualizada." });
      }

      if (method === "GET" && rawPath === "/api/admin/collaborations") {
        const collaborations = await db.getAllCollaborations(qs.get("status"), qs.get("q"));
        return sendJson(res, 200, { success: true, collaborations });
      }

      const colStatusMatch = method === "PUT" ? rawPath.match(/^\/api\/admin\/collaborations\/(\d+)\/status$/) : null;
      if (colStatusMatch) {
        const body = await readJsonBody(req);
        if (!body || !String(body.status || "").trim()) {
          return sendJson(res, 400, { error: "Debes proporcionar el nuevo estado." });
        }
        const ok = await db.updateCollaborationStatus(Number(colStatusMatch[1]), String(body.status).trim());
        if (!ok) return sendJson(res, 404, { error: "Solicitud de campaña no encontrada." });
        return sendJson(res, 200, { success: true, message: "Campaña B2B actualizada." });
      }

      if (method === "GET" && rawPath === "/api/admin/users") {
        const users = await db.getAllUsers(qs.get("q"));
        return sendJson(res, 200, { success: true, users });
      }

      const rstMatch = method === "POST" ? rawPath.match(/^\/api\/admin\/users\/(\d+)\/reset-code$/) : null;
      if (rstMatch) {
        const reset = await db.createAdminPasswordResetCode(Number(rstMatch[1]));
        if (!reset) return sendJson(res, 404, { error: "Cliente no encontrado." });
        return sendJson(res, 200, {
          success: true,
          reset,
          message: "Código temporal generado (válido por 30 minutos y un solo uso)."
        });
      }
    }

    return sendJson(res, 404, { error: `Ruta de API no encontrada: ${method} ${rawPath}` });
  } catch (err) {
    console.error("[API ERROR]", method, rawPath, err);
    return sendJson(res, 500, {
      error: err?.code === "DB_NOT_CONFIGURED"
        ? err.message
        : `Error interno del servidor: ${err?.message || "desconocido"}`
    });
  }
};
