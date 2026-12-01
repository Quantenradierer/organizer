import os
import tempfile

os.environ.setdefault("ORGANIZER_DEBUG", "1")
os.environ.setdefault("ORGANIZER_DATA_DIR", tempfile.mkdtemp(prefix="organizer-test-"))

from config.settings import *  # noqa: E402, F403

OPENAI_API_KEY = "test-key"
