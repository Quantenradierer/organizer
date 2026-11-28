from django.urls import path, re_path

from core.api import api
from core.views import events, frontend

urlpatterns = [
    path("api/sync/events", events),
    path("api/", api.urls),
    re_path(r"^(?!api/)(?P<path>.*)$", frontend),
]
