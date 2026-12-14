"""URL routing for the identity service."""

import os

from django.urls import include, path

from accounts.views import HealthView, ServiceInfoView

base_patterns = [
    path("healthz", HealthView.as_view(), name="health"),
    path("", ServiceInfoView.as_view(), name="service-info"),
    path("api/v1/auth/", include("accounts.urls")),
]

# When the service is mounted under a path prefix (for example /identity-api on
# a serverless deployment), match the prefixed paths as well. Local development
# sets nothing and keeps the unprefixed routes.
_prefix = os.environ.get("IDENTITY_URL_PREFIX", "").strip("/")

urlpatterns = list(base_patterns)
if _prefix:
    urlpatterns = [path(f"{_prefix}/", include(base_patterns))] + urlpatterns
