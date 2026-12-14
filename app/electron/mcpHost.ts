import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface McpHostStatus {
  running: boolean;
  url: string | null;
  port: number | null;
}

export class HubMcpHost {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private status: McpHostStatus = { running: false, url: null, port: null };

  constructor(
    private readonly magiRoot: string,
    private readonly hubRoot: string,
    private readonly dbPath: string
  ) {}

  getStatus(): McpHostStatus {
    return this.status;
  }

  async start(): Promise<McpHostStatus> {
    if (this.proc && this.status.running) return this.status;

    const packagedServer = path.join(path.dirname(process.execPath), 'packages', 'magi-hub-mcp', 'src', 'server.ts');
    const repoServer = path.join(this.magiRoot, 'packages', 'magi-hub-mcp', 'src', 'server.ts');
    const serverScript = fs.existsSync(packagedServer) ? packagedServer : repoServer;
    if (!fs.existsSync(serverScript)) {
      throw new Error(`magi-hub-mcp not found at ${serverScript}`);
    }

    const tokens = {
      BALTHASAR: crypto.randomBytes(24).toString('hex'),
      CASPER: crypto.randomBytes(24).toString('hex'),
      MELCHIOR: crypto.randomBytes(24).toString('hex')
    };

    const bootCode = `
      import { startMcpServer } from ${JSON.stringify(`file:///${serverScript.replace(/\\/g, '/')}`)};
      const srv = await startMcpServer({
        hubRoot: ${JSON.stringify(this.hubRoot)},
        databasePath: ${JSON.stringify(this.dbPath)},
        tokens: ${JSON.stringify(tokens)},
        port: 0
      });
      console.log("MAGI_MCP_READY:" + srv.address.port);
      process.on("SIGTERM", async () => { await srv.close(); process.exit(0); });
    `;

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', bootCode], {
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      });
      this.proc = child;
      let buf = '';

      const timer = setTimeout(() => {
        this.stop();
        reject(new Error('Timed out waiting for magi-hub-mcp startup'));
      }, 6000);

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf-8');
        const m = buf.match(/MAGI_MCP_READY:(\d+)/);
        if (m?.[1]) {
          clearTimeout(timer);
          const port = Number(m[1]);
          this.status = { running: true, port, url: `http://127.0.0.1:${port}/mcp` };
          resolve(this.status);
        }
      });

      child.on('exit', () => {
        clearTimeout(timer);
        this.proc = null;
        this.status = { running: false, url: null, port: null };
      });
    });
  }

  stop(): void {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.status = { running: false, url: null, port: null };
  }
}
