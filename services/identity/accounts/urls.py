"""Auth route table."""

from django.urls import path

from .views import (
    ChangePasswordView,
    ForgotPasswordView,
    HandleAvailableView,
    LoginView,
    LogoutView,
    MeView,
    RefreshView,
    ResendCodeView,
    ResetPasswordView,
    SignupView,
    VerifyEmailView,
)

app_name = "accounts"

urlpatterns = [
    path("signup", SignupView.as_view(), name="signup"),
    path("verify-email", VerifyEmailView.as_view(), name="verify-email"),
    path("resend-code", ResendCodeView.as_view(), name="resend-code"),
    path("login", LoginView.as_view(), name="login"),
    path("refresh", RefreshView.as_view(), name="refresh"),
    path("logout", LogoutView.as_view(), name="logout"),
    path("me", MeView.as_view(), name="me"),
    path("password/forgot", ForgotPasswordView.as_view(), name="password-forgot"),
    path("password/reset", ResetPasswordView.as_view(), name="password-reset"),
    path("password/change", ChangePasswordView.as_view(), name="password-change"),
    path("handle-available", HandleAvailableView.as_view(), name="handle-available"),
]
