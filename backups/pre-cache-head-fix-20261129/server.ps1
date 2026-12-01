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
  ".xml"  = "application/xml; charset=utf-8"
  ".txt"  = "text/plain; charset=utf-8"
  ".jpg"  = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".png"  = "image/png"
  ".svg"  = "image/svg+xml"
  ".ico"  = "image/x-icon"
  ".webp" = "image/webp"
}

function Send-StaticPayload($context, [byte[]]$bytes, [string]$contentType, [string]$ext, [bool]$isAdminPage) {
  $context.Response.StatusCode = 200
  $context.Response.ContentType = $contentType

  if ($isAdminPage) {
    $context.Response.AddHeader("Cache-Control", "no-store, no-cache, must-revalidate, private")
    $context.Response.AddHeader("Pragma", "no-cache")
    $context.Response.AddHeader("X-Robots-Tag", "noindex, nofollow")
  } elseif ($ext -in @(".webp", ".jpg", ".jpeg", ".png", ".svg", ".ico", ".gif")) {
    $context.Response.AddHeader("Cache-Control", "public, max-age=2592000")
  } elseif ($ext -in @(".css", ".js")) {
    $context.Response.AddHeader("Cache-Control", "public, max-age=604800")
  } else {
    $context.Response.AddHeader("Cache-Control", "no-cache, must-revalidate")
  }

  $compressible = $ext -in @(".html", ".css", ".js", ".json", ".svg", ".xml", ".txt")
  $acceptEnc = $context.Request.Headers["Accept-Encoding"]
  $payload = $bytes

  if ($compressible -and $bytes.Length -gt 512 -and $acceptEnc -and $acceptEnc -match "\bgzip\b") {
    $ms = New-Object System.IO.MemoryStream
    $gzip = New-Object System.IO.Compression.GzipStream($ms, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    $gzip.Write($bytes, 0, $bytes.Length)
    $gzip.Close()
    $gzip.Dispose()
    $payload = $ms.ToArray()
    $ms.Dispose()
    $context.Response.AddHeader("Content-Encoding", "gzip")
    $context.Response.AddHeader("Vary", "Accept-Encoding")
  }

  $context.Response.ContentLength64 = $payload.Length
  $context.Response.OutputStream.Write($payload, 0, $payload.Length)
}

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    try {
      $reqPath = $context.Request.Url.LocalPath
      $lowerPath = $reqPath.ToLower()

      # 1. API Routes (/api/*)
      if ($lowerPath.StartsWith("/api/")) {
        Handle-ApiRequest $context
        continue
      }

      # Block direct public access to backend files, DB, receipts, backups, private_docs, and internal docs
      if ($lowerPath.StartsWith("/backend/") -or
          $lowerPath.StartsWith("/private_docs/") -or
          $lowerPath.StartsWith("/backups/") -or
          $lowerPath -match "\.(docx|doc|pdf|ps1|db|md)$" -or
          $lowerPath -eq "/kits_medicube_text.txt") {
        $context.Response.StatusCode = 403
        $forbidden = [System.Text.Encoding]::UTF8.GetBytes("403 Forbidden")
        $context.Response.OutputStream.Write($forbidden, 0, $forbidden.Length)
        $context.Response.OutputStream.Close()
        continue
      }

      # 2. Admin Route (/admin or /admin/)
      $isAdminPage = $false
      if ($lowerPath -eq "/admin" -or $lowerPath -eq "/admin/" -or $lowerPath -eq "/admin.html") {
        $reqPath = "/admin.html"
        $isAdminPage = $true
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
        Send-StaticPayload $context $bytes $contentType $ext $isAdminPage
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
