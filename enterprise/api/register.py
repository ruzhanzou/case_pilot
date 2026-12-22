from fastapi import APIRouter

from .features import case_relations
from .features.internal_projects.service import internal_projects

__all__ = ["internal_projects", "router"]

router = APIRouter()
router.include_router(case_relations.router)
