const crypto = require("crypto");
const { Pool } = require("pg");
const {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  generateResetCode
} = require("./crypto");

let pool = null;

function getConnectionString() {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ""
  ).trim();
}

function getPool() {
  if (pool) return pool;
  const rawConn = getConnectionString();
  if (!rawConn) {
    const err = new Error(
      "Base de datos Supabase no configurada. Agrega DATABASE_URL o conecta la integración de Supabase en Vercel."
    );
    err.code = "DB_NOT_CONFIGURED";
    throw err;
  }

  let cleanConn = rawConn;
  try {
    const u = new URL(rawConn);
    u.searchParams.delete("sslmode");
    cleanConn = u.toString();
  } catch {
    cleanConn = rawConn;
  }

  pool = new Pool({
    connectionString: cleanConn,
    ssl: { rejectUnauthorized: false },
    max: 3,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 10000
  });
  return pool;
}

async function query(text, params = []) {
  return getPool().query(text, params);
}

async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const res = await fn(client);
    await client.query("COMMIT");
    return res;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    client.release();
  }
}

function nowVeStr(offsetMs = 0) {
  const d = new Date(Date.now() - 4 * 3600 * 1000 + offsetMs);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function normalizeEmail(email) {
  return email ? String(email).trim().toLowerCase() : "";
}

function randomDigits(min, max) {
  return crypto.randomInt(min, max);
}

function generateOrderNumber(store) {
  const prefix = /Roma/i.test(String(store || "")) ? "RB" : "CB";
  const d = new Date(Date.now() - 4 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const datePart = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  const randPart = randomDigits(1000, 10000);
  return `${prefix}-${datePart}-${randPart}`;
}

async function generateUniqueCode(client, table, column, prefix) {
  const d = new Date(Date.now() - 4 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const datePart = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  for (let i = 0; i < 25; i++) {
    const code = `${prefix}-${datePart}-${randomDigits(1000, 10000)}`;
    const res = await client.query(`SELECT COUNT(*)::int AS c FROM public.${table} WHERE ${column} = $1`, [code]);
    if ((res.rows[0]?.c || 0) === 0) return code;
  }
  throw new Error(`No se pudo generar un código único para ${table}.`);
}

/* =============================================================
   BCV SITE SETTINGS
   ============================================================= */
async function getActiveBcvRate() {
  const res = await query(
    "SELECT key, value, updated_at, updated_by FROM public.site_settings WHERE key LIKE 'bcv_%'"
  );
  const map = {};
  let latestUpdatedAt = "";
  let latestUpdatedBy = "";
  for (const row of res.rows) {
    map[row.key] = String(row.value || "");
    if (row.key === "bcv_rate") {
      latestUpdatedAt = String(row.updated_at || "");
      latestUpdatedBy = row.updated_by ? String(row.updated_by) : "";
    }
  }

  let rateVal = 46.5;
  if (map.bcv_rate) {
    const parsed = Number.parseFloat(map.bcv_rate);
    if (Number.isFinite(parsed) && parsed > 0) {
      rateVal = Math.round(parsed * 10000) / 10000;
    }
  }
  const rateRaw = map.bcv_rate_raw || rateVal.toFixed(4).replace(".", ",");
  return {
    rate: rateVal,
    rateRaw,
    valueDate: map.bcv_value_date || "",
    valueDateIso: map.bcv_value_date_iso || "",
    source: map.bcv_source || "initial",
    sourceUrl: "https://www.bcv.org.ve/",
    updatedAt: latestUpdatedAt,
    updatedBy: latestUpdatedBy
  };
}

async function setActiveBcvRate(rate, rateRaw = "", valueDate = "", valueDateIso = "", source = "bcv.org.ve", updatedBy = "admin") {
  const parsedRate = Math.round(Number(rate) * 10000) / 10000;
  if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
    throw new Error("La tasa BCV debe ser mayor que cero.");
  }

  const rateStr = String(parsedRate);
  const rawClean = String(rateRaw || "").trim() || parsedRate.toFixed(4).replace(".", ",");
  const now = nowVeStr();

  await withTransaction(async (client) => {
    const entries = [
      ["bcv_rate", rateStr],
      ["bcv_rate_raw", rawClean],
      ["bcv_value_date", String(valueDate || "").trim()],
      ["bcv_value_date_iso", String(valueDateIso || "").trim()],
      ["bcv_source", String(source || "bcv.org.ve").trim()]
    ];
    for (const [k, v] of entries) {
      await client.query(
        `INSERT INTO public.site_settings (key, value, updated_at, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
        [k, v, now, String(updatedBy || "admin")]
      );
    }
  });

  return getActiveBcvRate();
}

/* =============================================================
   ORDERS & PAYMENT PROOFS
   ============================================================= */
function parsePaymentProofDataUrl(orderNumber, dataUrl) {
  if (!dataUrl || !String(dataUrl).trim()) return null;
  const m = String(dataUrl).match(/^data:image\/(jpeg|jpg|png|webp|gif);base64,(.+)$/i);
  if (!m) {
    throw new Error("Formato de imagen inválido. Usa JPG, PNG, WEBP o GIF.");
  }
  const sub = m[1].toLowerCase();
  const b64 = m[2];
  const byteLen = Buffer.byteLength(b64, "base64");
  if (byteLen > 8 * 1024 * 1024) {
    throw new Error("La imagen del comprobante excede el límite permitido de 8 MB.");
  }
  const extMap = { jpeg: ".jpg", jpg: ".jpg", png: ".png", webp: ".webp", gif: ".gif" };
  const ctMap = { jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
  const safeOrder = String(orderNumber).replace(/[^A-Za-z0-9-]/g, "");
  return {
    fileName: `${safeOrder}${extMap[sub] || ".jpg"}`,
    contentType: ctMap[sub] || "image/jpeg",
    dataBase64: b64
  };
}

async function upsertOrderCourseEnrollmentInTransaction(client, userId, orderId, item, now) {
  if (!userId || !item) return;
  const courseId = String(item.id || "");
  const courseName = String(item.name || "");
  const courseSku = String(item.sku || "");
  const priceUsd = Number(item.price || 0);

  const chk = await client.query(
    `SELECT id, payment_status, order_id
     FROM public.course_enrollments
     WHERE user_id = $1 AND course_id = $2 AND enrollment_status != 'CANCELADO'
     ORDER BY id DESC LIMIT 1`,
    [Number(userId), courseId]
  );

  if (chk.rows.length > 0) {
    const existing = chk.rows[0];
    if (existing.payment_status === "PENDIENTE" || !existing.order_id) {
      await client.query(
        `UPDATE public.course_enrollments
         SET order_id = $1, payment_status = 'VERIFICACIÓN', enrollment_status = 'INSCRITO',
             price_usd = $2, updated_at = $3
         WHERE id = $4`,
        [Number(orderId), priceUsd, now, Number(existing.id)]
      );
    }
    return;
  }

  const code = await generateUniqueCode(client, "course_enrollments", "enrollment_code", "CB-CUR");
  await client.query(
    `INSERT INTO public.course_enrollments (
       enrollment_code, user_id, course_id, course_name, course_sku,
       price_usd, order_id, payment_status, enrollment_status, notes, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'VERIFICACIÓN', 'INSCRITO', 'Inscripción generada desde compra en línea', $8, $9)`,
    [code, Number(userId), courseId, courseName, courseSku, priceUsd, Number(orderId), now, now]
  );
}

async function createOrder(data, userId = null) {
  const store = /Roma/i.test(String(data.store || "")) ? "Roma's Beauty" : "Candy Blush";
  const activeBcv = await getActiveBcvRate();
  const bcvRate = activeBcv && Number(activeBcv.rate) > 0
    ? Number(activeBcv.rate)
    : data.bcvRate
      ? Number(data.bcvRate)
      : 46.5;

  return withTransaction(async (client) => {
    let orderNumber = "";
    for (let i = 0; i < 25; i++) {
      const candidate = generateOrderNumber(store);
      const cRes = await client.query("SELECT COUNT(*)::int AS c FROM public.orders WHERE order_number = $1", [candidate]);
      if ((cRes.rows[0]?.c || 0) === 0) {
        orderNumber = candidate;
        break;
      }
    }
    if (!orderNumber) throw new Error("No se pudo generar un número de pedido único.");

    const now = nowVeStr();
    let proofFile = "";
    if (data.paymentProofBase64) {
      const parsedProof = parsePaymentProofDataUrl(orderNumber, data.paymentProofBase64);
      if (parsedProof) {
        proofFile = parsedProof.fileName;
        await client.query(
          `INSERT INTO public.order_payment_proofs (file_name, order_number, content_type, data_base64, created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (file_name) DO UPDATE SET content_type = EXCLUDED.content_type, data_base64 = EXCLUDED.data_base64`,
          [parsedProof.fileName, orderNumber, parsedProof.contentType, parsedProof.dataBase64, now]
        );
      }
    }

    const totalUsd = Number(data.totalUsd || 0);
    const totalBs = Math.round(totalUsd * bcvRate * 100) / 100;

    const insOrder = await client.query(
      `INSERT INTO public.orders (
         order_number, store, user_id, customer_name, customer_phone, customer_email,
         delivery_city, delivery_agency, delivery_address, delivery_type,
         payment_method, payment_reference, payment_proof, total_usd, total_bs, bcv_rate,
         status, notes, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'VERIFICACIÓN',$17,$18,$19)
       RETURNING id`,
      [
        orderNumber,
        store,
        userId ? Number(userId) : null,
        String(data.customerName || ""),
        String(data.customerPhone || ""),
        String(data.customerEmail || ""),
        String(data.deliveryCity || ""),
        String(data.deliveryAgency || ""),
        String(data.deliveryAddress || ""),
        data.deliveryType ? String(data.deliveryType) : "fisico",
        String(data.paymentMethod || ""),
        String(data.paymentReference || ""),
        proofFile || null,
        totalUsd,
        totalBs,
        bcvRate,
        String(data.notes || ""),
        now,
        now
      ]
    );
    const orderId = Number(insOrder.rows[0].id);

    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        const qty = Number(item.qty || 1);
        const unitPrice = Number(item.price || 0);
        const lineTotal = Math.round(qty * unitPrice * 100) / 100;
        await client.query(
          `INSERT INTO public.order_items (
             order_id, product_id, product_name, product_sku, product_brand,
             product_type, quantity, unit_price_usd, line_total_usd
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            orderId,
            String(item.id || ""),
            String(item.name || ""),
            String(item.sku || ""),
            String(item.brand || ""),
            String(item.type || "physical"),
            qty,
            unitPrice,
            lineTotal
          ]
        );

        if (userId && (String(item.type || "") === "digital" || String(item.id || "").startsWith("course-"))) {
          await upsertOrderCourseEnrollmentInTransaction(client, Number(userId), orderId, item, now);
        }
      }
    }

    return {
      success: true,
      orderId,
      userId: userId ? Number(userId) : null,
      orderNumber,
      store,
      status: "VERIFICACIÓN",
      paymentProof: proofFile,
      totalUsd,
      totalBs,
      bcvRate,
      createdAt: now
    };
  });
}

function mapOrderRow(row) {
  return {
    id: Number(row.id),
    userId: row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null,
    orderNumber: String(row.order_number),
    store: String(row.store),
    customerName: String(row.customer_name),
    customerPhone: String(row.customer_phone),
    customerEmail: String(row.customer_email),
    deliveryCity: row.delivery_city ? String(row.delivery_city) : "",
    deliveryAgency: row.delivery_agency ? String(row.delivery_agency) : "",
    deliveryAddress: row.delivery_address ? String(row.delivery_address) : "",
    deliveryType: row.delivery_type ? String(row.delivery_type) : "",
    paymentMethod: row.payment_method ? String(row.payment_method) : "",
    paymentReference: row.payment_reference ? String(row.payment_reference) : "",
    paymentProof: row.payment_proof ? String(row.payment_proof) : "",
    totalUsd: Number(row.total_usd),
    totalBs: Number(row.total_bs),
    bcvRate: Number(row.bcv_rate),
    status: String(row.status),
    notes: row.notes ? String(row.notes) : "",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapOrderItemRow(row) {
  return {
    id: Number(row.id),
    productId: String(row.product_id),
    productName: String(row.product_name),
    productSku: row.product_sku ? String(row.product_sku) : "",
    productBrand: row.product_brand ? String(row.product_brand) : "",
    productType: row.product_type ? String(row.product_type) : "",
    quantity: Number(row.quantity),
    unitPriceUsd: Number(row.unit_price_usd),
    lineTotalUsd: Number(row.line_total_usd)
  };
}

async function getOrderByNumber(orderNumber) {
  const res = await query("SELECT * FROM public.orders WHERE order_number = $1", [String(orderNumber).toUpperCase()]);
  if (res.rows.length === 0) return null;
  const order = mapOrderRow(res.rows[0]);
  const itemsRes = await query("SELECT * FROM public.order_items WHERE order_id = $1 ORDER BY id ASC", [order.id]);
  order.items = itemsRes.rows.map(mapOrderItemRow);
  return order;
}

async function getOrderById(orderId) {
  const res = await query("SELECT * FROM public.orders WHERE id = $1", [Number(orderId)]);
  if (res.rows.length === 0) return null;
  const order = mapOrderRow(res.rows[0]);
  const itemsRes = await query("SELECT * FROM public.order_items WHERE order_id = $1 ORDER BY id ASC", [order.id]);
  order.items = itemsRes.rows.map(mapOrderItemRow);
  return order;
}

async function getOrderPaymentProof(orderId) {
  const ordRes = await query("SELECT payment_proof FROM public.orders WHERE id = $1", [Number(orderId)]);
  if (ordRes.rows.length === 0 || !ordRes.rows[0].payment_proof) return null;
  const fileName = String(ordRes.rows[0].payment_proof).trim();
  if (!fileName) return null;
  const proofRes = await query(
    "SELECT content_type, data_base64 FROM public.order_payment_proofs WHERE file_name = $1",
    [fileName]
  );
  if (proofRes.rows.length === 0) return null;
  return {
    contentType: String(proofRes.rows[0].content_type || "image/png"),
    buffer: Buffer.from(String(proofRes.rows[0].data_base64 || ""), "base64")
  };
}

async function getOrders(store = null, status = null, searchTerm = null, dateFrom = null, dateTo = null) {
  const where = [];
  const params = [];

  if (store && store !== "Todas" && store !== "all") {
    params.push(store);
    where.push(`store = $${params.length}`);
  }
  if (status && status !== "Todos" && status !== "all") {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  if (searchTerm && String(searchTerm).trim()) {
    params.push(`%${String(searchTerm).trim()}%`);
    const p = `$${params.length}`;
    where.push(`(order_number ILIKE ${p} OR customer_name ILIKE ${p} OR customer_phone ILIKE ${p} OR customer_email ILIKE ${p})`);
  }
  if (dateFrom && String(dateFrom).trim()) {
    params.push(`${String(dateFrom).trim()} 00:00:00`);
    where.push(`created_at >= $${params.length}`);
  }
  if (dateTo && String(dateTo).trim()) {
    params.push(`${String(dateTo).trim()} 23:59:59`);
    where.push(`created_at <= $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await query(`SELECT * FROM public.orders ${whereSql} ORDER BY id DESC`, params);
  return res.rows.map(mapOrderRow);
}

async function getOrdersStats() {
  const res = await query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'VERIFICACIÓN')::int AS verificacion,
      COUNT(*) FILTER (WHERE status = 'VERIFICADO')::int AS verificado,
      COUNT(*) FILTER (WHERE status = 'ENVIADO')::int AS enviado,
      COUNT(*) FILTER (WHERE store = 'Candy Blush')::int AS candy_blush,
      COUNT(*) FILTER (WHERE store = 'Roma''s Beauty')::int AS romas_beauty
    FROM public.orders
  `);
  const r = res.rows[0] || {};
  return {
    total: Number(r.total || 0),
    verificacion: Number(r.verificacion || 0),
    verificado: Number(r.verificado || 0),
    enviado: Number(r.enviado || 0),
    candyBlush: Number(r.candy_blush || 0),
    romasBeauty: Number(r.romas_beauty || 0)
  };
}

async function syncCourseEnrollmentsForOrder(client, orderId, orderStatus, now) {
  const isConfirmed = orderStatus === "VERIFICADO" || orderStatus === "ENVIADO";
  if (isConfirmed) {
    await client.query(
      `UPDATE public.course_enrollments
       SET payment_status = 'CONFIRMADO',
           enrollment_status = CASE WHEN enrollment_status = 'COMPLETADO' THEN 'COMPLETADO' ELSE 'ACTIVO' END,
           updated_at = $1
       WHERE order_id = $2 AND enrollment_status != 'CANCELADO'`,
      [now, Number(orderId)]
    );
  } else {
    await client.query(
      `UPDATE public.course_enrollments
       SET payment_status = 'VERIFICACIÓN',
           enrollment_status = CASE WHEN enrollment_status = 'COMPLETADO' THEN 'COMPLETADO' ELSE 'INSCRITO' END,
           updated_at = $1
       WHERE order_id = $2 AND enrollment_status != 'CANCELADO'`,
      [now, Number(orderId)]
    );
  }
}

async function updateOrderStatus(orderId, newStatus) {
  const valid = ["VERIFICACIÓN", "VERIFICADO", "ENVIADO"];
  if (!valid.includes(newStatus)) {
    throw new Error(`Estado no válido: '${newStatus}'. Los estados permitidos son: VERIFICACIÓN, VERIFICADO, ENVIADO.`);
  }
  const now = nowVeStr();
  return withTransaction(async (client) => {
    const res = await client.query(
      "UPDATE public.orders SET status = $1, updated_at = $2 WHERE id = $3",
      [newStatus, now, Number(orderId)]
    );
    if (res.rowCount > 0) {
      await syncCourseEnrollmentsForOrder(client, Number(orderId), newStatus, now);
      return true;
    }
    return false;
  });
}

/* =============================================================
   ADMIN AUTHENTICATION
   ============================================================= */
async function authenticateAdmin(email, password) {
  const res = await query(
    "SELECT id, email, password_hash, salt FROM public.admins WHERE LOWER(email) = LOWER($1)",
    [String(email || "").trim()]
  );
  if (res.rows.length === 0) return null;
  const admin = res.rows[0];
  if (!verifyPassword(password, admin.salt, admin.password_hash)) return null;

  const token = generateSessionToken();
  const now = nowVeStr();
  const expires = nowVeStr(24 * 3600 * 1000);
  await query(
    "INSERT INTO public.sessions (token, admin_id, created_at, expires_at) VALUES ($1, $2, $3, $4)",
    [token, Number(admin.id), now, expires]
  );

  return {
    token,
    adminId: Number(admin.id),
    email: String(admin.email),
    expiresAt: expires
  };
}

async function validateAdminSession(token) {
  if (!token) return null;
  const now = nowVeStr();
  const res = await query(
    `SELECT s.token, a.id, a.email, s.expires_at
     FROM public.sessions s
     JOIN public.admins a ON s.admin_id = a.id
     WHERE s.token = $1 AND s.expires_at > $2`,
    [String(token), now]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    token: String(r.token),
    adminId: Number(r.id),
    email: String(r.email),
    expiresAt: String(r.expires_at)
  };
}

async function revokeAdminSession(token) {
  if (!token) return;
  await query("DELETE FROM public.sessions WHERE token = $1", [String(token)]);
}

/* =============================================================
   USER AUTHENTICATION & ACCOUNT
   ============================================================= */
async function newUserSessionToken(client, userId) {
  const token = generateSessionToken();
  const now = nowVeStr();
  const expires = nowVeStr(7 * 24 * 3600 * 1000);
  await client.query(
    "INSERT INTO public.user_sessions (token, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)",
    [token, Number(userId), now, expires]
  );
  return { token, expiresAt: expires };
}

async function registerUser(firstName, lastName, email, phone, password) {
  const normEmail = normalizeEmail(email);
  const fName = String(firstName || "").trim();
  const lName = String(lastName || "").trim();
  const phoneClean = String(phone || "").trim();

  return withTransaction(async (client) => {
    const chk = await client.query("SELECT COUNT(*)::int AS c FROM public.users WHERE LOWER(email) = $1", [normEmail]);
    if ((chk.rows[0]?.c || 0) > 0) {
      throw new Error("DUPLICATE_EMAIL");
    }

    const h = hashPassword(password);
    const now = nowVeStr();
    const ins = await client.query(
      `INSERT INTO public.users (first_name, last_name, email, phone, password_hash, salt, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [fName, lName, normEmail, phoneClean, h.hash, h.salt, now, now]
    );
    const userId = Number(ins.rows[0].id);
    const sess = await newUserSessionToken(client, userId);

    return {
      token: sess.token,
      expiresAt: sess.expiresAt,
      user: {
        id: userId,
        firstName: fName,
        lastName: lName,
        email: normEmail,
        phone: phoneClean,
        createdAt: now,
        updatedAt: now
      }
    };
  });
}

async function authenticateUser(email, password) {
  const normEmail = normalizeEmail(email);
  if (!normEmail || !password) return null;

  const res = await query(
    "SELECT id, first_name, last_name, email, phone, password_hash, salt, created_at, updated_at FROM public.users WHERE LOWER(email) = $1",
    [normEmail]
  );
  if (res.rows.length === 0) return null;
  const u = res.rows[0];
  if (!verifyPassword(password, u.salt, u.password_hash)) return null;

  const sess = await newUserSessionToken(getPool(), Number(u.id));
  return {
    token: sess.token,
    expiresAt: sess.expiresAt,
    user: {
      id: Number(u.id),
      firstName: String(u.first_name),
      lastName: String(u.last_name),
      email: String(u.email),
      phone: String(u.phone),
      createdAt: String(u.created_at),
      updatedAt: String(u.updated_at)
    }
  };
}

async function validateUserSession(token) {
  if (!token) return null;
  const now = nowVeStr();
  const res = await query(
    `SELECT s.token, s.expires_at, u.id, u.first_name, u.last_name, u.email, u.phone, u.created_at, u.updated_at
     FROM public.user_sessions s
     JOIN public.users u ON s.user_id = u.id
     WHERE s.token = $1 AND s.expires_at > $2`,
    [String(token), now]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    token: String(r.token),
    userId: Number(r.id),
    expiresAt: String(r.expires_at),
    user: {
      id: Number(r.id),
      firstName: String(r.first_name),
      lastName: String(r.last_name),
      email: String(r.email),
      phone: String(r.phone),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at)
    }
  };
}

async function revokeUserSession(token) {
  if (!token) return;
  await query("DELETE FROM public.user_sessions WHERE token = $1", [String(token)]);
}

async function updateUserProfile(userId, firstName, lastName, phone) {
  const now = nowVeStr();
  const res = await query(
    `UPDATE public.users
     SET first_name = $1, last_name = $2, phone = $3, updated_at = $4
     WHERE id = $5
     RETURNING id, first_name, last_name, email, phone, created_at, updated_at`,
    [String(firstName || "").trim(), String(lastName || "").trim(), String(phone || "").trim(), now, Number(userId)]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    id: Number(r.id),
    firstName: String(r.first_name),
    lastName: String(r.last_name),
    email: String(r.email),
    phone: String(r.phone),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  };
}

async function changeUserPassword(userId, currentPassword, newPassword) {
  const res = await query("SELECT password_hash, salt FROM public.users WHERE id = $1", [Number(userId)]);
  if (res.rows.length === 0) throw new Error("Usuario no encontrado.");
  const r = res.rows[0];
  if (!verifyPassword(currentPassword, r.salt, r.password_hash)) {
    throw new Error("INVALID_CURRENT_PASSWORD");
  }
  const newH = hashPassword(newPassword);
  const now = nowVeStr();
  await query(
    "UPDATE public.users SET password_hash = $1, salt = $2, updated_at = $3 WHERE id = $4",
    [newH.hash, newH.salt, now, Number(userId)]
  );
  return true;
}

async function createAdminPasswordResetCode(userId) {
  const uRes = await query("SELECT id, first_name, last_name, email FROM public.users WHERE id = $1", [Number(userId)]);
  if (uRes.rows.length === 0) return null;
  const u = uRes.rows[0];
  const email = String(u.email);
  const fullName = `${u.first_name} ${u.last_name}`;

  await query("UPDATE public.password_reset_tokens SET used = 1 WHERE user_id = $1 AND used = 0", [Number(userId)]);
  const { rawCode, formattedCode } = generateResetCode();
  const hashedCode = hashPassword(rawCode);
  const now = nowVeStr();
  const expiresAt = nowVeStr(30 * 60 * 1000);

  await query(
    `INSERT INTO public.password_reset_tokens (user_id, code_hash, code_salt, expires_at, used, created_at)
     VALUES ($1, $2, $3, $4, 0, $5)`,
    [Number(userId), hashedCode.hash, hashedCode.salt, expiresAt, now]
  );

  return {
    userId: Number(userId),
    userName: fullName,
    userEmail: email,
    code: formattedCode,
    expiresAt
  };
}

async function resetUserPasswordWithCode(email, code, newPassword) {
  const normEmail = normalizeEmail(email);
  const normCode = String(code || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (!normEmail || !normCode) throw new Error("INVALID_RESET_CODE");

  return withTransaction(async (client) => {
    const uRes = await client.query("SELECT id FROM public.users WHERE LOWER(email) = $1", [normEmail]);
    if (uRes.rows.length === 0) throw new Error("INVALID_RESET_CODE");
    const userId = Number(uRes.rows[0].id);

    const now = nowVeStr();
    const tRes = await client.query(
      `SELECT id, code_hash, code_salt
       FROM public.password_reset_tokens
       WHERE user_id = $1 AND used = 0 AND expires_at > $2
       ORDER BY id DESC LIMIT 1`,
      [userId, now]
    );
    if (tRes.rows.length === 0) throw new Error("INVALID_RESET_CODE");
    const tok = tRes.rows[0];
    if (!verifyPassword(normCode, tok.code_salt, tok.code_hash)) {
      throw new Error("INVALID_RESET_CODE");
    }

    const newH = hashPassword(newPassword);
    await client.query(
      "UPDATE public.users SET password_hash = $1, salt = $2, updated_at = $3 WHERE id = $4",
      [newH.hash, newH.salt, now, userId]
    );
    await client.query(
      "UPDATE public.password_reset_tokens SET used = 1 WHERE id = $1 OR (user_id = $2 AND used = 0)",
      [Number(tok.id), userId]
    );
    await client.query("DELETE FROM public.user_sessions WHERE user_id = $1", [userId]);
    return true;
  });
}

/* =============================================================
   USER ADDRESSES
   ============================================================= */
function mapAddressRow(r) {
  return {
    id: Number(r.id),
    userId: Number(r.user_id),
    label: String(r.label),
    deliveryMethod: String(r.delivery_method),
    courier: r.courier ? String(r.courier) : "",
    state: r.state ? String(r.state) : "",
    city: r.city ? String(r.city) : "",
    agency: r.agency ? String(r.agency) : "",
    zone: r.zone ? String(r.zone) : "",
    address: r.address ? String(r.address) : "",
    isDefault: Number(r.is_default) === 1,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  };
}

async function getUserAddresses(userId) {
  const res = await query(
    "SELECT * FROM public.user_addresses WHERE user_id = $1 ORDER BY is_default DESC, id DESC",
    [Number(userId)]
  );
  return res.rows.map(mapAddressRow);
}

async function createUserAddress(userId, data) {
  return withTransaction(async (client) => {
    const isDef = data.isDefault ? 1 : 0;
    if (isDef === 1) {
      await client.query("UPDATE public.user_addresses SET is_default = 0 WHERE user_id = $1", [Number(userId)]);
    }
    const now = nowVeStr();
    const dm = data.deliveryMethod ? String(data.deliveryMethod) : "nacional";
    const res = await client.query(
      `INSERT INTO public.user_addresses (
         user_id, label, delivery_method, courier, state, city, agency, zone, address, is_default, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [
        Number(userId),
        String(data.label || "").trim(),
        dm,
        String(data.courier || ""),
        String(data.state || ""),
        String(data.city || ""),
        String(data.agency || ""),
        String(data.zone || ""),
        String(data.address || ""),
        isDef,
        now,
        now
      ]
    );
    return mapAddressRow(res.rows[0]);
  });
}

async function updateUserAddress(userId, addrId, data) {
  return withTransaction(async (client) => {
    const chk = await client.query(
      "SELECT COUNT(*)::int AS c FROM public.user_addresses WHERE id = $1 AND user_id = $2",
      [Number(addrId), Number(userId)]
    );
    if ((chk.rows[0]?.c || 0) === 0) return null;

    const isDef = data.isDefault ? 1 : 0;
    if (isDef === 1) {
      await client.query("UPDATE public.user_addresses SET is_default = 0 WHERE user_id = $1", [Number(userId)]);
    }
    const now = nowVeStr();
    const dm = data.deliveryMethod ? String(data.deliveryMethod) : "nacional";
    const res = await client.query(
      `UPDATE public.user_addresses
       SET label = $1, delivery_method = $2, courier = $3, state = $4, city = $5,
           agency = $6, zone = $7, address = $8, is_default = $9, updated_at = $10
       WHERE id = $11 AND user_id = $12
       RETURNING *`,
      [
        String(data.label || "").trim(),
        dm,
        String(data.courier || ""),
        String(data.state || ""),
        String(data.city || ""),
        String(data.agency || ""),
        String(data.zone || ""),
        String(data.address || ""),
        isDef,
        now,
        Number(addrId),
        Number(userId)
      ]
    );
    return mapAddressRow(res.rows[0]);
  });
}

async function deleteUserAddress(userId, addrId) {
  const res = await query(
    "DELETE FROM public.user_addresses WHERE id = $1 AND user_id = $2",
    [Number(addrId), Number(userId)]
  );
  return res.rowCount > 0;
}

/* =============================================================
   USER ORDERS
   ============================================================= */
async function getUserOrders(userId) {
  const ordRes = await query("SELECT * FROM public.orders WHERE user_id = $1 ORDER BY id DESC", [Number(userId)]);
  if (ordRes.rows.length === 0) return [];
  const orders = ordRes.rows.map((r) => ({
    ...mapOrderRow(r),
    hasPaymentProof: Boolean(r.payment_proof && String(r.payment_proof).trim()),
    items: []
  }));
  const orderIds = orders.map((o) => o.id);
  const itemsRes = await query("SELECT * FROM public.order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id ASC", [orderIds]);
  const byOrder = {};
  for (const row of itemsRes.rows) {
    const oid = Number(row.order_id);
    if (!byOrder[oid]) byOrder[oid] = [];
    byOrder[oid].push(mapOrderItemRow(row));
  }
  for (const ord of orders) {
    ord.items = byOrder[ord.id] || [];
  }
  return orders;
}

async function getUserOrderDetail(userId, orderId) {
  const order = await getOrderById(orderId);
  if (!order || !order.userId || Number(order.userId) !== Number(userId)) return null;
  return order;
}

/* =============================================================
   COURSE ENROLLMENTS
   ============================================================= */
async function createCoursePreEnrollment(userId, data) {
  const courseId = String(data.courseId || "").trim();
  const courseName = String(data.courseName || "").trim();
  const courseSku = String(data.courseSku || "").trim();
  const priceUsd = data.priceUsd ? Number(data.priceUsd) : 0;
  const notes = data.notes ? String(data.notes).trim() : "Preinscripción con pago pendiente";

  return withTransaction(async (client) => {
    const chk = await client.query(
      "SELECT COUNT(*)::int AS c FROM public.course_enrollments WHERE user_id = $1 AND course_id = $2 AND enrollment_status != 'CANCELADO'",
      [Number(userId), courseId]
    );
    if ((chk.rows[0]?.c || 0) > 0) throw new Error("DUPLICATE_ENROLLMENT");

    const code = await generateUniqueCode(client, "course_enrollments", "enrollment_code", "CB-CUR");
    const now = nowVeStr();
    const res = await client.query(
      `INSERT INTO public.course_enrollments (
         enrollment_code, user_id, course_id, course_name, course_sku,
         price_usd, order_id, payment_status, enrollment_status, notes, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,NULL,'PENDIENTE','PREINSCRITO',$7,$8,$9)
       RETURNING id`,
      [code, Number(userId), courseId, courseName, courseSku, priceUsd, notes, now, now]
    );

    return {
      id: Number(res.rows[0].id),
      enrollmentCode: code,
      userId: Number(userId),
      courseId,
      courseName,
      courseSku,
      priceUsd,
      orderId: null,
      orderNumber: "",
      paymentStatus: "PENDIENTE",
      enrollmentStatus: "PREINSCRITO",
      notes,
      createdAt: now,
      updatedAt: now
    };
  });
}

async function getUserEnrollments(userId) {
  const res = await query(
    `SELECT e.*, o.order_number, o.status AS order_status
     FROM public.course_enrollments e
     LEFT JOIN public.orders o ON e.order_id = o.id
     WHERE e.user_id = $1
     ORDER BY e.id DESC`,
    [Number(userId)]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    enrollmentCode: String(r.enrollment_code),
    userId: Number(r.user_id),
    courseId: String(r.course_id),
    courseName: String(r.course_name),
    courseSku: r.course_sku ? String(r.course_sku) : "",
    priceUsd: Number(r.price_usd),
    orderId: r.order_id !== null ? Number(r.order_id) : null,
    orderNumber: r.order_number ? String(r.order_number) : "",
    orderStatus: r.order_status ? String(r.order_status) : "",
    paymentStatus: String(r.payment_status),
    enrollmentStatus: String(r.enrollment_status),
    notes: r.notes ? String(r.notes) : "",
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  }));
}

async function getAllEnrollments(statusFilter = null, paymentFilter = null, searchTerm = null) {
  const where = [];
  const params = [];
  if (statusFilter && statusFilter !== "Todos" && statusFilter !== "all") {
    params.push(statusFilter);
    where.push(`e.enrollment_status = $${params.length}`);
  }
  if (paymentFilter && paymentFilter !== "Todos" && paymentFilter !== "all") {
    params.push(paymentFilter);
    where.push(`e.payment_status = $${params.length}`);
  }
  if (searchTerm && String(searchTerm).trim()) {
    params.push(`%${String(searchTerm).trim()}%`);
    const p = `$${params.length}`;
    where.push(`(e.enrollment_code ILIKE ${p} OR e.course_name ILIKE ${p} OR u.email ILIKE ${p} OR u.first_name ILIKE ${p} OR u.last_name ILIKE ${p} OR o.order_number ILIKE ${p})`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await query(
    `SELECT e.*, u.first_name, u.last_name, u.email AS user_email, u.phone AS user_phone,
            o.order_number, o.status AS order_status
     FROM public.course_enrollments e
     JOIN public.users u ON e.user_id = u.id
     LEFT JOIN public.orders o ON e.order_id = o.id
     ${whereSql}
     ORDER BY e.id DESC`,
    params
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    enrollmentCode: String(r.enrollment_code),
    userId: Number(r.user_id),
    studentName: `${r.first_name} ${r.last_name}`,
    studentEmail: String(r.user_email),
    studentPhone: String(r.user_phone),
    courseId: String(r.course_id),
    courseName: String(r.course_name),
    courseSku: r.course_sku ? String(r.course_sku) : "",
    priceUsd: Number(r.price_usd),
    orderId: r.order_id !== null ? Number(r.order_id) : null,
    orderNumber: r.order_number ? String(r.order_number) : "",
    orderStatus: r.order_status ? String(r.order_status) : "",
    paymentStatus: String(r.payment_status),
    enrollmentStatus: String(r.enrollment_status),
    notes: r.notes ? String(r.notes) : "",
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  }));
}

async function updateEnrollmentStatus(enrollmentId, paymentStatus, enrollmentStatus) {
  const validPay = ["PENDIENTE", "VERIFICACIÓN", "CONFIRMADO"];
  const validEnr = ["PREINSCRITO", "INSCRITO", "ACTIVO", "COMPLETADO", "CANCELADO"];
  if (paymentStatus && !validPay.includes(paymentStatus)) {
    throw new Error(`Estado de pago no válido: '${paymentStatus}'.`);
  }
  if (enrollmentStatus && !validEnr.includes(enrollmentStatus)) {
    throw new Error(`Estado de inscripción no válido: '${enrollmentStatus}'.`);
  }

  const now = nowVeStr();
  const params = [now];
  const sets = ["updated_at = $1"];
  if (paymentStatus) {
    params.push(paymentStatus);
    sets.push(`payment_status = $${params.length}`);
  }
  if (enrollmentStatus) {
    params.push(enrollmentStatus);
    sets.push(`enrollment_status = $${params.length}`);
  }
  params.push(Number(enrollmentId));
  const res = await query(
    `UPDATE public.course_enrollments SET ${sets.join(", ")} WHERE id = $${params.length}`,
    params
  );
  return res.rowCount > 0;
}

/* =============================================================
   ADVISORIES
   ============================================================= */
function mapAdvisoryRow(r) {
  return {
    id: Number(r.id),
    requestCode: String(r.request_code),
    userId: r.user_id !== null ? Number(r.user_id) : null,
    fullName: String(r.full_name),
    email: String(r.email),
    phone: String(r.phone),
    advisoryType: String(r.advisory_type),
    modality: String(r.modality),
    preferredDate: r.preferred_date ? String(r.preferred_date) : "",
    skinOrGoal: r.skin_or_goal ? String(r.skin_or_goal) : "",
    notes: r.notes ? String(r.notes) : "",
    status: String(r.status),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  };
}

async function createAdvisoryRequest(data, userId = null) {
  const code = await generateUniqueCode(getPool(), "advisory_requests", "request_code", "CB-ASE");
  const now = nowVeStr();
  const modality = data.modality ? String(data.modality).trim() : "Online";
  const res = await query(
    `INSERT INTO public.advisory_requests (
       request_code, user_id, full_name, email, phone, advisory_type,
       modality, preferred_date, skin_or_goal, notes, status, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'RECIBIDA',$11,$12)
     RETURNING *`,
    [
      code,
      userId ? Number(userId) : null,
      String(data.fullName || "").trim(),
      normalizeEmail(data.email),
      String(data.phone || "").trim(),
      String(data.advisoryType || "").trim(),
      modality,
      String(data.preferredDate || ""),
      String(data.skinOrGoal || ""),
      String(data.notes || ""),
      now,
      now
    ]
  );
  return mapAdvisoryRow(res.rows[0]);
}

async function getUserAdvisories(userId) {
  const res = await query("SELECT * FROM public.advisory_requests WHERE user_id = $1 ORDER BY id DESC", [Number(userId)]);
  return res.rows.map(mapAdvisoryRow);
}

async function getAllAdvisories(statusFilter = null, searchTerm = null) {
  const where = [];
  const params = [];
  if (statusFilter && statusFilter !== "Todos" && statusFilter !== "all") {
    params.push(statusFilter);
    where.push(`status = $${params.length}`);
  }
  if (searchTerm && String(searchTerm).trim()) {
    params.push(`%${String(searchTerm).trim()}%`);
    const p = `$${params.length}`;
    where.push(`(request_code ILIKE ${p} OR full_name ILIKE ${p} OR email ILIKE ${p} OR phone ILIKE ${p} OR advisory_type ILIKE ${p})`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await query(`SELECT * FROM public.advisory_requests ${whereSql} ORDER BY id DESC`, params);
  return res.rows.map(mapAdvisoryRow);
}

async function updateAdvisoryStatus(id, newStatus) {
  const valid = ["RECIBIDA", "EN REVISIÓN", "AGENDADA", "COMPLETADA", "CANCELADA"];
  if (!valid.includes(newStatus)) throw new Error(`Estado de asesoría no válido: '${newStatus}'.`);
  const now = nowVeStr();
  const res = await query("UPDATE public.advisory_requests SET status = $1, updated_at = $2 WHERE id = $3", [newStatus, now, Number(id)]);
  return res.rowCount > 0;
}

/* =============================================================
   COLLABORATIONS & B2B
   ============================================================= */
function mapCollaborationRow(r) {
  return {
    id: Number(r.id),
    requestCode: String(r.request_code),
    userId: r.user_id !== null ? Number(r.user_id) : null,
    brandName: String(r.brand_name),
    contactName: String(r.contact_name),
    email: String(r.email),
    phone: r.phone ? String(r.phone) : "",
    service: String(r.service),
    budget: r.budget ? String(r.budget) : "",
    launchDate: r.launch_date ? String(r.launch_date) : "",
    notes: r.notes ? String(r.notes) : "",
    status: String(r.status),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  };
}

async function createCollaborationRequest(data, userId = null) {
  const code = await generateUniqueCode(getPool(), "collaboration_requests", "request_code", "CB-B2B");
  const now = nowVeStr();
  const res = await query(
    `INSERT INTO public.collaboration_requests (
       request_code, user_id, brand_name, contact_name, email, phone,
       service, budget, launch_date, notes, status, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'RECIBIDA',$11,$12)
     RETURNING *`,
    [
      code,
      userId ? Number(userId) : null,
      String(data.brandName || "").trim(),
      String(data.contactName || "").trim(),
      normalizeEmail(data.email),
      String(data.phone || ""),
      String(data.service || "").trim(),
      String(data.budget || ""),
      String(data.launchDate || ""),
      String(data.notes || ""),
      now,
      now
    ]
  );
  return mapCollaborationRow(res.rows[0]);
}

async function getUserCollaborations(userId) {
  const res = await query("SELECT * FROM public.collaboration_requests WHERE user_id = $1 ORDER BY id DESC", [Number(userId)]);
  return res.rows.map(mapCollaborationRow);
}

async function getAllCollaborations(statusFilter = null, searchTerm = null) {
  const where = [];
  const params = [];
  if (statusFilter && statusFilter !== "Todos" && statusFilter !== "all") {
    params.push(statusFilter);
    where.push(`status = $${params.length}`);
  }
  if (searchTerm && String(searchTerm).trim()) {
    params.push(`%${String(searchTerm).trim()}%`);
    const p = `$${params.length}`;
    where.push(`(request_code ILIKE ${p} OR brand_name ILIKE ${p} OR contact_name ILIKE ${p} OR email ILIKE ${p} OR service ILIKE ${p})`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const res = await query(`SELECT * FROM public.collaboration_requests ${whereSql} ORDER BY id DESC`, params);
  return res.rows.map(mapCollaborationRow);
}

async function updateCollaborationStatus(id, newStatus) {
  const valid = ["RECIBIDA", "EN REVISIÓN", "PROPUESTA ENVIADA", "APROBADA", "CERRADA"];
  if (!valid.includes(newStatus)) throw new Error(`Estado de campaña no válido: '${newStatus}'.`);
  const now = nowVeStr();
  const res = await query("UPDATE public.collaboration_requests SET status = $1, updated_at = $2 WHERE id = $3", [newStatus, now, Number(id)]);
  return res.rowCount > 0;
}

/* =============================================================
   ADMIN USERS DIRECTORY
   ============================================================= */
async function getAllUsers(searchTerm = null) {
  const params = [];
  let whereSql = "";
  if (searchTerm && String(searchTerm).trim()) {
    params.push(`%${String(searchTerm).trim()}%`);
    const p = `$${params.length}`;
    whereSql = `WHERE u.first_name ILIKE ${p} OR u.last_name ILIKE ${p} OR u.email ILIKE ${p} OR u.phone ILIKE ${p}`;
  }
  const res = await query(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.created_at, u.updated_at,
            (SELECT COUNT(*)::int FROM public.orders o WHERE o.user_id = u.id) AS orders_count,
            (SELECT COUNT(*)::int FROM public.course_enrollments e WHERE e.user_id = u.id) AS enrollments_count,
            (SELECT COUNT(*)::int FROM public.advisory_requests a WHERE a.user_id = u.id) AS advisories_count,
            (SELECT COUNT(*)::int FROM public.collaboration_requests c WHERE c.user_id = u.id) AS collaborations_count
     FROM public.users u
     ${whereSql}
     ORDER BY u.id DESC`,
    params
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    firstName: String(r.first_name),
    lastName: String(r.last_name),
    email: String(r.email),
    phone: String(r.phone),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    ordersCount: Number(r.orders_count || 0),
    enrollmentsCount: Number(r.enrollments_count || 0),
    advisoriesCount: Number(r.advisories_count || 0),
    collaborationsCount: Number(r.collaborations_count || 0)
  }));
}

module.exports = {
  getActiveBcvRate,
  setActiveBcvRate,
  createOrder,
  getOrderByNumber,
  getOrderById,
  getOrderPaymentProof,
  getOrders,
  getOrdersStats,
  updateOrderStatus,
  authenticateAdmin,
  validateAdminSession,
  revokeAdminSession,
  registerUser,
  authenticateUser,
  validateUserSession,
  revokeUserSession,
  updateUserProfile,
  changeUserPassword,
  createAdminPasswordResetCode,
  resetUserPasswordWithCode,
  getUserAddresses,
  createUserAddress,
  updateUserAddress,
  deleteUserAddress,
  getUserOrders,
  getUserOrderDetail,
  createCoursePreEnrollment,
  getUserEnrollments,
  getAllEnrollments,
  updateEnrollmentStatus,
  createAdvisoryRequest,
  getUserAdvisories,
  getAllAdvisories,
  updateAdvisoryStatus,
  createCollaborationRequest,
  getUserCollaborations,
  getAllCollaborations,
  updateCollaborationStatus,
  getAllUsers
};
