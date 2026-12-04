# Oura Visualization and Analysis

<https://ourarings.onrender.com/>
> This project has been deployed. You can view it online or build it locally.

Local visualization tool for Oura sleep and activity data. \
Sleep and activity are displayed on a continuous 3D spiral: each revolution is 24 hours, and the spiral advances along its axis as dates progress. This avoids placing the same time of day at opposite ends of a flat chart. Drag to rotate the camera; panning is disabled so the view stays centered on the data, and camera distance adjusts to fit the visible geometry as its height and viewing angle change. Scrolling down thins individual days; once a day falls below the configurable **Merge cutoff** (% of its original height), consecutive days are merged by minute using the most frequent category. Scrolling up restores thinner groups and then individual days.
Hover over the spiral to see the category, date, and time for a segment.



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

Register an Oura API application at <https://developer.ouraring.com/applications> and set its redirect URI to `http://localhost:8000/oauth/callback`. Oura requires `localhost` for plain HTTP local redirects. The client ID and secret go only in the ignored local `.env` file.

Open <http://127.0.0.1:8000> and choose **Connect Oura**. Each browser tab gets its own Oura session and in-memory data cache; the OAuth callback restores the correct tab even if browser storage is unavailable. OAuth tokens remain in memory; you will need to connect again after restarting the app. After connecting, choose a date range and load it to view sleep stages and 5-minute activity classifications on the spiral. Each sleep stage and activity class can be toggled in the legend, and the controls overlay can be hidden to give the viewer the full page. Hover over the spiral to see the category, workout name when available, date, and time for a segment. The spiral uses adjacent rectangular bands. Deep, light, and REM stages take priority over activity; awake sleep tints inactive-or-higher activity. Sign-in does not trigger a history import. Requested records are held in memory and cached for that collection/range until shutdown.

The browser downloads Three.js and its orbit controls from jsDelivr to render the chart. Oura health data is not sent to the CDN.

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
