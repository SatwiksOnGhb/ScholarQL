"""Author search that tells people with the same name apart."""

import logging
from typing import Annotated

from fastapi import APIRouter, Query

from app.db import postgres
from app.errors import ApiError
from app.models.common import ErrorResponse
from app.models.fields import Text
from app.models.manage import AuthorMatches
from app.services import authors
from app.services.paper_lookup import NOT_READY

log = logging.getLogger(__name__)

router = APIRouter(prefix="/authors", tags=["authors"])

UNAVAILABLE = {503: {"model": ErrorResponse, "description": "PostgreSQL unavailable"}}


@router.get("", responses=UNAVAILABLE)
async def search_authors(
    q: Annotated[
        Text, Query(min_length=2, max_length=100, description="Part of a name, or a full ORCID")
    ],
    limit: int = Query(10, ge=1, le=50),
) -> AuthorMatches:
    """Authors by name (accents and case ignored) or ORCID, each with their institution, paper
    count and latest paper."""
    try:
        async with postgres.get_pool().connection(timeout=5) as conn:
            return AuthorMatches(authors=await authors.find(conn, q.strip(), limit))
    except NOT_READY as exc:
        log.warning("PostgreSQL not ready: %s", exc)
        raise ApiError(503, "service_unavailable", "The paper database is unavailable") from exc
