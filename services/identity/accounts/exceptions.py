"""Consistent JSON error envelope for every failure path.

Shape:
    {"error": {"code": "SOME_CODE", "message": "...", "details": {...}}}
"""

from __future__ import annotations

import logging

from django.http import JsonResponse
from rest_framework import exceptions, status
from rest_framework.views import exception_handler as drf_exception_handler

logger = logging.getLogger(__name__)


class ApiError(Exception):
    """Domain error raised by views with an explicit status and code."""

    def __init__(self, code: str, message: str, status_code: int = 400, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}


def error_response(code: str, message: str, status_code: int, details: dict | None = None) -> JsonResponse:
    payload = {"error": {"code": code, "message": message}}
    if details:
        payload["error"]["details"] = details
    return JsonResponse(payload, status=status_code)


def _flatten(detail) -> dict:
    if isinstance(detail, dict):
        return {str(k): _flatten(v) for k, v in detail.items()}
    if isinstance(detail, list):
        return {"messages": [_flatten(item) for item in detail]}
    return str(detail)


def api_exception_handler(exc, context):
    if isinstance(exc, ApiError):
        return error_response(exc.code, exc.message, exc.status_code, exc.details)

    if isinstance(exc, exceptions.Throttled):
        return error_response(
            "RATE_LIMITED",
            "Too many attempts. Please wait a moment and try again.",
            status.HTTP_429_TOO_MANY_REQUESTS,
            {"retryAfterSeconds": exc.wait},
        )

    response = drf_exception_handler(exc, context)
    if response is None:
        logger.exception("unhandled error in %s", context.get("view"))
        return error_response("INTERNAL_ERROR", "Something went wrong on our side.", 500)

    detail = _flatten(response.data)
    code = "VALIDATION_ERROR"
    message = "Some fields need attention."

    if isinstance(exc, exceptions.AuthenticationFailed):
        code, message = "UNAUTHENTICATED", "Please sign in to continue."
    elif isinstance(exc, exceptions.NotAuthenticated):
        code, message = "UNAUTHENTICATED", "Please sign in to continue."
    elif isinstance(exc, exceptions.PermissionDenied):
        code, message = "FORBIDDEN", "You do not have access to that."
    elif isinstance(exc, exceptions.NotFound):
        code, message = "NOT_FOUND", "Not found."
    elif isinstance(exc, exceptions.MethodNotAllowed):
        code, message = "METHOD_NOT_ALLOWED", "That method is not allowed here."

    response.data = {"error": {"code": code, "message": message, "details": detail}}
    return response
