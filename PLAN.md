# Oura Visualization and Analysis Plan

## Agreed product direction

- Public source code; each user runs a private, single-user instance locally.
- Responsive browser interface backed by a Python application.
- Oura health data and all analysis/model execution stay local.
- Keep health data in memory only by default; do not persist it to disk.
- Display long-term Oura trends, including a multi-night hypnogram over a user-selected date range.
- Make API data available to local analysis, retaining raw API fields in memory where practical.

## Architecture

1. **Local Python service:** FastAPI serves the browser UI and local API, bound to loopback by default.
2. **Oura authorization and sync:** Use Oura OAuth 2.0 with `state` and PKCE. Each installation supplies its own Oura application credentials through local configuration; never commit them or expose tokens to browser code. Keep access and refresh tokens in RAM and require sign-in again after restart.
3. **Transient data pipeline:** Fetch data lazily when the user requests a collection/date range, use pagination, cache raw responses in RAM for that range, and discard them on shutdown. Track sync status and handle retries/rate limits.
4. **Visualization:** Build a responsive dashboard with date-range controls and a per-day, 24-hour timeline centered on the median nightly sleep midpoint in the selected range. Combine sleep stages with Oura's 5-minute activity classifications, plus daily readiness, sleep, and activity scores; let users toggle each sleep stage, activity class, and score column. Deep, light, and REM stages replace activity; awake stages tint inactive-or-higher activity. Keep daily stress summaries off the hourly axis unless the API exposes intraday timing.
5. **Local analysis:** Start with descriptive statistics and trends; add optional local ML after data loading and memory needs are measured. Do not send health data to third-party model services.
6. **Cross-platform use:** Provide a straightforward local setup for Windows, macOS, and Linux, using a browser as the UI.

## Delivery sequence

1. Create the Python/web application skeleton and tests.
2. Implement OAuth and secure local credential handling.
3. Implement API ingestion, pagination, in-memory storage, and sync status.
4. Add the combined sleep/activity timeline and long-range visualizations.
5. Add local statistics and then optional local ML.
6. Test end-to-end memory use and request time with broad date ranges and larger synthetic datasets. If memory is excessive, use smaller date windows or chunked processing; persistent health-data caching requires an explicit product decision.

## Data and memory validation

Measure peak process memory and load time after download, parsing, feature preparation, plotting, and model execution. Test representative broad date ranges and synthetic larger histories. Confirm shutdown clears health data and that no health records or model outputs are written to disk by default.

## API notes

- Oura API access requires OAuth consent and is limited to data exposed by the API and scopes the user authorizes.
- The sleep schema includes `sleep_phase_30_sec`, `sleep_phase_5_min`, and `app_sleep_phase_5_min`; the latter is documented as transitional. Preserve available fields and avoid relying solely on the transitional field.
- Personal access tokens were deprecated in December 2025; use OAuth 2.0.

## Initial implementation defaults

- Use FastAPI and a minimal responsive browser UI to keep the first iteration small.
- Run locally at `127.0.0.1`; LAN access is out of scope until authentication and exposure are explicitly designed.
- Store client credentials in a user-managed, git-ignored `.env` file and keep OAuth tokens in RAM only; reauthorization is required after restart.
- Load data only on explicit collection/date-range request. Cache a requested range in RAM for the current process.

## Implementation progress

- [x] Python/FastAPI local app shell and responsive status page.
- [x] Responsive dashboard with manual range selection, a combined sleep/activity timeline, and daily score columns.
- [x] OAuth authorization-code flow with state, PKCE, and in-memory access/refresh tokens.
- [x] Explicit lazy collection/date-range fetch with paginated API reads and session-only range cache.
- [ ] Statistical analysis and optional local ML.
- [ ] End-to-end memory profiling and cross-platform packaging.
