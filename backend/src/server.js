const path = require("path");
const dotenv = require("dotenv");

// Load backend/.env first, then repo root .env as fallback (never overrides existing env vars)
dotenv.config({ path: path.resolve(__dirname, "../.env"), quiet: true });
dotenv.config({ path: path.resolve(__dirname, "../../.env"), quiet: true });

const express = require("express");
const {
  checkDatabaseHealth,
  initDatabaseWithRetry,
  closePool,
} = require("./db");
const ticketRoutes = require("./routes/tickets");

const app = express();

app.use(express.json({ limit: "1mb" }));

// Root endpoint
app.get("/", (req, res) => {
  res.status(200).json({
    service: "IT Support Ticketing System API",
    version: "1.0.0",
    endpoints: {
      health: "GET /health",
      tickets: "/api/tickets",
    },
  });
});

// Live health check (container + MySQL/RDS connectivity)
app.get("/health", async (req, res) => {
  const timestamp = new Date().toISOString();

  try {
    await checkDatabaseHealth();
    return res.status(200).json({
      status: "OK",
      service: "IT Support Ticketing API",
      database: "connected",
      timestamp,
    });
  } catch (err) {
    console.error("Health check failed:", err.message);
    return res.status(503).json({
      status: "ERROR",
      service: "IT Support Ticketing API",
      database: "disconnected",
      message: "Database connectivity check failed",
      timestamp,
    });
  }
});

// Ticket API routes
app.use("/api/tickets", ticketRoutes);

// 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({
    message: `Route ${req.method} ${req.originalUrl} not found`,
  });
});

// Central error handler (handles malformed JSON, DB unavailability, unexpected errors)
app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({
      message: "Invalid JSON payload",
    });
  }

  const dbUnavailableCodes = new Set([
    "DB_CONFIG_MISSING",
    "ECONNREFUSED",
    "ECONNRESET",
    "EHOSTUNREACH",
    "ETIMEDOUT",
    "ENOTFOUND",
    "PROTOCOL_CONNECTION_LOST",
    "PROTOCOL_SEQUENCE_TIMEOUT",
    "ER_ACCESS_DENIED_ERROR",
    "ER_BAD_DB_ERROR",
  ]);

  if (err && dbUnavailableCodes.has(err.code)) {
    console.error("Database error:", err.code, err.message);
    return res.status(503).json({
      message: "Database service unavailable",
    });
  }

  console.error("Unhandled server error:", err);
  return res.status(500).json({
    message: "Internal server error",
  });
});

const PORT = Number(process.env.PORT) || 3000;

function startServer() {
  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server is running on port ${PORT}`);
    const retries = Number(process.env.DB_INIT_RETRIES) || 5;
    const delayMs = Number(process.env.DB_INIT_RETRY_DELAY_MS) || 2000;
    initDatabaseWithRetry(retries, delayMs);
  });

  async function shutdown(signal) {
    console.log(`Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await closePool();
      } catch (err) {
        console.error("Error closing DB pool:", err.message);
      }
      process.exit(0);
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
