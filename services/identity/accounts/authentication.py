"""DRF authentication backed by our RS256 access tokens.

Signature and claim validation is the primary control. The edge denylist is a
revocation accelerator: if the edge layer is unreachable we log loudly and
accept the token rather than taking the entire identity service down. That
trade-off is deliberate and documented in docs/OPERATIONS.md.
"""

from __future__ import annotations

import logging

import jwt
from django.conf import settings
from rest_framework import authentication, exceptions

from config.keys import keyring

from . import edge_repo
from .edge import EdgeError
from .models import User

logger = logging.getLogger(__name__)


class JwtAuthentication(authentication.BaseAuthentication):
    keyword = "Bearer"

    def authenticate(self, request):
        header = authentication.get_authorization_header(request).split()
        if not header or header[0].lower() != self.keyword.lower().encode():
            return None
        if len(header) != 2:
            raise exceptions.AuthenticationFailed("Malformed Authorization header.")

        raw_token = header[1].decode("utf-8", "replace")

        try:
            claims = keyring().decode(raw_token)
        except jwt.ExpiredSignatureError:
            raise exceptions.AuthenticationFailed("Access token has expired.") from None
        except jwt.InvalidTokenError as exc:
            raise exceptions.AuthenticationFailed("Access token is invalid.") from exc

        jti = claims.get("jti")
        try:
            if edge_repo.is_token_denied(jti):
                raise exceptions.AuthenticationFailed("This session has been signed out.")
        except EdgeError as exc:
            logger.error("edge denylist unavailable, accepting signed token: %s", exc)

        try:
            user = User.objects.get(id=claims["sub"])
        except User.DoesNotExist:
            raise exceptions.AuthenticationFailed("Account no longer exists.") from None

        if not user.is_active:
            raise exceptions.AuthenticationFailed("This account is not active.")

        request.jwt_claims = claims
        return (user, raw_token)

    def authenticate_header(self, request):
        return self.keyword
