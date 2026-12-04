from datetime import date, datetime, timezone
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from oura_visualization.main import app
from oura_visualization.oura import OuraOAuth, OAuthTokens

SESSION_A = "11111111-1111-4111-8111-111111111111"
SESSION_B = "22222222-2222-4222-8222-222222222222"


def test_home_page_is_served() -> None:
    with TestClient(app) as client:
        response = client.get("/")

    assert response.status_code == 200
    assert 'name="color-scheme" content="dark"' in response.text
    assert 'name="theme-color" content="#161a1d"' in response.text
    assert "prefers-color-scheme" not in response.text
    assert "<h1" not in response.text
    assert 'id="range-form"' in response.text
    assert 'class="preset-button active" data-days="90">90 days</button>' in response.text
    assert 'data-days="180">180 days</button>' in response.text
    assert 'data-days="365">365 days</button>' in response.text
    assert 'data-days="7"' not in response.text
    assert 'data-days="30"' not in response.text
    assert "PERSONAL INSIGHTS" not in response.text
    assert "Sleep stages are shown at the resolution" not in response.text
    assert "Only the collection you select is fetched" not in response.text
    assert "A little more context" not in response.text
    assert "Private by design" not in response.text
    assert 'class="sidebar"' not in response.text
    assert "Explore a collection" not in response.text
    assert "Sleep duration" not in response.text
    assert "AVERAGE SLEEP" not in response.text
    assert "TIME IN BED" not in response.text
    assert "SLEEP EFFICIENCY" not in response.text
    assert "DAYS WITH DATA" not in response.text
    assert 'data-series="deep"' in response.text
    assert 'data-series="activity-5"' in response.text
    assert 'data-series="readiness-score"' not in response.text
    assert 'id="score-history"' not in response.text
    assert 'class="spiral-caption"' not in response.text
    assert 'id="timeline-legend"' in response.text
    assert 'id="viewer-overlays"' in response.text
    assert 'id="overlay-toggle"' in response.text
    assert 'id="merge-cutoff"' in response.text
    assert 'type="number" min="1" max="100" step="1" value="5" required' in response.text
    assert 'aria-label="Merge cutoff percent of day height"' in response.text
    assert "TIME OF DAY" not in response.text


def test_frontend_assets_are_served_locally() -> None:
    with TestClient(app) as client:
        stylesheet = client.get("/static/styles.css")
        script = client.get("/static/app.js")
        spiral = client.get("/static/spiral.js")

    assert stylesheet.status_code == 200
    assert "color-scheme: dark;" in stylesheet.text
    assert "prefers-color-scheme" not in stylesheet.text
    assert ".hypnogram" in stylesheet.text
    assert "--activity-inactive: var(--background)" in stylesheet.text
    assert "--activity-low: #44334f" in stylesheet.text
    assert "--activity-high: #706080" in stylesheet.text
    assert "var(--activity-hatch) 0 2px, var(--background) 2px 5px" in stylesheet.text
    assert ".viewer { position: relative; overflow: hidden" in stylesheet.text
    assert ".viewer-overlays" in stylesheet.text
    assert ".overlay-toggle" in stylesheet.text
    assert ".merge-cutoff-control" in stylesheet.text
    assert script.status_code == 200
    assert "loadDashboardRange" in script.text
    assert "getMedianSleepCenter" in script.text
    assert "activityEndDate" in script.text
    assert "getWorkoutIntervals" in script.text
    assert '["workout", activityStartDate, activityEndDate]' in script.text
    assert "sessionStorage" in script.text
    assert "X-Session-ID" in script.text
    assert "/api/oauth/authorize" in script.text
    assert spiral.status_code == 200
    assert "MeshBasicMaterial" in spiral.text
    assert "Raycaster" in spiral.text
    assert "averageIntervals" in spiral.text
    assert "controls.enableZoom = false" in spiral.text
    assert "controls.enablePan = false" in spiral.text
    assert "controls.target.copy(target)" in spiral.text
    assert "const requiredFar = distance + boundsRadius * 1.1" in spiral.text
    assert "camera.far = requiredFar" in spiral.text
    assert 'if (interval.label === "No data") return colors.noData;' in spiral.text
    assert "hatchColor" in spiral.text
    assert "smoothstep(0.06, 0.12, hatchDistance)" in spiral.text
    assert 'geometry.setAttribute("hatchUv"' in spiral.text
    assert 'addEventListener("wheel"' in spiral.text
    assert "mergeGroupSize" in spiral.text
    assert "setMergeCutoff(nextCutoff)" in spiral.text
    assert "const frameVisibleDays = () =>" in spiral.text
    assert "frameVisibleDays();" in spiral.text
    assert "info.activityName" in spiral.text
    assert "ArrowHelper" not in spiral.text
    assert "spiral-axis-label" not in spiral.text
    assert ".spiral-axis-label" not in stylesheet.text
    assert "font-size: 28px" in stylesheet.text


def test_status_reports_empty_in_memory_store() -> None:
    with TestClient(app) as client:
        response = client.get(
            "/api/status", headers={"X-Session-ID": SESSION_A}
        )

    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "oura_configured": False,
        "oura_connected": False,
        "data_loaded": False,
        "document_count": 0,
        "collections": [],
    }


def test_api_assigns_a_browser_session_id_when_missing() -> None:
    with TestClient(app) as client:
        response = client.get("/api/status")

    assert response.status_code == 200
    assert response.headers["X-Session-ID"]
    assert not response.json()["oura_connected"]


def test_authorization_requires_local_client_credentials(monkeypatch) -> None:
    monkeypatch.delenv("OURA_CLIENT_ID", raising=False)
    monkeypatch.delenv("OURA_CLIENT_SECRET", raising=False)
    with TestClient(app) as client:
        response = client.post(
            "/api/oauth/authorize", headers={"X-Session-ID": SESSION_A}
        )

    assert response.status_code == 503
    assert "OURA_CLIENT_ID" in response.json()["detail"]


def test_authorization_redirect_uses_state_and_pkce(monkeypatch) -> None:
    monkeypatch.setenv("OURA_CLIENT_ID", "test-client")
    monkeypatch.setenv("OURA_CLIENT_SECRET", "test-secret")
    monkeypatch.setenv("OURA_REDIRECT_URI", "http://localhost:8000/oauth/callback")

    with TestClient(app) as client:
        response = client.post(
            "/api/oauth/authorize", headers={"X-Session-ID": SESSION_A}
        )
        query = parse_qs(urlparse(response.json()["authorization_url"]).query)
        oauth: OuraOAuth = app.state.sessions[SESSION_A].oauth

    assert response.status_code == 200
    assert query["client_id"] == ["test-client"]
    assert query["redirect_uri"] == ["http://localhost:8000/oauth/callback"]
    assert query["code_challenge_method"] == ["S256"]
    assert oauth.validate_state(query["state"][0])


def test_oauth_callback_uses_the_authorizing_tab_session(monkeypatch) -> None:
    monkeypatch.setenv("OURA_CLIENT_ID", "test-client")
    monkeypatch.setenv("OURA_CLIENT_SECRET", "test-secret")

    with TestClient(app) as client:
        auth_a = client.post(
            "/api/oauth/authorize", headers={"X-Session-ID": SESSION_A}
        )
        auth_b = client.post(
            "/api/oauth/authorize", headers={"X-Session-ID": SESSION_B}
        )
        state_a = parse_qs(urlparse(auth_a.json()["authorization_url"]).query)["state"][0]
        state_b = parse_qs(urlparse(auth_b.json()["authorization_url"]).query)["state"][0]
        session_a = app.state.sessions[SESSION_A]
        session_b = app.state.sessions[SESSION_B]

        async def exchange_code(code: str) -> None:
            session_b.oauth.tokens = OAuthTokens(
                access_token="account-b",
                refresh_token="account-b-refresh",
                expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
            )
            session_b.oauth.clear_pending_authorization()

        monkeypatch.setattr(session_b.oauth, "exchange_code", exchange_code)
        callback = client.get(
            f"/oauth/callback?state={state_b}&code=authorization-code",
            follow_redirects=False,
        )
        status_a = client.get("/api/status", headers={"X-Session-ID": SESSION_A})
        status_b = client.get("/api/status", headers={"X-Session-ID": SESSION_B})

    assert callback.status_code == 303
    assert callback.headers["location"] == f"/#session_id={SESSION_B}"
    assert session_a.oauth.validate_state(state_a)
    assert not status_a.json()["oura_connected"]
    assert status_b.json()["oura_connected"]


def test_data_is_not_fetched_before_oauth_connection() -> None:
    with TestClient(app) as client:
        response = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )

    assert response.status_code == 401


def test_data_is_loaded_on_request_and_cached_by_date_range() -> None:
    class FakeOuraClient:
        calls = 0

        async def get_collection(
            self, collection: str, start_date: date, end_date: date
        ) -> list[dict[str, str]]:
            self.calls += 1
            return [{"id": "sleep-1", "sleep_phase_30_sec": "1234"}]

    with TestClient(app) as client:
        client.get("/api/status", headers={"X-Session-ID": SESSION_A})
        session = app.state.sessions[SESSION_A]
        oauth: OuraOAuth = session.oauth
        oauth.tokens = OAuthTokens(
            access_token="test-access",
            refresh_token="test-refresh",
            expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        fake_oura = FakeOuraClient()
        session.oura_client = fake_oura

        first = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )
        cached = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )
        other_range = client.get(
            "/api/data/sleep?start_date=2025-01-03&end_date=2025-01-04",
            headers={"X-Session-ID": SESSION_A},
        )

    assert first.json()["data"][0]["sleep_phase_30_sec"] == "1234"
    assert cached.json() == first.json()
    assert other_range.status_code == 200
    assert fake_oura.calls == 2


def test_oauth_reconnect_clears_cached_data(monkeypatch) -> None:
    class FakeOuraClient:
        calls = 0

        async def get_collection(
            self, collection: str, start_date: date, end_date: date
        ) -> list[dict[str, str]]:
            self.calls += 1
            return [{"id": f"account-{self.calls}"}]

    with TestClient(app) as client:
        client.get("/api/status", headers={"X-Session-ID": SESSION_A})
        session = app.state.sessions[SESSION_A]
        oauth: OuraOAuth = session.oauth
        oauth.tokens = OAuthTokens(
            access_token="first-account",
            refresh_token="first-refresh",
            expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        oauth._state = "valid-state"
        oauth._code_verifier = "valid-verifier"

        async def exchange_code(code: str) -> None:
            oauth.tokens = OAuthTokens(
                access_token="second-account",
                refresh_token="second-refresh",
                expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
            )

        monkeypatch.setattr(oauth, "exchange_code", exchange_code)
        fake_oura = FakeOuraClient()
        session.oura_client = fake_oura

        first = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )
        reconnect = client.get(
            "/oauth/callback?state=valid-state&code=authorization-code",
            follow_redirects=False,
        )
        second = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )

    assert first.json()["data"] == [{"id": "account-1"}]
    assert reconnect.status_code == 303
    assert second.json()["data"] == [{"id": "account-2"}]
    assert fake_oura.calls == 2


def test_browser_sessions_isolate_oura_data_and_cache() -> None:
    class FakeOuraClient:
        def __init__(self, account: str) -> None:
            self.account = account
            self.calls = 0

        async def get_collection(
            self, collection: str, start_date: date, end_date: date
        ) -> list[dict[str, str]]:
            self.calls += 1
            return [{"account": self.account}]

    with TestClient(app) as client:
        sessions = {}
        clients = {}
        for session_id, account in ((SESSION_A, "account-a"), (SESSION_B, "account-b")):
            client.get("/api/status", headers={"X-Session-ID": session_id})
            session = app.state.sessions[session_id]
            session.oauth.tokens = OAuthTokens(
                access_token=account,
                refresh_token=f"{account}-refresh",
                expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
            )
            sessions[session_id] = session
            clients[session_id] = FakeOuraClient(account)
            session.oura_client = clients[session_id]

        first_a = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )
        first_b = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_B},
        )
        cached_a = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_A},
        )
        cached_b = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02",
            headers={"X-Session-ID": SESSION_B},
        )

    assert first_a.json()["data"] == [{"account": "account-a"}]
    assert first_b.json()["data"] == [{"account": "account-b"}]
    assert cached_a.json() == first_a.json()
    assert cached_b.json() == first_b.json()
    assert clients[SESSION_A].calls == 1
    assert clients[SESSION_B].calls == 1


def test_unknown_collection_is_rejected() -> None:
    with TestClient(app) as client:
        response = client.get(
            "/api/data/not_a_collection", headers={"X-Session-ID": SESSION_A}
        )

    assert response.status_code == 404


def test_invalid_date_range_is_rejected() -> None:
    with TestClient(app) as client:
        response = client.get(
            "/api/data/sleep?start_date=2025-02-01&end_date=2025-01-01",
            headers={"X-Session-ID": SESSION_A},
        )

    assert response.status_code == 400
