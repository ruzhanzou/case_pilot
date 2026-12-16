"""Run with python -m unittest discover -s scripts/windows in the project venv."""

import os
import unittest
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import start_casepilot as launcher
from dotenv import dotenv_values, load_dotenv


class NativeStartupTests(unittest.TestCase):
    def setUp(self):
        example = Path(__file__).resolve().parents[2] / ".env.example"
        self.enterContext(chdir(self.enterContext(TemporaryDirectory())))
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(Path.cwd())}, clear=True))
        Path(".env.example").write_bytes(example.read_bytes())
        Path(".env").write_bytes(example.read_bytes())
        self.enterContext(patch.object(launcher.Redis, "from_url"))

    def test_compose_defaults_are_local_and_worker_keeps_overrides(self):
        Path(".env.local").write_text("CELERY_BROKER_URL=redis://127.0.0.1:16379/1\n")
        broker = launcher.configure_native_services()
        load_dotenv(".env")  # A dependency does this when the Agent imports its tasks.
        settings = launcher.Settings()
        self.assertEqual(settings.celery_broker_url, "redis://127.0.0.1:16379/1")
        self.assertEqual(settings.celery_broker_url, broker)
        self.assertIn("@127.0.0.1:5432/", settings.database_url)
        self.assertEqual(settings.redis_url, "redis://127.0.0.1:6379/0")
        self.assertEqual(settings.celery_result_backend, "redis://127.0.0.1:6379/2")

    def test_lan_then_local_updates_only_launch_addresses(self):
        local = Path(".env.local")
        local.write_text("# keep\nCASEPILOT_AGENT_PROVIDER_LABEL=本机\n", encoding="utf-8")
        self.enterContext(patch.object(launcher.socket, "socket"))
        self.enterContext(patch.object(launcher.subprocess, "call", return_value=0))
        start = self.enterContext(patch.object(launcher.subprocess, "Popen"))
        for name in ("wait_until_ready", "wait_for_workers", "stop_services"):
            self.enterContext(patch.object(launcher, name))
        self.enterContext(patch.object(launcher, "check_running", side_effect=SystemExit("stop")))
        for address, host in [("192.168.1.100", "0.0.0.0"), ("127.0.0.1", "127.0.0.1")]:
            with self.assertRaisesRegex(SystemExit, "stop"):
                launcher.main(address, "13000", "18000")
            values = dotenv_values(local)
            self.assertIn("# keep", local.read_text(encoding="utf-8"))
            self.assertEqual(values["CASEPILOT_AGENT_PROVIDER_LABEL"], "本机")
            self.assertEqual(values["CASEPILOT_WEB_ORIGIN"], f"http://{address}:13000")
            self.assertEqual(values["CASE_PLATFORM_BASE_URL"], f"http://{address}:13000")
            self.assertEqual(values["NEXT_PUBLIC_CASEPILOT_API_URL"], f"http://{address}:18000")
            self.assertEqual(values["CASEPILOT_API_HOST"], host)
            commands = [call.args[0] for call in start.call_args_list]
            self.assertEqual(sum(host in cmd for cmd in commands), 2)
            self.assertEqual(sum("--pool=solo" in cmd for cmd in commands), 2)
            self.assertEqual(sum("beat" in cmd for cmd in commands), 1)
            start.reset_mock()

    def test_occupied_port_stops_before_migrations(self):
        with launcher.socket.socket() as sock, patch.object(launcher.subprocess, "call") as run:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            with self.assertRaisesRegex(SystemExit, "unavailable"):
                launcher.main("127.0.0.1", str(sock.getsockname()[1]), "8000")
            run.assert_not_called()
            self.assertFalse(Path(".env.local").exists())

    def test_stop_during_migration_skips_build_and_start(self):
        request = Path("current.stop")
        self.enterContext(patch.object(launcher.socket, "socket"))

        def migrate(command):
            self.assertIn("alembic", command)
            request.touch()
            return 0

        with patch.object(launcher.subprocess, "call", side_effect=migrate) as run:
            with self.assertRaises(SystemExit) as stopped:
                launcher.main("127.0.0.1", "3000", "8000", request)
            self.assertEqual(stopped.exception.code, 0)
            run.assert_called_once()
            self.assertFalse(Path(".env.local").exists())

    def test_only_current_session_request_stops_and_cleans_up_during_api_start(self):
        Path("previous.stop").touch()
        request = Path("current.stop")
        api = object()
        self.enterContext(patch.object(launcher.socket, "socket"))
        self.enterContext(patch.object(launcher.subprocess, "call", return_value=0))
        cleanup = self.enterContext(patch.object(launcher, "stop_services"))

        def start_api(command):
            self.assertIn("uvicorn", command)
            request.touch()
            return api

        with patch.object(launcher.subprocess, "Popen", side_effect=start_api) as start:
            with self.assertRaises(SystemExit) as stopped:
                launcher.main("127.0.0.1", "3000", "8000", request)
            self.assertEqual(stopped.exception.code, 0)
            start.assert_called_once()
            cleanup.assert_called_once_with({"API": api})
