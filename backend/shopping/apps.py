from django.apps import AppConfig


class ShoppingConfig(AppConfig):
    name = "shopping"

    def ready(self) -> None:
        from shopping import ops  # noqa: F401  (registers op and entity types)
