from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import date, timedelta
from importlib.resources import files
from typing import AsyncIterator
from uuid import UUID, uuid4

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from oura_visualization.oura import COLLECTIONS, OuraClient, OuraOAuth, OuraRequestError
from oura_visualization.store import InMemoryStore


@dataclass
class BrowserSession:
    oauth: OuraOAuth
    oura_client: OuraClient
    data_store: InMemoryStore


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.sessions: dict[str, BrowserSession] = {}
    async with httpx.AsyncClient(timeout=30.0) as client:
        app.state.http_client = client
        yield
        for session in app.state.sessions.values():
            session.data_store.clear()
        app.state.sessions.clear()


app = FastAPI(title="Oura Visualization and Analysis", lifespan=lifespan)
app.mount(
    "/static",
    StaticFiles(directory=str(files("oura_visualization").joinpath("static"))),
    name="static",
)


def get_browser_session(
    response: Response,
    session_id: str | None = Header(default=None, alias="X-Session-ID"),
) -> BrowserSession:
    if session_id:
        try:
            session_id = str(UUID(session_id))
        except ValueError:
            session_id = None
    if not session_id:
        session_id = str(uuid4())
        response.headers["X-Session-ID"] = session_id

    sessions: dict[str, BrowserSession] = app.state.sessions
    session = sessions.get(session_id)
    if session is None:
        oauth = OuraOAuth(app.state.http_client)
        session = BrowserSession(
            oauth=oauth,
            oura_client=OuraClient(app.state.http_client, oauth),
            data_store=InMemoryStore(),
        )
        sessions[session_id] = session
    return session


@app.get("/", include_in_schema=False)
def home() -> FileResponse:
    index = files("oura_visualization").joinpath("static/index.html")
    return FileResponse(index)


@app.get("/api/status")
def status(
    session: BrowserSession = Depends(get_browser_session),
) -> dict[str, object]:
    store = session.data_store
    oauth = session.oauth
    return {
        "status": "ready",
        "oura_configured": oauth.configured,
        "oura_connected": oauth.connected,
        "data_loaded": store.document_count > 0,
        "document_count": store.document_count,
        "collections": store.collections,
    }


@app.post("/api/oauth/authorize")
def authorize_oura(
    session: BrowserSession = Depends(get_browser_session),
) -> dict[str, str]:
    oauth = session.oauth
    if not oauth.configured:
        raise HTTPException(
            status_code=503,
            detail="Set OURA_CLIENT_ID and OURA_CLIENT_SECRET before connecting Oura.",
        )
    return {"authorization_url": oauth.authorization_url()}


@app.get("/oauth/callback", include_in_schema=False)
async def oauth_callback(
    state: str | None = None,
    code: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    matched_session = next(
        (
            (session_id, candidate)
            for session_id, candidate in app.state.sessions.items()
            if candidate.oauth.validate_state(state)
        ),
        None,
    )
    if matched_session is None:
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state")
    session_id, session = matched_session
    oauth = session.oauth
    if error:
        oauth.clear_pending_authorization()
        raise HTTPException(status_code=400, detail=f"Oura authorization failed: {error}")
    if not code:
        raise HTTPException(status_code=400, detail="Oura did not return an authorization code")
    try:
        await oauth.exchange_code(code)
    except (httpx.HTTPError, OuraRequestError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    session.data_store.clear()
    return RedirectResponse(f"/#session_id={session_id}", status_code=303)


@app.get("/api/data/{collection}")
async def get_data(
    collection: str,
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    session: BrowserSession = Depends(get_browser_session),
) -> dict[str, object]:
    if collection not in COLLECTIONS:
        raise HTTPException(status_code=404, detail="Unknown Oura collection")

    today = date.today()
    requested_start = start_date or (today - timedelta(days=29))
    requested_end = end_date or today
    if requested_start > requested_end:
        raise HTTPException(status_code=400, detail="start_date must be on or before end_date")

    oauth = session.oauth
    if not oauth.connected:
        raise HTTPException(status_code=401, detail="Connect Oura before loading data")

    store = session.data_store
    start_key, end_key = requested_start.isoformat(), requested_end.isoformat()
    documents = store.get_collection(collection, start_key, end_key)
    if documents is None:
        try:
            documents = await session.oura_client.get_collection(
                collection, requested_start, requested_end
            )
        except (httpx.HTTPError, OuraRequestError) as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        store.replace_collection(collection, start_key, end_key, documents)

    return {
        "collection": collection,
        "start_date": start_key,
        "end_date": end_key,
        "count": len(documents),
        "data": documents,
    }
