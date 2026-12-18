from fastapi import FastAPI, HTTPException
from pipelines.qa.providers import (APIError, APIConnectionError, APIStatusError,
                                   APITimeoutError, RateLimitError, provider_label)
from pydantic import BaseModel, Field, field_validator
from pipelines.qa.answer_question import AnswerGenerationError, InvalidPreviousPapersError, answer_question
from pipelines.claims.compare_findings import InvalidAnalysisContext, analyze_question
import logging
from time import perf_counter
from contextlib import asynccontextmanager
from pipelines.retrieval.search import load_index
from typing import Literal



logger = logging.getLogger("uvicorn.error")

@asynccontextmanager
async def lifespan(app: FastAPI):
    started = perf_counter()
    logger.info("Preloading retrieval index and embedding model...")
    try:
        documents, *_ = load_index()
    except Exception:
        logger.exception("Retrieval preload failed; API startup aborted.")
        raise
    logger.info("Retrieval ready: %s documents loaded in %.2fs", len(documents), perf_counter() - started)
    yield


app = FastAPI(title = "Crossbranch API", lifespan=lifespan)

class AnalysisContextInput(BaseModel):
    original_question: str = Field(min_length=1, max_length=2000)
    claim: str = Field(min_length=1, max_length=2000)
    finding_ids: list[str] = Field(min_length=1, max_length=6)
    proposed_comparison: str = Field(default="", max_length=3000)
    uncertainty_question: str = Field(default="", max_length=1500)
    candidate_hypothesis: str = Field(default="", max_length=1500)
    candidate_prediction: str = Field(default="", max_length=1500)

class QuestionRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=5, ge=1, le=10)
    previous_paper_ids: list[str] = Field(default_factory=list, max_length=10)
    analysis_mode: Literal["qa", "compare"] = "qa"
    analysis_context: AnalysisContextInput | None = None

    @field_validator("question")
    @classmethod
    def nonempty_question(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Enter a nonempty question.")
        return value

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/app/qa", responses={
    502: {"description": "The provider returned an invalid or unsupported response."},
    503: {"description": "Q&A is unavailable or rate limited."},
    504: {"description": "The provider timed out."},
})
def ask_question(request: QuestionRequest):
    started = perf_counter()
    try:
        if request.analysis_mode == "compare":
            result = analyze_question(
                request.question,
                top_k=request.top_k,
                previous_paper_ids=request.previous_paper_ids,
                analysis_context=(request.analysis_context.model_dump(exclude_unset=True) if request.analysis_context is not None else None),
            )
        else:
            result = answer_question(
                request.question,
                top_k=request.top_k,
                previous_paper_ids=request.previous_paper_ids,
            )
                    
        logger.info("Q&A timings: %s; generation attempts: %s", result.get("timings_seconds", {}), result.get("generation_attempts", "unavailable"))
        return result
    except InvalidAnalysisContext as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except InvalidPreviousPapersError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except AnswerGenerationError as error:
        logger.warning("Q&A generation/validation failed: %s", error)
        raise HTTPException(status_code=502, detail=str(error)) from error
    except RateLimitError as error:
        raise HTTPException(status_code=503, detail=f"{provider_label()} quota or rate limit reached. Check usage before retrying.") from error
    except APITimeoutError as error:
        raise HTTPException(status_code=504, detail=f"{provider_label()} timed out. Please retry.") from error
    except APIConnectionError as error:
        raise HTTPException(status_code=503, detail=f"Could not connect to {provider_label()}.") from error
    except APIStatusError as error:
        body = error.body if isinstance(error.body, dict) else {}
        provider_error = body.get("error", body)
        code = provider_error.get("code") if isinstance(provider_error, dict) else None
        label = provider_label()
        logger.warning("%s rejected Q&A: HTTP %s, code %s", label, error.status_code, code or "unavailable")
        # Do not expose provider bodies, which can contain raw generated text.
        detail = f"{label} rejected the request. Check the configured model and request settings."
        if error.status_code in (401, 403):
            detail = f"{label} authentication failed. Check the server's API key and account access."
        if error.status_code >= 500:
            raise HTTPException(status_code=503, detail=f"{label} is temporarily unavailable or busy. Please retry later.") from error
        raise HTTPException(status_code=502, detail=detail) from error
    except APIError as error:
        raise HTTPException(status_code=502, detail=f"{provider_label()} returned an invalid response.") from error
    except (FileNotFoundError, ImportError) as error:
        raise HTTPException(status_code=503, detail="Local Q&A dependencies or index files are unavailable.") from error
    except ValueError as error:
        raise HTTPException(status_code=503, detail="Local Q&A configuration or index validation failed. Check the server settings.") from error
    finally:
        logger.info("Q&A request ended after %.2fs", perf_counter() - started)
