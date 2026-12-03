# Oura Visualization and Analysis

Local visualization tool for Oura sleep and activity data. \
Data is displayed in a 2D graph with hours in the X axis and Days in the Y axis.

![Oura sleep and activity timeline example](assets/screenshot.png)

*Example data is synthetic; no real Oura or personal health data is shown.*

## Run locally

Python 3.11 or newer is required.

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -e ".[dev]"
cp .env.example .env
# Fill in OURA_CLIENT_ID and OURA_CLIENT_SECRET in .env.
uvicorn oura_visualization.main:app --app-dir src --host 127.0.0.1 --port 8000 --env-file .env
```

Register an Oura API application at <https://cloud.ouraring.com/oauth/applications> and set its redirect URI to `http://localhost:8000/oauth/callback`. Oura requires `localhost` for plain HTTP local redirects. The client ID and secret go only in the ignored local `.env` file.

Open <http://127.0.0.1:8000> and choose **Connect Oura**. OAuth tokens remain in memory; you will need to connect again after restarting the app. After connecting, choose a date range and load it to view sleep stages and 5-minute activity classifications on one daily timeline, with readiness, sleep, and activity scores alongside it. The 24-hour timeline centers on the median nightly sleep midpoint in the selected range, and each sleep stage, activity class, and score column can be toggled in the legend. Deep, light, and REM stages take priority over activity; awake sleep tints inactive-or-higher activity. Daily stress is not plotted on the hourly axis because the API only provides daily stress summaries. Sign-in does not trigger a history import. Requested records are held in memory and cached for that collection/range until shutdown.

On Windows PowerShell, activate the environment with `.venv\Scripts\Activate.ps1`.
Create the local configuration there with `Copy-Item .env.example .env` (instead of `cp`).

## Privacy and security

- The service binds to loopback by default; do not expose it to a network.
- Do not commit Oura credentials, tokens, or real health data.
- Oura client credentials and tokens are never stored in the repository. OAuth access and refresh tokens exist only in process memory; sign-in is required again after restart.
- Health records are held only in an in-memory store and cleared when the application shuts down.
- Data requests are lazy: only the selected collection/date range is fetched. Collections are fetched from Oura's API with pagination and cached in RAM for the current process.

## Tests

```bash
python -m pytest
```
