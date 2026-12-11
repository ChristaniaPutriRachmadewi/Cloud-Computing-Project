import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";

const CATEGORIES = ["Hardware", "Software", "Network", "Account", "Other"];
const PRIORITIES = ["Low", "Medium", "High", "Critical"];
const STATUSES = [
  "OPEN",
  "ASSIGNED",
  "IN_PROGRESS",
  "RESOLVED",
  "CLOSED",
  "CANCELLED",
];

const INITIAL_FORM = {
  requesterId: "",
  requesterName: "",
  title: "",
  description: "",
  category: "",
  priority: "Medium",
};

const INITIAL_FILTERS = {
  status: "",
  priority: "",
  category: "",
  requesterId: "",
  assignedTo: "",
};

function formatDate(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString();
}

function formatStatusLabel(status) {
  return status.replace(/_/g, " ");
}

function canCancelTicket(status) {
  return status !== "RESOLVED" && status !== "CLOSED" && status !== "CANCELLED";
}

function App() {
  const [role, setRole] = useState("requester");
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(null);

  const [health, setHealth] = useState({
    state: "checking",
    label: "Checking API and DB...",
    checkedAt: "",
  });

  // Requester form + scope state
  const [form, setForm] = useState(INITIAL_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [requesterFilterId, setRequesterFilterId] = useState("");
  const [requesterScope, setRequesterScope] = useState("all");

  // Shared queue filters
  const [filters, setFilters] = useState(INITIAL_FILTERS);

  // Cancel confirmation state (ticketId currently awaiting confirmation)
  const [confirmCancelId, setConfirmCancelId] = useState(null);
  const [busyTicketId, setBusyTicketId] = useState(null);

  // Staff ticket editor state
  const [selectedTicketId, setSelectedTicketId] = useState(null);
  const [staffEdit, setStaffEdit] = useState({
    assignedTo: "",
    priority: "Medium",
    status: "OPEN",
    resolutionNote: "",
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const inspectorRef = useRef(null);

  // Trigger manual reloads cleanly without calling setState synchronously inside effects
  const [reloadTick, setReloadTick] = useState(0);
  const [healthTick, setHealthTick] = useState(0);

  const checkHealth = useCallback(() => {
    setHealth((prev) => ({
      ...prev,
      state: "checking",
      label: "Checking API and DB...",
    }));
    setHealthTick((tick) => tick + 1);
  }, []);

  const buildQueryString = useCallback(() => {
    const params = new URLSearchParams();
    if (filters.status) params.set("status", filters.status);
    if (filters.priority) params.set("priority", filters.priority);
    if (filters.category) params.set("category", filters.category);

    if (role === "requester") {
      if (requesterScope === "mine" && requesterFilterId.trim()) {
        params.set("requesterId", requesterFilterId.trim());
      }
    } else {
      if (filters.requesterId.trim()) {
        params.set("requesterId", filters.requesterId.trim());
      }
      if (filters.assignedTo.trim()) {
        params.set("assignedTo", filters.assignedTo.trim());
      }
    }

    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }, [filters, role, requesterScope, requesterFilterId]);

  const fetchTickets = useCallback(() => {
    setLoading(true);
    setError("");
    setReloadTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadHealth() {
      try {
        const response = await fetch("/health", { signal: controller.signal });
        const data = await response.json().catch(() => ({}));
        const checkedAt = new Date().toLocaleTimeString();

        if (response.ok && data.database === "connected") {
          setHealth({
            state: "healthy",
            label: "API and DB Connected",
            checkedAt,
          });
        } else {
          setHealth({
            state: "degraded",
            label: "Database Disconnected",
            checkedAt,
          });
        }
      } catch (err) {
        if (err?.name === "AbortError") return;
        setHealth({
          state: "degraded",
          label: "API Unreachable",
          checkedAt: new Date().toLocaleTimeString(),
        });
      }
    }

    void loadHealth();
    return () => controller.abort();
  }, [healthTick]);

  useEffect(() => {
    const controller = new AbortController();
    const queryString = buildQueryString();

    async function load() {
      try {
        const response = await fetch(`/api/tickets${queryString}`, {
          headers: {
            "x-user-role": role,
          },
          signal: controller.signal,
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(
            data.message || `Server returned status ${response.status}`
          );
        }

        setTickets(Array.isArray(data.tickets) ? data.tickets : []);
        setError("");
      } catch (err) {
        if (err?.name === "AbortError") return;
        setError(
          err.message || "Unable to load tickets from the backend API."
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void load();
    return () => controller.abort();
  }, [buildQueryString, role, reloadTick]);

  // Close inline cancel confirmation or staff selection with Escape
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        if (confirmCancelId) {
          setConfirmCancelId(null);
        } else if (selectedTicketId) {
          setSelectedTicketId(null);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmCancelId, selectedTicketId]);

  const selectedTicket = useMemo(
    () => tickets.find((t) => t.ticketId === selectedTicketId) || null,
    [tickets, selectedTicketId]
  );

  const counts = useMemo(() => {
    const open = tickets.filter((t) => t.status === "OPEN").length;
    const active = tickets.filter(
      (t) => t.status === "ASSIGNED" || t.status === "IN_PROGRESS"
    ).length;
    const resolved = tickets.filter(
      (t) => t.status === "RESOLVED" || t.status === "CLOSED"
    ).length;
    return { total: tickets.length, open, active, resolved };
  }, [tickets]);

  const hasActiveFilters = Boolean(
    filters.status ||
      filters.priority ||
      filters.category ||
      (role === "staff" && (filters.requesterId.trim() || filters.assignedTo.trim())) ||
      (role === "requester" && requesterScope === "mine" && requesterFilterId.trim())
  );

  const handleRoleSwitch = (nextRole) => {
    setRole(nextRole);
    setConfirmCancelId(null);
    setNotice(null);
    if (nextRole === "requester") {
      setSelectedTicketId(null);
    }
  };

  const handleFormChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleFilterChange = (event) => {
    const { name, value } = event.target;
    setFilters((prev) => ({ ...prev, [name]: value }));
  };

  const handleClearFilters = () => {
    setFilters(INITIAL_FILTERS);
    if (role === "requester") {
      setRequesterScope("all");
    }
  };

  const handleCreateTicket = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setNotice(null);

    try {
      const response = await fetch("/api/tickets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-user-role": "requester",
        },
        body: JSON.stringify(form),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || "Failed to submit support ticket.");
      }

      const createdId = data.ticket?.ticketId || "";
      const submittedRequesterId = form.requesterId.trim();

      setForm({
        ...INITIAL_FORM,
        requesterId: submittedRequesterId,
        requesterName: form.requesterName.trim(),
      });

      if (submittedRequesterId && !requesterFilterId) {
        setRequesterFilterId(submittedRequesterId);
      }

      setNotice({
        type: "success",
        text: `Ticket submitted (${createdId.slice(0, 8)}).`,
      });

      fetchTickets();
    } catch (err) {
      setNotice({
        type: "error",
        text: err.message || "Unable to submit ticket.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseResolvedTicket = async (ticket) => {
    setBusyTicketId(ticket.ticketId);
    setNotice(null);

    try {
      const response = await fetch(`/api/tickets/${ticket.ticketId}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-user-role": "requester",
          "x-requester-id": ticket.requesterId,
        },
        body: JSON.stringify({ status: "CLOSED" }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || "Failed to close ticket.");
      }

      setNotice({
        type: "success",
        text: `Ticket "${ticket.title}" marked as CLOSED.`,
      });
      fetchTickets();
    } catch (err) {
      setNotice({
        type: "error",
        text: err.message || "Unable to close ticket.",
      });
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleCancelTicket = async (ticket) => {
    setBusyTicketId(ticket.ticketId);
    setNotice(null);

    try {
      const headers = { "x-user-role": role };
      if (role === "requester") {
        headers["x-requester-id"] = ticket.requesterId;
      }

      const response = await fetch(`/api/tickets/${ticket.ticketId}`, {
        method: "DELETE",
        headers,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || "Failed to cancel ticket.");
      }

      setConfirmCancelId(null);
      setNotice({
        type: "success",
        text: `Ticket "${ticket.title}" was cancelled.`,
      });
      fetchTickets();
    } catch (err) {
      setNotice({
        type: "error",
        text: err.message || "Unable to cancel ticket.",
      });
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleSelectForManage = (ticket) => {
    setSelectedTicketId(ticket.ticketId);
    setStaffEdit({
      assignedTo: ticket.assignedTo || "",
      priority: ticket.priority || "Medium",
      status: ticket.status || "OPEN",
      resolutionNote: ticket.resolutionNote || "",
    });
    setConfirmCancelId(null);
    requestAnimationFrame(() => {
      inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const handleStaffSave = async (event) => {
    event.preventDefault();
    if (!selectedTicket) return;

    setSavingEdit(true);
    setNotice(null);

    try {
      const trimmedAssignee = staffEdit.assignedTo.trim() || null;
      const payload = {
        assignedTo: trimmedAssignee,
        priority: staffEdit.priority,
        resolutionNote: staffEdit.resolutionNote.trim() || null,
      };

      const shouldAutoAssign =
        trimmedAssignee &&
        selectedTicket.status === "OPEN" &&
        staffEdit.status === "OPEN";
      if (!shouldAutoAssign) {
        payload.status = staffEdit.status;
      }

      const response = await fetch(`/api/tickets/${selectedTicket.ticketId}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-user-role": "staff",
        },
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || "Failed to update ticket.");
      }

      if (data.ticket) {
        setStaffEdit({
          assignedTo: data.ticket.assignedTo || "",
          priority: data.ticket.priority || "Medium",
          status: data.ticket.status || "OPEN",
          resolutionNote: data.ticket.resolutionNote || "",
        });
      }

      setNotice({
        type: "success",
        text: `Updated ticket "${selectedTicket.title}" (${formatStatusLabel(
          data.ticket?.status || staffEdit.status
        )}).`,
      });
      fetchTickets();
    } catch (err) {
      setNotice({
        type: "error",
        text: err.message || "Unable to save ticket changes.",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const renderTicketCard = (ticket) => {
    const isSelected = role === "staff" && selectedTicketId === ticket.ticketId;
    const isBusy = busyTicketId === ticket.ticketId;
    const isConfirmingCancel = confirmCancelId === ticket.ticketId;
    const prioritySlug = (ticket.priority || "Medium").toLowerCase();
    const statusModifier =
      ticket.status === "RESOLVED" || ticket.status === "CLOSED"
        ? "tag-status-resolved"
        : ticket.status === "CANCELLED"
          ? "tag-status-cancelled"
          : "";

    return (
      <article
        className={`ticket-card ${isSelected ? "selected" : ""}`}
        key={ticket.ticketId}
      >
        <div className="ticket-top">
          <div className="ticket-heading">
            <h3>{ticket.title}</h3>
            <div className="ticket-id-row">
              <span className="ticket-uuid" title={ticket.ticketId}>
                ID: {ticket.ticketId.slice(0, 8)}
              </span>
              <span>{ticket.category}</span>
            </div>
          </div>

          <div className="ticket-tags">
            <span className={`tag tag-priority-${prioritySlug}`}>
              Priority: {ticket.priority}
            </span>
            <span className={`tag tag-status ${statusModifier}`}>
              {formatStatusLabel(ticket.status)}
            </span>
          </div>
        </div>

        <p className="ticket-description">{ticket.description}</p>

        <div className="ticket-meta">
          <span>
            Requester: {ticket.requesterName} ({ticket.requesterId})
          </span>
          <span>
            Assigned: {ticket.assignedTo ? ticket.assignedTo : "Unassigned"}
          </span>
          <span>Created: {formatDate(ticket.createdAt)}</span>
          {ticket.resolvedAt && (
            <span>Resolved: {formatDate(ticket.resolvedAt)}</span>
          )}
          {ticket.closedAt && <span>Closed: {formatDate(ticket.closedAt)}</span>}
        </div>

        {ticket.resolutionNote && (
          <div className="resolution-box">
            <strong>Resolution Note</strong>
            {ticket.resolutionNote}
          </div>
        )}

        <div className="ticket-actions">
          {role === "staff" && (
            <button
              type="button"
              className={isSelected ? "btn btn-primary" : "btn btn-secondary"}
              onClick={() => handleSelectForManage(ticket)}
            >
              {isSelected ? "Editing Ticket" : "Manage Ticket"}
            </button>
          )}

          {role === "requester" && ticket.status === "RESOLVED" && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={isBusy}
              onClick={() => handleCloseResolvedTicket(ticket)}
            >
              {isBusy ? "Closing..." : "Confirm Resolution & Close"}
            </button>
          )}

          {canCancelTicket(ticket.status) && !isConfirmingCancel && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={isBusy}
              onClick={() => setConfirmCancelId(ticket.ticketId)}
            >
              Cancel Ticket
            </button>
          )}

          {isConfirmingCancel && (
            <div className="inline-confirm" role="alert">
              <span>Cancel this ticket?</span>
              <button
                type="button"
                className="btn btn-danger-solid"
                disabled={isBusy}
                onClick={() => handleCancelTicket(ticket)}
              >
                {isBusy ? "Cancelling..." : "Yes, Cancel"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={isBusy}
                onClick={() => setConfirmCancelId(null)}
              >
                Keep Open
              </button>
            </div>
          )}
        </div>
      </article>
    );
  };

  const renderQueueBody = () => {
    if (loading) {
      return (
        <div className="state-box" role="status" aria-live="polite">
          <h3>Loading support tickets...</h3>
          <p>Fetching current records from the ticketing API.</p>
        </div>
      );
    }

    if (error) {
      return (
        <div className="state-box state-error" role="alert">
          <h3>Unable to load tickets</h3>
          <p>{error}</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={fetchTickets}
          >
            Retry Loading Tickets
          </button>
        </div>
      );
    }

    if (tickets.length === 0) {
      return (
        <div className="state-box">
          <h3>
            {hasActiveFilters
              ? "No tickets match your current filters"
              : "No support tickets submitted yet"}
          </h3>
          <p>
            {hasActiveFilters
              ? "Try clearing one or more filters to view other tickets in the queue."
              : role === "requester"
                ? "Use the Submit a Support Ticket form to report an IT issue."
                : "Switch to the Requester view to submit a new support ticket."}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleClearFilters}
            >
              Clear All Filters
            </button>
          )}
        </div>
      );
    }

    return <div className="ticket-list">{tickets.map(renderTicketCard)}</div>;
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <header className="site-header">
        <div className="header-inner">
          <div className="brand-block">
            <h1>IT Support Center</h1>
            <p>
              {role === "requester"
                ? "Submit IT requests, track progress, and confirm resolved tickets."
                : "Assign technicians, adjust priorities, update status, and record resolutions."}
            </p>
          </div>

          <div className="header-controls">
            <nav className="role-nav" aria-label="Portal role switcher">
              <button
                type="button"
                className={`role-button ${role === "requester" ? "active" : ""}`}
                aria-pressed={role === "requester"}
                onClick={() => handleRoleSwitch("requester")}
              >
                Requester
              </button>
              <button
                type="button"
                className={`role-button ${role === "staff" ? "active" : ""}`}
                aria-pressed={role === "staff"}
                onClick={() => handleRoleSwitch("staff")}
              >
                IT Support Staff
              </button>
            </nav>

            <button
              type="button"
              className="health-button"
              onClick={checkHealth}
              title={
                health.checkedAt
                  ? `Last checked at ${health.checkedAt}. Click to re-check /health.`
                  : "Click to check API and database connectivity"
              }
            >
              <span
                className={`health-dot ${health.state}`}
                aria-hidden="true"
              />
              <span>{health.label}</span>
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="workspace">
        {notice && (
          <div
            className={`notice-banner ${notice.type}`}
            role={notice.type === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            <span>{notice.text}</span>
            <button
              type="button"
              className="notice-dismiss"
              onClick={() => setNotice(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        <section className="metrics-strip" aria-label="Current queue counts">
          <div className="metric-item">
            <span className="metric-label">Shown Tickets</span>
            <span className="metric-value">{counts.total}</span>
          </div>
          <div className="metric-item">
            <span className="metric-label">Open</span>
            <span className="metric-value">{counts.open}</span>
          </div>
          <div className="metric-item">
            <span className="metric-label">Assigned / In Progress</span>
            <span className="metric-value">{counts.active}</span>
          </div>
          <div className="metric-item">
            <span className="metric-label">Resolved / Closed</span>
            <span className="metric-value">{counts.resolved}</span>
          </div>
        </section>

        {role === "requester" ? (
          <div className="requester-layout">
            <section className="panel panel-primary" aria-labelledby="submit-heading">
              <div className="panel-header">
                <div>
                  <h2 id="submit-heading">Submit a Support Ticket</h2>
                  <p className="panel-subtitle">
                    Tickets receive a unique ID and start in OPEN status.
                  </p>
                </div>
              </div>

              <form onSubmit={handleCreateTicket} className="ticket-form">
                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="req-id">Requester ID</label>
                    <input
                      id="req-id"
                      name="requesterId"
                      value={form.requesterId}
                      onChange={handleFormChange}
                      placeholder="e.g. STU001"
                      maxLength={100}
                      required
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="req-name">Full Name</label>
                    <input
                      id="req-name"
                      name="requesterName"
                      value={form.requesterName}
                      onChange={handleFormChange}
                      placeholder="Your full name"
                      maxLength={150}
                      required
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="ticket-title">Issue Summary</label>
                  <input
                    id="ticket-title"
                    name="title"
                    value={form.title}
                    onChange={handleFormChange}
                    placeholder="Short summary of the problem"
                    maxLength={200}
                    required
                  />
                </div>

                <div className="field">
                  <label htmlFor="ticket-desc">Problem Details</label>
                  <textarea
                    id="ticket-desc"
                    name="description"
                    value={form.description}
                    onChange={handleFormChange}
                    placeholder="Describe what happened, error messages, and device or location"
                    rows={4}
                    required
                  />
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="ticket-category">Category</label>
                    <select
                      id="ticket-category"
                      name="category"
                      value={form.category}
                      onChange={handleFormChange}
                      required
                    >
                      <option value="">Select category</option>
                      {CATEGORIES.map((category) => (
                        <option key={category} value={category}>
                          {category}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="ticket-priority">Priority</label>
                    <select
                      id="ticket-priority"
                      name="priority"
                      value={form.priority}
                      onChange={handleFormChange}
                    >
                      {PRIORITIES.map((priority) => (
                        <option key={priority} value={priority}>
                          {priority}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                >
                  {submitting ? "Submitting Ticket..." : "Submit Support Ticket"}
                </button>
              </form>
            </section>

            <section className="panel" aria-labelledby="requester-queue-heading">
              <div className="panel-header">
                <div>
                  <h2 id="requester-queue-heading">Track Support Tickets</h2>
                  <p className="panel-subtitle">
                    Filter by your Requester ID, status, or priority.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={fetchTickets}
                  disabled={loading}
                >
                  Refresh List
                </button>
              </div>

              <div className="filter-bar">
                <div className="field">
                  <label htmlFor="req-scope-id">My Requester ID</label>
                  <input
                    id="req-scope-id"
                    value={requesterFilterId}
                    onChange={(event) => {
                      const val = event.target.value;
                      setRequesterFilterId(val);
                      setRequesterScope(val.trim() ? "mine" : "all");
                    }}
                    placeholder="Enter ID to view yours"
                  />
                </div>

                <div className="field">
                  <label htmlFor="req-filter-status">Status</label>
                  <select
                    id="req-filter-status"
                    name="status"
                    value={filters.status}
                    onChange={handleFilterChange}
                  >
                    <option value="">All Statuses</option>
                    {STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {formatStatusLabel(status)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="req-filter-priority">Priority</label>
                  <select
                    id="req-filter-priority"
                    name="priority"
                    value={filters.priority}
                    onChange={handleFilterChange}
                  >
                    <option value="">All Priorities</option>
                    {PRIORITIES.map((priority) => (
                      <option key={priority} value={priority}>
                        {priority}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="filter-actions">
                  {hasActiveFilters && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setRequesterFilterId("");
                        handleClearFilters();
                      }}
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
              </div>

              {renderQueueBody()}
            </section>
          </div>
        ) : (
          <div className="staff-layout">
            <section className="panel" aria-labelledby="staff-queue-heading">
              <div className="panel-header">
                <div>
                  <h2 id="staff-queue-heading">IT Support Ticket Queue</h2>
                  <p className="panel-subtitle">
                    Select any ticket to assign a technician, update status, or log a resolution.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={fetchTickets}
                  disabled={loading}
                >
                  Refresh Queue
                </button>
              </div>

              <div className="filter-bar">
                <div className="field">
                  <label htmlFor="staff-filter-status">Status</label>
                  <select
                    id="staff-filter-status"
                    name="status"
                    value={filters.status}
                    onChange={handleFilterChange}
                  >
                    <option value="">All Statuses</option>
                    {STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {formatStatusLabel(status)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="staff-filter-priority">Priority</label>
                  <select
                    id="staff-filter-priority"
                    name="priority"
                    value={filters.priority}
                    onChange={handleFilterChange}
                  >
                    <option value="">All Priorities</option>
                    {PRIORITIES.map((priority) => (
                      <option key={priority} value={priority}>
                        {priority}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="staff-filter-category">Category</label>
                  <select
                    id="staff-filter-category"
                    name="category"
                    value={filters.category}
                    onChange={handleFilterChange}
                  >
                    <option value="">All Categories</option>
                    {CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {category}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="staff-filter-requester">Requester ID</label>
                  <input
                    id="staff-filter-requester"
                    name="requesterId"
                    value={filters.requesterId}
                    onChange={handleFilterChange}
                    placeholder="e.g. STU001"
                  />
                </div>

                <div className="field">
                  <label htmlFor="staff-filter-assignee">Assigned To</label>
                  <input
                    id="staff-filter-assignee"
                    name="assignedTo"
                    value={filters.assignedTo}
                    onChange={handleFilterChange}
                    placeholder="Technician name or ID"
                  />
                </div>

                <div className="filter-actions">
                  {hasActiveFilters && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={handleClearFilters}
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
              </div>

              {renderQueueBody()}
            </section>

            <aside
              ref={inspectorRef}
              className="panel panel-primary inspector-sticky"
              aria-labelledby="inspector-heading"
            >
              <div className="panel-header">
                <div>
                  <h2 id="inspector-heading">Manage Ticket</h2>
                  <p className="panel-subtitle">
                    {selectedTicket
                      ? `Editing ticket ${selectedTicket.ticketId.slice(0, 8)}`
                      : "Select a ticket from the queue to update it."}
                  </p>
                </div>
                {selectedTicket && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setSelectedTicketId(null)}
                  >
                    Close
                  </button>
                )}
              </div>

              {!selectedTicket ? (
                <div className="state-box">
                  <h3>No ticket selected</h3>
                  <p>
                    Click Manage Ticket on any item in the queue to assign a technician, update priority or status, and record resolution notes.
                  </p>
                </div>
              ) : (
                <>
                  <dl className="inspector-meta">
                    <dt>Ticket UUID</dt>
                    <dd>{selectedTicket.ticketId}</dd>
                    <dt>Title</dt>
                    <dd>{selectedTicket.title}</dd>
                    <dt>Requester</dt>
                    <dd>
                      {selectedTicket.requesterName} ({selectedTicket.requesterId})
                    </dd>
                    <dt>Category</dt>
                    <dd>{selectedTicket.category}</dd>
                    <dt>Created / Updated</dt>
                    <dd>
                      {formatDate(selectedTicket.createdAt)} /{" "}
                      {formatDate(selectedTicket.updatedAt)}
                    </dd>
                  </dl>

                  <form onSubmit={handleStaffSave} className="ticket-form">
                    <div className="field">
                      <label htmlFor="staff-assigned-to">Assigned Technician</label>
                      <input
                        id="staff-assigned-to"
                        value={staffEdit.assignedTo}
                        onChange={(event) =>
                          setStaffEdit((prev) => ({
                            ...prev,
                            assignedTo: event.target.value,
                          }))
                        }
                        placeholder="Technician name or ID"
                        maxLength={100}
                      />
                    </div>

                    <div className="form-grid-2">
                      <div className="field">
                        <label htmlFor="staff-priority">Priority</label>
                        <select
                          id="staff-priority"
                          value={staffEdit.priority}
                          onChange={(event) =>
                            setStaffEdit((prev) => ({
                              ...prev,
                              priority: event.target.value,
                            }))
                          }
                        >
                          {PRIORITIES.map((priority) => (
                            <option key={priority} value={priority}>
                              {priority}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="field">
                        <label htmlFor="staff-status">Status</label>
                        <select
                          id="staff-status"
                          value={staffEdit.status}
                          onChange={(event) =>
                            setStaffEdit((prev) => ({
                              ...prev,
                              status: event.target.value,
                            }))
                          }
                        >
                          {STATUSES.map((status) => (
                            <option key={status} value={status}>
                              {formatStatusLabel(status)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="field">
                      <label htmlFor="staff-resolution-note">Resolution Note</label>
                      <textarea
                        id="staff-resolution-note"
                        value={staffEdit.resolutionNote}
                        onChange={(event) =>
                          setStaffEdit((prev) => ({
                            ...prev,
                            resolutionNote: event.target.value,
                          }))
                        }
                        placeholder="Document troubleshooting steps and root-cause fix"
                        rows={4}
                      />
                      <span className="field-hint">
                        Setting status to RESOLVED or CLOSED records timestamps automatically.
                      </span>
                    </div>

                    <div className="inspector-actions">
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={savingEdit}
                      >
                        {savingEdit ? "Saving Changes..." : "Save Ticket Updates"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => setSelectedTicketId(null)}
                      >
                        Cancel Editing
                      </button>
                    </div>
                  </form>
                </>
              )}
            </aside>
          </div>
        )}
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <span>IT Support Ticketing System (ITSM)</span>
          <span>
            Active Role: {role === "requester" ? "Requester" : "IT Support Staff"}
            {health.checkedAt ? ` · Health checked ${health.checkedAt}` : ""}
          </span>
        </div>
      </footer>
    </div>
  );
}

export default App;
