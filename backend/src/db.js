const mysql = require("mysql2/promise");

const REQUIRED_DB_ENV = ["DB_HOST", "DB_USER", "DB_PASSWORD", "DB_NAME"];

const CREATE_SUPPORT_TICKET_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS SupportTicket (
  ticketId CHAR(36) PRIMARY KEY,
  requesterId VARCHAR(100) NOT NULL,
  requesterName VARCHAR(150) NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  category VARCHAR(50) NOT NULL,
  priority ENUM('Low', 'Medium', 'High', 'Critical') NOT NULL DEFAULT 'Medium',
  status ENUM('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
  assignedTo VARCHAR(100) NULL,
  resolutionNote TEXT NULL,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  resolvedAt DATETIME NULL,
  closedAt DATETIME NULL,
  INDEX idx_requester (requesterId),
  INDEX idx_status (status),
  INDEX idx_priority (priority),
  INDEX idx_created_at (createdAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

let pool = null;
let initialized = false;
let initPromise = null;

function getMissingEnvVars() {
  return REQUIRED_DB_ENV.filter((key) => {
    const value = process.env[key];
    return value === undefined || value === "";
  });
}

function getPool() {
  if (pool) {
    return pool;
  }

  const missing = getMissingEnvVars();
  if (missing.length > 0) {
    const error = new Error(
      `Missing required database environment variables: ${missing.join(", ")}`
    );
    error.code = "DB_CONFIG_MISSING";
    throw error;
  }

  const sslEnabled =
    String(process.env.DB_SSL || "").trim().toLowerCase() === "true";

  pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 10,
    queueLimit: 0,
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 5000,
    timezone: "Z",
    ...(sslEnabled ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  return pool;
}

async function initDatabase() {
  if (initialized) {
    return;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const dbPool = getPool();
    await dbPool.query(CREATE_SUPPORT_TICKET_TABLE_SQL);
    initialized = true;
    console.log("Database initialized: SupportTicket table is ready");
  })();

  try {
    await initPromise;
  } finally {
    initPromise = null;
  }
}

async function initDatabaseWithRetry(maxAttempts = 5, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await initDatabase();
      return true;
    } catch (err) {
      console.error(
        `Database init attempt ${attempt}/${maxAttempts} failed: ${err.message}`
      );
      if (err.code === "DB_CONFIG_MISSING" || attempt === maxAttempts) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return false;
}

async function ensureDatabaseReady() {
  if (!initialized) {
    await initDatabase();
  }
  return getPool();
}

async function checkDatabaseHealth() {
  const dbPool = getPool();
  await dbPool.query({ sql: "SELECT 1 AS ok", timeout: 3000 });
  if (!initialized) {
    await initDatabase();
  }
  return true;
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
    initialized = false;
  }
}

module.exports = {
  getPool,
  initDatabase,
  initDatabaseWithRetry,
  ensureDatabaseReady,
  checkDatabaseHealth,
  closePool,
};
