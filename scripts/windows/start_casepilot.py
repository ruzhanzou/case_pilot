"""Run the native services in one console, using the project's Python environment."""

import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

from casepilot_api.config import Settings
from celery import Celery
from dotenv import dotenv_values, set_key
from redis import Redis
from redis.exceptions import RedisError

PYTHON = [sys.executable, "-m"]
VINEXT = ["node", "node_modules/vinext/dist/cli.js"]
AGENT = [*PYTHON, "celery", "-A", "casepilot_agent.tasks:celery_app"]
WORKBENCH = [*PYTHON, "celery", "-A", "casepilot_api.workbench_run_executor:app"]
WORKER = ["worker", "--pool=solo", "--concurrency=1", "--loglevel=WARNING"]


def configure_native_services():
    # Only translate the stock Compose defaults. Keep custom URLs and model settings.
    settings = Settings()
    if settings.database_url == dotenv_values(".env.example").get("DATABASE_URL"):
        os.environ["DATABASE_URL"] = settings.database_url.replace("@postgres:", "@127.0.0.1:")
    for key, url, db in (
        ("REDIS_URL", settings.redis_url, 0),
        ("CELERY_BROKER_URL", settings.celery_broker_url, 1),
        ("CELERY_RESULT_BACKEND", settings.celery_result_backend, 2),
    ):
        if url == f"redis://redis:6379/{db}":
            url = os.environ[key] = f"redis://127.0.0.1:6379/{db}"
        try:
            with Redis.from_url(url, socket_connect_timeout=3, socket_timeout=3) as client:
                client.ping()
        except (RedisError, ValueError):
            sys.exit(f"Cannot connect to Redis. Check {key} in .env.local and start Redis.")
    if settings.knowledge_storage_path == "/var/lib/casepilot/knowledge":
        data = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "CasePilot" / "knowledge"
        os.environ["CASEPILOT_KNOWLEDGE_STORAGE_PATH"] = str(data)
    os.environ["PYTHONUTF8"] = "1"
    # Magika calls load_dotenv() on import. Leave both files to pydantic-settings
    # so .env cannot override .env.local in the Agent and Beat processes.
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    os.environ["WRANGLER_LOG_PATH"] = ".wrangler/wrangler.log"
    return os.environ.get("CELERY_BROKER_URL", settings.celery_broker_url)


def check_stop(stop_path):
    if stop_path and Path(stop_path).exists():
        print("Stopping CasePilot...")
        sys.exit(0)


def check_running(processes, stop_path):
    check_stop(stop_path)
    for name, process in processes.items():
        if process.poll() is not None:
            sys.exit(f"{name} exited unexpectedly (code {process.returncode}).")


def wait_until_ready(processes, url, stop_path):
    http = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        check_running(processes, stop_path)
        try:
            with http.open(url, timeout=3):
                return
        except OSError:
            time.sleep(0.5)
    sys.exit(f"Timed out waiting for {url}. Check the service logs above.")


def wait_for_workers(processes, broker, names, stop_path):
    print("Waiting for Agent and Workbench workers...")
    deadline = time.monotonic() + 90
    with Celery(broker=broker) as app:
        inspector = app.control.inspect(destination=names, timeout=2)
        while time.monotonic() < deadline:
            check_running(processes, stop_path)
            if set(names).issubset(inspector.ping() or {}):
                return
    sys.exit("Workers did not respond. Check the Celery logs and CELERY_BROKER_URL.")


def stop_services(processes):
    for process in reversed(processes.values()):
        if process.poll() is not None:
            continue
        if os.name == "nt":
            # A Windows venv may launch the interpreter through a redirector.
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                check=False,
            )
        else:
            process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()


def main(address, web_port, api_port, stop_path=None):
    check_stop(stop_path)
    host = "127.0.0.1" if address == "127.0.0.1" else "0.0.0.0"
    web = f"http://{address}:{web_port}"
    api = f"http://{address}:{api_port}"
    addresses = {
        "CASEPILOT_API_HOST": host,
        "CASEPILOT_API_PORT": api_port,
        "CASEPILOT_WEB_ORIGIN": web,
        "CASE_PLATFORM_BASE_URL": web,
        "NEXT_PUBLIC_CASEPILOT_API_URL": api,
    }
    for port in (web_port, api_port):
        with socket.socket() as probe:
            try:
                probe.bind((host, int(port)))
            except OSError:
                sys.exit(f"Port {port} is unavailable. Check -WebPort and -ApiPort.")

    os.environ.update(addresses)
    broker = configure_native_services()
    check_stop(stop_path)
    print("Applying database migrations...")
    if subprocess.call([*PYTHON, "alembic", "-c", "apps/api/alembic.ini", "upgrade", "head"]):
        sys.exit("Migration failed. Check DATABASE_URL, PostgreSQL, vector and pg_trgm.")

    # The browser API URL is baked into the bundle. Rebuild it even when only the IP changed.
    check_stop(stop_path)
    print(f"Building Web for {api} ...")
    if subprocess.call([*VINEXT, "build"], cwd="apps/web"):
        sys.exit("Web build failed. Try running with -InstallDependencies.")

    check_stop(stop_path)
    processes = {}
    try:
        processes["API"] = subprocess.Popen(
            [*PYTHON, "uvicorn", "casepilot_api.main:app", "--host", host, "--port", api_port]
        )
        wait_until_ready(processes, f"{api}/health/ready", stop_path)
        workers = []
        for name, command, queue in (
            ("agent", AGENT, "celery"),
            ("workbench", WORKBENCH, "workbench"),
        ):
            worker = f"{name}-{os.getpid()}@{socket.gethostname()}"
            workers.append(worker)
            processes[name] = subprocess.Popen(
                [*command, *WORKER, f"--hostname={worker}", f"--queues={queue}"]
            )
        processes["Beat"] = subprocess.Popen([*AGENT, "beat", "--loglevel=WARNING"])
        processes["Web"] = subprocess.Popen(
            [*VINEXT, "start", "--hostname", host, "--port", web_port],
            cwd="apps/web",
        )
        wait_until_ready(processes, web, stop_path)
        wait_for_workers(processes, broker, workers, stop_path)
        check_stop(stop_path)
        saved = dotenv_values(".env.local", interpolate=False)
        for key, value in addresses.items():
            if saved.get(key) != value:
                set_key(".env.local", key, value, quote_mode="never")
        print(f"Web  {web}\nAPI  {api}/health/ready\nPress Ctrl+C or run Stop-CasePilotQGenie.ps1.")
        while True:
            check_running(processes, stop_path)
            time.sleep(1)
    except KeyboardInterrupt:
        # Ctrl+C reaches all processes sharing the console. Allow a warm shutdown.
        time.sleep(2)
    finally:
        stop_services(processes)


if __name__ == "__main__":
    main(*sys.argv[1:])
