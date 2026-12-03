from datetime import date, datetime, timezone
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from oura_visualization.main import app
from oura_visualization.oura import OuraOAuth, OAuthTokens


def test_home_page_is_served() -> None:
    with TestClient(app) as client:
        response = client.get("/")

    assert response.status_code == 200
    assert "<h1>Sleep" in response.text
    assert 'id="range-form"' in response.text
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
    assert 'data-series="activity-score"' in response.text
    assert 'id="timeline-legend"' in response.text


def test_frontend_assets_are_served_locally() -> None:
    with TestClient(app) as client:
        stylesheet = client.get("/static/styles.css")
        script = client.get("/static/app.js")

    assert stylesheet.status_code == 200
    assert ".hypnogram" in stylesheet.text
    assert "--activity-inactive: var(--track-background)" in stylesheet.text
    assert "--activity-low: #44334f" in stylesheet.text
    assert "--activity-high: #706080" in stylesheet.text
    assert ".main-content { width: min(2200px, calc(100% - 64px))" in stylesheet.text
    assert "@media (min-width: 1200px)" in stylesheet.text
    assert script.status_code == 200
    assert "loadDashboardRange" in script.text
    assert "getMedianSleepCenter" in script.text
    assert "activityEndDate" in script.text


def test_status_reports_empty_in_memory_store() -> None:
    with TestClient(app) as client:
        response = client.get("/api/status")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "oura_configured": False,
        "oura_connected": False,
        "data_loaded": False,
        "document_count": 0,
        "collections": [],
    }


def test_authorization_requires_local_client_credentials() -> None:
    with TestClient(app) as client:
        response = client.get("/auth/oura")

    assert response.status_code == 503
    assert "OURA_CLIENT_ID" in response.json()["detail"]


def test_authorization_redirect_uses_state_and_pkce(monkeypatch) -> None:
    monkeypatch.setenv("OURA_CLIENT_ID", "test-client")
    monkeypatch.setenv("OURA_CLIENT_SECRET", "test-secret")
    monkeypatch.setenv("OURA_REDIRECT_URI", "http://localhost:8000/oauth/callback")

    with TestClient(app) as client:
        response = client.get("/auth/oura", follow_redirects=False)
        query = parse_qs(urlparse(response.headers["location"]).query)
        oauth: OuraOAuth = app.state.oauth

    assert response.status_code == 302
    assert query["client_id"] == ["test-client"]
    assert query["redirect_uri"] == ["http://localhost:8000/oauth/callback"]
    assert query["code_challenge_method"] == ["S256"]
    assert oauth.validate_state(query["state"][0])


def test_data_is_not_fetched_before_oauth_connection() -> None:
    with TestClient(app) as client:
        response = client.get("/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02")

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
        oauth: OuraOAuth = app.state.oauth
        oauth.tokens = OAuthTokens(
            access_token="test-access",
            refresh_token="test-refresh",
            expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        fake_oura = FakeOuraClient()
        app.state.oura_client = fake_oura

        first = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02"
        )
        cached = client.get(
            "/api/data/sleep?start_date=2025-01-01&end_date=2025-01-02"
        )
        other_range = client.get(
            "/api/data/sleep?start_date=2025-01-03&end_date=2025-01-04"
        )

    assert first.json()["data"][0]["sleep_phase_30_sec"] == "1234"
    assert cached.json() == first.json()
    assert other_range.status_code == 200
    assert fake_oura.calls == 2


def test_unknown_collection_is_rejected() -> None:
    with TestClient(app) as client:
        response = client.get("/api/data/not_a_collection")

    assert response.status_code == 404


def test_invalid_date_range_is_rejected() -> None:
    with TestClient(app) as client:
        response = client.get("/api/data/sleep?start_date=2025-02-01&end_date=2025-01-01")

    assert response.status_code == 400
