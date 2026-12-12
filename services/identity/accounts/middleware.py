"""Request plumbing: correlation ids, CORS and JSON-safe error handling."""

from __future__ import annotations

import logging
import time
import uuid

from django.conf import settings
from django.http import HttpResponse

from .exceptions import error_response

logger = logging.getLogger(__name__)


class RequestContextMiddleware:
    """Attaches an X-Request-Id and records latency."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.request_id = request.headers.get("X-Request-Id") or str(uuid.uuid4())
        started = time.perf_counter()
        response = self.get_response(request)
        elapsed_ms = (time.perf_counter() - started) * 1000
        response["X-Request-Id"] = request.request_id
        response["X-Response-Time"] = f"{elapsed_ms:.1f}ms"
        response["Server-Timing"] = f"app;dur={elapsed_ms:.1f}"
        if elapsed_ms > 500:
            logger.warning(
                "slow request %s %s %.0fms", request.method, request.path, elapsed_ms
            )
        return response


class CorsMiddleware:
    """Explicit-origin CORS. No wildcard, because these are credential-bearing
    endpoints in production."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        origin = request.headers.get("Origin")

        if request.method == "OPTIONS" and origin:
            response = HttpResponse(status=204)
        else:
            response = self.get_response(request)

        if origin and origin in settings.CORS_ALLOWED_ORIGINS:
            response["Access-Control-Allow-Origin"] = origin
            response["Vary"] = "Origin"
            response["Access-Control-Allow-Methods"] = "GET, POST, PATCH, PUT, DELETE, OPTIONS"
            response["Access-Control-Allow-Headers"] = settings.CORS_ALLOWED_HEADERS
            response["Access-Control-Max-Age"] = str(settings.CORS_MAX_AGE)
            response["Access-Control-Expose-Headers"] = "X-Request-Id, X-Response-Time"

        return response


class JsonErrorMiddleware:
    """Last line of defence: never leak an HTML traceback to an API client."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        try:
            return self.get_response(request)
        except Exception:  # noqa: BLE001 - deliberate catch-all at the boundary
            logger.exception("unhandled exception for %s %s", request.method, request.path)
            return error_response(
                "INTERNAL_ERROR",
                "Something went wrong on our side. The incident has been logged.",
                500,
                {"requestId": getattr(request, "request_id", None)},
            )
