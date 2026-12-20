import { useEffect, useMemo, useState } from "react";
import {
  buildManifestCsv,
  enqueueMutation,
  flushOutbox,
  loadOutbox,
  makeIdempotencyKey,
  redactPublicDonor,
} from "./syncQueue";
import "./App.css";

const DROPS_KEY = "winter_blanket_drops_v1";

const URGENCY_RANK = {
  urgent: 0,
  high: 1,
  normal: 2,
};

const SAMPLE_DROPS = [
  {
    id: "drop-sample-01",
    idempotencyKey: "sample-01",
    locality: "FC Road Bus Stop",
    count: 14,
    urgency: "urgent",
    status: "open",
    donor: "Aarav (9822011223)",
    notes: "Packed in 2 waterproof sacks near the main shelter.",
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: "drop-sample-02",
    idempotencyKey: "sample-02",
    locality: "Shivajinagar Metro Gate 2",
    count: 8,
    urgency: "high",
    status: "open",
    donor: "Neha Kulkarni",
    notes: "Warm fleece blankets ready for night pickup.",
    createdAt: new Date(Date.now() - 75 * 60 * 1000).toISOString(),
  },
  {
    id: "drop-sample-03",
    idempotencyKey: "sample-03",
    locality: "Kothrud Depot Lane",
    count: 10,
    urgency: "normal",
    status: "pickedUp",
    donor: "Anonymous",
    notes: "Collected by Van 1.",
    createdAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
  },
];

function loadInitialDrops() {
  try {
    const raw = localStorage.getItem(DROPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore storage read error and fall back to sample seed
  }
  return SAMPLE_DROPS;
}

function getWaitHours(createdAt) {
  const ts = Date.parse(createdAt || "");
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, (Date.now() - ts) / (1000 * 60 * 60));
}

function formatWaitLabel(hours) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m waiting`;
  return `${Math.floor(hours)}h ${Math.round((hours % 1) * 60)}m waiting`;
}

export default function App() {
  const apiBaseUrl = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");

  const [drops, setDrops] = useState(loadInitialDrops);
  const [tab, setTab] = useState("open");
  const [search, setSearch] = useState("");
  const [pendingCount, setPendingCount] = useState(() => loadOutbox().length);
  const [syncMessage, setSyncMessage] = useState("");
  const [error, setError] = useState("");

  // Form state
  const [locality, setLocality] = useState("");
  const [count, setCount] = useState("5");
  const [urgency, setUrgency] = useState("urgent");
  const [donor, setDonor] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    try {
      localStorage.setItem(DROPS_KEY, JSON.stringify(drops));
    } catch {
      // ignore storage quota errors
    }
  }, [drops]);

  useEffect(() => {
    if (!apiBaseUrl) return;
    let active = true;
    fetch(`${apiBaseUrl}/drops`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("API unavailable"))))
      .then((data) => {
        if (active && Array.isArray(data.drops)) {
          setDrops(data.drops);
          setSyncMessage("Connected to live AWS Lambda API.");
        }
      })
      .catch(() => {
        if (active) {
          setSyncMessage("Live API unreachable — continuing in local fallback mode.");
        }
      });
    return () => {
      active = false;
    };
  }, [apiBaseUrl]);

  const filteredDrops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...drops]
      .filter((d) => {
        if (tab === "open") return d.status !== "pickedUp";
        if (tab === "pickedUp") return d.status === "pickedUp";
        return true;
      })
      .filter((d) => {
        if (!q) return true;
        return (
          String(d.locality || "").toLowerCase().includes(q) ||
          String(d.donor || "").toLowerCase().includes(q) ||
          String(d.notes || "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const rankDiff = (URGENCY_RANK[a.urgency] ?? 9) - (URGENCY_RANK[b.urgency] ?? 9);
        if (rankDiff !== 0) return rankDiff;
        return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
      });
  }, [drops, tab, search]);

  const openCount = useMemo(
    () => drops.filter((d) => d.status !== "pickedUp").length,
    [drops]
  );
  const pickedCount = drops.length - openCount;
  const totalOpenBlankets = useMemo(
    () =>
      drops
        .filter((d) => d.status !== "pickedUp")
        .reduce((sum, d) => sum + (Number(d.count) || 0), 0),
    [drops]
  );

  async function handleCreateDrop(e) {
    e.preventDefault();
    setError("");

    const trimmedLocality = locality.trim();
    const numericCount = Number(count);
    if (!trimmedLocality) {
      setError("Please enter a locality or landmark.");
      return;
    }
    if (!Number.isInteger(numericCount) || numericCount <= 0 || numericCount > 10000) {
      setError("Blanket count must be a whole number between 1 and 10,000.");
      return;
    }

    const idempotencyKey = makeIdempotencyKey();
    const now = new Date().toISOString();
    const newDrop = {
      id: `drop-${idempotencyKey.slice(0, 12)}`,
      idempotencyKey,
      locality: trimmedLocality,
      count: numericCount,
      urgency,
      status: "open",
      donor: donor.trim() || "Anonymous",
      notes: notes.trim(),
      createdAt: now,
      updatedAt: now,
    };

    // Optimistic update
    setDrops((prev) => [newDrop, ...prev]);
    setLocality("");
    setCount("5");
    setUrgency("urgent");
    setDonor("");
    setNotes("");

    if (!apiBaseUrl) {
      const queue = enqueueMutation({
        method: "POST",
        dropId: newDrop.id,
        idempotencyKey,
        payload: newDrop,
      });
      setPendingCount(queue.length);
      return;
    }

    try {
      const res = await fetch(`${apiBaseUrl}/drops`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(newDrop),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      const queue = enqueueMutation({
        method: "POST",
        dropId: newDrop.id,
        idempotencyKey,
        payload: newDrop,
      });
      setPendingCount(queue.length);
      setSyncMessage("Saved locally and queued for sync.");
    }
  }

  async function handleToggleStatus(drop) {
    const nextStatus = drop.status === "pickedUp" ? "open" : "pickedUp";
    const now = new Date().toISOString();

    setDrops((prev) =>
      prev.map((d) =>
        d.id === drop.id ? { ...d, status: nextStatus, updatedAt: now } : d
      )
    );

    if (!apiBaseUrl) {
      const queue = enqueueMutation({
        method: "PATCH",
        dropId: drop.id,
        payload: { status: nextStatus },
      });
      setPendingCount(queue.length);
      return;
    }

    try {
      const res = await fetch(`${apiBaseUrl}/drops/${encodeURIComponent(drop.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      const queue = enqueueMutation({
        method: "PATCH",
        dropId: drop.id,
        payload: { status: nextStatus },
      });
      setPendingCount(queue.length);
      setSyncMessage("Status update queued locally.");
    }
  }

  async function handleDeleteDrop(dropId) {
    setDrops((prev) => prev.filter((d) => d.id !== dropId));

    if (!apiBaseUrl) {
      const queue = enqueueMutation({
        method: "DELETE",
        dropId,
      });
      setPendingCount(queue.length);
      return;
    }

    try {
      const res = await fetch(`${apiBaseUrl}/drops/${encodeURIComponent(dropId)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      const queue = enqueueMutation({
        method: "DELETE",
        dropId,
      });
      setPendingCount(queue.length);
      setSyncMessage("Delete queued locally.");
    }
  }

  async function handleRetrySync() {
    if (!apiBaseUrl) {
      setSyncMessage(
        "Live AWS endpoint not connected yet; mutations remain safely queued in localStorage."
      );
      return;
    }
    const result = await flushOutbox(apiBaseUrl);
    setPendingCount(result.remaining);
    setSyncMessage(`Synced ${result.synced} change(s); ${result.remaining} pending.`);
  }

  function handleExportCsv() {
    const csv = buildManifestCsv(drops);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `winter-blanket-manifest-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleResetSample() {
    setDrops(SAMPLE_DROPS);
    setTab("open");
    setSearch("");
    setSyncMessage("Sample seed restored (localStorage fallback).");
  }

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div>
          <h1>Winter Blanket Run</h1>
          <p className="subtitle">
            Urgency-first dispatch board for winter night drives ·{" "}
            <strong>{openCount}</strong> open ({totalOpenBlankets} blankets)
          </p>
        </div>

        <div className="header-actions">
          <span
            className={`sync-pill ${apiBaseUrl ? "sync-live" : "sync-fallback"}`}
          >
            {apiBaseUrl
              ? `LIVE API · ${pendingCount} pending`
              : `LOCAL FALLBACK · ${pendingCount} pending`}
          </span>
          <button type="button" onClick={handleRetrySync}>
            Retry Sync
          </button>
          <button type="button" onClick={handleExportCsv}>
            Export CSV Manifest
          </button>
          <button type="button" className="btn-ghost" onClick={handleResetSample}>
            Reset Sample
          </button>
        </div>
      </header>

      {syncMessage && <div className="sync-banner">{syncMessage}</div>}

      <main className="layout-grid">
        <section className="card form-card">
          <h2>Log a Blanket Drop</h2>
          <form onSubmit={handleCreateDrop} className="drop-form">
            <label>
              Locality / Landmark *
              <input
                type="text"
                placeholder="e.g., FC Road Bus Stop"
                value={locality}
                onChange={(e) => setLocality(e.target.value)}
              />
            </label>

            <div className="row-two">
              <label>
                Blankets *
                <input
                  type="number"
                  min="1"
                  max="10000"
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>

              <label>
                Urgency
                <select
                  value={urgency}
                  onChange={(e) => setUrgency(e.target.value)}
                >
                  <option value="urgent">Urgent</option>
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                </select>
              </label>
            </div>

            <label>
              Donor Name (masked in public CSV)
              <input
                type="text"
                placeholder="Optional"
                value={donor}
                onChange={(e) => setDonor(e.target.value)}
              />
            </label>

            <label>
              Pickup Notes
              <textarea
                rows={2}
                placeholder="Landmark, bag count, or access note"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>

            {error && <p className="form-error">{error}</p>}

            <button type="submit" className="btn-primary">
              Add to Dispatch Queue
            </button>
          </form>
        </section>

        <section className="card queue-card">
          <div className="queue-toolbar">
            <div className="tabs">
              <button
                type="button"
                className={tab === "open" ? "active" : ""}
                onClick={() => setTab("open")}
              >
                Open ({openCount})
              </button>
              <button
                type="button"
                className={tab === "pickedUp" ? "active" : ""}
                onClick={() => setTab("pickedUp")}
              >
                Picked up ({pickedCount})
              </button>
              <button
                type="button"
                className={tab === "all" ? "active" : ""}
                onClick={() => setTab("all")}
              >
                All ({drops.length})
              </button>
            </div>

            <input
              type="search"
              className="search-input"
              placeholder="Search locality, donor, or notes..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {filteredDrops.length === 0 ? (
            <p className="empty-state">No drops match this filter.</p>
          ) : (
            <ul className="drop-list">
              {filteredDrops.map((drop) => {
                const waitHours = getWaitHours(drop.createdAt);
                const slaBreached =
                  drop.status !== "pickedUp" &&
                  drop.urgency === "urgent" &&
                  waitHours >= 2;

                return (
                  <li
                    key={drop.id}
                    className={`drop-item ${
                      drop.status === "pickedUp" ? "is-picked" : ""
                    }`}
                  >
                    <div className="drop-main">
                      <div className="drop-badges">
                        <span className={`badge badge-${drop.urgency}`}>
                          {drop.urgency}
                        </span>
                        <span className="badge badge-count">
                          {drop.count} blankets
                        </span>
                        {slaBreached && (
                          <span className="badge badge-sla">
                            SLA &gt; 2h · Priority
                          </span>
                        )}
                        {drop.status !== "pickedUp" && (
                          <span className="wait-time">
                            {formatWaitLabel(waitHours)}
                          </span>
                        )}
                      </div>

                      <h3>{drop.locality}</h3>
                      <p className="donor-line">
                        Donor: {redactPublicDonor(drop.donor)}
                      </p>
                      {drop.notes && <p className="notes-line">{drop.notes}</p>}
                    </div>

                    <div className="drop-actions">
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(drop)}
                      >
                        {drop.status === "pickedUp" ? "Reopen" : "Mark picked up"}
                      </button>
                      <button
                        type="button"
                        className="btn-danger"
                        onClick={() => handleDeleteDrop(drop.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}