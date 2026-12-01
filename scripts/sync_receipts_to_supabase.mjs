/**
 * Script auxiliar de un solo uso para subir los comprobantes de pago locales
 * (backend/data/receipts/*) a la tabla public.order_payment_proofs en Supabase.
 * Uso: DATABASE_URL="postgres://..." node scripts/sync_receipts_to_supabase.mjs
 */
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

async function main() {
  const connStr = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connStr) {
    console.error("Falta DATABASE_URL en las variables de entorno.");
    process.exit(1);
  }

  const receiptsDir = path.join(__dirname, "..", "backend", "data", "receipts");
  if (!fs.existsSync(receiptsDir)) {
    console.log("No existe carpeta de comprobantes locales.");
    return;
  }

  let cleanConn = connStr;
  try {
    const u = new URL(connStr);
    u.searchParams.delete("sslmode");
    cleanConn = u.toString();
  } catch {}

  const pool = new Pool({ connectionString: cleanConn, ssl: { rejectUnauthorized: false } });
  const files = fs.readdirSync(receiptsDir).filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f));

  for (const fileName of files) {
    const fullPath = path.join(receiptsDir, fileName);
    const dataBase64 = fs.readFileSync(fullPath).toString("base64");
    const ext = path.extname(fileName).toLowerCase();
    const contentType =
      ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/jpeg";
    const orderNumber = path.basename(fileName, ext);
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");

    await pool.query(
      `INSERT INTO public.order_payment_proofs (file_name, order_number, content_type, data_base64, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (file_name) DO UPDATE SET content_type = EXCLUDED.content_type, data_base64 = EXCLUDED.data_base64`,
      [fileName, orderNumber, contentType, dataBase64, now]
    );
    console.log(`Sincronizado: ${fileName}`);
  }

  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
