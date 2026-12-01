# backend/api_users.ps1 - REST API Endpoints for Centralized Users, Account & Candy Blush

function Get-OptionalCustomerSession($context) {
    $token = Get-AdminTokenFromRequest $context
    if (-not $token) { return $null }
    return (Validate-UserSession $token)
}

function Handle-UserAndCandyApiRequest($context, $method, $rawPath) {
    $req = $context.Request

    # -------------------------------------------------------------
    # PUBLIC AUTH: POST /api/auth/register
    # -------------------------------------------------------------
    if ($method -eq "POST" -and $rawPath -eq "/api/auth/register") {
        $body = Get-RequestBodyJson $context
        if (-not $body) {
            Send-JsonResponse $context 400 @{ error = "Datos de registro inválidos." }
            return $true
        }

        $firstName = ([string]$body.firstName).Trim()
        $lastName  = ([string]$body.lastName).Trim()
        $email     = ([string]$body.email).Trim()
        $phone     = ([string]$body.phone).Trim()
        $password  = [string]$body.password
        $confirm   = [string]$body.confirmPassword

        if ([string]::IsNullOrWhiteSpace($firstName) -or [string]::IsNullOrWhiteSpace($lastName) -or
            [string]::IsNullOrWhiteSpace($email) -or [string]::IsNullOrWhiteSpace($phone) -or
            [string]::IsNullOrWhiteSpace($password)) {
            Send-JsonResponse $context 400 @{ error = "Todos los campos son obligatorios: nombre, apellido, correo, teléfono y contraseña." }
            return $true
        }

        if ($email -notmatch "^[^@\s]+@[^@\s]+\.[^@\s]+$") {
            Send-JsonResponse $context 400 @{ error = "Ingresa un correo electrónico válido." }
            return $true
        }

        if ($password.Length -lt 8) {
            Send-JsonResponse $context 400 @{ error = "La contraseña debe tener al menos 8 caracteres." }
            return $true
        }

        if ($password -ne $confirm) {
            Send-JsonResponse $context 400 @{ error = "Las contraseñas no coinciden." }
            return $true
        }

        try {
            $res = Register-User $firstName $lastName $email $phone $password
            Send-JsonResponse $context 201 @{
                success = $true
                token = $res.token
                expiresAt = $res.expiresAt
                user = $res.user
                message = "Cuenta creada exitosamente."
            }
        } catch {
            if ($_.Exception.Message -eq "DUPLICATE_EMAIL") {
                Send-JsonResponse $context 409 @{ error = "Ya existe una cuenta registrada con este correo electrónico." }
            } else {
                Send-JsonResponse $context 500 @{ error = "No se pudo completar el registro: $($_.Exception.Message)" }
            }
        }
        return $true
    }

    # -------------------------------------------------------------
    # PUBLIC AUTH: POST /api/auth/login
    # -------------------------------------------------------------
    if ($method -eq "POST" -and $rawPath -eq "/api/auth/login") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.email) -or [string]::IsNullOrWhiteSpace($body.password)) {
            Send-JsonResponse $context 400 @{ error = "Ingresa tu correo electrónico y contraseña." }
            return $true
        }

        $auth = Authenticate-User $body.email $body.password
        if (-not $auth) {
            Send-JsonResponse $context 401 @{ error = "Correo electrónico o contraseña incorrectos." }
            return $true
        }

        Send-JsonResponse $context 200 @{
            success = $true
            token = $auth.token
            expiresAt = $auth.expiresAt
            user = $auth.user
        }
        return $true
    }

    # -------------------------------------------------------------
    # PUBLIC AUTH: POST /api/auth/logout
    # -------------------------------------------------------------
    if ($method -eq "POST" -and $rawPath -eq "/api/auth/logout") {
        $token = Get-AdminTokenFromRequest $context
        if ($token) { Revoke-UserSession $token }
        Send-JsonResponse $context 200 @{ success = $true; message = "Sesión cerrada correctamente." }
        return $true
    }

    # -------------------------------------------------------------
    # CUSTOMER AUTH CHECK: GET /api/auth/me
    # -------------------------------------------------------------
    if ($method -eq "GET" -and $rawPath -eq "/api/auth/me") {
        $session = Get-OptionalCustomerSession $context
        if (-not $session) {
            Send-JsonResponse $context 401 @{ error = "Sesión no iniciada o expirada." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; user = $session.user }
        return $true
    }

    # -------------------------------------------------------------
    # PUBLIC AUTH RECOVERY: POST /api/auth/reset-password
    # -------------------------------------------------------------
    if ($method -eq "POST" -and $rawPath -eq "/api/auth/reset-password") {
        $body = Get-RequestBodyJson $context
        if (-not $body) {
            Send-JsonResponse $context 400 @{ error = "Datos inválidos." }
            return $true
        }

        $email = ([string]$body.email).Trim()
        $code  = ([string]$body.code).Trim()
        $newPw = [string]$body.newPassword
        $conf  = [string]$body.confirmPassword

        if ([string]::IsNullOrWhiteSpace($email) -or [string]::IsNullOrWhiteSpace($code) -or [string]::IsNullOrWhiteSpace($newPw)) {
            Send-JsonResponse $context 400 @{ error = "Debes ingresar correo, código temporal y nueva contraseña." }
            return $true
        }
        if ($newPw.Length -lt 8) {
            Send-JsonResponse $context 400 @{ error = "La nueva contraseña debe tener al menos 8 caracteres." }
            return $true
        }
        if ($newPw -ne $conf) {
            Send-JsonResponse $context 400 @{ error = "La confirmación de contraseña no coincide." }
            return $true
        }

        try {
            Reset-UserPasswordWithCode $email $code $newPw | Out-Null
            Send-JsonResponse $context 200 @{
                success = $true
                message = "Contraseña restablecida correctamente. Ya puedes iniciar sesión."
            }
        } catch {
            if ($_.Exception.Message -eq "INVALID_RESET_CODE") {
                Send-JsonResponse $context 400 @{ error = "El código temporal es inválido, ya fue utilizado o expiró." }
            } else {
                Send-JsonResponse $context 500 @{ error = "Error al restablecer la contraseña: $($_.Exception.Message)" }
            }
        }
        return $true
    }

    # -------------------------------------------------------------
    # CANDY BLUSH ADVISORIES: POST /api/advisories (Auth or Guest)
    # -------------------------------------------------------------
    if ($method -eq "POST" -and $rawPath -eq "/api/advisories") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.fullName) -or
            [string]::IsNullOrWhiteSpace($body.email) -or [string]::IsNullOrWhiteSpace($body.phone) -or
            [string]::IsNullOrWhiteSpace($body.advisoryType)) {
            Send-JsonResponse $context 400 @{ error = "Nombre completo, correo, teléfono y tipo de asesoría son obligatorios." }
            return $true
        }

        $session = Get-OptionalCustomerSession $context
        $userId = if ($session) { $session.userId } else { $null }
        $adv = Create-AdvisoryRequest $body $userId
        Send-JsonResponse $context 201 @{
            success = $true
            advisory = $adv
            message = "Solicitud de asesoría registrada exitosamente."
        }
        return $true
    }

    # -------------------------------------------------------------
    # CANDY BLUSH COLLABORATIONS: POST /api/collaborations (Auth or Guest)
    # -------------------------------------------------------------
    if ($method -eq "POST" -and $rawPath -eq "/api/collaborations") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.brandName) -or
            [string]::IsNullOrWhiteSpace($body.contactName) -or [string]::IsNullOrWhiteSpace($body.email) -or
            [string]::IsNullOrWhiteSpace($body.service)) {
            Send-JsonResponse $context 400 @{ error = "Marca, nombre de contacto, correo y servicio son obligatorios." }
            return $true
        }

        $session = Get-OptionalCustomerSession $context
        $userId = if ($session) { $session.userId } else { $null }
        $collab = Create-CollaborationRequest $body $userId
        Send-JsonResponse $context 201 @{
            success = $true
            collaboration = $collab
            message = "Solicitud de campaña y colaboración registrada exitosamente."
        }
        return $true
    }

    # -------------------------------------------------------------
    # PROTECTED CUSTOMER ROUTES (/api/account/* and /api/enrollments)
    # -------------------------------------------------------------
    $isCustomerProtected = $rawPath.StartsWith("/api/account/") -or ($rawPath -eq "/api/account") -or ($rawPath -eq "/api/enrollments")
    if (-not $isCustomerProtected) {
        return $false
    }

    $userSession = Get-OptionalCustomerSession $context
    if (-not $userSession) {
        Send-JsonResponse $context 401 @{ error = "Debes iniciar sesión con tu cuenta de cliente para continuar." }
        return $true
    }
    $uid = [int]$userSession.userId

    # PUT /api/account/profile
    if ($method -eq "PUT" -and $rawPath -eq "/api/account/profile") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.firstName) -or
            [string]::IsNullOrWhiteSpace($body.lastName) -or [string]::IsNullOrWhiteSpace($body.phone)) {
            Send-JsonResponse $context 400 @{ error = "Nombre, apellido y teléfono son obligatorios." }
            return $true
        }
        $updatedUser = Update-UserProfile $uid $body.firstName $body.lastName $body.phone
        Send-JsonResponse $context 200 @{
            success = $true
            user = $updatedUser
            message = "Datos personales actualizados."
        }
        return $true
    }

    # PUT /api/account/password
    if ($method -eq "PUT" -and $rawPath -eq "/api/account/password") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.currentPassword) -or [string]::IsNullOrWhiteSpace($body.newPassword)) {
            Send-JsonResponse $context 400 @{ error = "Debes ingresar tu contraseña actual y la nueva contraseña." }
            return $true
        }
        $newPw = [string]$body.newPassword
        if ($newPw.Length -lt 8) {
            Send-JsonResponse $context 400 @{ error = "La nueva contraseña debe tener al menos 8 caracteres." }
            return $true
        }
        if ($newPw -ne [string]$body.confirmPassword) {
            Send-JsonResponse $context 400 @{ error = "Las contraseñas nuevas no coinciden." }
            return $true
        }

        try {
            Change-UserPassword $uid ([string]$body.currentPassword) $newPw | Out-Null
            Send-JsonResponse $context 200 @{ success = $true; message = "Contraseña actualizada correctamente." }
        } catch {
            if ($_.Exception.Message -eq "INVALID_CURRENT_PASSWORD") {
                Send-JsonResponse $context 400 @{ error = "La contraseña actual es incorrecta." }
            } else {
                Send-JsonResponse $context 500 @{ error = "Error al actualizar contraseña: $($_.Exception.Message)" }
            }
        }
        return $true
    }

    # GET /api/account/addresses
    if ($method -eq "GET" -and $rawPath -eq "/api/account/addresses") {
        $addrs = Get-UserAddresses $uid
        Send-JsonResponse $context 200 @{ success = $true; addresses = $addrs }
        return $true
    }

    # POST /api/account/addresses
    if ($method -eq "POST" -and $rawPath -eq "/api/account/addresses") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.label)) {
            Send-JsonResponse $context 400 @{ error = "La etiqueta de la dirección (ej. Casa, Oficina) es obligatoria." }
            return $true
        }
        $created = Create-UserAddress $uid $body
        Send-JsonResponse $context 201 @{ success = $true; address = $created; message = "Dirección guardada." }
        return $true
    }

    # PUT /api/account/addresses/{id}
    if ($method -eq "PUT" -and $rawPath -match "^/api/account/addresses/(\d+)$") {
        $addrId = [int]$matches[1]
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.label)) {
            Send-JsonResponse $context 400 @{ error = "La etiqueta de la dirección es obligatoria." }
            return $true
        }
        $upd = Update-UserAddress $uid $addrId $body
        if (-not $upd) {
            Send-JsonResponse $context 404 @{ error = "Dirección no encontrada." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; address = $upd; message = "Dirección actualizada." }
        return $true
    }

    # DELETE /api/account/addresses/{id}
    if ($method -eq "DELETE" -and $rawPath -match "^/api/account/addresses/(\d+)$") {
        $addrId = [int]$matches[1]
        $deleted = Delete-UserAddress $uid $addrId
        if (-not $deleted) {
            Send-JsonResponse $context 404 @{ error = "Dirección no encontrada." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; message = "Dirección eliminada." }
        return $true
    }

    # GET /api/account/orders
    if ($method -eq "GET" -and $rawPath -eq "/api/account/orders") {
        $orders = Get-UserOrders $uid
        Send-JsonResponse $context 200 @{ success = $true; orders = $orders }
        return $true
    }

    # GET /api/account/orders/{id}
    if ($method -eq "GET" -and $rawPath -match "^/api/account/orders/(\d+)$") {
        $ordId = [int]$matches[1]
        $ord = Get-UserOrderDetail $uid $ordId
        if (-not $ord) {
            Send-JsonResponse $context 404 @{ error = "Pedido no encontrado en tu cuenta." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; order = $ord }
        return $true
    }

    # GET /api/account/enrollments
    if ($method -eq "GET" -and $rawPath -eq "/api/account/enrollments") {
        $enrolls = Get-UserEnrollments $uid
        Send-JsonResponse $context 200 @{ success = $true; enrollments = $enrolls }
        return $true
    }

    # POST /api/enrollments (Pre-enrollment with pending payment)
    if ($method -eq "POST" -and $rawPath -eq "/api/enrollments") {
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.courseId) -or [string]::IsNullOrWhiteSpace($body.courseName)) {
            Send-JsonResponse $context 400 @{ error = "Debes seleccionar un curso válido." }
            return $true
        }
        try {
            $created = Create-CoursePreEnrollment $uid $body
            Send-JsonResponse $context 201 @{
                success = $true
                enrollment = $created
                message = "Preinscripción registrada con pago pendiente."
            }
        } catch {
            if ($_.Exception.Message -eq "DUPLICATE_ENROLLMENT") {
                Send-JsonResponse $context 409 @{ error = "Ya tienes una inscripción activa o pendiente registrada para este curso." }
            } else {
                Send-JsonResponse $context 500 @{ error = "No se pudo registrar la inscripción: $($_.Exception.Message)" }
            }
        }
        return $true
    }

    # GET /api/account/advisories
    if ($method -eq "GET" -and $rawPath -eq "/api/account/advisories") {
        $advs = Get-UserAdvisories $uid
        Send-JsonResponse $context 200 @{ success = $true; advisories = $advs }
        return $true
    }

    # GET /api/account/collaborations
    if ($method -eq "GET" -and $rawPath -eq "/api/account/collaborations") {
        $collabs = Get-UserCollaborations $uid
        Send-JsonResponse $context 200 @{ success = $true; collaborations = $collabs }
        return $true
    }

    return $false
}

function Handle-AdminExtendedApiRequest($context, $method, $rawPath, $session) {
    $qs = $context.Request.QueryString

    # GET /api/admin/enrollments
    if ($method -eq "GET" -and $rawPath -eq "/api/admin/enrollments") {
        $list = Get-AllEnrollments $qs["status"] $qs["payment"] $qs["q"]
        Send-JsonResponse $context 200 @{ success = $true; enrollments = $list }
        return $true
    }

    # PUT /api/admin/enrollments/{id}/status
    if ($method -eq "PUT" -and $rawPath -match "^/api/admin/enrollments/(\d+)/status$") {
        $eid = [int]$matches[1]
        $body = Get-RequestBodyJson $context
        if (-not $body -or (-not $body.paymentStatus -and -not $body.enrollmentStatus)) {
            Send-JsonResponse $context 400 @{ error = "Debes indicar el estado de pago o inscripción." }
            return $true
        }
        $ok = Update-EnrollmentStatus $eid ([string]$body.paymentStatus).Trim() ([string]$body.enrollmentStatus).Trim()
        if (-not $ok) {
            Send-JsonResponse $context 404 @{ error = "Inscripción no encontrada." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; message = "Inscripción actualizada." }
        return $true
    }

    # GET /api/admin/advisories
    if ($method -eq "GET" -and $rawPath -eq "/api/admin/advisories") {
        $list = Get-AllAdvisories $qs["status"] $qs["q"]
        Send-JsonResponse $context 200 @{ success = $true; advisories = $list }
        return $true
    }

    # PUT /api/admin/advisories/{id}/status
    if ($method -eq "PUT" -and $rawPath -match "^/api/admin/advisories/(\d+)/status$") {
        $aid = [int]$matches[1]
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.status)) {
            Send-JsonResponse $context 400 @{ error = "Debes proporcionar el nuevo estado." }
            return $true
        }
        $ok = Update-AdvisoryStatus $aid ([string]$body.status).Trim()
        if (-not $ok) {
            Send-JsonResponse $context 404 @{ error = "Solicitud de asesoría no encontrada." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; message = "Asesoría actualizada." }
        return $true
    }

    # GET /api/admin/collaborations
    if ($method -eq "GET" -and $rawPath -eq "/api/admin/collaborations") {
        $list = Get-AllCollaborations $qs["status"] $qs["q"]
        Send-JsonResponse $context 200 @{ success = $true; collaborations = $list }
        return $true
    }

    # PUT /api/admin/collaborations/{id}/status
    if ($method -eq "PUT" -and $rawPath -match "^/api/admin/collaborations/(\d+)/status$") {
        $cid = [int]$matches[1]
        $body = Get-RequestBodyJson $context
        if (-not $body -or [string]::IsNullOrWhiteSpace($body.status)) {
            Send-JsonResponse $context 400 @{ error = "Debes proporcionar el nuevo estado." }
            return $true
        }
        $ok = Update-CollaborationStatus $cid ([string]$body.status).Trim()
        if (-not $ok) {
            Send-JsonResponse $context 404 @{ error = "Solicitud de campaña no encontrada." }
            return $true
        }
        Send-JsonResponse $context 200 @{ success = $true; message = "Campaña B2B actualizada." }
        return $true
    }

    # GET /api/admin/users
    if ($method -eq "GET" -and $rawPath -eq "/api/admin/users") {
        $list = Get-AllUsers $qs["q"]
        Send-JsonResponse $context 200 @{ success = $true; users = $list }
        return $true
    }

    # POST /api/admin/users/{id}/reset-code
    if ($method -eq "POST" -and $rawPath -match "^/api/admin/users/(\d+)/reset-code$") {
        $uid = [int]$matches[1]
        $res = Create-AdminPasswordResetCode $uid
        if (-not $res) {
            Send-JsonResponse $context 404 @{ error = "Cliente no encontrado." }
            return $true
        }
        Send-JsonResponse $context 200 @{
            success = $true
            reset = $res
            message = "Código temporal generado (válido por 30 minutos y un solo uso)."
        }
        return $true
    }

    return $false
}
