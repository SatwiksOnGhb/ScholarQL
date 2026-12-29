"""The Manage page: change the corpus and sort out duplicate authors. Needs an account.

Editors add and edit papers; the rest is for admins. The database checks this again on every
call (db/migrations/20261229000500_accounts.sql), so a mistake here can't give anyone more.
"""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Path, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.errors import ApiError
from app.limits import limiter
from app.models.common import NOT_FOUND, ErrorResponse
from app.models.fields import Text
from app.models.manage import (
    Account,
    AccountCreate,
    Accounts,
    AccountUpdate,
    ActivityLog,
    DuplicatePairs,
    EditablePaper,
    HiddenPapers,
    LoginRequest,
    LoginResponse,
    MergeChange,
    MergeRequest,
    Merges,
    Options,
    PaperChange,
    PaperCreate,
    PaperEdits,
    PaperUpdate,
    PasswordChange,
    RemovedPapers,
)
from app.services import manage
from app.services.admin_auth import session_token

ERRORS: dict[int | str, dict[str, Any]] = {
    401: {"model": ErrorResponse, "description": "Not signed in"},
    403: {"model": ErrorResponse, "description": "Only an admin can do this"},
    503: {"model": ErrorResponse, "description": "PostgreSQL unavailable"},
}
CONFLICT: dict[int | str, dict[str, Any]] = {
    409: {"model": ErrorResponse, "description": "Already exists, or the authors differ"}
}
PaperId = Path(max_length=64)

_bearer = HTTPBearer(auto_error=False, description="Token from POST /manage/login")


async def require_account(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> Account:
    session_token.set(credentials.credentials if credentials else "")
    account = await manage.who_am_i()
    if account is None:
        raise ApiError(401, "unauthorized", "Sign in to make changes")
    return account


async def require_admin(account: Annotated[Account, Depends(require_account)]) -> Account:
    if account.role != "admin":
        raise ApiError(403, "forbidden", "Only an admin can do this")
    return account


public = APIRouter(prefix="/manage", tags=["manage"], responses=ERRORS)
protected = APIRouter(
    prefix="/manage", tags=["manage"], responses=ERRORS, dependencies=[Depends(require_account)]
)
admins = APIRouter(
    prefix="/manage", tags=["manage"], responses=ERRORS, dependencies=[Depends(require_admin)]
)


@public.post("/login")
@limiter.limit("10/minute")  # slows down password guessing
async def sign_in(request: Request, body: LoginRequest) -> LoginResponse:
    return await manage.log_in(body)


@protected.post("/logout", status_code=204)
async def sign_out() -> None:
    await manage.log_out()


@protected.get("/me")
async def me(account: Annotated[Account, Depends(require_account)]) -> Account:
    return account


@protected.post("/me/password", status_code=204)
@limiter.limit("10/minute")
async def change_password(request: Request, body: PasswordChange) -> None:
    """Also signs out this person's other sessions."""
    await manage.change_my_password(body.old_password, body.new_password)


@admins.get("/accounts")
async def accounts() -> Accounts:
    return Accounts(accounts=await manage.accounts())


@admins.post("/accounts", status_code=201, responses=CONFLICT)
async def create_account(body: AccountCreate) -> Accounts:
    await manage.create_account(body)
    return Accounts(accounts=await manage.accounts())


@admins.patch("/accounts/{account_id}", responses={**NOT_FOUND, **CONFLICT})
async def update_account(account_id: int, body: AccountUpdate) -> Accounts:
    """Change a role, set a new password, or switch an account off. Signs that person out."""
    await manage.update_account(account_id, body)
    return Accounts(accounts=await manage.accounts())


@protected.post("/papers", status_code=201, responses=CONFLICT)
async def add_paper(body: PaperCreate, after: BackgroundTasks) -> PaperChange:
    """Add a paper. If a new author's name already exists, the answer is 409 `author_exists`
    with the possible matches: send one of their IDs, or `confirm_new`."""
    change = await manage.add_paper(body)
    after.add_task(manage.refresh_trends)
    return change


@protected.get("/papers/{paper_id}", responses=NOT_FOUND)
async def editable_paper(paper_id: str = PaperId) -> EditablePaper:
    """Everything that can be edited, with every citation (the public page shows a sample)."""
    return await manage.editable(paper_id)


@protected.patch("/papers/{paper_id}", responses={**NOT_FOUND, **CONFLICT})
async def update_paper(
    body: PaperUpdate, after: BackgroundTasks, paper_id: str = PaperId
) -> PaperChange:
    """Change any part of a paper in one transaction. New author names are checked as in
    `POST /manage/papers`."""
    change = await manage.update_paper(paper_id, body)
    after.add_task(manage.refresh_trends)
    return change


@admins.delete("/papers/{paper_id}", responses=NOT_FOUND)
async def remove_paper(after: BackgroundTasks, paper_id: str = PaperId) -> PaperChange:
    """Remove a paper with its citations, and any author who has no other paper. It can be
    restored with everything that was attached to it."""
    change = await manage.remove_paper(paper_id)
    after.add_task(manage.refresh_trends)
    return change


@protected.get("/edits")
async def recent_edits(limit: int = Query(20, ge=1, le=100)) -> PaperEdits:
    return PaperEdits(edits=await manage.edits(limit))


@protected.post("/edits/{edit_id}/undo", responses={**NOT_FOUND, **CONFLICT})
async def undo_edit(edit_id: int, after: BackgroundTasks) -> PaperChange:
    """Put back everything one edit changed. Later edits of that paper must be undone first."""
    change = await manage.undo_edit(edit_id)
    after.add_task(manage.refresh_trends)
    return change


@admins.get("/removed")
async def removed_papers(limit: int = Query(20, ge=1, le=100)) -> RemovedPapers:
    return RemovedPapers(papers=await manage.removed_papers(limit))


@admins.post("/removed/{paper_id}/restore", responses=NOT_FOUND)
async def restore_paper(after: BackgroundTasks, paper_id: str = PaperId) -> PaperChange:
    change = await manage.restore_paper(paper_id)
    after.add_task(manage.refresh_trends)
    return change


@admins.post("/papers/{paper_id}/hide", responses=NOT_FOUND)
async def hide_paper(after: BackgroundTasks, paper_id: str = PaperId) -> PaperChange:
    """Hide a paper from every public page and from generated SQL (row-level security)."""
    change = await manage.hide_paper(paper_id)
    after.add_task(manage.refresh_trends, authors=True)
    return change


@admins.get("/hidden")
async def hidden_papers(limit: int = Query(50, ge=1, le=100)) -> HiddenPapers:
    return HiddenPapers(papers=await manage.hidden_papers(limit))


@admins.post("/hidden/{paper_id}/show", responses=NOT_FOUND)
async def show_paper(after: BackgroundTasks, paper_id: str = PaperId) -> PaperChange:
    change = await manage.show_paper(paper_id)
    after.add_task(manage.refresh_trends, authors=True)
    return change


@protected.get("/activity")
async def activity(limit: int = Query(30, ge=1, le=100)) -> ActivityLog:
    """What was changed, when and by whom, from the audit log. Editors see only their own."""
    return ActivityLog(activity=await manage.activity(limit))


@protected.get("/options")
async def options(
    kind: Literal["venue", "institution", "topic"],
    q: Annotated[Text, Query(min_length=2, max_length=100)],
    limit: int = Query(8, ge=1, le=20),
) -> Options:
    """Existing venues, institutions or topics by name, for the add-paper form."""
    return Options(options=await manage.options(kind, q.strip(), limit))


@admins.get("/duplicates")
async def duplicate_authors(
    same_orcid: bool = Query(True, description="false = same name with weaker hints"),
    limit: int = Query(10, ge=1, le=50),
    offset: int = Query(0, ge=0, le=10_000),
) -> DuplicatePairs:
    return await manage.duplicates(same_orcid, limit, offset)


@admins.post("/merges", status_code=201, responses={**NOT_FOUND, **CONFLICT})
async def merge_authors(body: MergeRequest) -> MergeChange:
    """Move one author's papers to another record. Refused if they wrote a paper together or
    have different ORCIDs."""
    return await manage.merge(body)


@admins.get("/merges")
async def list_merges(limit: int = Query(20, ge=1, le=100)) -> Merges:
    return Merges(merges=await manage.merges(limit))


@admins.post("/merges/{merge_id}/undo", responses=NOT_FOUND)
async def undo_merge(merge_id: int) -> MergeChange:
    return await manage.undo_merge(merge_id)


router = APIRouter()
router.include_router(public)
router.include_router(protected)
router.include_router(admins)
