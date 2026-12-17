import { runCommand } from "./run.js";
import { doctor } from "./doctor.js";
import { hookCommand } from "./hook.js";
import { logCommand } from "./log.js";

const HELP = `costslip — passive receipt printer for Claude Code via Nexus Auto

Usage:
  costslip run [--budget USD] [--summary] [--force] -- <command...>   run e.g. claude through a local passive proxy
  costslip doctor [--fix] [--restore] [--json]  verify setup + one real headless turn
  costslip hook install|uninstall               install/remove git trailer hooks (chains existing hooks)
  costslip log [--branch X] [--json]            per-commit cost table from git trailers
`;

export async function main(argv) {
  const cmd = argv[0];
  try {
    if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
      process.stdout.write(HELP);
      return 0;
    }
    if (cmd === "run") return await runCommand(argv.slice(1));
    if (cmd === "doctor") return await doctor(argv.slice(1));
    if (cmd === "hook") return hookCommand(argv.slice(1));
    if (cmd === "log") return logCommand(argv.slice(1));
    process.stderr.write(`costslip: unknown command "${cmd}"\n\n${HELP}`);
    return 2;
  } catch (e) {
    process.stderr.write(`costslip: ${e.message}\n`);
    return 2;
  }
}
