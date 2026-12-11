const express = require("express");
const { randomUUID } = require("crypto");
const { ensureDatabaseReady } = require("../db");

const router = express.Router();

const PRIORITY_MAP = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

const ALLOWED_PRIORITIES = Object.values(PRIORITY_MAP);

const ALLOWED_STATUSES = [
  "OPEN",
  "ASSIGNED",
  "IN_PROGRESS",
  "RESOLVED",
  "CLOSED",
  "CANCELLED",
];

const NON_CANCELLABLE_STATUSES = new Set(["RESOLVED", "CLOSED", "CANCELLED"]);

function normalizePriority(value) {
  if (typeof value !== "string") return null;
  return PRIORITY_MAP[value.trim().toLowerCase()] || null;
}

function normalizeStatus(value) {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return ALLOWED_STATUSES.includes(upper) ? upper : null;
}

function getUserRole(req) {
  const raw = req.header("x-user-role");
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "requester") return "requester";
  if (
    normalized === "staff" ||
    normalized === "it_staff" ||
    normalized === "it_support" ||
    normalized === "admin"
  ) {
    return "staff";
  }
  return "invalid";
}

function validateStringField(value, fieldName, maxLength, required = false) {
  if (value === undefined || value === null) {
    if (required) {
      return `${fieldName} is required`;
    }
    return null;
  }
  if (typeof value !== "string") {
    return `${fieldName} must be a string`;
  }
  const trimmed = value.trim();
  if (required && trimmed.length === 0) {
    return `${fieldName} cannot be empty`;
  }
  if (maxLength && trimmed.length > maxLength) {
    return `${fieldName} must be at most ${maxLength} characters`;
  }
  return null;
}

function formatTicketRow(row) {
  if (!row) return null;
  return {
    ticketId: row.ticketId,
    requesterId: row.requesterId,
    requesterName: row.requesterName,
    title: row.title,
    description: row.description,
    category: row.category,
    priority: row.priority,
    status: row.status,
    assignedTo: row.assignedTo,
    resolutionNote: row.resolutionNote,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
    closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null,
  };
}

// Validate role header if provided
router.use((req, res, next) => {
  const role = getUserRole(req);
  if (role === "invalid") {
    return res.status(400).json({
      message: "Invalid x-user-role header",
      allowedValues: ["requester", "staff"],
    });
  }
  req.userRole = role;
  return next();
});

// CREATE TICKET
router.post("/", async (req, res, next) => {
  try {
    const {
      requesterId,
      requesterName,
      title,
      description,
      category,
      priority,
    } = req.body || {};

    const validationErrors = [
      validateStringField(requesterId, "requesterId", 100, true),
      validateStringField(requesterName, "requesterName", 150, true),
      validateStringField(title, "title", 200, true),
      validateStringField(description, "description", 10000, true),
      validateStringField(category, "category", 50, true),
    ].filter(Boolean);

    if (validationErrors.length > 0) {
      return res.status(400).json({
        message: validationErrors[0],
        errors: validationErrors,
      });
    }

    let normalizedPriority = "Medium";
    if (priority !== undefined && priority !== null && priority !== "") {
      normalizedPriority = normalizePriority(priority);
      if (!normalizedPriority) {
        return res.status(400).json({
          message: "Invalid priority value",
          allowedValues: ALLOWED_PRIORITIES,
        });
      }
    }

    const db = await ensureDatabaseReady();
    const ticketId = randomUUID();

    await db.execute(
      `INSERT INTO SupportTicket
        (ticketId, requesterId, requesterName, title, description, category, priority, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN')`,
      [
        ticketId,
        requesterId.trim(),
        requesterName.trim(),
        title.trim(),
        description.trim(),
        category.trim(),
        normalizedPriority,
      ]
    );

    const [rows] = await db.execute(
      "SELECT * FROM SupportTicket WHERE ticketId = ?",
      [ticketId]
    );

    return res.status(201).json({
      message: "Ticket created successfully",
      ticket: formatTicketRow(rows[0]),
    });
  } catch (err) {
    return next(err);
  }
});

// READ ALL TICKETS (supports optional filtering by requesterId, status, priority, assignedTo, category)
router.get("/", async (req, res, next) => {
  try {
    const { requesterId, status, priority, assignedTo, category } = req.query;
    const conditions = [];
    const params = [];

    if (requesterId && String(requesterId).trim() !== "") {
      conditions.push("requesterId = ?");
      params.push(String(requesterId).trim());
    }

    if (status && String(status).trim() !== "") {
      const normalizedStatus = normalizeStatus(String(status));
      if (!normalizedStatus) {
        return res.status(400).json({
          message: "Invalid status filter",
          allowedValues: ALLOWED_STATUSES,
        });
      }
      conditions.push("status = ?");
      params.push(normalizedStatus);
    }

    if (priority && String(priority).trim() !== "") {
      const normalizedPriority = normalizePriority(String(priority));
      if (!normalizedPriority) {
        return res.status(400).json({
          message: "Invalid priority filter",
          allowedValues: ALLOWED_PRIORITIES,
        });
      }
      conditions.push("priority = ?");
      params.push(normalizedPriority);
    }

    if (assignedTo && String(assignedTo).trim() !== "") {
      conditions.push("assignedTo = ?");
      params.push(String(assignedTo).trim());
    }

    if (category && String(category).trim() !== "") {
      conditions.push("category = ?");
      params.push(String(category).trim());
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const db = await ensureDatabaseReady();
    const [rows] = await db.execute(
      `SELECT * FROM SupportTicket ${whereClause} ORDER BY createdAt DESC`,
      params
    );

    const tickets = rows.map(formatTicketRow);

    return res.status(200).json({
      count: tickets.length,
      tickets,
    });
  } catch (err) {
    return next(err);
  }
});

// READ A SINGLE TICKET
router.get("/:ticketId", async (req, res, next) => {
  try {
    const db = await ensureDatabaseReady();
    const [rows] = await db.execute(
      "SELECT * FROM SupportTicket WHERE ticketId = ?",
      [req.params.ticketId]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: "Ticket not found",
      });
    }

    return res.status(200).json(formatTicketRow(rows[0]));
  } catch (err) {
    return next(err);
  }
});

// UPDATE TICKET
router.put("/:ticketId", async (req, res, next) => {
  try {
    const db = await ensureDatabaseReady();
    const [existingRows] = await db.execute(
      "SELECT * FROM SupportTicket WHERE ticketId = ?",
      [req.params.ticketId]
    );

    if (existingRows.length === 0) {
      return res.status(404).json({
        message: "Ticket not found",
      });
    }

    const existing = existingRows[0];
    const {
      title,
      description,
      category,
      priority,
      status,
      assignedTo,
      resolutionNote,
    } = req.body || {};

    // Role-based restrictions when caller explicitly identifies as requester
    if (req.userRole === "requester") {
      const callerRequesterId = req.header("x-requester-id");
      if (callerRequesterId && existing.requesterId !== callerRequesterId.trim()) {
        return res.status(403).json({
          message: "Requesters can only update their own tickets",
        });
      }

      if (existing.status === "CLOSED" || existing.status === "CANCELLED") {
        return res.status(400).json({
          message: `Cannot edit a ${existing.status} ticket`,
        });
      }

      if (
        assignedTo !== undefined ||
        resolutionNote !== undefined ||
        priority !== undefined
      ) {
        return res.status(403).json({
          message:
            "Only IT Support Staff can assign technicians, change priority, or record resolution notes",
        });
      }

      if (status !== undefined) {
        const requestedStatus = normalizeStatus(status);
        const canCloseResolved =
          requestedStatus === "CLOSED" && existing.status === "RESOLVED";
        if (!canCloseResolved) {
          return res.status(403).json({
            message:
              "Requesters can only close a RESOLVED ticket (or use DELETE to cancel an eligible ticket)",
          });
        }
      }
    }

    const validationErrors = [
      title !== undefined ? validateStringField(title, "title", 200, true) : null,
      description !== undefined
        ? validateStringField(description, "description", 10000, true)
        : null,
      category !== undefined
        ? validateStringField(category, "category", 50, true)
        : null,
      assignedTo !== undefined && assignedTo !== null
        ? validateStringField(assignedTo, "assignedTo", 100, false)
        : null,
      resolutionNote !== undefined && resolutionNote !== null
        ? validateStringField(resolutionNote, "resolutionNote", 10000, false)
        : null,
    ].filter(Boolean);

    if (validationErrors.length > 0) {
      return res.status(400).json({
        message: validationErrors[0],
        errors: validationErrors,
      });
    }

    let normalizedPriority;
    if (priority !== undefined) {
      normalizedPriority = normalizePriority(priority);
      if (!normalizedPriority) {
        return res.status(400).json({
          message: "Invalid priority value",
          allowedValues: ALLOWED_PRIORITIES,
        });
      }
    }

    let normalizedStatus;
    if (status !== undefined) {
      normalizedStatus = normalizeStatus(status);
      if (!normalizedStatus) {
        return res.status(400).json({
          message: "Invalid status value",
          allowedValues: ALLOWED_STATUSES,
        });
      }
    }

    const updates = [];
    const params = [];

    if (title !== undefined) {
      updates.push("title = ?");
      params.push(title.trim());
    }
    if (description !== undefined) {
      updates.push("description = ?");
      params.push(description.trim());
    }
    if (category !== undefined) {
      updates.push("category = ?");
      params.push(category.trim());
    }
    if (normalizedPriority !== undefined) {
      updates.push("priority = ?");
      params.push(normalizedPriority);
    }

    let trimmedAssignee;
    if (assignedTo !== undefined) {
      trimmedAssignee =
        assignedTo === null || assignedTo.trim() === ""
          ? null
          : assignedTo.trim();
      updates.push("assignedTo = ?");
      params.push(trimmedAssignee);
    }

    if (resolutionNote !== undefined) {
      const trimmedNote =
        resolutionNote === null || resolutionNote.trim() === ""
          ? null
          : resolutionNote.trim();
      updates.push("resolutionNote = ?");
      params.push(trimmedNote);
    }

    // Auto-transition OPEN -> ASSIGNED if technician is assigned and no status was explicitly passed
    const effectiveStatus =
      normalizedStatus !== undefined
        ? normalizedStatus
        : trimmedAssignee && existing.status === "OPEN"
          ? "ASSIGNED"
          : undefined;

    if (effectiveStatus !== undefined) {
      updates.push("status = ?");
      params.push(effectiveStatus);

      if (effectiveStatus === "RESOLVED" && !existing.resolvedAt) {
        updates.push("resolvedAt = CURRENT_TIMESTAMP");
      }
      if (effectiveStatus === "CLOSED" && !existing.closedAt) {
        updates.push("closedAt = CURRENT_TIMESTAMP");
      }
    }

    if (updates.length === 0) {
      return res.status(400).json({
        message: "No valid fields provided for update",
      });
    }

    params.push(req.params.ticketId);
    await db.execute(
      `UPDATE SupportTicket SET ${updates.join(", ")} WHERE ticketId = ?`,
      params
    );

    const [updatedRows] = await db.execute(
      "SELECT * FROM SupportTicket WHERE ticketId = ?",
      [req.params.ticketId]
    );

    return res.status(200).json({
      message: "Ticket updated successfully",
      ticket: formatTicketRow(updatedRows[0]),
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE / CANCEL TICKET (SOFT DELETE)
router.delete("/:ticketId", async (req, res, next) => {
  try {
    const db = await ensureDatabaseReady();
    const [existingRows] = await db.execute(
      "SELECT * FROM SupportTicket WHERE ticketId = ?",
      [req.params.ticketId]
    );

    if (existingRows.length === 0) {
      return res.status(404).json({
        message: "Ticket not found",
      });
    }

    const existing = existingRows[0];

    if (req.userRole === "requester") {
      const callerRequesterId = req.header("x-requester-id");
      if (callerRequesterId && existing.requesterId !== callerRequesterId.trim()) {
        return res.status(403).json({
          message: "Requesters can only cancel their own tickets",
        });
      }
    }

    if (NON_CANCELLABLE_STATUSES.has(existing.status)) {
      return res.status(400).json({
        message: `Tickets with status ${existing.status} cannot be cancelled`,
      });
    }

    await db.execute(
      "UPDATE SupportTicket SET status = 'CANCELLED' WHERE ticketId = ?",
      [req.params.ticketId]
    );

    const [updatedRows] = await db.execute(
      "SELECT * FROM SupportTicket WHERE ticketId = ?",
      [req.params.ticketId]
    );

    return res.status(200).json({
      message: "Ticket cancelled successfully",
      ticket: formatTicketRow(updatedRows[0]),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
