from contextlib import asynccontextmanager
from datetime import date, timedelta
from importlib.resources import files
from typing import AsyncIterator

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from oura_visualization.oura import COLLECTIONS, OuraClient, OuraOAuth, OuraRequestError
from oura_visualization.store import InMemoryStore


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.data_store = InMemoryStore()
    async with httpx.AsyncClient(timeout=30.0) as client:
        app.state.oauth = OuraOAuth(client)
        app.state.oura_client = OuraClient(client, app.state.oauth)
        yield
    app.state.data_store.clear()


app = FastAPI(title="Oura Visualization and Analysis", lifespan=lifespan)
app.mount(
    "/static",
    StaticFiles(directory=str(files("oura_visualization").joinpath("static"))),
    name="static",
)


@app.get("/", include_in_schema=False)
def home() -> FileResponse:
    index = files("oura_visualization").joinpath("static/index.html")
    return FileResponse(index)


@app.get("/api/status")
def status() -> dict[str, object]:
    store: InMemoryStore = app.state.data_store
    oauth: OuraOAuth = app.state.oauth
    return {
        "status": "ready",
        "oura_configured": oauth.configured,
        "oura_connected": oauth.connected,
        "data_loaded": store.document_count > 0,
        "document_count": store.document_count,
        "collections": store.collections,
    }


@app.get("/auth/oura", include_in_schema=False)
def authorize_oura() -> RedirectResponse:
    oauth: OuraOAuth = app.state.oauth
    if not oauth.configured:
        raise HTTPException(
            status_code=503,
            detail="Set OURA_CLIENT_ID and OURA_CLIENT_SECRET before connecting Oura.",
        )
    return RedirectResponse(oauth.authorization_url(), status_code=302)


@app.get("/oauth/callback", include_in_schema=False)
async def oauth_callback(
    state: str | None = None,
    code: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    oauth: OuraOAuth = app.state.oauth
    if not oauth.validate_state(state):
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state")
    if error:
        oauth.clear_pending_authorization()
        raise HTTPException(status_code=400, detail=f"Oura authorization failed: {error}")
    if not code:
        raise HTTPException(status_code=400, detail="Oura did not return an authorization code")
    try:
        await oauth.exchange_code(code)
    except (httpx.HTTPError, OuraRequestError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RedirectResponse("/", status_code=303)


@app.get("/api/data/{collection}")
async def get_data(
    collection: str,
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
) -> dict[str, object]:
    if collection not in COLLECTIONS:
        raise HTTPException(status_code=404, detail="Unknown Oura collection")

    today = date.today()
    requested_start = start_date or (today - timedelta(days=29))
    requested_end = end_date or today
    if requested_start > requested_end:
        raise HTTPException(status_code=400, detail="start_date must be on or before end_date")

    oauth: OuraOAuth = app.state.oauth
    if not oauth.connected:
        raise HTTPException(status_code=401, detail="Connect Oura before loading data")

    store: InMemoryStore = app.state.data_store
    start_key, end_key = requested_start.isoformat(), requested_end.isoformat()
    documents = store.get_collection(collection, start_key, end_key)
    if documents is None:
        oura_client: OuraClient = app.state.oura_client
        try:
            documents = await oura_client.get_collection(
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
