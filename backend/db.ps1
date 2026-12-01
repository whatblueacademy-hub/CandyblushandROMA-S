# backend/db.ps1 - SQLite Database Layer for Candy Blush & Roma's Beauty
$baseDir = Split-Path -Parent $PSScriptRoot
if (-not $baseDir) { $baseDir = $pwd.Path }
$binDir = Join-Path $baseDir "backend\bin"
$dataDir = Join-Path $baseDir "backend\data"
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
$receiptsDir = Join-Path $dataDir "receipts"
if (-not (Test-Path $receiptsDir)) { New-Item -ItemType Directory -Path $receiptsDir -Force | Out-Null }
$dbPath = Join-Path $dataDir "candyblush_orders.db"

# Load SQLite Assembly
$sqliteDll = Join-Path $binDir "System.Data.SQLite.dll"
if (-not ([System.AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq "System.Data.SQLite" })) {
    Add-Type -Path $sqliteDll
}

function Get-DbConnection {
    $conn = New-Object System.Data.SQLite.SQLiteConnection("Data Source=$dbPath;Version=3;BusyTimeout=5000;")
    $conn.Open()
    # Enable foreign keys
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = "PRAGMA foreign_keys = ON;"
    $cmd.ExecuteNonQuery() | Out-Null
    $cmd.Dispose()
    return $conn
}

function Hash-Password($password, $saltBytes = $null) {
    if (-not $saltBytes) {
        $saltBytes = New-Object byte[] 16
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $rng.GetBytes($saltBytes)
    }
    $pbkdf2 = New-Object System.Security.Cryptography.Rfc2898DeriveBytes($password, $saltBytes, 100000)
    $hashBytes = $pbkdf2.GetBytes(32)
    return @{
        Salt = [Convert]::ToBase64String($saltBytes)
        Hash = [Convert]::ToBase64String($hashBytes)
    }
}

function Verify-Password($password, $saltBase64, $hashBase64) {
    try {
        $saltBytes = [Convert]::FromBase64String($saltBase64)
        $expectedHash = [Convert]::FromBase64String($hashBase64)
        $pbkdf2 = New-Object System.Security.Cryptography.Rfc2898DeriveBytes($password, $saltBytes, 100000)
        $actualHash = $pbkdf2.GetBytes(32)
        if ($actualHash.Length -ne $expectedHash.Length) { return $false }
        $diff = 0
        for ($i = 0; $i -lt $actualHash.Length; $i++) {
            $diff = $diff -bor ($actualHash[$i] -bxor $expectedHash[$i])
        }
        return ($diff -eq 0)
    } catch {
        return $false
    }
}

# Load user, enrollments, advisories & collaborations layer
$dbUsersFile = Join-Path $PSScriptRoot "db_users.ps1"
if (Test-Path $dbUsersFile) {
    . $dbUsersFile
}

function Initialize-Database {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT UNIQUE NOT NULL,
    store TEXT NOT NULL,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    delivery_city TEXT,
    delivery_agency TEXT,
    delivery_address TEXT,
    delivery_type TEXT DEFAULT 'fisico',
    payment_method TEXT,
    payment_reference TEXT,
    payment_proof TEXT,
    total_usd REAL NOT NULL,
    total_bs REAL NOT NULL,
    bcv_rate REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'VERIFICACIÓN',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    product_sku TEXT,
    product_brand TEXT,
    product_type TEXT,
    quantity INTEGER NOT NULL,
    unit_price_usd REAL NOT NULL,
    line_total_usd REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_number ON orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_store ON orders(store);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);

CREATE TABLE IF NOT EXISTS site_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
);
"@
        $cmd.ExecuteNonQuery() | Out-Null
        $cmd.Dispose()

        $seedNow = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $defaults = @(
            @("bcv_rate", "46.50"),
            @("bcv_rate_raw", "46,50"),
            @("bcv_value_date", ""),
            @("bcv_value_date_iso", ""),
            @("bcv_source", "initial")
        )
        foreach ($pair in $defaults) {
            $sCmd = $conn.CreateCommand()
            $sCmd.CommandText = "INSERT OR IGNORE INTO site_settings (key, value, updated_at, updated_by) VALUES (@k, @v, @u, @by)"
            $sCmd.Parameters.AddWithValue("@k", $pair[0]) | Out-Null
            $sCmd.Parameters.AddWithValue("@v", $pair[1]) | Out-Null
            $sCmd.Parameters.AddWithValue("@u", $seedNow) | Out-Null
            $sCmd.Parameters.AddWithValue("@by", "system") | Out-Null
            $sCmd.ExecuteNonQuery() | Out-Null
            $sCmd.Dispose()
        }

        # Safe migration for existing SQLite databases: add payment_proof column if missing
        $migCmd = $conn.CreateCommand()
        $migCmd.CommandText = "PRAGMA table_info(orders);"
        $migReader = $migCmd.ExecuteReader()
        $hasProofCol = $false
        while ($migReader.Read()) {
            if ([string]$migReader["name"] -eq "payment_proof") {
                $hasProofCol = $true
                break
            }
        }
        $migReader.Close()
        $migCmd.Dispose()

        if (-not $hasProofCol) {
            $alterCmd = $conn.CreateCommand()
            $alterCmd.CommandText = "ALTER TABLE orders ADD COLUMN payment_proof TEXT;"
            $alterCmd.ExecuteNonQuery() | Out-Null
            $alterCmd.Dispose()
            Write-Host "[DB] Migrated orders table: added payment_proof column"
        }

        # Seed initial admin user if not exists
        $adminEmail = "candyblush66@gmail.com"
        $adminCmd = $conn.CreateCommand()
        $adminCmd.CommandText = "SELECT COUNT(*) FROM admins WHERE email = @email"
        $adminCmd.Parameters.AddWithValue("@email", $adminEmail) | Out-Null
        $adminExists = [int]$adminCmd.ExecuteScalar()
        $adminCmd.Dispose()

        if ($adminExists -eq 0) {
            $h = Hash-Password "candyblush.2026"
            $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
            $insCmd = $conn.CreateCommand()
            $insCmd.CommandText = "INSERT INTO admins (email, password_hash, salt, created_at) VALUES (@email, @hash, @salt, @created)"
            $insCmd.Parameters.AddWithValue("@email", $adminEmail) | Out-Null
            $insCmd.Parameters.AddWithValue("@hash", $h.Hash) | Out-Null
            $insCmd.Parameters.AddWithValue("@salt", $h.Salt) | Out-Null
            $insCmd.Parameters.AddWithValue("@created", $now) | Out-Null
            $insCmd.ExecuteNonQuery() | Out-Null
            $insCmd.Dispose()
            Write-Host "[DB] Admin initial user seeded ($adminEmail)"
        }

        if (Get-Command Initialize-UserDatabase -ErrorAction SilentlyContinue) {
            Initialize-UserDatabase $conn
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Generate-OrderNumber($store) {
    $prefix = if ($store -match "Roma") { "RB" } else { "CB" }
    $datePart = (Get-Date).ToString("yyyyMMdd")
    $randPart = (Get-Random -Minimum 1000 -Maximum 9999)
    return "$prefix-$datePart-$randPart"
}

function Save-PaymentProofImage($orderNumber, $dataUrl) {
    if ([string]::IsNullOrWhiteSpace($dataUrl)) { return "" }

    if ($dataUrl -notmatch "^(?i)data:image/(jpeg|jpg|png|webp|gif);base64,(.+)$") {
        throw "Formato de imagen inválido. Usa JPG, PNG, WEBP o GIF."
    }

    $mimeSub = $matches[1].ToLower()
    $b64 = $matches[2]
    $ext = switch ($mimeSub) {
        "jpeg" { ".jpg" }
        "jpg"  { ".jpg" }
        "png"  { ".png" }
        "webp" { ".webp" }
        "gif"  { ".gif" }
        default { ".jpg" }
    }

    $bytes = [Convert]::FromBase64String($b64)
    $maxBytes = 8 * 1024 * 1024
    if ($bytes.Length -gt $maxBytes) {
        throw "La imagen del comprobante excede el límite permitido de 8 MB."
    }

    if (-not (Test-Path $receiptsDir)) {
        New-Item -ItemType Directory -Path $receiptsDir -Force | Out-Null
    }

    $safeOrder = $orderNumber -replace '[^A-Za-z0-9\-]', ''
    $fileName = "$safeOrder$ext"
    $destPath = Join-Path $receiptsDir $fileName
    [System.IO.File]::WriteAllBytes($destPath, $bytes)
    return $fileName
}

function Create-Order($data, $userId = $null) {
    $conn = Get-DbConnection
    $trans = $conn.BeginTransaction()
    $proofFile = ""
    try {
        $store = if ($data.store -match "Roma") { "Roma's Beauty" } else { "Candy Blush" }
        
        # Ensure unique order number
        $orderNumber = ""
        $isUnique = $false
        while (-not $isUnique) {
            $orderNumber = Generate-OrderNumber $store
            $checkCmd = $conn.CreateCommand()
            $checkCmd.Transaction = $trans
            $checkCmd.CommandText = "SELECT COUNT(*) FROM orders WHERE order_number = @num"
            $checkCmd.Parameters.AddWithValue("@num", $orderNumber) | Out-Null
            $c = [int]$checkCmd.ExecuteScalar()
            $checkCmd.Dispose()
            if ($c -eq 0) { $isUnique = $true }
        }

        if ($data.paymentProofBase64) {
            $proofFile = Save-PaymentProofImage $orderNumber ([string]$data.paymentProofBase64)
        }

        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $activeBcv = Get-ActiveBcvRate
        $bcvRate = if ($activeBcv -and [double]$activeBcv.rate -gt 0) {
            [double]$activeBcv.rate
        } elseif ($data.bcvRate) {
            [double]$data.bcvRate
        } else {
            46.50
        }
        $totalUsd = [double]$data.totalUsd
        $totalBs = [Math]::Round(($totalUsd * $bcvRate), 2)

        $insCmd = $conn.CreateCommand()
        $insCmd.Transaction = $trans
        $insCmd.CommandText = @"
INSERT INTO orders (
    order_number, store, user_id, customer_name, customer_phone, customer_email,
    delivery_city, delivery_agency, delivery_address, delivery_type,
    payment_method, payment_reference, payment_proof, total_usd, total_bs, bcv_rate,
    status, notes, created_at, updated_at
) VALUES (
    @order_number, @store, @user_id, @customer_name, @customer_phone, @customer_email,
    @delivery_city, @delivery_agency, @delivery_address, @delivery_type,
    @payment_method, @payment_reference, @payment_proof, @total_usd, @total_bs, @bcv_rate,
    'VERIFICACIÓN', @notes, @created_at, @updated_at
);
SELECT last_insert_rowid();
"@
        $insCmd.Parameters.AddWithValue("@order_number", $orderNumber) | Out-Null
        $insCmd.Parameters.AddWithValue("@store", $store) | Out-Null
        $uidParam = if ($userId) { [int]$userId } else { [DBNull]::Value }
        $insCmd.Parameters.AddWithValue("@user_id", $uidParam) | Out-Null
        $insCmd.Parameters.AddWithValue("@customer_name", [string]$data.customerName) | Out-Null
        $insCmd.Parameters.AddWithValue("@customer_phone", [string]$data.customerPhone) | Out-Null
        $insCmd.Parameters.AddWithValue("@customer_email", [string]$data.customerEmail) | Out-Null
        $insCmd.Parameters.AddWithValue("@delivery_city", [string]$data.deliveryCity) | Out-Null
        $insCmd.Parameters.AddWithValue("@delivery_agency", [string]$data.deliveryAgency) | Out-Null
        $insCmd.Parameters.AddWithValue("@delivery_address", [string]$data.deliveryAddress) | Out-Null
        $delivType = if ($data.deliveryType) { [string]$data.deliveryType } else { 'fisico' }
        $insCmd.Parameters.AddWithValue("@delivery_type", $delivType) | Out-Null
        $insCmd.Parameters.AddWithValue("@payment_method", [string]$data.paymentMethod) | Out-Null
        $insCmd.Parameters.AddWithValue("@payment_reference", [string]$data.paymentReference) | Out-Null
        $insCmd.Parameters.AddWithValue("@payment_proof", $proofFile) | Out-Null
        $insCmd.Parameters.AddWithValue("@total_usd", $totalUsd) | Out-Null
        $insCmd.Parameters.AddWithValue("@total_bs", $totalBs) | Out-Null
        $insCmd.Parameters.AddWithValue("@bcv_rate", $bcvRate) | Out-Null
        $insCmd.Parameters.AddWithValue("@notes", [string]$data.notes) | Out-Null
        $insCmd.Parameters.AddWithValue("@created_at", $now) | Out-Null
        $insCmd.Parameters.AddWithValue("@updated_at", $now) | Out-Null

        $orderId = [long]$insCmd.ExecuteScalar()
        $insCmd.Dispose()

        # Insert items
        if ($data.items) {
            foreach ($item in $data.items) {
                $qty = [int]$item.qty
                if ($qty -lt 1) { $qty = 1 }
                $unitPrice = [double]$item.price
                $lineTotal = [Math]::Round(($unitPrice * $qty), 2)

                $itemCmd = $conn.CreateCommand()
                $itemCmd.Transaction = $trans
                $itemCmd.CommandText = @"
INSERT INTO order_items (
    order_id, product_id, product_name, product_sku, product_brand,
    product_type, quantity, unit_price_usd, line_total_usd
) VALUES (
    @order_id, @product_id, @product_name, @product_sku, @product_brand,
    @product_type, @quantity, @unit_price_usd, @line_total_usd
);
"@
                $itemCmd.Parameters.AddWithValue("@order_id", $orderId) | Out-Null
                $itemCmd.Parameters.AddWithValue("@product_id", [string]$item.id) | Out-Null
                $itemCmd.Parameters.AddWithValue("@product_name", [string]$item.name) | Out-Null
                $itemCmd.Parameters.AddWithValue("@product_sku", [string]$item.sku) | Out-Null
                $itemCmd.Parameters.AddWithValue("@product_brand", [string]$item.brand) | Out-Null
                $itemCmd.Parameters.AddWithValue("@product_type", [string]$item.type) | Out-Null
                $itemCmd.Parameters.AddWithValue("@quantity", $qty) | Out-Null
                $itemCmd.Parameters.AddWithValue("@unit_price_usd", $unitPrice) | Out-Null
                $itemCmd.Parameters.AddWithValue("@line_total_usd", $lineTotal) | Out-Null
                $itemCmd.ExecuteNonQuery() | Out-Null
                $itemCmd.Dispose()

                if ($userId -and (([string]$item.type -eq "digital") -or ([string]$item.id -like "course-*"))) {
                    if (Get-Command Upsert-OrderCourseEnrollmentInTransaction -ErrorAction SilentlyContinue) {
                        Upsert-OrderCourseEnrollmentInTransaction $conn $trans ([int]$userId) $orderId $item $now
                    }
                }
            }
        }

        $trans.Commit()

        return @{
            success = $true
            orderId = $orderId
            userId = if ($userId) { [int]$userId } else { $null }
            orderNumber = $orderNumber
            store = $store
            status = 'VERIFICACIÓN'
            paymentProof = $proofFile
            totalUsd = $totalUsd
            totalBs = $totalBs
            bcvRate = $bcvRate
            createdAt = $now
        }
    } catch {
        try { $trans.Rollback() } catch {}
        if ($proofFile) {
            try {
                $orphanPath = Join-Path $receiptsDir $proofFile
                if (Test-Path $orphanPath) { Remove-Item $orphanPath -Force }
            } catch {}
        }
        throw $_
    } finally {
        $trans.Dispose()
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-Order-ByNumber($orderNumber) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM orders WHERE order_number = @num"
        $cmd.Parameters.AddWithValue("@num", $orderNumber) | Out-Null
        $reader = $cmd.ExecuteReader()
        if (-not $reader.Read()) {
            $reader.Close()
            $cmd.Dispose()
            return $null
        }

        $order = @{
            id = [int]$reader["id"]
            userId = if ($reader["user_id"] -is [DBNull]) { $null } else { [int]$reader["user_id"] }
            orderNumber = [string]$reader["order_number"]
            store = [string]$reader["store"]
            customerName = [string]$reader["customer_name"]
            customerPhone = [string]$reader["customer_phone"]
            customerEmail = [string]$reader["customer_email"]
            deliveryCity = [string]$reader["delivery_city"]
            deliveryAgency = [string]$reader["delivery_agency"]
            deliveryAddress = [string]$reader["delivery_address"]
            deliveryType = [string]$reader["delivery_type"]
            paymentMethod = [string]$reader["payment_method"]
            paymentReference = [string]$reader["payment_reference"]
            paymentProof = if ($reader["payment_proof"] -is [DBNull]) { "" } else { [string]$reader["payment_proof"] }
            totalUsd = [double]$reader["total_usd"]
            totalBs = [double]$reader["total_bs"]
            bcvRate = [double]$reader["bcv_rate"]
            status = [string]$reader["status"]
            notes = [string]$reader["notes"]
            createdAt = [string]$reader["created_at"]
            updatedAt = [string]$reader["updated_at"]
            items = @()
        }
        $reader.Close()
        $cmd.Dispose()

        # Fetch items
        $iCmd = $conn.CreateCommand()
        $iCmd.CommandText = "SELECT * FROM order_items WHERE order_id = @oid"
        $iCmd.Parameters.AddWithValue("@oid", $order.id) | Out-Null
        $iReader = $iCmd.ExecuteReader()
        while ($iReader.Read()) {
            $order.items += @{
                id = [int]$iReader["id"]
                productId = [string]$iReader["product_id"]
                productName = [string]$iReader["product_name"]
                productSku = [string]$iReader["product_sku"]
                productBrand = [string]$iReader["product_brand"]
                productType = [string]$iReader["product_type"]
                quantity = [int]$iReader["quantity"]
                unitPriceUsd = [double]$iReader["unit_price_usd"]
                lineTotalUsd = [double]$iReader["line_total_usd"]
            }
        }
        $iReader.Close()
        $iCmd.Dispose()

        return $order
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-Order-ById($orderId) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT * FROM orders WHERE id = @id"
        $cmd.Parameters.AddWithValue("@id", $orderId) | Out-Null
        $reader = $cmd.ExecuteReader()
        if (-not $reader.Read()) {
            $reader.Close()
            $cmd.Dispose()
            return $null
        }

        $order = @{
            id = [int]$reader["id"]
            userId = if ($reader["user_id"] -is [DBNull]) { $null } else { [int]$reader["user_id"] }
            orderNumber = [string]$reader["order_number"]
            store = [string]$reader["store"]
            customerName = [string]$reader["customer_name"]
            customerPhone = [string]$reader["customer_phone"]
            customerEmail = [string]$reader["customer_email"]
            deliveryCity = [string]$reader["delivery_city"]
            deliveryAgency = [string]$reader["delivery_agency"]
            deliveryAddress = [string]$reader["delivery_address"]
            deliveryType = [string]$reader["delivery_type"]
            paymentMethod = [string]$reader["payment_method"]
            paymentReference = [string]$reader["payment_reference"]
            paymentProof = if ($reader["payment_proof"] -is [DBNull]) { "" } else { [string]$reader["payment_proof"] }
            totalUsd = [double]$reader["total_usd"]
            totalBs = [double]$reader["total_bs"]
            bcvRate = [double]$reader["bcv_rate"]
            status = [string]$reader["status"]
            notes = [string]$reader["notes"]
            createdAt = [string]$reader["created_at"]
            updatedAt = [string]$reader["updated_at"]
            items = @()
        }
        $reader.Close()
        $cmd.Dispose()

        # Fetch items
        $iCmd = $conn.CreateCommand()
        $iCmd.CommandText = "SELECT * FROM order_items WHERE order_id = @oid"
        $iCmd.Parameters.AddWithValue("@oid", $order.id) | Out-Null
        $iReader = $iCmd.ExecuteReader()
        while ($iReader.Read()) {
            $order.items += @{
                id = [int]$iReader["id"]
                productId = [string]$iReader["product_id"]
                productName = [string]$iReader["product_name"]
                productSku = [string]$iReader["product_sku"]
                productBrand = [string]$iReader["product_brand"]
                productType = [string]$iReader["product_type"]
                quantity = [int]$iReader["quantity"]
                unitPriceUsd = [double]$iReader["unit_price_usd"]
                lineTotalUsd = [double]$iReader["line_total_usd"]
            }
        }
        $iReader.Close()
        $iCmd.Dispose()

        return $order
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-Orders($store = $null, $status = $null, $searchTerm = $null, $dateFrom = $null, $dateTo = $null) {
    $conn = Get-DbConnection
    try {
        $whereClauses = @()
        $params = @{}

        if ($store -and $store -ne "Todas" -and $store -ne "all") {
            $whereClauses += "store = @store"
            $params["@store"] = $store
        }

        if ($status -and $status -ne "Todos" -and $status -ne "all") {
            $whereClauses += "status = @status"
            $params["@status"] = $status
        }

        if ($searchTerm -and -not [string]::IsNullOrWhiteSpace($searchTerm)) {
            $whereClauses += "(order_number LIKE @term OR customer_name LIKE @term OR customer_phone LIKE @term OR customer_email LIKE @term)"
            $params["@term"] = "%$searchTerm%"
        }

        if ($dateFrom -and -not [string]::IsNullOrWhiteSpace($dateFrom)) {
            $whereClauses += "created_at >= @dateFrom"
            $params["@dateFrom"] = "$dateFrom 00:00:00"
        }

        if ($dateTo -and -not [string]::IsNullOrWhiteSpace($dateTo)) {
            $whereClauses += "created_at <= @dateTo"
            $params["@dateTo"] = "$dateTo 23:59:59"
        }

        $whereSql = if ($whereClauses.Count -gt 0) { "WHERE " + ($whereClauses -join " AND ") } else { "" }
        $sql = "SELECT * FROM orders $whereSql ORDER BY id DESC"

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = $sql
        foreach ($k in $params.Keys) {
            $cmd.Parameters.AddWithValue($k, $params[$k]) | Out-Null
        }

        $reader = $cmd.ExecuteReader()
        $orders = @()
        while ($reader.Read()) {
            $orders += @{
                id = [int]$reader["id"]
                userId = if ($reader["user_id"] -is [DBNull]) { $null } else { [int]$reader["user_id"] }
                orderNumber = [string]$reader["order_number"]
                store = [string]$reader["store"]
                customerName = [string]$reader["customer_name"]
                customerPhone = [string]$reader["customer_phone"]
                customerEmail = [string]$reader["customer_email"]
                deliveryCity = [string]$reader["delivery_city"]
                deliveryAgency = [string]$reader["delivery_agency"]
                deliveryAddress = [string]$reader["delivery_address"]
                deliveryType = [string]$reader["delivery_type"]
                paymentMethod = [string]$reader["payment_method"]
                paymentReference = [string]$reader["payment_reference"]
                paymentProof = if ($reader["payment_proof"] -is [DBNull]) { "" } else { [string]$reader["payment_proof"] }
                totalUsd = [double]$reader["total_usd"]
                totalBs = [double]$reader["total_bs"]
                bcvRate = [double]$reader["bcv_rate"]
                status = [string]$reader["status"]
                notes = [string]$reader["notes"]
                createdAt = [string]$reader["created_at"]
                updatedAt = [string]$reader["updated_at"]
            }
        }
        $reader.Close()
        $cmd.Dispose()

        return $orders
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-Orders-Stats {
    $conn = Get-DbConnection
    try {
        $stats = @{
            total = 0
            verificacion = 0
            verificado = 0
            enviado = 0
            candyBlush = 0
            romasBeauty = 0
        }

        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT COUNT(*) FROM orders"
        $stats.total = [int]$cmd.ExecuteScalar()

        $cmd.CommandText = "SELECT COUNT(*) FROM orders WHERE status = 'VERIFICACIÓN'"
        $stats.verificacion = [int]$cmd.ExecuteScalar()

        $cmd.CommandText = "SELECT COUNT(*) FROM orders WHERE status = 'VERIFICADO'"
        $stats.verificado = [int]$cmd.ExecuteScalar()

        $cmd.CommandText = "SELECT COUNT(*) FROM orders WHERE status = 'ENVIADO'"
        $stats.enviado = [int]$cmd.ExecuteScalar()

        $cmd.CommandText = "SELECT COUNT(*) FROM orders WHERE store = 'Candy Blush'"
        $stats.candyBlush = [int]$cmd.ExecuteScalar()

        $cmd.CommandText = "SELECT COUNT(*) FROM orders WHERE store = 'Roma''s Beauty'"
        $stats.romasBeauty = [int]$cmd.ExecuteScalar()

        $cmd.Dispose()
        return $stats
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Update-OrderStatus($orderId, $newStatus) {
    $validStatuses = @("VERIFICACIÓN", "VERIFICADO", "ENVIADO")
    if ($validStatuses -notcontains $newStatus) {
        throw "Estado no válido: '$newStatus'. Los estados permitidos son: VERIFICACIÓN, VERIFICADO, ENVIADO."
    }

    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "UPDATE orders SET status = @status, updated_at = @updated WHERE id = @id"
        $cmd.Parameters.AddWithValue("@status", $newStatus) | Out-Null
        $cmd.Parameters.AddWithValue("@updated", $now) | Out-Null
        $cmd.Parameters.AddWithValue("@id", $orderId) | Out-Null
        $rows = $cmd.ExecuteNonQuery()
        $cmd.Dispose()

        if ($rows -gt 0 -and (Get-Command Sync-CourseEnrollmentsForOrder -ErrorAction SilentlyContinue)) {
            Sync-CourseEnrollmentsForOrder $conn $orderId $newStatus $now
        }

        return ($rows -gt 0)
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Authenticate-Admin($email, $password) {
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT id, email, password_hash, salt FROM admins WHERE email = @email"
        $cmd.Parameters.AddWithValue("@email", $email.Trim()) | Out-Null
        $reader = $cmd.ExecuteReader()
        if (-not $reader.Read()) {
            $reader.Close()
            $cmd.Dispose()
            return $null
        }

        $adminId = [int]$reader["id"]
        $adminEmail = [string]$reader["email"]
        $hash = [string]$reader["password_hash"]
        $salt = [string]$reader["salt"]
        $reader.Close()
        $cmd.Dispose()

        $isValid = Verify-Password $password $salt $hash
        if (-not $isValid) { return $null }

        # Generate secure random session token
        $tokenBytes = New-Object byte[] 32
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $rng.GetBytes($tokenBytes)
        $token = [System.BitConverter]::ToString($tokenBytes).Replace("-", "").ToLower()

        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $expires = (Get-Date).AddDays(7).ToString("yyyy-MM-dd HH:mm:ss")

        $sessCmd = $conn.CreateCommand()
        $sessCmd.CommandText = "INSERT INTO sessions (token, admin_id, created_at, expires_at) VALUES (@token, @adminId, @created, @expires)"
        $sessCmd.Parameters.AddWithValue("@token", $token) | Out-Null
        $sessCmd.Parameters.AddWithValue("@adminId", $adminId) | Out-Null
        $sessCmd.Parameters.AddWithValue("@created", $now) | Out-Null
        $sessCmd.Parameters.AddWithValue("@expires", $expires) | Out-Null
        $sessCmd.ExecuteNonQuery() | Out-Null
        $sessCmd.Dispose()

        return @{
            token = $token
            email = $adminEmail
            expiresAt = $expires
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Validate-Session($token) {
    if (-not $token) { return $null }
    $conn = Get-DbConnection
    try {
        $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = @"
SELECT s.token, a.id, a.email, s.expires_at 
FROM sessions s 
JOIN admins a ON s.admin_id = a.id 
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
            adminId = [int]$reader["id"]
            email = [string]$reader["email"]
            expiresAt = [string]$reader["expires_at"]
        }
        $reader.Close()
        $cmd.Dispose()
        return $session
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Revoke-Session($token) {
    if (-not $token) { return }
    $conn = Get-DbConnection
    try {
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "DELETE FROM sessions WHERE token = @token"
        $cmd.Parameters.AddWithValue("@token", $token) | Out-Null
        $cmd.ExecuteNonQuery() | Out-Null
        $cmd.Dispose()
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Get-ActiveBcvRate {
    $conn = Get-DbConnection
    try {
        $map = @{}
        $latestUpdatedAt = ""
        $latestUpdatedBy = ""
        $cmd = $conn.CreateCommand()
        $cmd.CommandText = "SELECT key, value, updated_at, updated_by FROM site_settings WHERE key LIKE 'bcv_%'"
        $reader = $cmd.ExecuteReader()
        while ($reader.Read()) {
            $k = [string]$reader["key"]
            $map[$k] = [string]$reader["value"]
            if ($k -eq "bcv_rate") {
                $latestUpdatedAt = [string]$reader["updated_at"]
                $latestUpdatedBy = if ($reader["updated_by"] -is [DBNull]) { "" } else { [string]$reader["updated_by"] }
            }
        }
        $reader.Close()
        $cmd.Dispose()

        $rateVal = 46.50
        if ($map.ContainsKey("bcv_rate")) {
            [double]$parsed = 0
            if ([double]::TryParse($map["bcv_rate"], [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsed) -and $parsed -gt 0) {
                $rateVal = [Math]::Round($parsed, 4)
            }
        }
        $rateRaw = if ($map.ContainsKey("bcv_rate_raw") -and $map["bcv_rate_raw"]) { $map["bcv_rate_raw"] } else { $rateVal.ToString("0.0000", [System.Globalization.CultureInfo]::GetCultureInfo("es-VE")) }
        $valueDate = if ($map.ContainsKey("bcv_value_date")) { $map["bcv_value_date"] } else { "" }
        $valueDateIso = if ($map.ContainsKey("bcv_value_date_iso")) { $map["bcv_value_date_iso"] } else { "" }
        $source = if ($map.ContainsKey("bcv_source") -and $map["bcv_source"]) { $map["bcv_source"] } else { "initial" }

        return @{
            rate         = $rateVal
            rateRaw      = $rateRaw
            valueDate    = $valueDate
            valueDateIso = $valueDateIso
            source       = $source
            sourceUrl    = "https://www.bcv.org.ve/"
            updatedAt    = $latestUpdatedAt
            updatedBy    = $latestUpdatedBy
        }
    } finally {
        $conn.Close()
        $conn.Dispose()
    }
}

function Set-ActiveBcvRate($rate, $rateRaw = "", $valueDate = "", $valueDateIso = "", $source = "bcv.org.ve", $updatedBy = "admin") {
    $parsedRate = [Math]::Round([double]$rate, 4)
    if ($parsedRate -le 0) {
        throw "La tasa BCV debe ser mayor que cero."
    }

    $rateStr = $parsedRate.ToString("0.####", [System.Globalization.CultureInfo]::InvariantCulture)
    $rawClean = if ([string]::IsNullOrWhiteSpace($rateRaw)) {
        $parsedRate.ToString("0.0000", [System.Globalization.CultureInfo]::GetCultureInfo("es-VE"))
    } else {
        [string]$rateRaw.Trim()
    }

    $now = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $conn = Get-DbConnection
    $trans = $conn.BeginTransaction()
    try {
        $entries = @(
            @("bcv_rate", $rateStr),
            @("bcv_rate_raw", $rawClean),
            @("bcv_value_date", ([string]$valueDate).Trim()),
            @("bcv_value_date_iso", ([string]$valueDateIso).Trim()),
            @("bcv_source", ([string]$source).Trim())
        )
        foreach ($pair in $entries) {
            $cmd = $conn.CreateCommand()
            $cmd.Transaction = $trans
            $cmd.CommandText = "INSERT OR REPLACE INTO site_settings (key, value, updated_at, updated_by) VALUES (@k, @v, @u, @by)"
            $cmd.Parameters.AddWithValue("@k", $pair[0]) | Out-Null
            $cmd.Parameters.AddWithValue("@v", $pair[1]) | Out-Null
            $cmd.Parameters.AddWithValue("@u", $now) | Out-Null
            $cmd.Parameters.AddWithValue("@by", ([string]$updatedBy)) | Out-Null
            $cmd.ExecuteNonQuery() | Out-Null
            $cmd.Dispose()
        }
        $trans.Commit()
    } catch {
        try { $trans.Rollback() } catch {}
        throw $_
    } finally {
        $trans.Dispose()
        $conn.Close()
        $conn.Dispose()
    }

    return (Get-ActiveBcvRate)
}

function Fetch-OfficialBcvRate {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $resp = Invoke-WebRequest -Uri "https://www.bcv.org.ve/" -UseBasicParsing -TimeoutSec 15 -Headers @{
            "User-Agent" = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
            "Accept"     = "text/html,application/xhtml+xml"
        }
        $html = [string]$resp.Content
        if ([string]::IsNullOrWhiteSpace($html)) {
            return @{ ok = $false; error = "El portal del BCV devolvió una respuesta vacía." }
        }

        $mUsd = [regex]::Match($html, 'id="dolar"[\s\S]{0,900}?<strong[^>]*>\s*([0-9.,]+)\s*</strong>', 'IgnoreCase')
        if (-not $mUsd.Success) {
            return @{ ok = $false; error = "No se encontró el bloque oficial del dólar (USD) en bcv.org.ve." }
        }

        $rawStr = $mUsd.Groups[1].Value.Trim()
        $normStr = if ($rawStr.Contains(",")) {
            ($rawStr -replace '\.', '') -replace ',', '.'
        } else {
            $rawStr
        }

        [double]$parsedVal = 0
        if (-not [double]::TryParse($normStr, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$parsedVal) -or $parsedVal -le 0) {
            return @{ ok = $false; error = "No se pudo interpretar el valor numérico del USD ($rawStr)." }
        }

        $rate = [Math]::Round($parsedVal, 4)

        $valueDate = ""
        $valueDateIso = ""
        $mDate = [regex]::Match($html, 'Fecha\s*Valor:\s*<span[^>]*content="([^"]+)"[^>]*>([^<]+)<', 'IgnoreCase')
        if ($mDate.Success) {
            $valueDateIso = $mDate.Groups[1].Value.Trim()
            $valueDate = ($mDate.Groups[2].Value -replace '\s+', ' ').Trim()
        } else {
            $mDateFallback = [regex]::Match($html, 'class="date-display-single"[^>]*>([^<]+)<', 'IgnoreCase')
            if ($mDateFallback.Success) {
                $valueDate = ($mDateFallback.Groups[1].Value -replace '\s+', ' ').Trim()
            }
        }

        return @{
            ok           = $true
            rate         = $rate
            rateRaw      = $rawStr
            rateDisplay2 = $rate.ToString("0.00", [System.Globalization.CultureInfo]::InvariantCulture)
            valueDate    = $valueDate
            valueDateIso = $valueDateIso
            sourceUrl    = "https://www.bcv.org.ve/"
            fetchedAt    = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        }
    } catch {
        return @{
            ok    = $false
            error = "Error conectando con bcv.org.ve: $($_.Exception.Message)"
        }
    }
}

# Auto-initialize on dot-source
Initialize-Database
