param(
  [int]$Port = 4173,
  [string]$Root = $PSScriptRoot
)

if (-not $Root) { $Root = $pwd.Path }
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue

# Load API and SQLite Backend
$backendApi = Join-Path $Root "backend\api.ps1"
if (Test-Path $backendApi) {
    . $backendApi
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://localhost:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host "=========================================================="
Write-Host " Candy Blush & Roma's Beauty - E-commerce & Orders System"
Write-Host " URL Tienda Pública:       http://localhost:$Port/"
Write-Host " URL Panel Administrativo: http://localhost:$Port/admin"
Write-Host " Base de datos SQLite:     backend/data/candyblush_orders.db"
Write-Host " Credencial Administrador: candyblush66@gmail.com"
Write-Host "=========================================================="

$mimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".jpg"  = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".png"  = "image/png"
  ".svg"  = "image/svg+xml"
  ".ico"  = "image/x-icon"
  ".webp" = "image/webp"
}

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    try {
      $reqPath = $context.Request.Url.LocalPath

      # 1. API Routes (/api/*)
      if ($reqPath.ToLower().StartsWith("/api/")) {
        Handle-ApiRequest $context
        continue
      }

      # Block direct public access to backend files, DB, and payment receipts
      if ($reqPath.ToLower().StartsWith("/backend/")) {
        $context.Response.StatusCode = 403
        $forbidden = [System.Text.Encoding]::UTF8.GetBytes("403 Forbidden")
        $context.Response.OutputStream.Write($forbidden, 0, $forbidden.Length)
        $context.Response.OutputStream.Close()
        continue
      }

      # 2. Admin Route (/admin or /admin/)
      if ($reqPath.ToLower() -eq "/admin" -or $reqPath.ToLower() -eq "/admin/") {
        $reqPath = "/admin.html"
      }

      # 3. Default Root
      if ($reqPath -eq "/" -or [string]::IsNullOrWhiteSpace($reqPath)) {
        $reqPath = "/index.html"
      }

      $relPath = $reqPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
      $filePath = Join-Path $Root $relPath

      if (Test-Path $filePath -PathType Leaf) {
        $ext = [System.IO.Path]::GetExtension($filePath).ToLower()
        $contentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }
        $bytes = [System.IO.File]::ReadAllBytes($filePath)
        $context.Response.StatusCode = 200
        $context.Response.ContentType = $contentType
        $context.Response.ContentLength64 = $bytes.Length
        $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
      } else {
        $context.Response.StatusCode = 404
        $notFound = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
        $context.Response.OutputStream.Write($notFound, 0, $notFound.Length)
      }
      $context.Response.OutputStream.Close()
    } catch {
      try { $context.Response.Abort() } catch {}
    }
  }
} finally {
  $listener.Stop()
}
