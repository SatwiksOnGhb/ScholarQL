"""Turns every error into the shared format: {"error": {"code", "message", "details"}}.

Raise `ApiError` from any route for an expected failure, e.g.
    raise ApiError(404, "not_found", f"Paper {paper_id} not found")
"""

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.models.common import ErrorBody, ErrorResponse

log = logging.getLogger(__name__)

_CODES = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    503: "service_unavailable",
}


# Pydantic's wording is for programmers ("String should match pattern ..."). Ours isn't.
_PLAIN = {
    "missing": "This is required",
    "string_too_short": "This needs at least {min_length} characters",
    "string_too_long": "This can have at most {max_length} characters",
    "too_short": "At least {min_length} needed",
    "too_long": "At most {max_length} allowed",
    "greater_than_equal": "This can't be less than {ge}",
    "less_than_equal": "This can't be more than {le}",
    "int_parsing": "This must be a whole number",
    "int_from_float": "This must be a whole number",
    "int_type": "This must be a whole number",
    "literal_error": "Choose one of: {expected}",
}


def _plain(error: dict[str, Any]) -> dict[str, Any]:
    kind = error["type"]
    if kind in ("too_short", "too_long") and isinstance(error.get("input"), str):
        kind = f"string_{kind}"
    template = _PLAIN.get(kind)
    message = template.format(**error.get("ctx", {})) if template else error["msg"]
    message = message.removeprefix("Value error, ")
    # ctx can hold the raw exception of a validator, which can't be turned into JSON, and input
    # is what the person typed: not repeated, because it can be a password
    return {"type": error["type"], "loc": error["loc"], "msg": message}


def _field_name(loc: tuple) -> str:
    names = [str(p) for p in loc[1:] if not isinstance(p, int)]
    known = {"arxiv_id": "arXiv ID", "doi": "DOI", "orcid": "ORCID", "q": "Search text"}
    last = names[-1] if names else "Request"
    return known.get(last) or last.replace("_", " ").capitalize()


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Any = None):
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


def error_response(
    status_code: int,
    code: str,
    message: str,
    details: Any = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    body = ErrorResponse(error=ErrorBody(code=code, message=message, details=details))
    return JSONResponse(jsonable_encoder(body), status_code=status_code, headers=headers)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc.status_code, exc.code, exc.message, exc.details)

    # Covers FastAPI's HTTPException and Starlette's own 404/405 for unknown routes
    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = _CODES.get(exc.status_code, "http_error")
        return error_response(exc.status_code, code, str(exc.detail), headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        details = [_plain(e) for e in exc.errors()]
        first = details[0]
        name, message = _field_name(first["loc"]), first["msg"]
        if name.lower() not in message.lower():  # "An ORCID looks like ..." names it already
            message = f"{name}: {message}"
        return error_response(422, "validation_error", message, details)

    @app.exception_handler(RateLimitExceeded)
    async def _rate_limited(_: Request, exc: RateLimitExceeded) -> JSONResponse:
        return error_response(429, "rate_limited", f"Too many requests: {exc.detail}")

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        log.exception("Unhandled error", exc_info=exc)
        return error_response(500, "internal_error", "Something went wrong on the server")
