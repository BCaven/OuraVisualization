import base64
import hashlib
from urllib.parse import parse_qs, urlparse

import anyio
import httpx

from oura_visualization.oura import OuraOAuth


def test_oauth_code_exchange_uses_pkce_and_keeps_tokens_in_memory() -> None:
    async def run() -> tuple[str, str, bool]:
        seen_verifier: str | None = None

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal seen_verifier
            form = parse_qs(request.content.decode())
            seen_verifier = form["code_verifier"][0]
            return httpx.Response(
                200,
                json={
                    "access_token": "private-access-token",
                    "refresh_token": "private-refresh-token",
                    "expires_in": 3600,
                },
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            oauth = OuraOAuth(
                client,
                "client-id",
                "client-secret",
                "http://localhost:8000/oauth/callback",
            )
            authorization = urlparse(oauth.authorization_url())
            params = parse_qs(authorization.query)
            assert params["redirect_uri"] == [
                "http://localhost:8000/oauth/callback"
            ]
            state = params["state"][0]
            await oauth.exchange_code("authorization-code")
            access_token = await oauth.access_token()
            return params["code_challenge"][0], seen_verifier or "", (
                access_token == "private-access-token"
                and oauth.tokens is not None
                and oauth.tokens.refresh_token == "private-refresh-token"
                and not oauth.validate_state(state)
            )

    challenge, verifier, tokens_remain_in_memory = anyio.run(run)

    expected = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
    assert challenge == expected.rstrip(b"=").decode()
    assert tokens_remain_in_memory
