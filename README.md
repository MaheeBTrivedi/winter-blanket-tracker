```markdown
# Winter Blanket Run

**Dispatch board for winter blanket pickups — built for Winter Hacks.**

Volunteers running night drives don't need another chat thread; they need a single queue ordered by urgency, locality, and pickup state. Winter Blanket Run pairs a React + Vite dispatch board with a hardened Python 3.12 AWS Lambda CRUD handler backed by Amazon DynamoDB (`ap-south-1`), an AWS SAM template (`infra/template.yaml`), local contract tests, and an offline `localStorage` outbox queue so volunteers can keep logging even when connectivity or cloud setup lags.

## Architecture at a Glance

```text
Volunteer Browser (React + Vite / Amplify)
   ├── VITE_API_URL set     ──► Lambda Function URL (Python 3.12) ──► DynamoDB (ap-south-1, pk: id)
   └── Offline / fallback   ──► localStorage + Outbox Queue (idempotency keys + Retry Sync)

```

## What Works Today

* **Urgency-first queue & SLA badges:** Sorts active drops `urgent` -> `high` -> `normal`, moves `pickedUp` rows out of the way, and flags urgent pickups waiting 2+ hours (`SLA > 2h · Priority`).
* **Offline outbox & sync status (`src/syncQueue.js`):** Queues create, update, and delete actions with `idempotencyKey`, shows a header **Sync Status Pill** (`LOCAL FALLBACK · N pending`), and supports **Retry Sync**.
* **Field filtering & CSV manifest:** Instant search across locality/landmark, donor name, and pickup notes, `Open` / `Picked up` / `All` tabs, **Export CSV Manifest** (with phone-number masking), and **Reset Sample**.
* **Mistake recovery:** One-click delete for duplicate or mis-keyed entries.
* **Hardened backend contract (`backend/lambda_function.py`):** Handles `GET`, `POST`, `PATCH`, `DELETE`, and `OPTIONS` CORS headers for `/drops` with input validation, `X-Idempotency-Key` deduplication, conditional writes, and structured JSON error codes.
* **Reproducible IaC & tests:** Includes `infra/template.yaml` (AWS SAM blueprint for DynamoDB + Lambda in `ap-south-1`) and `backend/test_lambda_contract.py` (in-memory contract tests).

## Run Locally

```bash
npm install

```

Add a root `.env` file (ignored by Git) when pointing to a live backend:

```env
VITE_API_URL=https://<your-lambda-function-url>

```

```bash
npm run dev

```

Verify the backend contract locally (no AWS credentials required):

```bash
python -m unittest backend/test_lambda_contract.py

```

## AWS Deployment Notes (`ap-south-1`)

1. Deploy `infra/template.yaml` via AWS SAM (`sam build && sam deploy --guided`) to provision `BlanketDropsTable` (partition key `id`, String, `status-createdAt-index` GSI, `PAY_PER_REQUEST`) and `DropsApiFunction` (`python3.12`) with least-privilege DynamoDB permissions and Function URL CORS.
2. Connect the repo to AWS Amplify and set the output `FunctionUrl` as `VITE_API_URL` in the build environment.

Current status: Built fresh for Winter Hacks within the event window; code, SAM template, contract tests, and docs are ready in Git, while live DynamoDB/Amplify activation is paused pending AWS account/payment setup verification (and `localStorage` + outbox is used strictly as a demo fallback—not claimed as live AWS).

## AI Attribution

<<<<<<< HEAD
AI coding tools used during development: GitHub Copilot and Gemini (for initial UI drafting, styling iterations, Lambda boilerplate, and copy editing). All code and documentation were reviewed and tested manually in VS Code.
=======
AI coding tools used during development: GitHub Copilot and Gemini (for initial UI drafting, styling iterations, Lambda boilerplate, contract test scaffolding, and copy editing). All code and documentation were reviewed and tested manually in VS Code.

```
>>>>>>> f536c00 (Add SAM IaC, harden Lambda contract, add tests, offline outbox, SLA badges, and CSV export)
