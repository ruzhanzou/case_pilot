from fastapi import APIRouter

from .features import case_relations
from .features.internal_projects.context import context_terms
from .features.internal_projects.service import internal_projects

__all__ = ["context_terms", "internal_projects", "router"]

router = APIRouter()
router.include_router(case_relations.router)
