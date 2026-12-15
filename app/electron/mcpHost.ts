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

    const packagedDist = path.join(path.dirname(process.execPath), 'packages', 'magi-hub-mcp', 'dist', 'server.js');
    const resourcesDist = path.resolve(__dirname, '..', '..', '..', 'packages', 'magi-hub-mcp', 'dist', 'server.js');
    const devDist = path.resolve(__dirname, '..', '..', 'packages', 'magi-hub-mcp', 'dist', 'server.js');
    const repoDist = path.join(this.magiRoot, 'packages', 'magi-hub-mcp', 'dist', 'server.js');
    const serverScript = [packagedDist, resourcesDist, devDist, repoDist].find((p) => fs.existsSync(p));
    if (!serverScript) {
      throw new Error(`Compiled magi-hub-mcp not found (checked ${packagedDist}, ${resourcesDist}, and ${devDist})`);
    }

    const tokens = {
      BALTHASAR: crypto.randomBytes(24).toString('hex'),
      CASPER: crypto.randomBytes(24).toString('hex'),
      MELCHIOR: crypto.randomBytes(24).toString('hex')
    };

    const bootCode = `
      import { createMagiHubMcpServer } from ${JSON.stringify(`file:///${serverScript.replace(/\\/g, '/')}`)};
      const srv = createMagiHubMcpServer({
        hubRoot: ${JSON.stringify(this.hubRoot)},
        databasePath: ${JSON.stringify(this.dbPath)},
        tokens: ${JSON.stringify(tokens)},
        port: 0
      });
      const addr = await srv.start();
      console.log("MAGI_MCP_READY:" + addr.port);
      process.on("SIGTERM", async () => { await srv.close(); process.exit(0); });
    `;

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', bootCode], {
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      });
      this.proc = child;
      let buf = '';
      let stderrBuf = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.stop();
          reject(new Error(`Timed out waiting for magi-hub-mcp startup${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`));
        }
      }, 6000);

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf-8');
      });

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf-8');
        const m = buf.match(/MAGI_MCP_READY:(\d+)/);
        if (m?.[1] && !settled) {
          settled = true;
          clearTimeout(timer);
          const port = Number(m[1]);
          this.status = { running: true, port, url: `http://127.0.0.1:${port}/mcp` };
          resolve(this.status);
        }
      });

      child.on('exit', (code) => {
        clearTimeout(timer);
        this.proc = null;
        this.status = { running: false, url: null, port: null };
        if (!settled) {
          settled = true;
          reject(new Error(`magi-hub-mcp exited early (code ${code ?? 'null'})${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`));
        }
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
