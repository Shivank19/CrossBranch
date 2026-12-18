# Crossbranch

Crossbranch is a visual co-researcher for biomedical literature review that helps researchers move from **"What do we know about this question?"** to **"Where do studies disagree, and what should we investigate next?"**

It combines hybrid TF-IDF + `PubMedBERT` retrieval (with MMR diversity), passage-grounded Q&A synthesis, cross-paper stance and condition comparison (`population`, `model`, `disease_stage`, `intervention`, `method`, `outcome`), an interactive concept & argument mind map, and proactive research-gap detection with semantic corpus screening.

> **Example question**  
> How does amyloid-beta trigger CD36-TLR4-TLR6 inflammatory signaling?

---

## Core Capabilities

- **Cited Synthesis & Provenance Ledger:** Every answer paragraph is tied to verified `passage_id`s in the server-side investigation ledger (`pipelines/claims/investigation.py`); fabricated citations or quotes are rejected, and follow-up turns track `previous_summary` for cross-turn consistency.
- **Interactive Mind Map & Alias Linking:** Resolves abbreviations (including Greek/symbol acronyms like `Aβ`, `IL-1β`, `NSAIDs`, `AD`) across titles/abstracts via `concept_aliases.json`, collapses duplicate alias nodes, syncs concept colors and hover highlights between answer and graph, and accumulates nodes/edges/gaps across follow-up turns (**Full mind map** vs. **This turn**).
- **Conflict Visualization & Differing Conditions:** Distinguishes `primary_research`, `review_synthesis`, and `proposed_hypothesis`, highlights opposing findings (`⚡ Conflict`) on graph relationships, and summarizes which experimental conditions differ in both **Connections** and **Compare studies**.
- **Argument Map:** Groups supporting evidence vs. conflicts/limits/context vs. open gaps around the active claim.
- **Proactive Gap Discovery & Corpus Screening:** Proposes open questions and testable candidate hypotheses, then screens the remaining indexed abstracts using hybrid keyword + `PubMedBERT` semantic similarity (`pipelines/claims/candidate_check.py`) to surface prior comparisons or limiting evidence.
- **Branching & Investigation Export:** Displays a clickable branch trail across turns (`Branches: 1. ... ↳ 2. ...`), lets researchers launch **Investigate this candidate** follow-ups with retained source context, and exports the full investigation to Markdown.

---

## Architecture

```text
apps/web/                 React + TanStack Start workbench (conversation, graph, argument map & study comparison)
services/api/main.py      FastAPI request validation, index startup and analysis routing (/health, /app/qa)
pipelines/
  retrieval/              Hybrid TF-IDF + PubMedBERT index loading and MMR diverse search
  qa/                     Provider clients (Groq, Cloudflare, Ollama), SQLite cache & usage metrics
  claims/                 Finding extraction, synthesis, comparison, relationship graph, alias sidecar & corpus check
  ingestion/              Corpus preparation and human-review finalization scripts
AD_Data/                  Local corpus, retrieval index, findings.jsonl, SQLite cache & diagnostics (gitignored)
```

---

## Run Locally

### Prerequisites
- **Python 3.13**
- **Node.js 22.12+** and `npm`
- **Local `AD_Data/` collection** (excluded from git; see Step 1 below)

### 1. Restore or Build `AD_Data/`
The repository excludes the local research corpus. A fresh clone needs a compatible retrieval index and extracted findings under the repository root:

```text
AD_Data/
  indexes/retrieval-v1/
    documents.json
    document_embeddings.npy
    tfidf_matrix.npz
    tfidf_vectorizer.joblib
  findings/
    comparison_exclusions.json
    corpus-full-v1/
      findings.jsonl
      concept_aliases.json
```

The first four index files and `findings.jsonl` are required. Restore the optional `comparison_exclusions.json` and `concept_aliases.json` files to reproduce the same filtering and alias matching (or rebuild `concept_aliases.json` offline via `.\crossbranch\Scripts\python.exe -m pipelines.claims.concept_aliases`). The API loads the index at startup; the first run may download the `PubMedBERT` embedding model.

### 2. Install & Configure the Backend
In PowerShell at the repository root:

```powershell
py -3.13 -m venv crossbranch
.\crossbranch\Scripts\python.exe -m pip install -r requirements.lock
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `.env`, set `LLM_PROVIDER` (`groq`, `cloudflare`, or `ollama`), and fill in the matching credentials:

| Variable | Purpose | Default |
| --- | --- | --- |
| `LLM_PROVIDER` | `groq`, `cloudflare`, or `ollama` | `groq` |
| `GROQ_API_KEY` / `GROQ_MODEL` | Groq credentials and primary synthesis model | `qwen/qwen3.8-27b` |
| `CROSSBRANCH_COMPARISON_MODEL` | Optional separate model for comparison/graph/gaps (splits Groq TPM bucket) | `""` |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_MODEL` | Cloudflare Workers AI credentials and model | `@cf/openai/gpt-oss-20b` |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | Local Ollama endpoint and model (install model first) | `qwen3:4b` |
| `CROSSBRANCH_REVIEW_SYNTHESIS` | `off` (fast) or `strict` (extra LLM sentence-review pass) | `off` |
| `CROSSBRANCH_DISK_CACHE` | Built-in SQLite cache (`1`) or memory-only (`0`) | `1` |
| `CROSSBRANCH_QA_CACHE_TTL` | Cache lifetime in seconds (`0` disables) | `900` |
| `CROSSBRANCH_QA_WAIT_SECONDS` | Shared rate-limit wait budget per request | `30` |

Leave `LLM_MODEL` and `CROSSBRANCH_COMPARISON_MODEL` unset unless intentionally overriding the provider model. Keep credentials on the backend; hosted inference sends questions and selected excerpts to the configured provider.

### 3. Start the Backend API
```powershell
.\crossbranch\Scripts\python.exe -m uvicorn services.api.main:app --host 127.0.0.1 --port 8000
```
Health check: `http://127.0.0.1:8000/health` · API docs: `http://127.0.0.1:8000/docs`.  
To point the web server at a different API endpoint, set `CROSSBRANCH_QA_API_URL` to the full `/app/qa` URL.

### 4. Start the Frontend
In a second terminal:
```powershell
cd apps/web
npm.cmd ci
npm.cmd run dev
```
Open the URL printed by Vite in your browser.

---

## Interpretation & Limits

- **Static reference corpus:** The reference index contains 196 records (1999–2024); it is not a live literature search, and answers cover the selected subset of retrieved papers.
- **Evidence verification:** A valid passage reference confirms provenance to the abstract, not clinical validity. Set `CROSSBRANCH_REVIEW_SYNTHESIS=strict` to enable an extra model-based support review pass (`off` by default).
- **Corpus screening:** Candidate screening checks remaining abstracts using keyword + `PubMedBERT` similarity. A match does not automatically establish support or contradiction, and zero matches within this corpus do not establish global novelty.

---

## Verification

### Backend (Offline, Mocked Providers)
```powershell
.\crossbranch\Scripts\python.exe -m unittest pipelines.claims.test_candidate_check pipelines.claims.test_relationship_graph pipelines.claims.test_investigation pipelines.claims.test_compare_findings pipelines.claims.test_extract_findings pipelines.claims.test_finalize_findings pipelines.retrieval.test_search
```

### Frontend
```powershell
cd apps/web
npm.cmd run typecheck
npm.cmd run check
```

*(These checks verify code behavior and fixtures; they do not measure scientific accuracy or live provider availability.)*
