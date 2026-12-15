from fastapi import APIRouter

from .features import case_relations

router = APIRouter()
router.include_router(case_relations.router)
