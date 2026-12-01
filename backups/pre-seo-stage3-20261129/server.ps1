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

$script:assetMetaCache = @{}

function Get-BytesETag([byte[]]$bytes) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hashBytes = $sha.ComputeHash($bytes)
  } finally {
    $sha.Dispose()
  }
  $hex = ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
  return '"' + $hex.Substring(0, 16) + '"'
}

function Get-FileAssetMeta([string]$filePath) {
  $fi = New-Object System.IO.FileInfo($filePath)
  $ticks = $fi.LastWriteTimeUtc.Ticks
  $len = $fi.Length

  if ($script:assetMetaCache.ContainsKey($filePath)) {
    $cached = $script:assetMetaCache[$filePath]
    if ($cached.Ticks -eq $ticks -and $cached.Length -eq $len) {
      return $cached
    }
  }

  $bytes = [System.IO.File]::ReadAllBytes($filePath)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hashBytes = $sha.ComputeHash($bytes)
  } finally {
    $sha.Dispose()
  }
  $hex = ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
  $shortHash = $hex.Substring(0, 8)
  $etag = '"' + $hex.Substring(0, 16) + '"'
  $version = $fi.LastWriteTimeUtc.ToString("yyyyMMdd", [System.Globalization.CultureInfo]::InvariantCulture) + "-" + $shortHash

  $utc = $fi.LastWriteTimeUtc
  $lastModUtc = New-Object System.DateTime($utc.Year, $utc.Month, $utc.Day, $utc.Hour, $utc.Minute, $utc.Second, [System.DateTimeKind]::Utc)
  $lastModHttp = $lastModUtc.ToString("R", [System.Globalization.CultureInfo]::InvariantCulture)

  $meta = @{
    Version          = $version
    ETag             = $etag
    LastModifiedUtc  = $lastModUtc
    LastModifiedHttp = $lastModHttp
    Ticks            = $ticks
    Length           = $len
  }
  $script:assetMetaCache[$filePath] = $meta
  return $meta
}

function Apply-AssetVersions([string]$htmlText, [string]$rootPath) {
  $state = @{ MaxLastModUtc = [System.DateTime]::MinValue }
  $pattern = '((?:href|src)=")((?:css|js)/[^"?]+\.(?:css|js))(?:\?v=[^"]*)?(")'
  $evaluator = [System.Text.RegularExpressions.MatchEvaluator]{
    param($m)
    $prefix = $m.Groups[1].Value
    $relAsset = $m.Groups[2].Value
    $suffix = $m.Groups[3].Value
    $assetFullPath = Join-Path $rootPath ($relAsset.Replace("/", [System.IO.Path]::DirectorySeparatorChar))
    if (Test-Path $assetFullPath -PathType Leaf) {
      $meta = Get-FileAssetMeta $assetFullPath
      if ($meta.LastModifiedUtc -gt $state.MaxLastModUtc) {
        $state.MaxLastModUtc = $meta.LastModifiedUtc
      }
      return ($prefix + $relAsset + "?v=" + $meta.Version + $suffix)
    }
    return $m.Value
  }
  $updatedHtml = [regex]::Replace($htmlText, $pattern, $evaluator)
  return @{
    Html               = $updatedHtml
    MaxAssetLastModUtc = $state.MaxLastModUtc
  }
}

function Test-ConditionalNotModified($request, [string]$etag, [System.DateTime]$lastModUtc) {
  $inm = $request.Headers["If-None-Match"]
  if (-not [string]::IsNullOrWhiteSpace($inm)) {
    $normEtag = $etag.Trim()
    if ($normEtag.StartsWith("W/")) { $normEtag = $normEtag.Substring(2).Trim() }
    $tokens = $inm -split ","
    foreach ($t in $tokens) {
      $tok = $t.Trim()
      if ($tok -eq "*") { return $true }
      if ($tok.StartsWith("W/")) { $tok = $tok.Substring(2).Trim() }
      if ($tok -eq $normEtag) { return $true }
    }
    return $false
  }

  $ims = $request.Headers["If-Modified-Since"]
  if (-not [string]::IsNullOrWhiteSpace($ims)) {
    $parsedIms = [System.DateTimeOffset]::MinValue
    if ([System.DateTimeOffset]::TryParse($ims, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsedIms)) {
      if ($lastModUtc -le $parsedIms.UtcDateTime) {
        return $true
      }
    }
  }
  return $false
}

function Send-StaticPayload($context, [byte[]]$bytes, [string]$contentType, [string]$ext, [bool]$isAdminPage, [string]$etag, [System.DateTime]$lastModUtc) {
  $method = $context.Request.HttpMethod.ToUpper()
  $isHead = ($method -eq "HEAD")
  $compressible = $ext -in @(".html", ".css", ".js", ".json", ".svg", ".xml", ".txt")

  if ($isAdminPage) {
    $context.Response.AddHeader("Cache-Control", "no-store, no-cache, must-revalidate, private")
    $context.Response.AddHeader("Pragma", "no-cache")
    $context.Response.AddHeader("X-Robots-Tag", "noindex, nofollow")
  } elseif ($ext -in @(".webp", ".jpg", ".jpeg", ".png", ".svg", ".ico", ".gif")) {
    $context.Response.AddHeader("Cache-Control", "public, max-age=2592000")
  } elseif ($ext -in @(".css", ".js")) {
    $context.Response.AddHeader("Cache-Control", "public, max-age=0, must-revalidate")
  } else {
    $context.Response.AddHeader("Cache-Control", "no-cache, must-revalidate")
  }

  if (-not $isAdminPage) {
    $context.Response.AddHeader("ETag", $etag)
    $context.Response.AddHeader("Last-Modified", $lastModUtc.ToString("R", [System.Globalization.CultureInfo]::InvariantCulture))
    if (Test-ConditionalNotModified $context.Request $etag $lastModUtc) {
      $context.Response.StatusCode = 304
      if ($compressible) {
        $context.Response.AddHeader("Vary", "Accept-Encoding")
      }
      $context.Response.Close()
      return
    }
  }

  $context.Response.StatusCode = 200
  $context.Response.ContentType = $contentType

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
  } elseif ($compressible) {
    $context.Response.AddHeader("Vary", "Accept-Encoding")
  }

  $context.Response.ContentLength64 = $payload.Length
  if (-not $isHead) {
    $context.Response.OutputStream.Write($payload, 0, $payload.Length)
    $context.Response.OutputStream.Close()
  } else {
    $context.Response.Close()
  }
}

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    try {
      $method = $context.Request.HttpMethod.ToUpper()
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
        if ($method -eq "HEAD") {
          $context.Response.ContentLength64 = 0
          $context.Response.Close()
        } else {
          $forbidden = [System.Text.Encoding]::UTF8.GetBytes("403 Forbidden")
          $context.Response.ContentLength64 = $forbidden.Length
          $context.Response.OutputStream.Write($forbidden, 0, $forbidden.Length)
          $context.Response.OutputStream.Close()
        }
        continue
      }

      if ($method -notin @("GET", "HEAD")) {
        $context.Response.StatusCode = 405
        $context.Response.AddHeader("Allow", "GET, HEAD")
        $notAllowed = [System.Text.Encoding]::UTF8.GetBytes("405 Method Not Allowed")
        $context.Response.ContentLength64 = $notAllowed.Length
        $context.Response.OutputStream.Write($notAllowed, 0, $notAllowed.Length)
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
        $fileMeta = Get-FileAssetMeta $filePath

        if (-not $isAdminPage -and $ext -eq ".html") {
          $htmlText = [System.IO.File]::ReadAllText($filePath, [System.Text.Encoding]::UTF8)
          $versioned = Apply-AssetVersions $htmlText $Root
          $bytes = [System.Text.Encoding]::UTF8.GetBytes($versioned.Html)
          $etag = Get-BytesETag $bytes
          $lastModUtc = if ($versioned.MaxAssetLastModUtc -gt $fileMeta.LastModifiedUtc) { $versioned.MaxAssetLastModUtc } else { $fileMeta.LastModifiedUtc }
        } else {
          $bytes = [System.IO.File]::ReadAllBytes($filePath)
          $etag = $fileMeta.ETag
          $lastModUtc = $fileMeta.LastModifiedUtc
        }

        Send-StaticPayload $context $bytes $contentType $ext $isAdminPage $etag $lastModUtc
      } else {
        $context.Response.StatusCode = 404
        if ($method -eq "HEAD") {
          $context.Response.ContentLength64 = 0
          $context.Response.Close()
        } else {
          $notFound = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
          $context.Response.ContentLength64 = $notFound.Length
          $context.Response.OutputStream.Write($notFound, 0, $notFound.Length)
          $context.Response.OutputStream.Close()
        }
      }
    } catch {
      try { $context.Response.Abort() } catch {}
    }
  }
} finally {
  $listener.Stop()
}