import os

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.settings import Settings
from tests.helpers import SECRET


@pytest.fixture
def client(tmp_path):
    # CI also runs this suite against PostgreSQL (NS_TEST_DATABASE_URL)
    url = os.environ.get("NS_TEST_DATABASE_URL") or f"sqlite+aiosqlite:///{tmp_path / 'test.db'}"
    settings = Settings(secret=SECRET, database_url=url, reconnect_grace_s=2.0)
    with TestClient(create_app(settings)) as c:
        yield c
