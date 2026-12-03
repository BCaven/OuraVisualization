from datetime import date, datetime, timezone

import anyio
import httpx
import pytest

from oura_visualization.oura import OuraClient, OuraOAuth, OuraRequestError, OAuthTokens
from oura_visualization.store import InMemoryStore


def test_store_isolates_documents_and_can_be_cleared() -> None:
    store = InMemoryStore()
    documents = [{"id": "sleep-1", "sleep_phase_30_sec": "1234"}]

    store.replace_collection("sleep", "2025-01-01", "2025-01-02", documents)
    documents[0]["sleep_phase_30_sec"] = "changed"

    loaded = store.get_collection("sleep", "2025-01-01", "2025-01-02")
    assert loaded is not None
    assert loaded[0]["sleep_phase_30_sec"] == "1234"
    loaded.clear()
    assert store.document_count == 1
    assert store.get_collection("sleep", "2025-02-01", "2025-02-02") is None

    store.clear()
    assert store.document_count == 0
    assert store.collections == ()


def test_oura_client_follows_pagination_tokens() -> None:
    requests = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.params.get("next_token") == "page-2":
            return httpx.Response(
                200,
                json={"data": [{"id": "sleep-2"}], "next_token": None},
            )
        return httpx.Response(
            200,
            json={"data": [{"id": "sleep-1"}], "next_token": "page-2"},
        )

    async def run() -> list[dict]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            oauth = OuraOAuth(client, "client", "secret")
            oauth.tokens = OAuthTokens(
                access_token="access",
                refresh_token="refresh",
                expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
            )
            oura = OuraClient(client, oauth)
            return await oura.get_collection(
                "sleep", date(2025, 1, 1), date(2025, 1, 2)
            )

    documents = anyio.run(run)

    assert [document["id"] for document in documents] == ["sleep-1", "sleep-2"]
    assert len(requests) == 2
    assert requests[0].url.params["start_date"] == "2025-01-01"
    assert requests[1].url.params["next_token"] == "page-2"


def test_datetime_collections_receive_utc_range_bounds() -> None:
    params = OuraClient._date_params(
        "ring_battery_level", date(2025, 1, 1), date(2025, 1, 2)
    )

    assert params == {
        "start_datetime": "2025-01-01T00:00:00+00:00",
        "end_datetime": "2025-01-02T23:59:59.999999+00:00",
    }


def test_ring_battery_request_refreshes_token_before_retrying() -> None:
    requests: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/oauth/token"):
            return httpx.Response(
                200,
                json={
                    "access_token": "fresh-access",
                    "refresh_token": "fresh-refresh",
                    "expires_in": 3600,
                },
            )
        if request.headers["Authorization"] == "Bearer stale-access":
            return httpx.Response(401)
        return httpx.Response(200, json={"data": [], "next_token": None})

    async def run() -> list[dict]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            oauth = OuraOAuth(client, "client", "secret")
            oauth.tokens = OAuthTokens(
                access_token="stale-access",
                refresh_token="old-refresh",
                expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
            )
            return await OuraClient(client, oauth).get_collection(
                "ring_battery_level", date(2025, 1, 1), date(2025, 1, 2)
            )

    data = anyio.run(run)

    battery_requests = [
        request for request in requests if request.url.path.endswith("/ring_battery_level")
    ]
    assert data == []
    assert len(battery_requests) == 2
    assert battery_requests[0].url.params["start_datetime"] == "2025-01-01T00:00:00+00:00"
    assert battery_requests[1].headers["Authorization"] == "Bearer fresh-access"


def test_repeated_collection_401_explains_reauthorization() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/oauth/token"):
            return httpx.Response(
                200,
                json={
                    "access_token": "fresh-access",
                    "refresh_token": "fresh-refresh",
                    "expires_in": 3600,
                },
            )
        return httpx.Response(401)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            oauth = OuraOAuth(client, "client", "secret")
            oauth.tokens = OAuthTokens(
                access_token="stale-access",
                refresh_token="old-refresh",
                expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
            )
            await OuraClient(client, oauth).get_collection(
                "ring_battery_level", date(2025, 1, 1), date(2025, 1, 2)
            )

    with pytest.raises(OuraRequestError, match="Reconnect Oura.*permissions"):
        anyio.run(run)
