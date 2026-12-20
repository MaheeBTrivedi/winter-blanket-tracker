# Blanket Run

**Dispatch board for winter blanket pickups — built for Winter Hacks.**

Volunteers running night drives don't need another chat thread; they need a single queue ordered by urgency, locality, and pickup state. Blanket Run pairs a React + Vite dispatch board with a Python 3.12 AWS Lambda CRUD handler backed by Amazon DynamoDB (`ap-south-1`), plus a `localStorage` fallback so volunteers can keep logging even when connectivity or cloud setup lags.

## Architecture at a Glance

```text
Volunteer Browser (React + Vite / Amplify)
   ├── VITE_API_URL set  ──► Lambda Function URL (Python 3.12) ──► DynamoDB (ap-south-1, pk: id)
   └── Offline / fallback ──► Browser localStorage (optimistic updates + queue-friendly state)
```

## What Works Today

- **Urgency-first queue:** Sorts active drops `urgent` -> `high` -> `normal` and moves `pickedUp` rows out of the way.
- **Field filtering:** Instant search across locality/landmark, donor name, and pickup notes, paired with `Open`, `Picked up`, and `All` tabs.
- **Mistake recovery:** One-click delete for duplicate or mis-keyed entries.
- **Backend contract:** `backend/lambda_function.py` handles `GET`, `POST`, `PATCH`, `DELETE`, and `OPTIONS` CORS headers for `/drops`.

## Run Locally

```bash
npm install
```

Add a root `.env` file (ignored by Git):

```env
VITE_API_URL=http://localhost:3000/
```

```bash
npm run dev
```

## AWS Deployment Notes (`ap-south-1`)

1. Create a DynamoDB table with partition key `id` (String) and set `TABLE_NAME` on the Lambda function.
2. Deploy `backend/lambda_function.py` on Python 3.12 with least-privilege DynamoDB permissions and a Function URL (or HTTP API).
3. Connect the repo to AWS Amplify and set `VITE_API_URL` in the build environment.

Current status: Code and docs are ready in Git; live DynamoDB/Amplify activation is paused pending AWS account/payment setup verification.

## AI Attribution

AI coding tools used during development: GitHub Copilot and Gemini (for initial UI drafting, styling iterations, Lambda boilerplate, and copy editing). All code and documentation were reviewed and tested manually in VS Code.
