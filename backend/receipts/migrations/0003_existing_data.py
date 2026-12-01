"""Existing receipts start as "off" (picked up at startup once extraction is enabled);
existing groups get the default categories."""

import uuid

from django.db import migrations

DEFAULT_CATEGORIES = [
    "Lebensmittel",
    "Getränke",
    "Süßes & Snacks",
    "Drogerie & Hygiene",
    "Haushalt",
    "Tierbedarf",
    "Baby & Kind",
    "Kleidung",
    "Pfand",
    "Sonstiges",
]


def forwards(apps, schema_editor):
    Receipt = apps.get_model("receipts", "Receipt")
    Category = apps.get_model("receipts", "Category")
    Group = apps.get_model("core", "Group")
    Change = apps.get_model("core", "Change")

    Receipt.objects.update(extraction="off")
    for group in Group.objects.all():
        if Category.objects.filter(group=group).exists():
            continue
        for position, name in enumerate(DEFAULT_CATEGORIES):
            c = Category.objects.create(id=uuid.uuid4(), group=group, name=name, position=position)
            Change.objects.create(
                group=group,
                entity="receipts.category",
                entity_id=str(c.id),
                data={"id": str(c.id), "name": name, "position": position},
            )


class Migration(migrations.Migration):
    dependencies = [
        ("receipts", "0002_extraction"),
        ("core", "0001_initial"),
    ]

    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
