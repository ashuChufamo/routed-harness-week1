"""Harbor adapter for Pi + the Week 1 routed-harness extension.

Extends Harbor 0.28.0's built-in ``harbor.agents.installed.pi.Pi`` adapter to:
1. Upload the local ``src/`` and ``policy/`` plugin tree into the container at ``/opt/routed-harness``.
2. Link global ``node_modules`` so ``pi`` resolves ``@earendil-works/pi-coding-agent``, ``@earendil-works/pi-ai``, and ``typebox``.
3. Pass ``--extension /opt/routed-harness/src/index.ts`` and select ``router/auto`` (unless passthrough is requested).
4. Forward multi-provider pool API keys and write decision traces into Harbor's mounted agent logs directory.
"""

from __future__ import annotations

import os
import shlex
import uuid
from pathlib import Path, PurePosixPath
from typing import Any, override

from harbor.agents.installed.pi import _PI_LOG_FILTER, Pi, PiOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

_REPO_ROOT = Path(__file__).resolve().parent.parent
_REMOTE_PLUGIN_DIR = PurePosixPath("/opt/routed-harness")
_FORWARDED_ENV_KEYS = (
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_OAUTH_TOKEN",
    "OPENROUTER_API_KEY",
    "GEMINI_API_KEY",
    "ROUTED_HARNESS_ENGINE",
    "ROUTED_HARNESS_DECISION_URL",
    "ROUTED_HARNESS_DECISION_KEY",
    "ROUTED_HARNESS_DECISION_MODEL",
)


class RoutedPiOptions(PiOptions):
    engine: str | None = None
    policy_path: str | None = None


class RoutedPi(Pi):
    """Minimal subclass of Harbor's built-in Pi adapter that loads routed-harness."""

    options_model = RoutedPiOptions
    options: RoutedPiOptions

    @staticmethod
    @override
    def name() -> str:
        return "routed-pi"

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        if not self._version:
            self._version = "1.8.0"
        bundle = Path("/tmp/pi-nvm-bundle.tar.gz")
        if bundle.exists() and self._version == "1.8.0":
            await environment.upload_file(bundle, "/tmp/pi-nvm-bundle.tar.gz")
            await self.exec_as_agent(
                environment,
                command=(
                    "tar -xzf /tmp/pi-nvm-bundle.tar.gz -C /root && "
                    "rm -f /tmp/pi-nvm-bundle.tar.gz && "
                    ". ~/.nvm/nvm.sh && pi --version"
                ),
            )
        else:
            await self.exec_as_agent(
                environment,
                command="printf 'ipv4\\nretry = 5\\nretry-delay = 2\\n' > ~/.curlrc",
            )
            await super().install(environment)
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {shlex.quote(_REMOTE_PLUGIN_DIR.as_posix())}",
        )
        await environment.upload_dir(_REPO_ROOT / "src", (_REMOTE_PLUGIN_DIR / "src").as_posix())
        await environment.upload_dir(_REPO_ROOT / "policy", (_REMOTE_PLUGIN_DIR / "policy").as_posix())
        if self.options.policy_path:
            await environment.upload_file(
                Path(self.options.policy_path).resolve(),
                (_REMOTE_PLUGIN_DIR / "policy/router-policy.json").as_posix(),
            )
        await environment.upload_file(
            _REPO_ROOT / "package.json",
            (_REMOTE_PLUGIN_DIR / "package.json").as_posix(),
        )
        # Link Pi's global node_modules so jiti resolves @earendil-works/pi-* and typebox inside the container.
        await self.exec_as_agent(
            environment,
            command=(
                ". ~/.nvm/nvm.sh && "
                f"ln -sfn \"$(npm root -g)\" {shlex.quote((_REMOTE_PLUGIN_DIR / 'node_modules').as_posix())}"
            ),
        )

    @override
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        if not self.model_name:
            raise ValueError("Model name must be in the format provider/model_name")

        access = self.model_connection
        env = dict(access.env)
        for key in _FORWARDED_ENV_KEYS:
            val = self._get_env(key) or os.environ.get(key)
            if val:
                env[key] = val

        if self.options.engine:
            env["ROUTED_HARNESS_ENGINE"] = self.options.engine

        trace_dir = self.environment_logs_dir / "routed-harness"
        env["ROUTED_HARNESS_POLICY"] = (_REMOTE_PLUGIN_DIR / "policy/router-policy.json").as_posix()
        env["ROUTED_HARNESS_TRACE_DIR"] = trace_dir.as_posix()

        extension_paths = [(_REMOTE_PLUGIN_DIR / "src/index.ts").as_posix()]
        if self.options.max_turns is not None:
            extension_paths.append(
                await self._write_max_turns_extension(environment, self.options.max_turns)
            )
        extension_args = "".join(f"--extension {shlex.quote(p)} " for p in extension_paths)

        # Dispatch through router/auto virtual model unless caller sets ROUTED_HARNESS_PASSTHROUGH=1.
        if os.environ.get("ROUTED_HARNESS_PASSTHROUGH") == "1":
            provider, model_id = self._parse_model_name(self.model_name)
            provider = access.provider or provider or "openai"
        else:
            provider, model_id = "router", "auto"

        model_args = f"--provider {shlex.quote(provider)} --model {shlex.quote(model_id)} "
        cli_flags = self.build_cli_flags()
        if cli_flags:
            cli_flags += " "
        resume_flag = "--continue " if self._resume else ""

        output_path = self.environment_logs_dir / self._OUTPUT_FILENAME
        session_dir = self.environment_logs_dir / self._SESSIONS_DIRECTORY
        instruction_shell_var = f"pi_instruction_{uuid.uuid4().hex}"
        instruction_env_var = instruction_shell_var.upper()
        env[instruction_env_var] = instruction
        prompt_pipe = f'printf "%s" "${instruction_shell_var}" | ' if self._reads_prompt_from_stdin() else ""
        prompt_arg = "" if prompt_pipe else f'"${instruction_shell_var}" </dev/null '
        log_path = shlex.quote(str(output_path))

        await self.exec_as_agent(
            environment,
            command=(
                f'{instruction_shell_var}="${instruction_env_var}"; '
                f"unset {instruction_env_var}; "
                ". ~/.nvm/nvm.sh; "
                f"mkdir -p {shlex.quote(str(session_dir))} {shlex.quote(str(trace_dir))} && "
                "{ status=$(exec 3>&1; { "
                f"{prompt_pipe}"
                "pi --print --mode json "
                f"--session-dir {shlex.quote(str(session_dir))} "
                f"{resume_flag}"
                f"{model_args}"
                f"{extension_args}"
                f"{cli_flags}"
                f"{prompt_arg}"
                '3>&- 2>&1; echo "$?" >&3; } | '
                f"node -e {shlex.quote(_PI_LOG_FILTER)} 3>&- > {log_path}"
                ") || status=$?; "
                'if [ "$status" != 0 ]; then '
                f"tail -c 8192 {log_path} >&2; "
                'exit "${status:-1}"; fi; }'
            ),
            env=env,
        )


class PinnedPi(Pi):
    """Upstream Pi adapter using local /tmp/pi-nvm-bundle.tar.gz cache when present (no routing plugin)."""

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        if not self._version:
            self._version = "1.8.0"
        bundle = Path("/tmp/pi-nvm-bundle.tar.gz")
        if bundle.exists() and self._version == "1.8.0":
            await environment.upload_file(bundle, "/tmp/pi-nvm-bundle.tar.gz")
            await self.exec_as_agent(
                environment,
                command=(
                    "tar -xzf /tmp/pi-nvm-bundle.tar.gz -C /root && "
                    "rm -f /tmp/pi-nvm-bundle.tar.gz && "
                    ". ~/.nvm/nvm.sh && pi --version"
                ),
            )
        else:
            await super().install(environment)

