const OUTBOX_KEY = "blanket_run_outbox_v1";

export function makeIdempotencyKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function loadOutbox() {
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveOutbox(queue) {
  localStorage.setItem(OUTBOX_KEY, JSON.stringify(queue));
}

export function enqueueMutation(mutation) {
  const queue = loadOutbox();
  const entry = {
    idempotencyKey: mutation.idempotencyKey || makeIdempotencyKey(),
    clientUpdatedAt: new Date().toISOString(),
    syncState: "pending",
    ...mutation,
  };
  queue.push(entry);
  saveOutbox(queue);
  return queue;
}

export async function flushOutbox(apiBaseUrl, fetchImpl = fetch) {
  const base = (apiBaseUrl || "").trim().replace(/\/+$/, "");
  const queue = loadOutbox();
  if (!base || queue.length === 0) {
    return { synced: 0, remaining: queue.length, queue };
  }

  const remaining = [];
  let synced = 0;

  for (const op of queue) {
    const url =
      op.method === "POST"
        ? `${base}/drops`
        : `${base}/drops/${encodeURIComponent(op.dropId)}`;

    try {
      const res = await fetchImpl(url, {
        method: op.method,
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": op.idempotencyKey,
        },
        body: op.method === "DELETE" ? undefined : JSON.stringify(op.payload || {}),
      });
      if (res.ok) {
        synced += 1;
      } else {
        remaining.push({ ...op, syncState: "conflict", lastStatus: res.status });
      }
    } catch {
      remaining.push({ ...op, syncState: "pending" });
    }
  }

  saveOutbox(remaining);
  return { synced, remaining: remaining.length, queue: remaining };
}

export function redactPublicDonor(donor) {
  const cleaned = String(donor || "").trim();
  if (!cleaned) return "Anonymous";
  const maskedDigits = cleaned.replace(/\d{3,}/g, (m) => `${"*".repeat(m.length - 2)}${m.slice(-2)}`);
  return maskedDigits.length > 24 ? `${maskedDigits.slice(0, 21)}...` : maskedDigits;
}

export function buildManifestCsv(drops) {
  const openDrops = drops.filter((d) => d.status !== "pickedUp");
  const rows = [
    ["id", "urgency", "locality", "count", "donor_masked", "notes", "createdAt"],
    ...openDrops.map((d) => [
      d.id,
      d.urgency,
      d.locality,
      d.count,
      redactPublicDonor(d.donor),
      d.notes || "",
      d.createdAt || "",
    ]),
  ];
  return rows
    .map((r) => r.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\n");
}