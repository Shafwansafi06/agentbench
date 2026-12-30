import { Heaven, VERSION, type Sandbox } from "@heavendotdev/sdk";
import { PhaseTimer } from "@agentbench/core";
import type { SandboxProviderAdapter } from "@agentbench/core";

const SIZE = "small";

/**
 * Heaven adapter.
 *
 * API from @heavendotdev/sdk v0.13: sandboxes.create(opts) → exec /
 * fs.write / delete. create() resolves once the sandbox runs, and delete()
 * once it is gone. "small" is 2 vCPU / 4 GiB; Heaven's own default is twice
 * that.
 */
export class HeavenSandboxProvider implements SandboxProviderAdapter {
  readonly name = "heaven";
  readonly primitive = "sandbox" as const;
  private client: Heaven | null = null;

  availability() {
    const missing = process.env.HEAVEN_API_KEY ? [] : ["HEAVEN_API_KEY"];
    return { available: missing.length === 0, missing };
  }

  meta() {
    return {
      sdk: "@heavendotdev/sdk",
      // The package doesn't export its package.json, so sdkVersion() can't read it.
      sdk_version: VERSION,
      plan_tier: "pay-as-you-go", // the only plan
      size: SIZE,
    };
  }

  private getClient(): Heaven {
    // The SDK resends a request up to 5 times by default. Off, so a failure is
    // a failed cycle and not a slow one.
    this.client ??= new Heaven({
      apiKey: process.env.HEAVEN_API_KEY as string,
      maxRetries: 0,
    });
    return this.client;
  }

  async runCycle(): ReturnType<SandboxProviderAdapter["runCycle"]> {
    const timer = new PhaseTimer();
    let error: string | undefined;
    let sandbox: Sandbox | null = null;

    try {
      const heaven = this.getClient();

      timer.begin("create");
      sandbox = await heaven.sandboxes.create({ size: SIZE, stopAfterSeconds: 2 * 60 });
      timer.end("create");

      const exec = "for i in 1 2 3 4 5 6 7 8 9 10; do echo ok$i; done";

      timer.begin("first_exec");
      await run(sandbox, `sh -c '${exec}'`);
      timer.end("first_exec");

      timer.begin("exec_overhead");
      await run(sandbox, `sh -c '${exec}'`);
      timer.end("exec_overhead");

      timer.begin("filesystem_write_1mb");
      const payload = "x".repeat(1024 * 1024);
      await sandbox.fs.write("/tmp/bench-1mb.txt", payload);
      timer.end("filesystem_write_1mb");
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      if (sandbox) {
        timer.begin("teardown");
        try {
          await sandbox.delete();
        } catch (e) {
          error ??= e instanceof Error ? e.message : String(e);
        }
        timer.end("teardown");
      }
    }

    return {
      phases: timer.snapshot(),
      providerMeta: this.meta(),
      ...(error !== undefined ? { error } : {}),
    };
  }

  async dispose(): Promise<void> {
    this.client = null;
  }
}

/** exec() resolves for a command that failed too, so check how it ended. */
async function run(sandbox: Sandbox, command: string): Promise<void> {
  const job = await sandbox.exec(command);
  if (job.state !== "finished" || job.exitCode !== 0) {
    throw new Error(`command ended as ${job.state}, exit code ${job.exitCode}`);
  }
}
