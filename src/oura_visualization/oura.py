import base64
import hashlib
import os
import secrets
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx


AUTHORIZE_URL = "https://cloud.ouraring.com/oauth/authorize"
TOKEN_URL = "https://api.ouraring.com/oauth/token"
API_BASE_URL = "https://api.ouraring.com/v2/usercollection"
SCOPES = "personal daily heartrate workout tag session spo2"

COLLECTIONS = {
    "daily_activity": "daily_activity",
    "daily_cardiovascular_age": "daily_cardiovascular_age",
    "daily_readiness": "daily_readiness",
    "daily_resilience": "daily_resilience",
    "daily_sleep": "daily_sleep",
    "daily_spo2": "daily_spo2",
    "daily_stress": "daily_stress",
    "enhanced_tag": "enhanced_tag",
    "heartrate": "heartrate",
    "personal_info": "personal_info",
    "rest_mode_period": "rest_mode_period",
    "ring_battery_level": "ring_battery_level",
    "ring_configuration": "ring_configuration",
    "session": "session",
    "sleep": "sleep",
    "sleep_time": "sleep_time",
    "tag": "tag",
    "vO2_max": "vO2_max",
    "workout": "workout",
}


class OuraRequestError(Exception):
    """Raised when an Oura API request fails."""


def parse_response(response: httpx.Response) -> dict[str, Any]:
    try:
        payload = response.json()
    except ValueError as exc:
        raise OuraRequestError("Oura returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise OuraRequestError("Oura returned an invalid response")
    return payload


@dataclass
class OAuthTokens:
    access_token: str
    refresh_token: str | None
    expires_at: datetime


class OuraOAuth:
    def __init__(
        self,
        client: httpx.AsyncClient,
        client_id: str | None = None,
        client_secret: str | None = None,
        redirect_uri: str | None = None,
    ) -> None:
        self.client = client
        self.client_id = client_id or os.getenv("OURA_CLIENT_ID", "")
        self.client_secret = client_secret or os.getenv("OURA_CLIENT_SECRET", "")
        self.redirect_uri = redirect_uri or os.getenv(
            "OURA_REDIRECT_URI", "http://localhost:8000/oauth/callback"
        )
        self._state: str | None = None
        self._code_verifier: str | None = None
        self.tokens: OAuthTokens | None = None

    @property
    def configured(self) -> bool:
        return bool(self.client_id and self.client_secret)

    @property
    def connected(self) -> bool:
        return self.tokens is not None

    def authorization_url(self) -> str:
        if not self.configured:
            raise RuntimeError("Oura OAuth credentials are not configured")

        self._state = secrets.token_urlsafe(32)
        self._code_verifier = secrets.token_urlsafe(64)
        challenge = base64.urlsafe_b64encode(
            hashlib.sha256(self._code_verifier.encode("ascii")).digest()
        ).rstrip(b"=").decode("ascii")
        query = urlencode(
            {
                "response_type": "code",
                "client_id": self.client_id,
                "redirect_uri": self.redirect_uri,
                "scope": SCOPES,
                "state": self._state,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            }
        )
        return f"{AUTHORIZE_URL}?{query}"

    def validate_state(self, state: str | None) -> bool:
        return bool(
            state
            and self._state
            and secrets.compare_digest(state, self._state)
            and self._code_verifier
        )

    def clear_pending_authorization(self) -> None:
        self._state = None
        self._code_verifier = None

    async def exchange_code(self, code: str) -> None:
        if not self._code_verifier:
            raise OuraRequestError("OAuth authorization has expired; connect again")
        response = await self.client.post(
            TOKEN_URL,
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": self.redirect_uri,
                "code_verifier": self._code_verifier,
            },
            auth=(self.client_id, self.client_secret),
        )
        if not response.is_success:
            raise OuraRequestError(
                f"Oura token exchange failed with HTTP {response.status_code}"
            )
        self._save_tokens(parse_response(response))
        self.clear_pending_authorization()

    async def access_token(self) -> str:
        if self.tokens is None:
            raise OuraRequestError("Connect an Oura account before requesting data")
        if self.tokens.expires_at <= datetime.now(timezone.utc) + timedelta(seconds=30):
            await self.refresh()
        if self.tokens is None:
            raise OuraRequestError("Oura authorization expired; connect again")
        return self.tokens.access_token

    async def refresh(self) -> None:
        if self.tokens is None or not self.tokens.refresh_token:
            self.tokens = None
            raise OuraRequestError("Oura authorization expired; connect again")
        response = await self.client.post(
            TOKEN_URL,
            data={
                "grant_type": "refresh_token",
                "refresh_token": self.tokens.refresh_token,
            },
            auth=(self.client_id, self.client_secret),
        )
        if not response.is_success:
            self.tokens = None
            raise OuraRequestError(
                f"Oura token refresh failed with HTTP {response.status_code}; reconnect"
            )
        self._save_tokens(parse_response(response))

    def _save_tokens(self, payload: dict[str, Any]) -> None:
        access_token = payload.get("access_token") or payload.get("bearer")
        if not isinstance(access_token, str) or not access_token:
            raise OuraRequestError("Oura returned an invalid token response")
        expires_in = payload.get("expires_in", 0)
        if not isinstance(expires_in, (int, float)) or expires_in <= 0:
            raise OuraRequestError("Oura returned an invalid token expiry")
        refresh_token = payload.get("refresh_token")
        self.tokens = OAuthTokens(
            access_token=access_token,
            refresh_token=refresh_token if isinstance(refresh_token, str) else None,
            expires_at=datetime.now(timezone.utc) + timedelta(seconds=expires_in),
        )


class OuraClient:
    def __init__(self, http_client: httpx.AsyncClient, oauth: OuraOAuth) -> None:
        self.http_client = http_client
        self.oauth = oauth

    async def get_collection(
        self, collection: str, start_date: date, end_date: date
    ) -> list[dict[str, Any]]:
        if collection not in COLLECTIONS:
            raise OuraRequestError(f"Unsupported Oura collection: {collection}")

        params = self._date_params(collection, start_date, end_date)
        documents: list[dict[str, Any]] = []
        next_token: str | None = None
        while True:
            if next_token:
                params["next_token"] = next_token
            response = await self.http_client.get(
                f"{API_BASE_URL}/{COLLECTIONS[collection]}",
                params=params,
                headers={
                    "Authorization": f"Bearer {await self.oauth.access_token()}",
                    "User-Agent": "OuraVisualization/0.1",
                },
            )
            if response.status_code == 401 and self.oauth.tokens:
                await self.oauth.refresh()
                response = await self.http_client.get(
                    f"{API_BASE_URL}/{COLLECTIONS[collection]}",
                    params=params,
                    headers={
                        "Authorization": f"Bearer {await self.oauth.access_token()}",
                        "User-Agent": "OuraVisualization/0.1",
                    },
                )
            if response.status_code == 401:
                raise OuraRequestError(
                    f"Oura denied access to {collection} after token refresh (HTTP 401). "
                    "Reconnect Oura and approve the requested data permissions."
                )
            if not response.is_success:
                raise OuraRequestError(
                    f"Oura {collection} request failed with HTTP {response.status_code}"
                )
            payload = parse_response(response)
            if collection == "personal_info" and isinstance(payload, dict):
                return [payload]
            page = payload.get("data") if isinstance(payload, dict) else None
            if not isinstance(page, list):
                raise OuraRequestError(f"Oura returned invalid {collection} data")
            documents.extend(item for item in page if isinstance(item, dict))
            next_token = payload.get("next_token")
            if not next_token:
                return documents

    @staticmethod
    def _date_params(
        collection: str, start_date: date, end_date: date
    ) -> dict[str, str]:
        if collection in {"heartrate", "ring_battery_level"}:
            start = datetime.combine(start_date, time.min, timezone.utc)
            end = datetime.combine(end_date + timedelta(days=1), time.min, timezone.utc)
            return {
                "start_datetime": start.isoformat(),
                "end_datetime": (end - timedelta(microseconds=1)).isoformat(),
            }
        if collection in {"personal_info", "ring_configuration"}:
            return {}
        return {"start_date": start_date.isoformat(), "end_date": end_date.isoformat()}
