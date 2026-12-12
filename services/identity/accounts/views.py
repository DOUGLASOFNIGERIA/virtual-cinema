"""HTTP layer. Thin by design: validate, delegate to service, serialise."""

from __future__ import annotations

import logging

from django.conf import settings
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import edge_repo, service
from .serializers import (
    ChangePasswordSerializer,
    ForgotPasswordSerializer,
    LoginSerializer,
    LogoutSerializer,
    ProfileUpdateSerializer,
    RefreshSerializer,
    ResendCodeSerializer,
    ResetPasswordSerializer,
    SignupSerializer,
    VerifyEmailSerializer,
)

logger = logging.getLogger(__name__)

SERVICE = "identity"
VERSION = "1.0.0"


class HealthView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        from django.db import connection

        database_ok = True
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                cursor.fetchone()
        except Exception as exc:  # noqa: BLE001
            database_ok = False
            logger.error("health: database check failed: %s", exc)

        edge_ok = edge_repo._client().ping()  # noqa: SLF001 - health probe by design

        body = {
            "service": SERVICE,
            "version": VERSION,
            "status": "ok" if (database_ok and edge_ok) else "degraded",
            "checks": {"database": database_ok, "edge": edge_ok},
        }
        code = status.HTTP_200_OK if body["status"] == "ok" else status.HTTP_503_SERVICE_UNAVAILABLE
        return Response(body, status=code)


class ServiceInfoView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        return Response(
            {
                "service": SERVICE,
                "version": VERSION,
                "description": "Identity, verification and session issuance for Virtual Cinema.",
                "docs": "/api/v1/auth/",
                "endpoints": [
                    "POST /api/v1/auth/signup",
                    "POST /api/v1/auth/verify-email",
                    "POST /api/v1/auth/resend-code",
                    "POST /api/v1/auth/login",
                    "POST /api/v1/auth/refresh",
                    "POST /api/v1/auth/logout",
                    "GET  /api/v1/auth/me",
                    "PATCH /api/v1/auth/me",
                    "POST /api/v1/auth/password/forgot",
                    "POST /api/v1/auth/password/reset",
                    "POST /api/v1/auth/password/change",
                    "GET  /api/v1/auth/handle-available",
                ],
            }
        )


class SignupView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = SignupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payload = service.signup(serializer.validated_data, request)
        return Response(payload, status=status.HTTP_201_CREATED)


class VerifyEmailView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = VerifyEmailSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.verify_email(serializer.validated_data, request))


class ResendCodeView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = ResendCodeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.resend_code(serializer.validated_data, request))


class LoginView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.login(serializer.validated_data, request))


class RefreshView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = RefreshSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.refresh(serializer.validated_data, request))


class LogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = LogoutSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.logout(request.user, serializer.validated_data, request))


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"user": request.user.to_public_dict()})

    def patch(self, request):
        serializer = ProfileUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = service.update_profile(request.user, serializer.validated_data, request)
        return Response({"user": user.to_public_dict()})


class ForgotPasswordView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = ForgotPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.forgot_password(serializer.validated_data, request))


class ResetPasswordView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        serializer = ResetPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.reset_password(serializer.validated_data, request))


class ChangePasswordView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(service.change_password(request.user, serializer.validated_data, request))


class HandleAvailableView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        handle = (request.query_params.get("handle") or "").strip().lower()
        if not handle:
            return Response({"error": {"code": "VALIDATION_ERROR", "message": "handle is required."}}, status=400)
        if len(handle) < 3 or len(handle) > 24 or not handle.replace("_", "").isalnum():
            return Response({"handle": handle, "available": False, "reason": "invalid"})
        available = service.handle_available(handle)
        return Response({"handle": handle, "available": available})
