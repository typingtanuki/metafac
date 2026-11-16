import { spawn } from "node:child_process";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_SECRET_VALUE_LENGTH = 32_768;
const RESERVED_ENVIRONMENT_NAMES = new Set(["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"]);
const MAX_SECRET_BINDINGS = 32;

export type SecretCommandOperation = {
  id: string;
  purpose: string;
  repositoryPath: string;
};

export type SecretAccessRequest = {
  operation: SecretCommandOperation;
  command: { file: string; args: readonly string[]; cwd: string };
  secretName: string;
  environmentVariable: string;
};

/** Host-owned provider; it must authorize the exact operation before returning a value. */
export interface HostSecretProvider {
  getAuthorizedSecret(request: SecretAccessRequest): Promise<string | undefined>;
}

export type SecretCommandOptions = {
  operation: SecretCommandOperation;
  file: string;
  args: readonly string[];
  cwd: string;
  secrets: readonly { name: string; environmentVariable: string }[];
  timeoutMs?: number;
};

export type SecretCommandResult = {
  exitCode: number;
  timedOut: boolean;
  launchErrorCode?: string;
};

type ValidatedOptions = SecretCommandOptions & { timeoutMs: number };

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || value.includes("\0")) {
    throw new Error(`${label} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value;
}

function validate(options: SecretCommandOptions): ValidatedOptions {
  requiredText(options.file, "Secret command executable", 2048);
  requiredText(options.cwd, "Secret command working directory", 4096);
  requiredText(options.operation?.id, "Secret operation ID", 256);
  requiredText(options.operation?.purpose, "Secret operation purpose", 512);
  requiredText(options.operation?.repositoryPath, "Secret operation repository path", 4096);
  if (!Array.isArray(options.args) || options.args.length > 64 ||
      !options.args.every((argument) => typeof argument === "string" && argument.length <= 2048 && !argument.includes("\0"))) {
    throw new Error("Secret command arguments must be an array of at most 64 strings without NUL characters");
  }
  if (!Array.isArray(options.secrets) || options.secrets.length < 1 || options.secrets.length > MAX_SECRET_BINDINGS) {
    throw new Error(`Secret command requires 1 to ${MAX_SECRET_BINDINGS} explicit secret bindings`);
  }
  const secretNames = new Set<string>();
  const environmentNames = new Set<string>();
  for (const binding of options.secrets) {
    requiredText(binding?.name, "Secret name", 256);
    if (typeof binding.environmentVariable !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(binding.environmentVariable) ||
        RESERVED_ENVIRONMENT_NAMES.has(binding.environmentVariable.toUpperCase())) {
      throw new Error("Secret environment variable must be valid and cannot replace a runtime environment variable");
    }
    const normalizedEnvironmentName = binding.environmentVariable.toUpperCase();
    if (secretNames.has(binding.name) || environmentNames.has(normalizedEnvironmentName)) {
      throw new Error("Secret names and environment variable bindings must be unique");
    }
    secretNames.add(binding.name);
    environmentNames.add(normalizedEnvironmentName);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Secret command timeout must be between 1 and ${MAX_TIMEOUT_MS} milliseconds`);
  }
  return { ...options, timeoutMs };
}

function minimalEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  const names = process.platform === "win32"
    ? ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT"]
    : ["PATH"];
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}

/**
 * Runs one host-authorized command with named secrets in its environment only.
 * Child output is discarded: it is never logged, returned, or persisted here.
 */
export async function runSecretCommand(options: SecretCommandOptions, provider: HostSecretProvider): Promise<SecretCommandResult> {
  const validated = validate(options);
  const operation = Object.freeze({ ...validated.operation });
  const args = Object.freeze([...validated.args]);
  const command = Object.freeze({ file: validated.file, args, cwd: validated.cwd });
  const environment = minimalEnvironment();
  const secretEnvironmentNames: string[] = [];
  const clearSecrets = () => {
    for (const name of secretEnvironmentNames) delete environment[name];
    secretEnvironmentNames.length = 0;
  };
  for (const binding of validated.secrets) {
    let value: string | undefined;
    try {
      value = await provider.getAuthorizedSecret({
        operation,
        command,
        secretName: binding.name,
        environmentVariable: binding.environmentVariable,
      });
    } catch {
      clearSecrets();
      throw new Error(`Secret provider failed to authorize or resolve ${binding.name}`);
    }
    if (typeof value !== "string" || value.length > MAX_SECRET_VALUE_LENGTH || value.includes("\0")) {
      clearSecrets();
      throw new Error(`Secret provider denied or returned an invalid value for ${binding.name}`);
    }
    environment[binding.environmentVariable] = value;
    secretEnvironmentNames.push(binding.environmentVariable);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout;
    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
    };
    const finish = (result: SecretCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimers();
      clearSecrets();
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(validated.file, [...validated.args], {
        cwd: validated.cwd,
        env: environment,
        windowsHide: true,
        stdio: ["ignore", "ignore", "ignore"],
      });
    } catch {
      clearSecrets();
      reject(new Error("Could not launch secret command"));
      return;
    }
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      forceKillTimer = setTimeout(() => child.kill("SIGKILL"), 1_000);
    }, validated.timeoutMs);
    child.once("error", (error: NodeJS.ErrnoException) => {
      finish({ exitCode: 1, timedOut, ...(error.code ? { launchErrorCode: error.code } : {}) });
    });
    child.once("close", (code) => finish({ exitCode: code ?? 1, timedOut }));
  });
}
