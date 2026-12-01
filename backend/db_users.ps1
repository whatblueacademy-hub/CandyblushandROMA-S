# backend/db_users.ps1 - User Auth, Account, Enrollments, Advisories & Collaborations (SQLite)

function Normalize-Email($email) {
    if (-not $email) { return "" }
    return ([string]$email).Trim().ToLowerInvariant()
}

function Generate-UniqueCode($conn, $trans, $table, $column, $prefix) {
    $datePart = (Get-Date).ToString("yyyyMMdd")
    for ($attempt = 0; $attempt -lt 25; $attempt++) {
        $randPart = (Get-Random -Minimum 1000 -Maximum 9999)
        $code = "$prefix-$datePart-$randPart"
        $cmd = $conn.CreateCommand()
        if ($trans) { $cmd.Transaction = $trans }
        $cmd.CommandText = "SELECT COUNT(*) FROM $table WHERE $column = @code"
        $cmd.Parameters.AddWithValue("@code", $code) | Out-Null
        $count = [int]$cmd.ExecuteScalar()
        $cmd.Dispose()
        if ($count -eq 0) { return $code }
    }
    throw "No se pudo generar un código único para $table."
}

function Initialize-UserDatabase($conn) {
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = @"
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    phone TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    code_salt TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_addresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    delivery_method TEXT NOT NULL DEFAULT 'nacional',
    courier TEXT,
    state TEXT,
    city TEXT,
    agency TEXT,
    zone TEXT,
    address TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS course_enrollments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    enrollment_code TEXT UNIQUE NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT NOT NULL,
    course_name TEXT NOT NULL,
    course_sku TEXT,
    price_usd REAL NOT NULL DEFAULT 0,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    payment_status TEXT NOT NULL DEFAULT 'PENDIENTE',
    enrollment_status TEXT NOT NULL DEFAULT 'PREINSCRITO',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS advisory_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_code TEXT UNIQUE NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    advisory_type TEXT NOT NULL,
    modality TEXT NOT NULL DEFAULT 'Online',
    preferred_date TEXT,
    skin_or_goal TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'RECIBIDA',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collaboration_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_code TEXT UNIQUE NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    brand_name TEXT NOT NULL,
    contact_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    service TEXT NOT NULL,
    budget TEXT,
    launch_date TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'RECIBIDA',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_user_addresses_user ON user_addresses(user_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_user ON course_enrollments(user_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_order ON course_enrollments(order_id);
CREATE INDEX IF NOT EXISTS idx_advisories_user ON advisory_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_collaborations_user ON collaboration_requests(user_id);
"@
    $cmd.ExecuteNonQuery() | Out-Null
    $cmd.Dispose()

    # Safe reversible migration on orders: add user_id column if missing
    $migCmd = $conn.CreateCommand()
    $migCmd.CommandText = "PRAGMA table_info(orders);"
    $migReader = $migCmd.ExecuteReader()
    $hasUserIdCol = $false
    while ($migReader.Read()) {
        if ([string]$migReader["name"] -eq "user_id") {
            $hasUserIdCol = $true
            break
        }
    }
    $migReader.Close()
    $migCmd.Dispose()

    if (-not $hasUserIdCol) {
        $alterCmd = $conn.CreateCommand()
        $alterCmd.CommandText = "ALTER TABLE orders ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;"
        $alterCmd.ExecuteNonQuery() | Out-Null
        $alterCmd.Dispose()
        Write-Host "[DB] Migrated orders table: added user_id column"
    }

    $idxCmd = $conn.CreateCommand()
    $idxCmd.CommandText = "CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);"
    $idxCmd.ExecuteNonQuery() | Out-Null
    $idxCmd.Dispose()
}

function New-UserSessionToken($conn, $userId) {
    $tokenBytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($tokenBytes)
    $token = [System.BitConverter]::ToString($tokenBytes).Replace("-", "").ToLower()

    $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $expires = (Get-Date).AddDays(7).ToString("yyyy-MM-dd HH:mm:ss")

    $sessCmd = $conn.CreateCommand()
    $sessCmd.CommandText = "INSERT INTO user_sessions (token, user_id, created_at, expires_at) VALUES (@token, @uid, @created, @expires)"
    $sessCmd.Parameters.AddWithValue("@token", $token) | Out-Null
    $sessCmd.Parameters.AddWithValue("@uid", $userId) | Out-Null
    $sessCmd.Parameters.AddWithValue("@created", $now) | Out-Null
    $sessCmd.Parameters.AddWithValue("@expires", $expires) | Out-Null
    $sessCmd.ExecuteNonQuery() | Out-Null
    $sessCmd.Dispose()

    return @{
        token = $token
        expiresAt = $expires
    }
}

function Register-User($firstName, $lastName, $email, $phone, $password) {
    $normEmail = Normalize-Email $email
    $fName = ([string]$firstName).Trim()
    $lName = ([string]$lastName).Trim()
    $phoneClean = ([string]$phone).Trim()

    $conn = Get-DbConnection
    try {
        $chkCmd = $conn.CreateCommand()
        $chkCmd.CommandText = "SELECT COUNT(*) FROM users WHERE LOWER(email) = @email"
        $chkCmd.Parameters.AddWithValue("@email", $normEmail) | Out-Null
        $exists = [int]$chkCmd.ExecuteScalar()
        $chkCmd.Dispose()

        if ($exists -gt 0) {
            throw "DUPLICATE_EMAIL"
        }

        $h = Hash-Password $password
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")

        $insCmd = $conn.CreateCommand()
        $insCmd.CommandText = @"
INSERT INTO users (first_name, last_name, email, phone, password_hash, salt, created_at, updated_at)
VALUES (@fn, @ln, @email, @phone, @hash, @salt, @created, @updated);
SELECT last_insert_rowid();
"@
        $insCmd.Parameters.AddWithValue("@fn", $fName) | Out-Null
        $insCmd.Parameters.AddWithValue("@ln", $lName) | Out-Null
        $insCmd.Parameters.AddWithValue("@email", $normEmail) | Out-Null
        $insCmd.Parameters.AddWithValue("@phone", $phoneClean) | Out-Null
        $insCmd.Parameters.AddWithValue("@hash", $h.Hash) | Out-Null
        $insCmd.Parameters.AddWithValue("@salt", $h.Salt) | Out-Null
        $insCmd.Parameters.AddWithValue("@created", $now) | Out-Null
        $insCmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $userId = [int]$insCmd.ExecuteScalar()
        $insCmd.Dispose()

        $sess = New-UserSessionToken $conn $userId

        return @{
            token = $sess.token
            expiresAt = $sess.expiresAt
            user = @{
                id = $userId
                firstName = $fName
                lastName = $lName
                email = $normEmail
                phone = $phoneClean
                createdAt = $now
                updatedAt = $now
            }
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Authenticate-User($email, $password) {
    $normEmail = Normalize-Email $email
    if (-not $normEmail -or -not $password) { return $null }

    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT id, first_name, last_name, email, phone, password_hash, salt, created_at, updated_at FROM users WHERE LOWER(email) = @email"
        $cmd.Parameters.AddWithValue("@email", $normEmail) | Out-Null
        $reader = $cmd.ExecuteReader()
        if (-not $reader.Read()) {
            $reader.Close()
            $cmd.Dispose()
            return $null
        }

        $userId = [int]$reader["id"]
        $fName = [string]$reader["first_name"]
        $lName = [string]$reader["last_name"]
        $uEmail = [string]$reader["email"]
        $uPhone = [string]$reader["phone"]
        $hash = [string]$reader["password_hash"]
        $salt = [string]$reader["salt"]
        $createdAt = [string]$reader["created_at"]
        $updatedAt = [string]$reader["updated_at"]
        $reader.Close()
        $cmd.Dispose()

        if (-not (Verify-Password $password $salt $hash)) {
            return $null
        }

        $sess = New-UserSessionToken $conn $userId
        return @{
            token = $sess.token
            expiresAt = $sess.expiresAt
            user = @{
                id = $userId
                firstName = $fName
                lastName = $lName
                email = $uEmail
                phone = $uPhone
                createdAt = $createdAt
                updatedAt = $updatedAt
            }
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Validate-UserSession($token) {
    if (-not $token) { return $null }
    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
SELECT s.token, s.expires_at, u.id, u.first_name, u.last_name, u.email, u.phone, u.created_at, u.updated_at
FROM user_sessions s
JOIN users u ON s.user_id = u.id
WHERE s.token = @token AND s.expires_at > @now
"@
        $cmd.Parameters.AddWithValue("@token", $token) | Out-Null
        $cmd.Parameters.AddWithValue("@now", $now) | Out-Null
        $reader = $cmd.ExecuteReader()
        if (-not $reader.Read()) {
            $reader.Close()
            $cmd.Dispose()
            return $null
        }

        $session = @{
            token = [string]$reader["token"]
            expiresAt = [string]$reader["expires_at"]
            userId = [int]$reader["id"]
            user = @{
                id = [int]$reader["id"]
                firstName = [string]$reader["first_name"]
                lastName = [string]$reader["last_name"]
                email = [string]$reader["email"]
                phone = [string]$reader["phone"]
                createdAt = [string]$reader["created_at"]
                updatedAt = [string]$reader["updated_at"]
            }
        }
        $reader.Close()
        $cmd.Dispose()
        return $session
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Revoke-UserSession($token) {
    if (-not $token) { return }
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "DELETE FROM user_sessions WHERE token = @token"
        $cmd.Parameters.AddWithValue("@token", $token) | Out-Null
        $cmd.ExecuteNonQuery() | Out-Null
        $cmd.Dispose()
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Update-UserProfile($userId, $firstName, $lastName, $phone) {
    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "UPDATE users SET first_name = @fn, last_name = @ln, phone = @phone, updated_at = @updated WHERE id = @uid"
        $cmd.Parameters.AddWithValue("@fn", ([string]$firstName).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@ln", ([string]$lastName).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@phone", ([string]$phone).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $cmd.ExecuteNonQuery() | Out-Null
        $cmd.Dispose()

        $getCmd = $conn.CreateCommand()
        $getCmd.CommandText = "SELECT id, first_name, last_name, email, phone, created_at, updated_at FROM users WHERE id = @uid"
        $getCmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $getCmd.ExecuteReader()
        $user = $null
        if ($r.Read()) {
            $user = @{
                id = [int]$r["id"]
                firstName = [string]$r["first_name"]
                lastName = [string]$r["last_name"]
                email = [string]$r["email"]
                phone = [string]$r["phone"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $getCmd.Dispose()
        return $user
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Change-UserPassword($userId, $currentPassword, $newPassword) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT password_hash, salt FROM users WHERE id = @uid"
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $cmd.ExecuteReader()
        if (-not $r.Read()) {
            $r.Close()
            $cmd.Dispose()
            throw "Usuario no encontrado."
        }
        $hash = [string]$r["password_hash"]
        $salt = [string]$r["salt"]
        $r.Close()
        $cmd.Dispose()

        if (-not (Verify-Password $currentPassword $salt $hash)) {
            throw "INVALID_CURRENT_PASSWORD"
        }

        $newH = Hash-Password $newPassword
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $updCmd = $conn.CreateCommand()
        $updCmd.CommandText = "UPDATE users SET password_hash = @hash, salt = @salt, updated_at = @updated WHERE id = @uid"
        $updCmd.Parameters.AddWithValue("@hash", $newH.Hash) | Out-Null
        $updCmd.Parameters.AddWithValue("@salt", $newH.Salt) | Out-Null
        $updCmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $updCmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $updCmd.ExecuteNonQuery() | Out-Null
        $updCmd.Dispose()
        return $true
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Create-AdminPasswordResetCode($userId) {
    $conn = Get-DbConnection
    try {
        $uCmd = $conn.CreateCommand()
        $uCmd.CommandText = "SELECT id, first_name, last_name, email FROM users WHERE id = @uid"
        $uCmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $uCmd.ExecuteReader()
        if (-not $r.Read()) {
            $r.Close()
            $uCmd.Dispose()
            return $null
        }
        $email = [string]$r["email"]
        $fullName = "$([string]$r["first_name"]) $([string]$r["last_name"])"
        $r.Close()
        $uCmd.Dispose()

        # Invalidate previous unused codes
        $invCmd = $conn.CreateCommand()
        $invCmd.CommandText = "UPDATE password_reset_tokens SET used = 1 WHERE user_id = @uid AND used = 0"
        $invCmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $invCmd.ExecuteNonQuery() | Out-Null
        $invCmd.Dispose()

        $alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        $randBytes = New-Object byte[] 8
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $rng.GetBytes($randBytes)
        $chars = for ($i = 0; $i -lt 8; $i++) { $alphabet[$randBytes[$i] % $alphabet.Length] }
        $rawCode = -join $chars
        $formattedCode = $rawCode.Substring(0, 4) + "-" + $rawCode.Substring(4, 4)

        $hashedCode = Hash-Password $rawCode
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $expiresAt = (Get-Date).AddMinutes(30).ToString("yyyy-MM-dd HH:mm:ss")

        $insCmd = $conn.CreateCommand()
        $insCmd.CommandText = @"
INSERT INTO password_reset_tokens (user_id, code_hash, code_salt, expires_at, used, created_at)
VALUES (@uid, @hash, @salt, @exp, 0, @created)
"@
        $insCmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $insCmd.Parameters.AddWithValue("@hash", $hashedCode.Hash) | Out-Null
        $insCmd.Parameters.AddWithValue("@salt", $hashedCode.Salt) | Out-Null
        $insCmd.Parameters.AddWithValue("@exp", $expiresAt) | Out-Null
        $insCmd.Parameters.AddWithValue("@created", $now) | Out-Null
        $insCmd.ExecuteNonQuery() | Out-Null
        $insCmd.Dispose()

        return @{
            userId = [int]$userId
            userName = $fullName
            userEmail = $email
            code = $formattedCode
            expiresAt = $expiresAt
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Reset-UserPasswordWithCode($email, $code, $newPassword) {
    $normEmail = Normalize-Email $email
    $normCode = (([string]$code) -replace '[^A-Za-z0-9]', '').ToUpperInvariant()
    if (-not $normEmail -or -not $normCode) { throw "INVALID_RESET_CODE" }

    $conn = Get-DbConnection
    $trans = $conn.BeginTransaction()
    try {
        $uCmd = $conn.CreateCommand()
        $uCmd.Transaction = $trans
        $uCmd.CommandText = "SELECT id FROM users WHERE LOWER(email) = @email"
        $uCmd.Parameters.AddWithValue("@email", $normEmail) | Out-Null
        $uidObj = $uCmd.ExecuteScalar()
        $uCmd.Dispose()
        if (-not $uidObj) { throw "INVALID_RESET_CODE" }
        $userId = [int]$uidObj

        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $tCmd = $conn.CreateCommand()
        $tCmd.Transaction = $trans
        $tCmd.CommandText = @"
SELECT id, code_hash, code_salt
FROM password_reset_tokens
WHERE user_id = @uid AND used = 0 AND expires_at > @now
ORDER BY id DESC LIMIT 1
"@
        $tCmd.Parameters.AddWithValue("@uid", $userId) | Out-Null
        $tCmd.Parameters.AddWithValue("@now", $now) | Out-Null
        $r = $tCmd.ExecuteReader()
        if (-not $r.Read()) {
            $r.Close()
            $tCmd.Dispose()
            throw "INVALID_RESET_CODE"
        }
        $tokenId = [int]$r["id"]
        $codeHash = [string]$r["code_hash"]
        $codeSalt = [string]$r["code_salt"]
        $r.Close()
        $tCmd.Dispose()

        if (-not (Verify-Password $normCode $codeSalt $codeHash)) {
            throw "INVALID_RESET_CODE"
        }

        $newH = Hash-Password $newPassword
        $updUser = $conn.CreateCommand()
        $updUser.Transaction = $trans
        $updUser.CommandText = "UPDATE users SET password_hash = @hash, salt = @salt, updated_at = @now WHERE id = @uid"
        $updUser.Parameters.AddWithValue("@hash", $newH.Hash) | Out-Null
        $updUser.Parameters.AddWithValue("@salt", $newH.Salt) | Out-Null
        $updUser.Parameters.AddWithValue("@now", $now) | Out-Null
        $updUser.Parameters.AddWithValue("@uid", $userId) | Out-Null
        $updUser.ExecuteNonQuery() | Out-Null
        $updUser.Dispose()

        $markUsed = $conn.CreateCommand()
        $markUsed.Transaction = $trans
        $markUsed.CommandText = "UPDATE password_reset_tokens SET used = 1 WHERE id = @tid OR (user_id = @uid AND used = 0)"
        $markUsed.Parameters.AddWithValue("@tid", $tokenId) | Out-Null
        $markUsed.Parameters.AddWithValue("@uid", $userId) | Out-Null
        $markUsed.ExecuteNonQuery() | Out-Null
        $markUsed.Dispose()

        $revSess = $conn.CreateCommand()
        $revSess.Transaction = $trans
        $revSess.CommandText = "DELETE FROM user_sessions WHERE user_id = @uid"
        $revSess.Parameters.AddWithValue("@uid", $userId) | Out-Null
        $revSess.ExecuteNonQuery() | Out-Null
        $revSess.Dispose()

        $trans.Commit()
        return $true
    } catch {
        try { $trans.Rollback() } catch {}
        throw $_
    } finally {
        $trans.Dispose()
        $conn.Close()
        $conn.Dispose()
    }
}

# -------------------------------------------------------------
# USER ADDRESSES CRUD
# -------------------------------------------------------------
function Get-UserAddresses($userId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM user_addresses WHERE user_id = @uid ORDER BY is_default DESC, id DESC"
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                userId = [int]$r["user_id"]
                label = [string]$r["label"]
                deliveryMethod = [string]$r["delivery_method"]
                courier = if ($r["courier"] -is [DBNull]) { "" } else { [string]$r["courier"] }
                state = if ($r["state"] -is [DBNull]) { "" } else { [string]$r["state"] }
                city = if ($r["city"] -is [DBNull]) { "" } else { [string]$r["city"] }
                agency = if ($r["agency"] -is [DBNull]) { "" } else { [string]$r["agency"] }
                zone = if ($r["zone"] -is [DBNull]) { "" } else { [string]$r["zone"] }
                address = if ($r["address"] -is [DBNull]) { "" } else { [string]$r["address"] }
                isDefault = ([int]$r["is_default"] -eq 1)
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Create-UserAddress($userId, $data) {
    $conn = Get-DbConnection
    $trans = $conn.BeginTransaction()
    try {
        $isDef = if ($data.isDefault) { 1 } else { 0 }
        if ($isDef -eq 1) {
            $clr = $conn.CreateCommand()
            $clr.Transaction = $trans
            $clr.CommandText = "UPDATE user_addresses SET is_default = 0 WHERE user_id = @uid"
            $clr.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
            $clr.ExecuteNonQuery() | Out-Null
            $clr.Dispose()
        }

        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $dm = if ($data.deliveryMethod) { [string]$data.deliveryMethod } else { "nacional" }
        $cmd = $conn.CreateCommand()
        $cmd.Transaction = $trans
        $cmd.CommandText = @"
INSERT INTO user_addresses (user_id, label, delivery_method, courier, state, city, agency, zone, address, is_default, created_at, updated_at)
VALUES (@uid, @label, @dm, @courier, @state, @city, @agency, @zone, @addr, @def, @created, @updated);
SELECT last_insert_rowid();
"@
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $cmd.Parameters.AddWithValue("@label", ([string]$data.label).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@dm", $dm) | Out-Null
        $cmd.Parameters.AddWithValue("@courier", [string]$data.courier) | Out-Null
        $cmd.Parameters.AddWithValue("@state", [string]$data.state) | Out-Null
        $cmd.Parameters.AddWithValue("@city", [string]$data.city) | Out-Null
        $cmd.Parameters.AddWithValue("@agency", [string]$data.agency) | Out-Null
        $cmd.Parameters.AddWithValue("@zone", [string]$data.zone) | Out-Null
        $cmd.Parameters.AddWithValue("@addr", [string]$data.address) | Out-Null
        $cmd.Parameters.AddWithValue("@def", $isDef) | Out-Null
        $cmd.Parameters.AddWithValue("@created", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $addrId = [int]$cmd.ExecuteScalar()
        $cmd.Dispose()

        $trans.Commit()
        return @{
            id = $addrId
            userId = [int]$userId
            label = ([string]$data.label).Trim()
            deliveryMethod = $dm
            courier = [string]$data.courier
            state = [string]$data.state
            city = [string]$data.city
            agency = [string]$data.agency
            zone = [string]$data.zone
            address = [string]$data.address
            isDefault = ($isDef -eq 1)
            createdAt = $now
            updatedAt = $now
        }
    } catch {
        try { $trans.Rollback() } catch {}
        throw $_
    } finally {
        $trans.Dispose()
        $conn.Close()
        $conn.Dispose()
    }
}

function Update-UserAddress($userId, $addrId, $data) {
    $conn = Get-DbConnection
    $trans = $conn.BeginTransaction()
    try {
        $chk = $conn.CreateCommand()
        $chk.Transaction = $trans
        $chk.CommandText = "SELECT COUNT(*) FROM user_addresses WHERE id = @id AND user_id = @uid"
        $chk.Parameters.AddWithValue("@id", [int]$addrId) | Out-Null
        $chk.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $exists = [int]$chk.ExecuteScalar()
        $chk.Dispose()
        if ($exists -eq 0) {
            $trans.Rollback()
            return $null
        }

        $isDef = if ($data.isDefault) { 1 } else { 0 }
        if ($isDef -eq 1) {
            $clr = $conn.CreateCommand()
            $clr.Transaction = $trans
            $clr.CommandText = "UPDATE user_addresses SET is_default = 0 WHERE user_id = @uid"
            $clr.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
            $clr.ExecuteNonQuery() | Out-Null
            $clr.Dispose()
        }

        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $dm = if ($data.deliveryMethod) { [string]$data.deliveryMethod } else { "nacional" }
        $cmd = $conn.CreateCommand()
        $cmd.Transaction = $trans
        $cmd.CommandText = @"
UPDATE user_addresses
SET label = @label, delivery_method = @dm, courier = @courier, state = @state, city = @city,
    agency = @agency, zone = @zone, address = @addr, is_default = @def, updated_at = @updated
WHERE id = @id AND user_id = @uid
"@
        $cmd.Parameters.AddWithValue("@label", ([string]$data.label).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@dm", $dm) | Out-Null
        $cmd.Parameters.AddWithValue("@courier", [string]$data.courier) | Out-Null
        $cmd.Parameters.AddWithValue("@state", [string]$data.state) | Out-Null
        $cmd.Parameters.AddWithValue("@city", [string]$data.city) | Out-Null
        $cmd.Parameters.AddWithValue("@agency", [string]$data.agency) | Out-Null
        $cmd.Parameters.AddWithValue("@zone", [string]$data.zone) | Out-Null
        $cmd.Parameters.AddWithValue("@addr", [string]$data.address) | Out-Null
        $cmd.Parameters.AddWithValue("@def", $isDef) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@id", [int]$addrId) | Out-Null
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $cmd.ExecuteNonQuery() | Out-Null
        $cmd.Dispose()

        $trans.Commit()
        return @{
            id = [int]$addrId
            userId = [int]$userId
            label = ([string]$data.label).Trim()
            deliveryMethod = $dm
            courier = [string]$data.courier
            state = [string]$data.state
            city = [string]$data.city
            agency = [string]$data.agency
            zone = [string]$data.zone
            address = [string]$data.address
            isDefault = ($isDef -eq 1)
            updatedAt = $now
        }
    } catch {
        try { $trans.Rollback() } catch {}
        throw $_
    } finally {
        $trans.Dispose()
        $conn.Close()
        $conn.Dispose()
    }
}

function Delete-UserAddress($userId, $addrId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "DELETE FROM user_addresses WHERE id = @id AND user_id = @uid"
        $cmd.Parameters.AddWithValue("@id", [int]$addrId) | Out-Null
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $rows = $cmd.ExecuteNonQuery()
        $cmd.Dispose()
        return ($rows -gt 0)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

# -------------------------------------------------------------
# USER ORDERS (STRICTLY SCOPED TO USER_ID)
# -------------------------------------------------------------
function Get-UserOrders($userId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM orders WHERE user_id = @uid ORDER BY id DESC"
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $cmd.ExecuteReader()
        $orders = @()
        while ($r.Read()) {
            $orders += @{
                id = [int]$r["id"]
                userId = [int]$r["user_id"]
                orderNumber = [string]$r["order_number"]
                store = [string]$r["store"]
                customerName = [string]$r["customer_name"]
                customerPhone = [string]$r["customer_phone"]
                customerEmail = [string]$r["customer_email"]
                deliveryCity = [string]$r["delivery_city"]
                deliveryAgency = [string]$r["delivery_agency"]
                deliveryAddress = [string]$r["delivery_address"]
                deliveryType = [string]$r["delivery_type"]
                paymentMethod = [string]$r["payment_method"]
                paymentReference = [string]$r["payment_reference"]
                hasPaymentProof = (-not ($r["payment_proof"] -is [DBNull]) -and -not [string]::IsNullOrWhiteSpace([string]$r["payment_proof"]))
                totalUsd = [double]$r["total_usd"]
                totalBs = [double]$r["total_bs"]
                bcvRate = [double]$r["bcv_rate"]
                status = [string]$r["status"]
                notes = [string]$r["notes"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
                items = @()
            }
        }
        $r.Close()
        $cmd.Dispose()

        foreach ($ord in $orders) {
            $iCmd = $conn.CreateCommand()
            $iCmd.CommandText = "SELECT * FROM order_items WHERE order_id = @oid"
            $iCmd.Parameters.AddWithValue("@oid", $ord.id) | Out-Null
            $ir = $iCmd.ExecuteReader()
            $items = @()
            while ($ir.Read()) {
                $items += @{
                    id = [int]$ir["id"]
                    productId = [string]$ir["product_id"]
                    productName = [string]$ir["product_name"]
                    productSku = [string]$ir["product_sku"]
                    productBrand = [string]$ir["product_brand"]
                    productType = [string]$ir["product_type"]
                    quantity = [int]$ir["quantity"]
                    unitPriceUsd = [double]$ir["unit_price_usd"]
                    lineTotalUsd = [double]$ir["line_total_usd"]
                }
            }
            $ir.Close()
            $iCmd.Dispose()
            $ord.items = ,([object[]]$items)
        }

        return ,([object[]]$orders)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-UserOrderDetail($userId, $orderId) {
    $order = Get-Order-ById $orderId
    if (-not $order -or -not $order.userId -or ([int]$order.userId -ne [int]$userId)) {
        return $null
    }
    return $order
}

# -------------------------------------------------------------
# CANDY BLUSH COURSE ENROLLMENTS
# -------------------------------------------------------------
function Upsert-OrderCourseEnrollmentInTransaction($conn, $trans, $userId, $orderId, $item, $now) {
    if (-not $userId -or -not $item) { return }
    $courseId = [string]$item.id
    $courseName = [string]$item.name
    $courseSku = [string]$item.sku
    $priceUsd = [double]$item.price

    $chk = $conn.CreateCommand()
    $chk.Transaction = $trans
    $chk.CommandText = @"
SELECT id, payment_status, order_id
FROM course_enrollments
WHERE user_id = @uid AND course_id = @cid AND enrollment_status != 'CANCELADO'
ORDER BY id DESC LIMIT 1
"@
    $chk.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
    $chk.Parameters.AddWithValue("@cid", $courseId) | Out-Null
    $r = $chk.ExecuteReader()
    $existingId = $null
    $existingPayStatus = ""
    $existingOrderId = $null
    if ($r.Read()) {
        $existingId = [int]$r["id"]
        $existingPayStatus = [string]$r["payment_status"]
        $existingOrderId = if ($r["order_id"] -is [DBNull]) { $null } else { [int]$r["order_id"] }
    }
    $r.Close()
    $chk.Dispose()

    if ($existingId) {
        if ($existingPayStatus -eq "PENDIENTE" -or -not $existingOrderId) {
            $upd = $conn.CreateCommand()
            $upd.Transaction = $trans
            $upd.CommandText = @"
UPDATE course_enrollments
SET order_id = @oid, payment_status = 'VERIFICACIÓN', enrollment_status = 'INSCRITO',
    price_usd = @price, updated_at = @updated
WHERE id = @id
"@
            $upd.Parameters.AddWithValue("@oid", [int]$orderId) | Out-Null
            $upd.Parameters.AddWithValue("@price", $priceUsd) | Out-Null
            $upd.Parameters.AddWithValue("@updated", $now) | Out-Null
            $upd.Parameters.AddWithValue("@id", $existingId) | Out-Null
            $upd.ExecuteNonQuery() | Out-Null
            $upd.Dispose()
        }
        return
    }

    $code = Generate-UniqueCode $conn $trans "course_enrollments" "enrollment_code" "CB-CUR"
    $ins = $conn.CreateCommand()
    $ins.Transaction = $trans
    $ins.CommandText = @"
INSERT INTO course_enrollments (
    enrollment_code, user_id, course_id, course_name, course_sku,
    price_usd, order_id, payment_status, enrollment_status, notes, created_at, updated_at
) VALUES (
    @code, @uid, @cid, @cname, @csku,
    @price, @oid, 'VERIFICACIÓN', 'INSCRITO', 'Inscripción generada desde compra en línea', @created, @updated
)
"@
    $ins.Parameters.AddWithValue("@code", $code) | Out-Null
    $ins.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
    $ins.Parameters.AddWithValue("@cid", $courseId) | Out-Null
    $ins.Parameters.AddWithValue("@cname", $courseName) | Out-Null
    $ins.Parameters.AddWithValue("@csku", $courseSku) | Out-Null
    $ins.Parameters.AddWithValue("@price", $priceUsd) | Out-Null
    $ins.Parameters.AddWithValue("@oid", [int]$orderId) | Out-Null
    $ins.Parameters.AddWithValue("@created", $now) | Out-Null
    $ins.Parameters.AddWithValue("@updated", $now) | Out-Null
    $ins.ExecuteNonQuery() | Out-Null
    $ins.Dispose()
}

function Sync-CourseEnrollmentsForOrder($conn, $orderId, $orderStatus, $now) {
    $newPay = if ($orderStatus -in @("VERIFICADO", "ENVIADO")) { "CONFIRMADO" } else { "VERIFICACIÓN" }
    $cmd = $conn.CreateCommand()
    if ($newPay -eq "CONFIRMADO") {
        $cmd.CommandText = @"
UPDATE course_enrollments
SET payment_status = 'CONFIRMADO',
    enrollment_status = CASE WHEN enrollment_status = 'COMPLETADO' THEN 'COMPLETADO' ELSE 'ACTIVO' END,
    updated_at = @updated
WHERE order_id = @oid AND enrollment_status != 'CANCELADO'
"@
    } else {
        $cmd.CommandText = @"
UPDATE course_enrollments
SET payment_status = 'VERIFICACIÓN',
    enrollment_status = CASE WHEN enrollment_status = 'COMPLETADO' THEN 'COMPLETADO' ELSE 'INSCRITO' END,
    updated_at = @updated
WHERE order_id = @oid AND enrollment_status != 'CANCELADO'
"@
    }
    $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
    $cmd.Parameters.AddWithValue("@oid", [int]$orderId) | Out-Null
    $cmd.ExecuteNonQuery() | Out-Null
    $cmd.Dispose()
}

function Create-CoursePreEnrollment($userId, $data) {
    $courseId = ([string]$data.courseId).Trim()
    $courseName = ([string]$data.courseName).Trim()
    $courseSku = ([string]$data.courseSku).Trim()
    $priceUsd = if ($data.priceUsd) { [double]$data.priceUsd } else { 0 }
    $notes = if ($data.notes) { ([string]$data.notes).Trim() } else { "Preinscripción con pago pendiente" }

    $conn = Get-DbConnection
    $trans = $conn.BeginTransaction()
    try {
        $chk = $conn.CreateCommand()
        $chk.Transaction = $trans
        $chk.CommandText = @"
SELECT COUNT(*) FROM course_enrollments
WHERE user_id = @uid AND course_id = @cid AND enrollment_status != 'CANCELADO'
"@
        $chk.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $chk.Parameters.AddWithValue("@cid", $courseId) | Out-Null
        $exists = [int]$chk.ExecuteScalar()
        $chk.Dispose()

        if ($exists -gt 0) {
            throw "DUPLICATE_ENROLLMENT"
        }

        $code = Generate-UniqueCode $conn $trans "course_enrollments" "enrollment_code" "CB-CUR"
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")

        $ins = $conn.CreateCommand()
        $ins.Transaction = $trans
        $ins.CommandText = @"
INSERT INTO course_enrollments (
    enrollment_code, user_id, course_id, course_name, course_sku,
    price_usd, order_id, payment_status, enrollment_status, notes, created_at, updated_at
) VALUES (
    @code, @uid, @cid, @cname, @csku,
    @price, NULL, 'PENDIENTE', 'PREINSCRITO', @notes, @created, @updated
);
SELECT last_insert_rowid();
"@
        $ins.Parameters.AddWithValue("@code", $code) | Out-Null
        $ins.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $ins.Parameters.AddWithValue("@cid", $courseId) | Out-Null
        $ins.Parameters.AddWithValue("@cname", $courseName) | Out-Null
        $ins.Parameters.AddWithValue("@csku", $courseSku) | Out-Null
        $ins.Parameters.AddWithValue("@price", $priceUsd) | Out-Null
        $ins.Parameters.AddWithValue("@notes", $notes) | Out-Null
        $ins.Parameters.AddWithValue("@created", $now) | Out-Null
        $ins.Parameters.AddWithValue("@updated", $now) | Out-Null
        $enrollId = [int]$ins.ExecuteScalar()
        $ins.Dispose()

        $trans.Commit()
        return @{
            id = $enrollId
            enrollmentCode = $code
            userId = [int]$userId
            courseId = $courseId
            courseName = $courseName
            courseSku = $courseSku
            priceUsd = $priceUsd
            orderId = $null
            orderNumber = ""
            paymentStatus = "PENDIENTE"
            enrollmentStatus = "PREINSCRITO"
            notes = $notes
            createdAt = $now
            updatedAt = $now
        }
    } catch {
        try { $trans.Rollback() } catch {}
        throw $_
    } finally {
        $trans.Dispose()
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-UserEnrollments($userId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
SELECT e.*, o.order_number, o.status AS order_status
FROM course_enrollments e
LEFT JOIN orders o ON e.order_id = o.id
WHERE e.user_id = @uid
ORDER BY e.id DESC
"@
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                enrollmentCode = [string]$r["enrollment_code"]
                userId = [int]$r["user_id"]
                courseId = [string]$r["course_id"]
                courseName = [string]$r["course_name"]
                courseSku = if ($r["course_sku"] -is [DBNull]) { "" } else { [string]$r["course_sku"] }
                priceUsd = [double]$r["price_usd"]
                orderId = if ($r["order_id"] -is [DBNull]) { $null } else { [int]$r["order_id"] }
                orderNumber = if ($r["order_number"] -is [DBNull]) { "" } else { [string]$r["order_number"] }
                orderStatus = if ($r["order_status"] -is [DBNull]) { "" } else { [string]$r["order_status"] }
                paymentStatus = [string]$r["payment_status"]
                enrollmentStatus = [string]$r["enrollment_status"]
                notes = if ($r["notes"] -is [DBNull]) { "" } else { [string]$r["notes"] }
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-AllEnrollments($statusFilter = $null, $paymentFilter = $null, $searchTerm = $null) {
    $conn = Get-DbConnection
    try {
        $where = @()
        $params = @{}
        if ($statusFilter -and $statusFilter -ne "Todos" -and $statusFilter -ne "all") {
            $where += "e.enrollment_status = @est"
            $params["@est"] = $statusFilter
        }
        if ($paymentFilter -and $paymentFilter -ne "Todos" -and $paymentFilter -ne "all") {
            $where += "e.payment_status = @pay"
            $params["@pay"] = $paymentFilter
        }
        if ($searchTerm -and -not [string]::IsNullOrWhiteSpace($searchTerm)) {
            $where += "(e.enrollment_code LIKE @q OR e.course_name LIKE @q OR u.email LIKE @q OR u.first_name LIKE @q OR u.last_name LIKE @q OR o.order_number LIKE @q)"
            $params["@q"] = "%$searchTerm%"
        }
        $whereSql = if ($where.Count -gt 0) { "WHERE " + ($where -join " AND ") } else { "" }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
SELECT e.*, u.first_name, u.last_name, u.email AS user_email, u.phone AS user_phone,
       o.order_number, o.status AS order_status
FROM course_enrollments e
JOIN users u ON e.user_id = u.id
LEFT JOIN orders o ON e.order_id = o.id
$whereSql
ORDER BY e.id DESC
"@
        foreach ($k in $params.Keys) { $cmd.Parameters.AddWithValue($k, $params[$k]) | Out-Null }
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                enrollmentCode = [string]$r["enrollment_code"]
                userId = [int]$r["user_id"]
                studentName = "$([string]$r["first_name"]) $([string]$r["last_name"])"
                studentEmail = [string]$r["user_email"]
                studentPhone = [string]$r["user_phone"]
                courseId = [string]$r["course_id"]
                courseName = [string]$r["course_name"]
                courseSku = if ($r["course_sku"] -is [DBNull]) { "" } else { [string]$r["course_sku"] }
                priceUsd = [double]$r["price_usd"]
                orderId = if ($r["order_id"] -is [DBNull]) { $null } else { [int]$r["order_id"] }
                orderNumber = if ($r["order_number"] -is [DBNull]) { "" } else { [string]$r["order_number"] }
                orderStatus = if ($r["order_status"] -is [DBNull]) { "" } else { [string]$r["order_status"] }
                paymentStatus = [string]$r["payment_status"]
                enrollmentStatus = [string]$r["enrollment_status"]
                notes = if ($r["notes"] -is [DBNull]) { "" } else { [string]$r["notes"] }
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Update-EnrollmentStatus($enrollmentId, $paymentStatus, $enrollmentStatus) {
    $validPayment = @("PENDIENTE", "VERIFICACIÓN", "CONFIRMADO")
    $validEnrollment = @("PREINSCRITO", "INSCRITO", "ACTIVO", "COMPLETADO", "CANCELADO")
    if ($paymentStatus -and ($validPayment -notcontains $paymentStatus)) {
        throw "Estado de pago no válido: '$paymentStatus'."
    }
    if ($enrollmentStatus -and ($validEnrollment -notcontains $enrollmentStatus)) {
        throw "Estado de inscripción no válido: '$enrollmentStatus'."
    }

    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $sets = @("updated_at = @updated")
        if ($paymentStatus) { $sets += "payment_status = @pay" }
        if ($enrollmentStatus) { $sets += "enrollment_status = @est" }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "UPDATE course_enrollments SET " + ($sets -join ", ") + " WHERE id = @id"
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        if ($paymentStatus) { $cmd.Parameters.AddWithValue("@pay", $paymentStatus) | Out-Null }
        if ($enrollmentStatus) { $cmd.Parameters.AddWithValue("@est", $enrollmentStatus) | Out-Null }
        $cmd.Parameters.AddWithValue("@id", [int]$enrollmentId) | Out-Null
        $rows = $cmd.ExecuteNonQuery()
        $cmd.Dispose()
        return ($rows -gt 0)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

# -------------------------------------------------------------
# CANDY BLUSH ADVISORIES
# -------------------------------------------------------------
function Create-AdvisoryRequest($data, $userId = $null) {
    $conn = Get-DbConnection
    try {
        $code = Generate-UniqueCode $conn $null "advisory_requests" "request_code" "CB-ASE"
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $modality = if ($data.modality) { ([string]$data.modality).Trim() } else { "Online" }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
INSERT INTO advisory_requests (
    request_code, user_id, full_name, email, phone, advisory_type,
    modality, preferred_date, skin_or_goal, notes, status, created_at, updated_at
) VALUES (
    @code, @uid, @name, @email, @phone, @type,
    @mod, @pdate, @goal, @notes, 'RECIBIDA', @created, @updated
);
SELECT last_insert_rowid();
"@
        $cmd.Parameters.AddWithValue("@code", $code) | Out-Null
        $uidVal = if ($userId) { [int]$userId } else { [DBNull]::Value }
        $cmd.Parameters.AddWithValue("@uid", $uidVal) | Out-Null
        $cmd.Parameters.AddWithValue("@name", ([string]$data.fullName).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@email", (Normalize-Email $data.email)) | Out-Null
        $cmd.Parameters.AddWithValue("@phone", ([string]$data.phone).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@type", ([string]$data.advisoryType).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@mod", $modality) | Out-Null
        $cmd.Parameters.AddWithValue("@pdate", [string]$data.preferredDate) | Out-Null
        $cmd.Parameters.AddWithValue("@goal", [string]$data.skinOrGoal) | Out-Null
        $cmd.Parameters.AddWithValue("@notes", [string]$data.notes) | Out-Null
        $cmd.Parameters.AddWithValue("@created", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $reqId = [int]$cmd.ExecuteScalar()
        $cmd.Dispose()

        return @{
            id = $reqId
            requestCode = $code
            userId = if ($userId) { [int]$userId } else { $null }
            fullName = ([string]$data.fullName).Trim()
            email = (Normalize-Email $data.email)
            phone = ([string]$data.phone).Trim()
            advisoryType = ([string]$data.advisoryType).Trim()
            modality = $modality
            preferredDate = [string]$data.preferredDate
            skinOrGoal = [string]$data.skinOrGoal
            notes = [string]$data.notes
            status = "RECIBIDA"
            createdAt = $now
            updatedAt = $now
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-UserAdvisories($userId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM advisory_requests WHERE user_id = @uid ORDER BY id DESC"
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                requestCode = [string]$r["request_code"]
                userId = [int]$r["user_id"]
                fullName = [string]$r["full_name"]
                email = [string]$r["email"]
                phone = [string]$r["phone"]
                advisoryType = [string]$r["advisory_type"]
                modality = [string]$r["modality"]
                preferredDate = if ($r["preferred_date"] -is [DBNull]) { "" } else { [string]$r["preferred_date"] }
                skinOrGoal = if ($r["skin_or_goal"] -is [DBNull]) { "" } else { [string]$r["skin_or_goal"] }
                notes = if ($r["notes"] -is [DBNull]) { "" } else { [string]$r["notes"] }
                status = [string]$r["status"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-AllAdvisories($statusFilter = $null, $searchTerm = $null) {
    $conn = Get-DbConnection
    try {
        $where = @()
        $params = @{}
        if ($statusFilter -and $statusFilter -ne "Todos" -and $statusFilter -ne "all") {
            $where += "status = @st"
            $params["@st"] = $statusFilter
        }
        if ($searchTerm -and -not [string]::IsNullOrWhiteSpace($searchTerm)) {
            $where += "(request_code LIKE @q OR full_name LIKE @q OR email LIKE @q OR phone LIKE @q OR advisory_type LIKE @q)"
            $params["@q"] = "%$searchTerm%"
        }
        $whereSql = if ($where.Count -gt 0) { "WHERE " + ($where -join " AND ") } else { "" }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM advisory_requests $whereSql ORDER BY id DESC"
        foreach ($k in $params.Keys) { $cmd.Parameters.AddWithValue($k, $params[$k]) | Out-Null }
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                requestCode = [string]$r["request_code"]
                userId = if ($r["user_id"] -is [DBNull]) { $null } else { [int]$r["user_id"] }
                fullName = [string]$r["full_name"]
                email = [string]$r["email"]
                phone = [string]$r["phone"]
                advisoryType = [string]$r["advisory_type"]
                modality = [string]$r["modality"]
                preferredDate = if ($r["preferred_date"] -is [DBNull]) { "" } else { [string]$r["preferred_date"] }
                skinOrGoal = if ($r["skin_or_goal"] -is [DBNull]) { "" } else { [string]$r["skin_or_goal"] }
                notes = if ($r["notes"] -is [DBNull]) { "" } else { [string]$r["notes"] }
                status = [string]$r["status"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Update-AdvisoryStatus($id, $newStatus) {
    $valid = @("RECIBIDA", "EN REVISIÓN", "AGENDADA", "COMPLETADA", "CANCELADA")
    if ($valid -notcontains $newStatus) {
        throw "Estado de asesoría no válido: '$newStatus'."
    }
    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "UPDATE advisory_requests SET status = @st, updated_at = @updated WHERE id = @id"
        $cmd.Parameters.AddWithValue("@st", $newStatus) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@id", [int]$id) | Out-Null
        $rows = $cmd.ExecuteNonQuery()
        $cmd.Dispose()
        return ($rows -gt 0)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

# -------------------------------------------------------------
# CANDY BLUSH COLLABORATIONS & B2B CAMPAIGNS
# -------------------------------------------------------------
function Create-CollaborationRequest($data, $userId = $null) {
    $conn = Get-DbConnection
    try {
        $code = Generate-UniqueCode $conn $null "collaboration_requests" "request_code" "CB-B2B"
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
INSERT INTO collaboration_requests (
    request_code, user_id, brand_name, contact_name, email, phone,
    service, budget, launch_date, notes, status, created_at, updated_at
) VALUES (
    @code, @uid, @brand, @contact, @email, @phone,
    @service, @budget, @ldate, @notes, 'RECIBIDA', @created, @updated
);
SELECT last_insert_rowid();
"@
        $cmd.Parameters.AddWithValue("@code", $code) | Out-Null
        $uidVal = if ($userId) { [int]$userId } else { [DBNull]::Value }
        $cmd.Parameters.AddWithValue("@uid", $uidVal) | Out-Null
        $cmd.Parameters.AddWithValue("@brand", ([string]$data.brandName).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@contact", ([string]$data.contactName).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@email", (Normalize-Email $data.email)) | Out-Null
        $cmd.Parameters.AddWithValue("@phone", [string]$data.phone) | Out-Null
        $cmd.Parameters.AddWithValue("@service", ([string]$data.service).Trim()) | Out-Null
        $cmd.Parameters.AddWithValue("@budget", [string]$data.budget) | Out-Null
        $cmd.Parameters.AddWithValue("@ldate", [string]$data.launchDate) | Out-Null
        $cmd.Parameters.AddWithValue("@notes", [string]$data.notes) | Out-Null
        $cmd.Parameters.AddWithValue("@created", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $reqId = [int]$cmd.ExecuteScalar()
        $cmd.Dispose()

        return @{
            id = $reqId
            requestCode = $code
            userId = if ($userId) { [int]$userId } else { $null }
            brandName = ([string]$data.brandName).Trim()
            contactName = ([string]$data.contactName).Trim()
            email = (Normalize-Email $data.email)
            phone = [string]$data.phone
            service = ([string]$data.service).Trim()
            budget = [string]$data.budget
            launchDate = [string]$data.launchDate
            notes = [string]$data.notes
            status = "RECIBIDA"
            createdAt = $now
            updatedAt = $now
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-UserCollaborations($userId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM collaboration_requests WHERE user_id = @uid ORDER BY id DESC"
        $cmd.Parameters.AddWithValue("@uid", [int]$userId) | Out-Null
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                requestCode = [string]$r["request_code"]
                userId = [int]$r["user_id"]
                brandName = [string]$r["brand_name"]
                contactName = [string]$r["contact_name"]
                email = [string]$r["email"]
                phone = if ($r["phone"] -is [DBNull]) { "" } else { [string]$r["phone"] }
                service = [string]$r["service"]
                budget = if ($r["budget"] -is [DBNull]) { "" } else { [string]$r["budget"] }
                launchDate = if ($r["launch_date"] -is [DBNull]) { "" } else { [string]$r["launch_date"] }
                notes = if ($r["notes"] -is [DBNull]) { "" } else { [string]$r["notes"] }
                status = [string]$r["status"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-AllCollaborations($statusFilter = $null, $searchTerm = $null) {
    $conn = Get-DbConnection
    try {
        $where = @()
        $params = @{}
        if ($statusFilter -and $statusFilter -ne "Todos" -and $statusFilter -ne "all") {
            $where += "status = @st"
            $params["@st"] = $statusFilter
        }
        if ($searchTerm -and -not [string]::IsNullOrWhiteSpace($searchTerm)) {
            $where += "(request_code LIKE @q OR brand_name LIKE @q OR contact_name LIKE @q OR email LIKE @q OR service LIKE @q)"
            $params["@q"] = "%$searchTerm%"
        }
        $whereSql = if ($where.Count -gt 0) { "WHERE " + ($where -join " AND ") } else { "" }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM collaboration_requests $whereSql ORDER BY id DESC"
        foreach ($k in $params.Keys) { $cmd.Parameters.AddWithValue($k, $params[$k]) | Out-Null }
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                requestCode = [string]$r["request_code"]
                userId = if ($r["user_id"] -is [DBNull]) { $null } else { [int]$r["user_id"] }
                brandName = [string]$r["brand_name"]
                contactName = [string]$r["contact_name"]
                email = [string]$r["email"]
                phone = if ($r["phone"] -is [DBNull]) { "" } else { [string]$r["phone"] }
                service = [string]$r["service"]
                budget = if ($r["budget"] -is [DBNull]) { "" } else { [string]$r["budget"] }
                launchDate = if ($r["launch_date"] -is [DBNull]) { "" } else { [string]$r["launch_date"] }
                notes = if ($r["notes"] -is [DBNull]) { "" } else { [string]$r["notes"] }
                status = [string]$r["status"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Update-CollaborationStatus($id, $newStatus) {
    $valid = @("RECIBIDA", "EN REVISIÓN", "PROPUESTA ENVIADA", "APROBADA", "CERRADA")
    if ($valid -notcontains $newStatus) {
        throw "Estado de campaña no válido: '$newStatus'."
    }
    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "UPDATE collaboration_requests SET status = @st, updated_at = @updated WHERE id = @id"
        $cmd.Parameters.AddWithValue("@st", $newStatus) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@id", [int]$id) | Out-Null
        $rows = $cmd.ExecuteNonQuery()
        $cmd.Dispose()
        return ($rows -gt 0)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

# -------------------------------------------------------------
# ADMIN USERS DIRECTORY (NEVER EXPOSES HASHES OR SALTS)
# -------------------------------------------------------------
function Get-AllUsers($searchTerm = $null) {
    $conn = Get-DbConnection
    try {
        $whereSql = ""
        $params = @{}
        if ($searchTerm -and -not [string]::IsNullOrWhiteSpace($searchTerm)) {
            $whereSql = "WHERE u.first_name LIKE @q OR u.last_name LIKE @q OR u.email LIKE @q OR u.phone LIKE @q"
            $params["@q"] = "%$searchTerm%"
        }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.created_at, u.updated_at,
       (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS orders_count,
       (SELECT COUNT(*) FROM course_enrollments e WHERE e.user_id = u.id) AS enrollments_count,
       (SELECT COUNT(*) FROM advisory_requests a WHERE a.user_id = u.id) AS advisories_count,
       (SELECT COUNT(*) FROM collaboration_requests c WHERE c.user_id = u.id) AS collaborations_count
FROM users u
$whereSql
ORDER BY u.id DESC
"@
        foreach ($k in $params.Keys) { $cmd.Parameters.AddWithValue($k, $params[$k]) | Out-Null }
        $r = $cmd.ExecuteReader()
        $list = @()
        while ($r.Read()) {
            $list += @{
                id = [int]$r["id"]
                firstName = [string]$r["first_name"]
                lastName = [string]$r["last_name"]
                email = [string]$r["email"]
                phone = [string]$r["phone"]
                createdAt = [string]$r["created_at"]
                updatedAt = [string]$r["updated_at"]
                ordersCount = [int]$r["orders_count"]
                enrollmentsCount = [int]$r["enrollments_count"]
                advisoriesCount = [int]$r["advisories_count"]
                collaborationsCount = [int]$r["collaborations_count"]
            }
        }
        $r.Close()
        $cmd.Dispose()
        return ,([object[]]$list)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}
