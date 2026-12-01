# backend/api.ps1 - REST API Router for Candy Blush & Roma's Beauty
$backendDir = $PSScriptRoot
if (-not $backendDir) { $backendDir = Join-Path $pwd.Path "backend" }
. (Join-Path $backendDir "db.ps1")
$apiUsersFile = Join-Path $backendDir "api_users.ps1"
if (Test-Path $apiUsersFile) {
    . $apiUsersFile
}

function Send-JsonResponse($context, $statusCode, $data) {
    try {
        $context.Response.StatusCode = $statusCode
        $context.Response.ContentType = "application/json; charset=utf-8"
        $context.Response.AddHeader("Access-Control-Allow-Origin", "*")
        $context.Response.AddHeader("Access-Control-Allow-Headers", "Content-Type, Authorization")
        $context.Response.AddHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        $context.Response.AddHeader("Cache-Control", "no-store, no-cache, must-revalidate, private")
        $context.Response.AddHeader("Pragma", "no-cache")
        
        $json = $data | ConvertTo-Json -Depth 10 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $acceptEnc = $context.Request.Headers["Accept-Encoding"]
        $payload = $bytes
        if ($bytes.Length -gt 512 -and $acceptEnc -and $acceptEnc -match "\bgzip\b") {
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
        $context.Response.OutputStream.Close()
    } catch {
        try { $context.Response.Abort() } catch {}
    }
}

function Get-RequestBodyJson($context) {
    try {
        $reader = New-Object System.IO.StreamReader($context.Request.InputStream, [System.Text.Encoding]::UTF8)
        $bodyText = $reader.ReadToEnd()
        $reader.Close()
        if ([string]::IsNullOrWhiteSpace($bodyText)) { return @{} }
        if ($bodyText.Length -lt 1800000) {
            return ($bodyText | ConvertFrom-Json)
        }
        Add-Type -AssemblyName System.Web.Extensions
        $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $serializer.MaxJsonLength = 20971520
        return $serializer.DeserializeObject($bodyText)
    } catch {
        return $null
    }
}

function Get-AdminTokenFromRequest($context) {
    $authHeader = $context.Request.Headers["Authorization"]
    if ($authHeader -and $authHeader -match "^Bearer\s+(.+)$") {
        return $matches[1].Trim()
    }
    # Also support query param or cookie
    if ($context.Request.QueryString["token"]) {
        return $context.Request.QueryString["token"].Trim()
    }
    return $null
}

function Handle-ApiRequest($context) {
    $req = $context.Request
    $method = $req.HttpMethod.ToUpper()
    $rawPath = $req.Url.LocalPath.ToLower()

    # Preflight CORS
    if ($method -eq "OPTIONS") {
        $context.Response.StatusCode = 204
        $context.Response.AddHeader("Access-Control-Allow-Origin", "*")
        $context.Response.AddHeader("Access-Control-Allow-Headers", "Content-Type, Authorization")
        $context.Response.AddHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        $context.Response.OutputStream.Close()
        return
    }

    try {
        # -------------------------------------------------------------
        # USER AUTH, ACCOUNT & CANDY BLUSH API (/api/auth/*, /api/account/*, etc.)
        # -------------------------------------------------------------
        if (Get-Command Handle-UserAndCandyApiRequest -ErrorAction SilentlyContinue) {
            if (Handle-UserAndCandyApiRequest $context $method $rawPath) { return }
        }

        # -------------------------------------------------------------
        # PUBLIC: POST /api/orders (Checkout from Candy Blush or Roma's Beauty)
        # -------------------------------------------------------------
        if ($method -eq "POST" -and $rawPath -eq "/api/orders") {
            $body = Get-RequestBodyJson $context
            if (-not $body) {
                Send-JsonResponse $context 400 @{ error = "Datos del pedido inválidos o vacíos." }
                return
            }

            if ([string]::IsNullOrWhiteSpace($body.customerName) -or [string]::IsNullOrWhiteSpace($body.customerPhone) -or [string]::IsNullOrWhiteSpace($body.customerEmail)) {
                Send-JsonResponse $context 400 @{ error = "Nombre, teléfono y correo electrónico son obligatorios." }
                return
            }

            if (-not $body.items -or $body.items.Count -eq 0) {
                Send-JsonResponse $context 400 @{ error = "El pedido debe contener al menos un producto." }
                return
            }

            $custSession = if (Get-Command Get-OptionalCustomerSession -ErrorAction SilentlyContinue) { Get-OptionalCustomerSession $context } else { $null }
            $custUserId = if ($custSession) { [int]$custSession.userId } else { $null }

            $orderResult = Create-Order $body $custUserId
            Send-JsonResponse $context 201 @{
                success = $true
                orderNumber = $orderResult.orderNumber
                order = $orderResult
                message = "Pedido registrado exitosamente en estado VERIFICACIÓN."
            }
            return
        }

        # -------------------------------------------------------------
        # PUBLIC: GET /api/orders/{orderNumber}
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -match "^/api/orders/([^/]+)$") {
            $orderNum = $matches[1].ToUpper()
            $order = Get-Order-ByNumber $orderNum
            if (-not $order) {
                Send-JsonResponse $context 404 @{ error = "Pedido no encontrado con el código $orderNum." }
                return
            }
            Send-JsonResponse $context 200 @{ success = $true; order = $order }
            return
        }

        # -------------------------------------------------------------
        # ADMIN AUTH: POST /api/admin/login
        # -------------------------------------------------------------
        if ($method -eq "POST" -and $rawPath -eq "/api/admin/login") {
            $body = Get-RequestBodyJson $context
            if (-not $body -or -not $body.email -or -not $body.password) {
                Send-JsonResponse $context 400 @{ error = "Debe ingresar correo y contraseña." }
                return
            }

            $authResult = Authenticate-Admin $body.email $body.password
            if (-not $authResult) {
                Send-JsonResponse $context 401 @{ error = "Correo o contraseña incorrectos." }
                return
            }

            Send-JsonResponse $context 200 @{
                success = $true
                token = $authResult.token
                email = $authResult.email
                expiresAt = $authResult.expiresAt
            }
            return
        }

        # -------------------------------------------------------------
        # ADMIN AUTH: POST /api/admin/logout
        # -------------------------------------------------------------
        if ($method -eq "POST" -and $rawPath -eq "/api/admin/logout") {
            $token = Get-AdminTokenFromRequest $context
            if ($token) { Revoke-Session $token }
            Send-JsonResponse $context 200 @{ success = $true; message = "Sesión cerrada correctamente." }
            return
        }

        # -------------------------------------------------------------
        # ADMIN AUTH: GET /api/admin/check-auth
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -eq "/api/admin/check-auth") {
            $token = Get-AdminTokenFromRequest $context
            $session = Validate-Session $token
            if (-not $session) {
                Send-JsonResponse $context 401 @{ error = "No autorizado o sesión expirada." }
                return
            }
            Send-JsonResponse $context 200 @{ success = $true; admin = $session }
            return
        }

        # -------------------------------------------------------------
        # PUBLIC: GET /api/bcv-rate (Active store BCV rate for frontend/cart/checkout)
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -eq "/api/bcv-rate") {
            $activeBcv = Get-ActiveBcvRate
            Send-JsonResponse $context 200 @{
                success = $true
                bcv     = $activeBcv
            }
            return
        }

        # =============================================================
        # PROTECTED ADMIN ENDPOINTS (Require valid session)
        # =============================================================
        $token = Get-AdminTokenFromRequest $context
        $session = Validate-Session $token
        if (-not $session) {
            Send-JsonResponse $context 401 @{ error = "Acceso no autorizado. Debe iniciar sesión en el panel." }
            return
        }

        # -------------------------------------------------------------
        # ADMIN: GET /api/admin/bcv (Active store rate)
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -eq "/api/admin/bcv") {
            $activeBcv = Get-ActiveBcvRate
            Send-JsonResponse $context 200 @{
                success = $true
                active  = $activeBcv
            }
            return
        }

        # -------------------------------------------------------------
        # ADMIN: GET /api/admin/bcv/official (Query live https://www.bcv.org.ve/)
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -eq "/api/admin/bcv/official") {
            $activeBcv = Get-ActiveBcvRate
            $official = Fetch-OfficialBcvRate
            if (-not $official.ok) {
                Send-JsonResponse $context 502 @{
                    success = $false
                    error   = $official.error
                    active  = $activeBcv
                }
                return
            }
            Send-JsonResponse $context 200 @{
                success  = $true
                active   = $activeBcv
                official = $official
            }
            return
        }

        # -------------------------------------------------------------
        # ADMIN: POST /api/admin/bcv/sync (1-click update to active store rate)
        # -------------------------------------------------------------
        if ($method -eq "POST" -and $rawPath -eq "/api/admin/bcv/sync") {
            $body = Get-RequestBodyJson $context
            $rateToApply = 0.0
            $rawToApply = ""
            $dateToApply = ""
            $dateIsoToApply = ""

            if ($body -and $body.rate -and -not $body.fetchLive) {
                [double]$candidate = 0
                if ([double]::TryParse([string]$body.rate, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$candidate) -and $candidate -gt 0) {
                    $rateToApply = $candidate
                    $rawToApply = [string]$body.rateRaw
                    $dateToApply = [string]$body.valueDate
                    $dateIsoToApply = [string]$body.valueDateIso
                }
            }

            if ($rateToApply -le 0) {
                $official = Fetch-OfficialBcvRate
                if (-not $official.ok) {
                    Send-JsonResponse $context 502 @{
                        success = $false
                        error   = $official.error
                    }
                    return
                }
                $rateToApply = [double]$official.rate
                $rawToApply = [string]$official.rateRaw
                $dateToApply = [string]$official.valueDate
                $dateIsoToApply = [string]$official.valueDateIso
            }

            $saved = Set-ActiveBcvRate $rateToApply $rawToApply $dateToApply $dateIsoToApply "bcv.org.ve" $session.email
            Send-JsonResponse $context 200 @{
                success = $true
                active  = $saved
                message = "Tasa BCV actualizada en la web principal, carrito y checkout."
            }
            return
        }

        # -------------------------------------------------------------
        # ADMIN: GET /api/admin/orders
        # Query params: store, status, q, from, to
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -eq "/api/admin/orders") {
            $qs = $req.QueryString
            $storeFilter = $qs["store"]
            $statusFilter = $qs["status"]
            $searchTerm = $qs["q"]
            $dateFrom = $qs["from"]
            $dateTo = $qs["to"]

            $ordersList = Get-Orders $storeFilter $statusFilter $searchTerm $dateFrom $dateTo
            $stats = Get-Orders-Stats

            Send-JsonResponse $context 200 @{
                success = $true
                orders = $ordersList
                stats = $stats
            }
            return
        }

        # -------------------------------------------------------------
        # ADMIN: GET /api/admin/orders/{id}
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -match "^/api/admin/orders/(\d+)$") {
            $orderId = [int]$matches[1]
            $orderDetail = Get-Order-ById $orderId
            if (-not $orderDetail) {
                Send-JsonResponse $context 404 @{ error = "Pedido no encontrado." }
                return
            }
            Send-JsonResponse $context 200 @{ success = $true; order = $orderDetail }
            return
        }

        # -------------------------------------------------------------
        # ADMIN: GET /api/admin/orders/{id}/payment-proof
        # -------------------------------------------------------------
        if ($method -eq "GET" -and $rawPath -match "^/api/admin/orders/(\d+)/payment-proof$") {
            $orderId = [int]$matches[1]
            $orderDetail = Get-Order-ById $orderId
            if (-not $orderDetail -or [string]::IsNullOrWhiteSpace($orderDetail.paymentProof)) {
                Send-JsonResponse $context 404 @{ error = "Este pedido no tiene comprobante de pago adjunto." }
                return
            }

            $fileName = [System.IO.Path]::GetFileName($orderDetail.paymentProof)
            $proofPath = Join-Path $receiptsDir $fileName
            if (-not (Test-Path $proofPath -PathType Leaf)) {
                Send-JsonResponse $context 404 @{ error = "Archivo de comprobante no encontrado en el servidor." }
                return
            }

            $ext = [System.IO.Path]::GetExtension($fileName).ToLower()
            $contentType = switch ($ext) {
                ".png"  { "image/png" }
                ".webp" { "image/webp" }
                ".gif"  { "image/gif" }
                default { "image/jpeg" }
            }

            $bytes = [System.IO.File]::ReadAllBytes($proofPath)
            $context.Response.StatusCode = 200
            $context.Response.ContentType = $contentType
            $context.Response.AddHeader("Access-Control-Allow-Origin", "*")
            $context.Response.AddHeader("Cache-Control", "private, max-age=300")
            $context.Response.ContentLength64 = $bytes.Length
            $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
            $context.Response.OutputStream.Close()
            return
        }

        # -------------------------------------------------------------
        # ADMIN: PUT /api/admin/orders/{id}/status
        # Body: { status: 'VERIFICACIÓN' | 'VERIFICADO' | 'ENVIADO' }
        # -------------------------------------------------------------
        if ($method -eq "PUT" -and $rawPath -match "^/api/admin/orders/(\d+)/status$") {
            $orderId = [int]$matches[1]
            $body = Get-RequestBodyJson $context
            if (-not $body -or -not $body.status) {
                Send-JsonResponse $context 400 @{ error = "Debe proporcionar el nuevo estado." }
                return
            }

            $newStatus = [string]$body.status.Trim()
            $valid = Update-OrderStatus $orderId $newStatus
            if (-not $valid) {
                Send-JsonResponse $context 404 @{ error = "Pedido no encontrado para actualizar." }
                return
            }

            $updatedOrder = Get-Order-ById $orderId
            $stats = Get-Orders-Stats

            Send-JsonResponse $context 200 @{
                success = $true
                order = $updatedOrder
                stats = $stats
                message = "Estado actualizado a $newStatus."
            }
            return
        }

        # -------------------------------------------------------------
        # EXTENDED ADMIN ENDPOINTS (Enrollments, Advisories, Collaborations, Users)
        # -------------------------------------------------------------
        if (Get-Command Handle-AdminExtendedApiRequest -ErrorAction SilentlyContinue) {
            if (Handle-AdminExtendedApiRequest $context $method $rawPath $session) { return }
        }

        # -------------------------------------------------------------
        # Fallback for undefined API route
        # -------------------------------------------------------------
        Send-JsonResponse $context 404 @{ error = "Ruta de API no encontrada: $method $rawPath" }

    } catch {
        Send-JsonResponse $context 500 @{
            error = "Error interno del servidor: $($_.Exception.Message)"
        }
    }
}
