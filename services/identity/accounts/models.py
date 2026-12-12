"""ORM models for the identity domain.

These are `managed = False` on purpose: db/postgres/migrations is the single
source of truth for schema, shared by all three services. Django is used for
its password hashing, email plumbing and request handling, not for schema
ownership.
"""

from __future__ import annotations

import uuid

from django.contrib.auth.hashers import check_password, make_password
from django.db import models


class User(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    email = models.CharField(max_length=320, unique=True)
    handle = models.CharField(max_length=24, unique=True)
    display_name = models.CharField(max_length=60)
    password_hash = models.CharField(max_length=255)
    email_verified_at = models.DateTimeField(null=True, blank=True)
    avatar_key = models.CharField(max_length=255, null=True, blank=True)
    role = models.CharField(max_length=16, default="member")
    status = models.CharField(max_length=16, default="active")
    timezone = models.CharField(max_length=64, default="Africa/Lagos")
    created_at = models.DateTimeField(auto_now_add=False)
    updated_at = models.DateTimeField(auto_now=False)

    class Meta:
        managed = False
        db_table = "users"
        ordering = ["-created_at"]

    # DRF treats request.user as authenticated when this is True.
    @property
    def is_authenticated(self) -> bool:
        return True

    @property
    def is_anonymous(self) -> bool:
        return False

    @property
    def is_active(self) -> bool:
        return self.status == "active"

    @property
    def is_verified(self) -> bool:
        return self.email_verified_at is not None

    def set_password(self, raw_password: str) -> None:
        self.password_hash = make_password(raw_password, hasher="pbkdf2_sha256")

    def check_password(self, raw_password: str) -> bool:
        return check_password(raw_password, self.password_hash)

    def to_public_dict(self) -> dict:
        return {
            "id": str(self.id),
            "email": self.email,
            "handle": self.handle,
            "displayName": self.display_name,
            "role": self.role,
            "status": self.status,
            "timezone": self.timezone,
            "emailVerified": self.is_verified,
            "avatarKey": self.avatar_key,
            "createdAt": self.created_at.isoformat() if self.created_at else None,
        }

    def __str__(self) -> str:
        return f"{self.display_name} <{self.email}>"


class RefreshToken(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    user = models.ForeignKey(User, on_delete=models.DO_NOTHING, db_column="user_id")
    family_id = models.UUIDField()
    token_hash = models.BinaryField()
    user_agent = models.TextField(null=True, blank=True)
    ip = models.GenericIPAddressField(null=True, blank=True)
    issued_at = models.DateTimeField()
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    replaced_by = models.UUIDField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "refresh_tokens"
        ordering = ["-issued_at"]


class IdentityEvent(models.Model):
    id = models.BigAutoField(primary_key=True)
    user = models.ForeignKey(User, on_delete=models.DO_NOTHING, db_column="user_id", null=True)
    event = models.CharField(max_length=64)
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(null=True, blank=True)
    detail = models.JSONField(default=dict)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "identity_events"
        ordering = ["-created_at"]
