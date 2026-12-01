const https = require("https");

function formatNowYmdHms() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function fetchHtml(url, rejectUnauthorized = true, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        timeout: 15000,
        rejectUnauthorized,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Accept": "text/html,application/xhtml+xml"
        }
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          const nextUrl = new URL(res.headers.location, url).toString();
          res.resume();
          fetchHtml(nextUrl, rejectUnauthorized, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`BCV respondió HTTP ${res.statusCode}`));
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve(body));
      }
    );
    req.on("timeout", () => req.destroy(new Error("Tiempo de espera agotado al consultar bcv.org.ve.")));
    req.on("error", reject);
  });
}

async function fetchOfficialBcvRate() {
  const url = "https://www.bcv.org.ve/";
  let html = "";
  try {
    html = await fetchHtml(url, true);
  } catch (err) {
    const tlsCodes = new Set(["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]);
    if (tlsCodes.has(err?.code)) {
      try {
        html = await fetchHtml(url, false);
      } catch (retryErr) {
        return { ok: false, error: `Error conectando con bcv.org.ve: ${retryErr.message}` };
      }
    } else {
      return { ok: false, error: `Error conectando con bcv.org.ve: ${err.message}` };
    }
  }

  if (!html || !html.trim()) {
    return { ok: false, error: "El portal del BCV devolvió una respuesta vacía." };
  }

  const usdMatch = html.match(/id="dolar"[\s\S]{0,900}?<strong[^>]*>\s*([0-9.,]+)\s*<\/strong>/i);
  if (!usdMatch) {
    return { ok: false, error: "No se encontró el bloque oficial del dólar (USD) en bcv.org.ve." };
  }

  const rawStr = usdMatch[1].trim();
  const normStr = rawStr.includes(",") ? rawStr.replace(/\./g, "").replace(",", ".") : rawStr;
  const parsedVal = Number.parseFloat(normStr);
  if (!Number.isFinite(parsedVal) || parsedVal <= 0) {
    return { ok: false, error: `No se pudo interpretar el valor numérico del USD (${rawStr}).` };
  }

  const rate = Math.round(parsedVal * 10000) / 10000;

  let valueDate = "";
  let valueDateIso = "";
  const dateMatch = html.match(/Fecha\s*Valor:\s*<span[^>]*content="([^"]+)"[^>]*>([^<]+)</i);
  if (dateMatch) {
    valueDateIso = dateMatch[1].trim();
    valueDate = dateMatch[2].replace(/\s+/g, " ").trim();
  } else {
    const fallbackMatch = html.match(/class="date-display-single"[^>]*>([^<]+)</i);
    if (fallbackMatch) {
      valueDate = fallbackMatch[1].replace(/\s+/g, " ").trim();
    }
  }

  return {
    ok: true,
    rate,
    rateRaw: rawStr,
    rateDisplay2: rate.toFixed(2),
    valueDate,
    valueDateIso,
    sourceUrl: url,
    fetchedAt: formatNowYmdHms()
  };
}

module.exports = { fetchOfficialBcvRate };
