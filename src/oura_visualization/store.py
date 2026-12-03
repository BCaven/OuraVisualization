from copy import deepcopy
from typing import Any


class InMemoryStore:
    """Transient storage for Oura API documents; nothing is written to disk."""

    def __init__(self) -> None:
        self._collections: dict[
            tuple[str, str, str], list[dict[str, Any]]
        ] = {}

    def replace_collection(
        self,
        collection: str,
        start_date: str,
        end_date: str,
        documents: list[dict[str, Any]],
    ) -> None:
        self._collections[(collection, start_date, end_date)] = deepcopy(documents)

    def get_collection(
        self, collection: str, start_date: str, end_date: str
    ) -> list[dict[str, Any]] | None:
        documents = self._collections.get((collection, start_date, end_date))
        return deepcopy(documents) if documents is not None else None

    @property
    def document_count(self) -> int:
        return sum(len(documents) for documents in self._collections.values())

    @property
    def collections(self) -> tuple[str, ...]:
        return tuple(sorted({collection for collection, _, _ in self._collections}))

    def clear(self) -> None:
        self._collections.clear()
