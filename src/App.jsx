import { useEffect, useMemo, useState } from "react";
import "./App.css";

const STORAGE_KEY = "blanket_run_entries_v1";
const API_BASE = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
const USE_LOCAL_ONLY =
  !API_BASE || API_BASE.includes("localhost:3000") || API_BASE.includes("localhost:5173");

const URGENCY_ORDER = {
  urgent: 0,
  high: 1,
  normal: 2,
};

const INITIAL_ENTRIES = [
  {
    id: "entry-101",
    donor: "Rohan K.",
    locality: "College Rd, opp. Dongare Hostel",
    count: 12,
    urgency: "urgent",
    pickedUp: false,
    note: "Call before 9 PM; heavy woolens in 2 gunny bags",
    createdAt: "2026-12-20T17:35:00.000Z",
  },
  {
    id: "entry-102",
    donor: "St. Andrew's Youth Group",
    locality: "Gangapur Rd, Stack Stop",
    count: 8,
    urgency: "high",
    pickedUp: false,
    note: "Watchman has keys to porch",
    createdAt: "2026-12-20T16:15:00.000Z",
  },
  {
    id: "entry-103",
    donor: "Siddharth J.",
    locality: "CBS Bus Stand",
    count: 20,
    urgency: "normal",
    pickedUp: true,
    note: "Cleared by evening van",
    createdAt: "2026-12-20T14:00:00.000Z",
  },
];

function readStoredEntries() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return INITIAL_ENTRIES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : INITIAL_ENTRIES;
  } catch {
    return INITIAL_ENTRIES;
  }
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function App() {
  const [entries, setEntries] = useState(readStoredEntries);
  const [donor, setDonor] = useState("");
  const [locality, setLocality] = useState("");
  const [count, setCount] = useState("5");
  const [urgency, setUrgency] = useState("urgent");
  const [note, setNote] = useState("");

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("open");
  const [statusNote, setStatusNote] = useState(
    USE_LOCAL_ONLY ? "Offline cache (localStorage)" : "API configured"
  );
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Ignore storage quota errors
    }
  }, [entries]);

  useEffect(() => {
    if (USE_LOCAL_ONLY) return;
    let active = true;

    fetch(`${API_BASE}/drops`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((payload) => {
        const list = Array.isArray(payload) ? payload : payload?.items;
        if (active && Array.isArray(list)) {
          setEntries(list);
          setStatusNote("Synced with DynamoDB");
        }
      })
      .catch(() => {
        if (active) setStatusNote("API unreachable — using local cache");
      });

    return () => {
      active = false;
    };
  }, []);

  const totals = useMemo(() => {
    let openDrops = 0;
    let urgentDrops = 0;
    let blankets = 0;

    for (const item of entries) {
      blankets += Number(item.count) || 0;
      if (!item.pickedUp) {
        openDrops += 1;
        if (item.urgency === "urgent") urgentDrops += 1;
      }
    }
    return { openDrops, urgentDrops, blankets };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return entries
      .filter((item) => {
        if (filter === "open" && item.pickedUp) return false;
        if (filter === "done" && !item.pickedUp) return false;
        if (!needle) return true;
        return (
          (item.locality || "").toLowerCase().includes(needle) ||
          (item.donor || "").toLowerCase().includes(needle) ||
          (item.note || "").toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => {
        if (a.pickedUp !== b.pickedUp) return a.pickedUp ? 1 : -1;
        const ua = URGENCY_ORDER[a.urgency] ?? 9;
        const ub = URGENCY_ORDER[b.urgency] ?? 9;
        if (ua !== ub) return ua - ub;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });
  }, [entries, filter, query]);

  async function onSubmit(e) {
    e.preventDefault();
    const cleanLocality = locality.trim();
    if (!cleanLocality) return;

    const record = {
      id: `entry-${Date.now()}`,
      donor: donor.trim() || "Walk-in donor",
      locality: cleanLocality,
      count: Math.max(1, Number(count) || 1),
      urgency,
      pickedUp: false,
      note: note.trim(),
      createdAt: new Date().toISOString(),
    };

    setEntries((prev) => [record, ...prev]);
    setDonor("");
    setLocality("");
    setCount("5");
    setUrgency("urgent");
    setNote("");

    if (!USE_LOCAL_ONLY) {
      try {
        await fetch(`${API_BASE}/drops`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(record),
        });
        setStatusNote("Saved to DynamoDB");
      } catch {
        setStatusNote("Saved locally (POST failed)");
      }
    }
  }

  async function onTogglePickedUp(item) {
    const nextPicked = !item.pickedUp;
    setBusyId(item.id);
    setEntries((prev) =>
      prev.map((row) => (row.id === item.id ? { ...row, pickedUp: nextPicked } : row))
    );

    if (!USE_LOCAL_ONLY) {
      try {
        await fetch(`${API_BASE}/drops/${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pickedUp: nextPicked }),
        });
      } catch {
        setStatusNote("Updated locally (PATCH failed)");
      }
    }
    setBusyId(null);
  }

  async function onDelete(id) {
    setBusyId(id);
    setEntries((prev) => prev.filter((row) => row.id !== id));

    if (!USE_LOCAL_ONLY) {
      try {
        await fetch(`${API_BASE}/drops/${encodeURIComponent(id)}`, { method: "DELETE" });
      } catch {
        setStatusNote("Deleted locally (DELETE failed)");
      }
    }
    setBusyId(null);
  }

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <span className="region-tag">Nashik · ap-south-1</span>
          <h1>Blanket Run</h1>
        </div>
        <div className="meta-strip">
          <span>{totals.openDrops} open</span>
          <span className="dot" aria-hidden="true">·</span>
          <span>{totals.urgentDrops} urgent</span>
          <span className="dot" aria-hidden="true">·</span>
          <span>{totals.blankets} blankets</span>
          <span className="mode-chip">{statusNote}</span>
        </div>
      </header>

      <main className="grid">
        <aside className="card form-card">
          <h2>Log a drop</h2>
          <form onSubmit={onSubmit} className="stack">
            <label>
              Locality / landmark
              <input
                type="text"
                required
                placeholder="e.g. Shalimar Chowk, near gate"
                value={locality}
                onChange={(e) => setLocality(e.target.value)}
              />
            </label>

            <div className="two-col">
              <label>
                Blankets
                <input
                  type="number"
                  min="1"
                  max="500"
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>

              <label>
                Urgency
                <select value={urgency} onChange={(e) => setUrgency(e.target.value)}>
                  <option value="urgent">Urgent</option>
                  <option value="high">High</option>
                  <option value="normal">Normal</option>
                </select>
              </label>
            </div>

            <label>
              Donor / team
              <input
                type="text"
                placeholder="Optional"
                value={donor}
                onChange={(e) => setDonor(e.target.value)}
              />
            </label>

            <label>
              Pickup note
              <input
                type="text"
                placeholder="Bag count, timing, contact hint"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>

            <button type="submit" className="btn-submit">
              Add to log
            </button>
          </form>
        </aside>

        <section className="card feed-card">
          <div className="feed-controls">
            <div className="search-box">
              <input
                type="search"
                placeholder="Filter by area, donor, or note..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Filter drops"
              />
              {query && (
                <button type="button" className="link-btn" onClick={() => setQuery("")}>
                  Reset
                </button>
              )}
            </div>

            <div className="tabs" role="tablist" aria-label="Show drops">
              {[
                ["open", "Open"],
                ["done", "Picked up"],
                ["all", "All"],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  className={filter === key ? "tab active" : "tab"}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredEntries.length === 0 ? (
            <p className="empty">Nothing matches that filter.</p>
          ) : (
            <ul className="rows">
              {filteredEntries.map((item) => (
                <li
                  key={item.id}
                  className={`row ${item.pickedUp ? "is-done" : ""} u-${item.urgency}`}
                >
                  <div className="row-main">
                    <div className="row-head">
                      <span className={`tag tag-${item.urgency}`}>{item.urgency}</span>
                      <strong>{item.locality}</strong>
                      <span className="qty">{item.count} pcs</span>
                    </div>
                    <p className="row-sub">
                      {item.donor}
                      {item.note ? ` — ${item.note}` : ""}
                      {item.createdAt ? ` · ${formatTime(item.createdAt)}` : ""}
                    </p>
                  </div>

                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn-action"
                      disabled={busyId === item.id}
                      onClick={() => onTogglePickedUp(item)}
                    >
                      {item.pickedUp ? "Reopen" : "Picked up"}
                    </button>
                    <button
                      type="button"
                      className="btn-remove"
                      disabled={busyId === item.id}
                      onClick={() => onDelete(item.id)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}