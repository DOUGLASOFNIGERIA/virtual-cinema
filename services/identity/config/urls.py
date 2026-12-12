"""URL routing for the identity service."""

from django.urls import include, path

from accounts.views import HealthView, ServiceInfoView

urlpatterns = [
    path("healthz", HealthView.as_view(), name="health"),
    path("", ServiceInfoView.as_view(), name="service-info"),
    path("api/v1/auth/", include("accounts.urls")),
]
