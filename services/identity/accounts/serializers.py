"""Input validation. Field names are camelCase because the contract is
camelCase; DRF is happy with that and it removes a mapping layer."""

from __future__ import annotations

import re

from rest_framework import serializers

HANDLE_RE = re.compile(r"^[a-z0-9_]{3,24}$")
PASSWORD_MIN = 10


def validate_password_strength(value: str) -> str:
    if len(value) < PASSWORD_MIN:
        raise serializers.ValidationError(f"Use at least {PASSWORD_MIN} characters.")
    if len(value) > 128:
        raise serializers.ValidationError("Use fewer than 128 characters.")
    if not re.search(r"[A-Za-z]", value):
        raise serializers.ValidationError("Include at least one letter.")
    if not re.search(r"\d", value):
        raise serializers.ValidationError("Include at least one number.")
    if value.lower() in {"password12", "1234567890", "cinema1234"}:
        raise serializers.ValidationError("That password is too common.")
    return value


class SignupSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=320)
    password = serializers.CharField(max_length=128, trim_whitespace=False, style={"input_type": "password"})
    displayName = serializers.CharField(min_length=2, max_length=60)
    handle = serializers.CharField(required=False, allow_blank=True, max_length=24)
    timezone = serializers.CharField(required=False, max_length=64, default="Africa/Lagos")

    def validate_email(self, value: str) -> str:
        return value.strip().lower()

    def validate_password(self, value: str) -> str:
        return validate_password_strength(value)

    def validate_displayName(self, value: str) -> str:
        cleaned = " ".join(value.split())
        if len(cleaned) < 2:
            raise serializers.ValidationError("Tell us what to call you.")
        return cleaned

    def validate_handle(self, value: str) -> str:
        if not value:
            return ""
        candidate = value.strip().lower()
        if not HANDLE_RE.match(candidate):
            raise serializers.ValidationError(
                "3-24 characters, lowercase letters, numbers and underscores only."
            )
        return candidate


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=320)
    password = serializers.CharField(max_length=128, trim_whitespace=False)

    def validate_email(self, value: str) -> str:
        return value.strip().lower()


class VerifyEmailSerializer(serializers.Serializer):
    userId = serializers.UUIDField(required=False)
    email = serializers.EmailField(required=False)
    code = serializers.RegexField(r"^\d{6}$", error_messages={"invalid": "Enter the 6-digit code."})

    def validate(self, attrs):
        if not attrs.get("userId") and not attrs.get("email"):
            raise serializers.ValidationError("Provide userId or email.")
        if attrs.get("email"):
            attrs["email"] = attrs["email"].strip().lower()
        return attrs


class ResendCodeSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=320)

    def validate_email(self, value: str) -> str:
        return value.strip().lower()


class RefreshSerializer(serializers.Serializer):
    refreshToken = serializers.CharField(max_length=512)


class LogoutSerializer(serializers.Serializer):
    refreshToken = serializers.CharField(max_length=512, required=False, allow_blank=True)


class ForgotPasswordSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=320)

    def validate_email(self, value: str) -> str:
        return value.strip().lower()


class ResetPasswordSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=320)
    code = serializers.RegexField(r"^\d{6}$", error_messages={"invalid": "Enter the 6-digit code."})
    newPassword = serializers.CharField(max_length=128, trim_whitespace=False)

    def validate_email(self, value: str) -> str:
        return value.strip().lower()

    def validate_newPassword(self, value: str) -> str:
        return validate_password_strength(value)


class ProfileUpdateSerializer(serializers.Serializer):
    displayName = serializers.CharField(min_length=2, max_length=60, required=False)
    timezone = serializers.CharField(max_length=64, required=False)
    avatarKey = serializers.CharField(max_length=255, required=False, allow_blank=True)

    def validate_displayName(self, value: str) -> str:
        cleaned = " ".join(value.split())
        if len(cleaned) < 2:
            raise serializers.ValidationError("Tell us what to call you.")
        return cleaned

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Nothing to update.")
        return attrs


class ChangePasswordSerializer(serializers.Serializer):
    currentPassword = serializers.CharField(max_length=128, trim_whitespace=False)
    newPassword = serializers.CharField(max_length=128, trim_whitespace=False)

    def validate_newPassword(self, value: str) -> str:
        return validate_password_strength(value)


class HandleCheckSerializer(serializers.Serializer):
    handle = serializers.CharField(max_length=24)
